'use strict';
/**
 * @stage tested
 * lib/books-ledger-read.js — GET /api/books/ledger/:account in steps: the account, its opening, the entries (a page or all), the lines, the figures, the marks and checks, the page keys
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      askedOf(req, dates) → the range, party and page asked · readLedger(handle, entity, req, asked) → { out, markSide } (out null for an unknown account) · each step as one small function
 * CALLED BY routes/books.js (GET /ledger/:account)
 * FLOW      askedOf → accountOf → openingOf → entriesOf → LedgerLines.linesOf → figuresOf → vouchedBy → pagedOf → the route's answer (forBooksDoor)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * Lifted out of routes/books.js verbatim (the statements, their order and their text are unchanged); the route keeps the gates, the 404 and the answer's keys.
 */
const BooksLib = require('./books');
const Store = require('./books-store');
const LedgerLines = require('./books-ledger-lines');
const LedgerMonths = require('./ledger-months');
const OtherSide = require('./books-other-side');
const Evidence = require('./books-evidence');
const { marksIn } = require('./mark-embed');
const { textOf } = require('./input-hygiene');
const { UUID, pageQ, cursorOf } = require('./books-daybook');

/** the range, the party and the page a ledger asks for; `dates` = { to(req), from(req, to) } gives the shop's own day and fiscal-year start */
function askedOf(req, dates) {
  const to = dates.to(req);
  const from = dates.from(req, to);
  const pg = pageQ(req.query);
  const partyText = textOf(req.query.party, { trim: false });
  const party = UUID.test(partyText) ? partyText : null;
  return { to, from, pg, party, currency: BooksLib.curOf(req.books) };
}

/** the account the key names (its code, its role or its id), or null */
async function accountOf(handle, entity, key) {
  const chart = await Store.accounts(handle, entity);
  return require('./bank-rec-log').accountIn(chart, key); /* the one reader of an account key: its code, its role or its id */
}

/** the account's opening for the range, and the pack's tax ledgers */
async function openingOf(handle, entity, req, asked, account) {
  const { party, from, to } = asked;
  const ledgerOpening = await BooksLib.ledgerOf(handle, entity, account, party, from, to);
  return { ledgerOpening, open: ledgerOpening.opening_minor, taxRoles: OtherSide.taxRolesOf(BooksLib.packOf(req.books)) }; /* W15-89b: the pack's own tax ledgers stay out of "the other side" */
}

/** the entries to show: one page (with the range's sums) or all of them, and the first running balance */
async function entriesOf(handle, entity, asked, account, opened) {
  const { pg, party, from, to } = asked;
  const { ledgerOpening, open } = opened;
  /* PERF1: a page (?limit · ?after) reads its entries only; its first running balance = the range's opening + ONE indexed SUM of the lines before
     the cursor (S.pageSums — never the earlier pages read); the range's closing and Σ come from the same SUM, not from the rows on the page */
  const pageRead = pg && !pg.entries ? await Store.entryPage(handle, entity, from, to, account.account_id, party, Object.assign({ noOpening: !!ledgerOpening.period0 }, pg), { others: true }) : null;
  const sums = pageRead ? await Store.pageSums(handle, entity, from, to, account.account_id, party, pageRead.after, !!ledgerOpening.period0) : null;
  const rows = (pageRead ? pageRead.rows : await Store.entryLines(handle, entity, from, to, account.account_id, party, null, { others: true })).filter(
    (item) => !(ledgerOpening.period0 && Number(item.period) === 0)
  ); /* period 0 is IN the opening (WX-R2R) */
  const first = sums ? open + sums.before_dr - sums.before_cr : open;
  return { pageRead, sums, rows, first };
}

/** the answer's figures before the marks and checks: the account, the range, the opening, the lines, the months and the one closing */
async function figuresOf(handle, entity, asked, account, opened, shown, lines) {
  const { party, from, to } = asked;
  const { ledgerOpening, open } = opened;
  const { sums } = shown;
  const base = {
    account: { code: account.code, name: account.name, nature: account.nature },
    party,
    from,
    to,
    opening_minor: open,
    lines, months: LedgerMonths.bands(open, await LedgerMonths.monthSums(handle, entity, from, to, account.account_id, party, !!ledgerOpening.period0)),
    closing_minor: await require('./books-closing').closingOf(handle, entity, account, party, from, to, { currency: asked.currency, lo: ledgerOpening, sums: sums || undefined }) /* RC5: the ONE closing */
  };
  return base;
}

/** the narration, the evidence, the marks and the checks laid on the lines and the figures, in this same transaction → the marks (null while not migrated) */
async function vouchedBy(handle, entity, req, asked, account, opened, shown, base, running) {
  const { party, from, to } = asked;
  const { open } = opened;
  const { sums, rows } = shown;
  const lines = base.lines;
  let markSide = null; /* MARK & QUERY: the marks of these lines' entries, in this same transaction */
  await require('./books-narration').saidAll(handle, entity, lines, 'what'); await require('./books-narration').markByRule(handle, entity, lines, req.booksCountry && req.booksCountry.country && req.booksCountry.country.code); await Evidence.attach(handle, await require('./bank-rec-log').ledgerItems(handle, entity, lines, rows), { flag: false }); /* R8-04: each line's bank_line, posted or accepted: the Day book's reader */
  markSide = await marksIn(handle, req, 'acc.audit', lines.map((item) => item.entry_id));
  if (markSide) for (const item of lines) item.mark = markSide.byId[String(item.entry_id)] || null;
  Object.assign(base, await require('./books-parties-check').keysOf(handle, entity, { req, account, party, asOf: to, base, lines, currency: asked.currency })); /* 13 Dec: "parties agree", said by the server */
  base.return_reading = await require('./books-period-taxed').readingOf({ asked: req.query.reading, party }, handle, entity, account, { from, to, t: sums, run: running, open }); /* ONE-FIGURE RC1: how the return reads this ledger (books-period-taxed, the owner) — the movement is carried: closing less opening */ if (account.role === 'retained' && !party) base.carried = await BooksLib.carriedLine(handle, entity, from); /* YE-F-04: the roll that opens it, named — a computed line, not an entry */
  base.chart_account = account; /* RAIL-146n: the reader's test (sales side or not); never in the answer */
  return markSide;
}

/** a page's keys on the figures (the unpaged read has none: the figures as they are) */
function pagedOf(base, shown, pg) {
  const { pageRead, sums, first } = shown;
  return sums
    ? Object.assign(base, {
        page_opening_minor: pg.desc ? undefined : first,
        total: sums.entries,
        page: pg.page,
        limit: pageRead.limit,
        next: cursorOf(pageRead.next),
        totals: { dr_minor: sums.dr, cr_minor: sums.cr }
      })
    : base;
}

/** the whole read of one ledger in one transaction → { out, markSide }; out is null for an account that is not in the chart */
async function readLedger(handle, entity, req, asked) {
  const account = await accountOf(handle, entity, `${req.params.account}`);
  if (!account) return { out: null, markSide: null };
  const opened = await openingOf(handle, entity, req, asked, account);
  const shown = await entriesOf(handle, entity, asked, account, opened);
  const { lines, run: running } = LedgerLines.linesOf(shown.rows, shown.first, { pg: asked.pg, taxRoles: opened.taxRoles }); /* the ledger's lines and the running balance after the last (lib/books-ledger-lines) */
  const base = await figuresOf(handle, entity, asked, account, opened, shown, lines);
  const markSide = await vouchedBy(handle, entity, req, asked, account, opened, shown, base, running);
  return { out: pagedOf(base, shown, asked.pg), markSide };
}

module.exports = { askedOf, readLedger };
