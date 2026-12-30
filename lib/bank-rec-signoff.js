'use strict';
/**
 * lib/bank-rec-signoff.js - the checks a bank sign-off (a signed statement) must pass before bank-rec-log stores it (split out of lib/bank-rec-log.js, 28 Nov 2026: develop clean-up 2, filesize ratchet; behaviour unchanged).
 * OWNER     cb-finance
 * OWNS      timingMustBeReal (BNK-new-4: the page's listed timing items proven against the books) · outstandingOf (the verifier: the listed ids' own figures) · previousOf (the last live sign-off, the date-rule base) · timingAnswer · MAX_TIMING_ITEMS · refuse (a refusal in words) · whole · dateField · booksBalanceAt (the books' figure on a day) · tiedFigures · unmatchedLinesRefused · statementEndOf · openLinesOf · mustBeNew · mustBeOpen · readStatement (the body's figures, parsed and checked, one call) · booksMustMatch
 * CALLED BY lib/bank-rec-log.js appendStatement (and signedAsAt's books read); every refusal keeps its code, status and words.
 * RISK      money
 * FLOW      body → readStatement (currency, period, the four figures, the file hash, tied, the unmatched count, the statement's end) → mustBeOpen (period lock) → booksMustMatch → timingMustBeReal → mustBeNew → the INSERT (in bank-rec-log)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;


/** a refusal in words (422); `code` names the kind when it is not the general one */
function refuse(reason, code, status) {
  const refusal = new Error(reason);
  refusal.code = code || 'BOOKS_REFUSED';
  refusal.refused = true;
  if (status) refusal.status = status;
  return refusal;
}

const whole = (value, name) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw refuse(name + ' is a whole number of minor units (cents, paise).');
  return value;
};
const dateField = (value, name) => {
  if (!DATE.test(String(value || '')) || Number.isNaN(Date.parse(value))) throw refuse(name + ' is a date, YYYY-MM-DD.', 'DATE_INVALID', 400);
  return value;
};
/**
 * WALK U U-F-01/02: the books' own figure for a bank account on a day (the trial balance's debit less credit: the ONE calculation the TB bank line already reads), in the shop's currency.
 * A statement may only be signed against THAT figure; the page carries it, the server checks it, so a bad or partial statement can never read "tied" against a books balance it never saw.
 */
const minorWords = (minor, currency) => require('./bill-privacy').money(minor, currency); /* the ONE words-for-an-amount reader (books-cashflow, books-dues, books-hooks) */
async function booksBalanceAt(db, e, account, day, currency) {
  return require('./books-closing').closingAsAt(db, e, account, day, currency); /* RC5: the Ledger page's closing reader (books-closing.closingOf), carried in the shop's currency */
}

/**
 * BA-F-07: "tied" is the server's own sum, never the page's word: the bank's closing = the books' closing + the listed timing items (net, signed as the BRS adds them) + the difference left over;
 * the remainder is carried signed or as an amount, so its SIZE must be what is left. A statement cannot end on a day that has not come (a day of slack for the shop's zone).
 */
function tiedFigures(body, figures, to, currency) {
  const E = require('./books-engines');
  if (to > E.addDays(E.ymd(require('./shop-clock').now()), 1) /* the shop clock, one day of slack for a zone ahead of UTC: the UTC day alone refused a statement ending on the shop's own today */) throw refuse('A statement cannot end on ' + to + ': that day has not come.', 'DATE_INVALID', 400);
  const timing = body.exceptions_minor == null ? 0 : whole(body.exceptions_minor, 'exceptions_minor'),
    left = figures[1] - figures[2] - timing;
  if (Math.abs(left) !== Math.abs(figures[3]))
    throw refuse('These figures do not add up: the bank shows ' + minorWords(figures[1], currency) + ', the books ' + minorWords(figures[2], currency) + ' and the listed items ' + minorWords(timing, currency) + ', which leaves ' + minorWords(left, currency) + ' unexplained, not ' + minorWords(figures[3], currency) + '. Work the statement again, then sign off.', 'BANK_FIGURES_DONT_ADD', 409);
}

/**
 * Athi 29 Nov 2026 (RULEQ rule 4, supersedes RW2-02 "a month may be signed with a difference"): a month is signed off only when the bank and the books AGREE. The difference is worked out HERE from the figures
 * (bank closing - books closing - listed timing items; the books figure is checked against the ledger by booksMustMatch), never taken from the carried difference_minor, so an older web cannot sign over one.
 * Refused 409 BANK_SIGNOFF_DIFFERENCE naming the amount and the open lines. Sign-offs already stored with a difference are NOT refused retroactively (only new ones).
 */
function differenceRefused(body, figures, currency) {
  const timing = body.exceptions_minor == null ? 0 : whole(body.exceptions_minor, 'exceptions_minor'),
    left = figures[1] - figures[2] - timing;
  if (left === 0 && figures[3] === 0) return;
  const open = body.unmatched_lines == null ? 0 : whole(body.unmatched_lines, 'unmatched_lines'),
    amount = minorWords(Math.abs(left || figures[3]), currency);
  throw refuse('The bank and your books differ by ' + amount + (open > 0 ? ' (' + (open === 1 ? '1 statement line is' : open + ' statement lines are') + ' still open)' : '') + '. Explain the lines under Needs you on the Bank page, then sign off: a month with a difference is not signed off.', 'BANK_SIGNOFF_DIFFERENCE', 409);
}

/**
 * ONE-FIGURE sign-off rule (28 Nov 2026, walk A06; critic CHANGE): a month is signed off only when EVERY statement line is matched, recorded or explained. Equal and opposite unmatched lines cancel in the closing figures
 * (the compensating pair the totals cannot see), so the page carries the count of lines still needing a decision (unmatched_lines) and the server refuses above 0. Outstanding items are the BOOKS' side only.
 * ⚠️ A request without the field (an older web) is still accepted: the lines live on the device, the server cannot count them (HOLE named in the PR: storing "not checked" needs a column, an Athi-run migration).
 */
function unmatchedLinesRefused(body) {
  if (body.unmatched_lines == null) return;
  const count = whole(body.unmatched_lines, 'unmatched_lines');
  if (count < 0) throw refuse('unmatched_lines is a count of lines, not below zero.');
  if (count > 0)
    throw refuse((count === 1 ? '1 statement line is' : count + ' statement lines are') + ' neither matched to your books nor explained, so this month cannot be signed off. Match, add or explain ' + (count === 1 ? 'it' : 'each') + ' under Needs you on the Bank page, then sign off.', 'BANK_LINES_UNMATCHED', 409);
}

/**
 * The same rule across kept files: a sign-off waits while ANY earlier statement of this account (it starts no later) with no sign-off over it still has lines to answer (its newest
 * count, lib/books-todo-bank-lines). Athi 28 Dec. A statement that ended before the lines of this account could be booked (countsFrom: linesCountFrom) does not hold. The statement being signed is known by its full file fingerprint, without one by equal dates. A file never counted, or undone since its count, does not hold here (the page asks for it).
 */
async function otherStatementsAnswered(db, e, account, { from, to, keptLookup, countsFrom }) {
  const Lines = require('./books-todo-bank-lines');
  const kept = await Lines.readCounts(db, e);
  if (!kept) return;
  const full = /^[0-9a-f]{64}$/.test(keptLookup);
  const itself = (file) => (full ? file.sha256 === keptLookup : file.from === from && file.to === to);
  const mine = (row) => row.account_id === account.account_id;
  const spans = kept.signed.filter(mine);
  const open = kept.files
    .filter((file) => mine(file) && !itself(file) && file.from <= from && Number(file.open_lines) > 0 && !Lines.covered(spans, file.from, file.to))
    .sort((a, b) => a.from.localeCompare(b.from));
  if (!open.length) return;
  const first = countsFrom ? await countsFrom() : null; /* read only when a statement is open */
  const waits = open.find((file) => !first || file.to >= first);
  if (!waits) return;
  const { dayWords } = require('./bank-statement-file'),
    lines = Number(waits.open_lines);
  throw refuse(
    'The statement of ' + dayWords(waits.from) + ' to ' + dayWords(waits.to) + ' still has ' + (lines === 1 ? '1 line' : lines + ' lines') + ' to answer, so this month cannot be signed off. Open that statement on the Bank page and answer ' + (lines === 1 ? 'it' : 'them') + ' under Needs you, then sign off.',
    'BANK_LINES_UNMATCHED',
    409
  );
}

/** the first day a line of this account can be booked: the books' start (lib/books-start), or the day the account was opened with a balance when that is later → 'YYYY-MM-DD' or null */
async function linesCountFrom(db, e, account) {
  const books = await require('./books-start').startOf(db, e, await require('./books-store').setting(db, e));
  const found = await db.query(`SELECT ${require('./bank-statement-file').startsColumns('$1', 'a')} FROM ledger_account a WHERE a.entity_id = $1 AND a.account_id = $2`, [e, account.account_id]);
  const opened = found.rows[0] && found.rows[0].opening_day;
  return [books, opened].filter(Boolean).sort().pop() || null;
}

/**
 * walk AU-R5 P1 (28 Nov): a sign-off never claims a day past the statement it rests on. The device that parsed the statement sends `statement_end` (its stated end, else its last line); period_to later than it is
 * refused 409 BANK_SIGNOFF_PAST_STATEMENT. The server never parses the file (the one parser and its column map live on the device). A request without it (an older web) is still accepted for ONE release and
 * is kept as "the last day of the statement was not recorded". → the statement end as a day, or null.
 */
function statementEndOf(body, to) {
  if (body.statement_end == null) return null;
  const end = dateField(body.statement_end, 'statement_end');
  if (to > end) throw refuse('This sign-off runs to ' + to + ' but the statement itself ends on ' + end + '. A month is signed off only as far as its statement goes: sign off to ' + end + ', or load the rest of the statement first.', 'BANK_SIGNOFF_PAST_STATEMENT', 409);
  return end;
}
/** the page's FULL 64-character file fingerprint (file_sha256), beside file_hash which stays as sent (marks and sign-offs are keyed on it) → the hash or null (an older page); the kept file is looked up by it */
function fullHashOf(body) {
  if (body.file_sha256 == null) return null;
  const full = String(body.file_sha256).toLowerCase(); /* upper-case hex is the same hash */
  if (!/^[0-9a-f]{64}$/.test(full)) throw refuse('file_sha256 is the 64-character fingerprint of the statement file (lowercase hex).');
  return full;
}
/** the count of statement lines still needing a decision, kept with the sign-off (0 or more), or null when the request did not carry one (a sign-off from an older web: "lines not counted") */
const openLinesOf = (body) => (body.unmatched_lines == null ? null : whole(body.unmatched_lines, 'unmatched_lines'));

/**
 * b922 / REQ-STATEMENT-CLOSING section 6: did the owner TYPE the closing, or did the file state it? `closing_typed` is optional: a request without it (an older web) signs exactly as before and
 * records no source (null = "source not recorded", never read as 'file'). → true, false or null; anything else is refused in words.
 */
function closingTypedOf(body) {
  if (body.closing_typed == null) return null;
  if (typeof body.closing_typed !== 'boolean') throw refuse('closing_typed says whether you typed the closing yourself: true or false.');
  return body.closing_typed;
}
/**
 * how the signed closing was got: 'typed' (the owner typed it), 'file' (the kept statement file's own stored closing equals it), or null (not recorded). The server never parses a file, so this compares two
 * claims of the same device, it does not verify the bank: a kept file whose stored closing DIFFERS from the one being signed is refused 409 BANK_SIGNOFF_CLOSING_DIFFERS; a file kept before b922 (closing null) or no
 * kept file is "cannot tell" = null, never 'file'. Before b922 a typed closing is refused in words (it could not say it was typed). Returns { source, on } — on = the column exists.
 */
async function closingSourceOf(db, e, account, hash, bankClosing, typed, currency) {
  const schema = require('./schema'),
    stated = typed != null && (await schema.hasColumn('bank_rec_log', 'closing_source')); /* can the row say HOW the closing was got */
  if (typed && !stated) throw Object.assign(refuse('A closing you typed cannot be signed off yet: this part of the books arrives after the next update. Nothing was saved. Load the statement file instead.', 'BOOKS_NOT_MIGRATED', 503), { field: 'closing_typed' });
  if (typed) return { source: 'typed', on: true };
  /* a closing the owner did NOT say they typed is checked against the kept file whether or not the request says so (an older web, or a caller, leaves closing_typed out: the check must not hang on it, errcap 17 Dec) */
  if (!(await schema.hasColumn('bank_statement_file', 'closing_minor'))) return { source: null, on: stated };
  const kept = await keptClosingOf(db, e, account, hash);
  if (kept == null) return { source: null, on: stated };
  if (kept !== bankClosing)
    throw Object.assign(refuse('The statement file you kept says it closes at ' + minorWords(kept, currency) + ', but you are signing ' + minorWords(bankClosing, currency) + '. Nothing was saved. Check the closing balance on the statement, then sign off.', 'BANK_SIGNOFF_CLOSING_DIFFERS', 409), { field: 'closing_bank_minor' });
  return { source: typed === false ? 'file' : null, on: stated }; /* null = the request did not say, never read as 'file' */
}
/**
 * the closing a kept statement file states, whole minor units, or null (no such file, a file kept before b922, or a short hash two files share = cannot tell). The page sends the 64-character fingerprint
 * (file_sha256) or, as every page so far, the 16-character one in file_hash: a short hex hash is matched as the START of the kept file's sha256, in this account only, and only when it names ONE file.
 */
async function keptClosingOf(db, e, account, hash) {
  const text = String(hash || '').toLowerCase(),
    full = /^[0-9a-f]{64}$/.test(text);
  if (!full && !/^[0-9a-f]{12,63}$/.test(text)) return null; /* hex only: nothing here is a LIKE wildcard */
  const rows = full
    ? (await db.query('SELECT closing_minor FROM bank_statement_file WHERE entity_id = $1 AND account_id = $2 AND sha256 = $3 LIMIT 1', [e, account.account_id, text])).rows
    : (await db.query("SELECT closing_minor FROM bank_statement_file WHERE entity_id = $1 AND account_id = $2 AND sha256 LIKE $3 || '%' ORDER BY seq DESC LIMIT 2", [e, account.account_id, text])).rows;
  if (rows.length !== 1 || rows[0].closing_minor == null) return null;
  return Number(rows[0].closing_minor);
}

/** append a signed statement: the figures as the page's BRS carried them, in the account's own currency. tied is the server's own sum (the figures must add; tied = nothing unexplained). */
/**
 * AM-F-04: a statement's identity is its account + period + the hash of its lines (the file hash). The same statement signed again with the same carried books and bank figures
 * is nothing new to sign: refused 409 STATEMENT_ALREADY_SIGNED, in words, nothing stored. A re-sign is still a new row when the books moved since (a different books figure is a different sign-off).
 */
async function mustBeNew(db, e, account, from, to, hash, figures) {
  await require('./bank-rec-reopen').holdAccount(db, account.account_id); /* the look below and the row written after it are one step: a second equal press waits, then finds the first */
  const seen = await db.query(
    `SELECT seq FROM bank_rec_log WHERE entity_id = $1 AND account_id = $2 AND kind = 'statement' AND ${require('./bank-rec-reopen').LIVE('bank_rec_log')} AND file_hash = $3 AND period_from = $4::date AND period_to = $5::date AND closing_bank_minor = $6 AND closing_books_minor = $7 ORDER BY seq DESC LIMIT 1`,
    [e, account.account_id, hash, from, to, figures[1], figures[2]]
  );
  if (seen.rows && seen.rows.length) throw refuse('This statement (' + from + ' to ' + to + ') was already signed off against the same books figure. Nothing was saved. If the books have changed since, open the Bank page again and sign off the new figures.', 'STATEMENT_ALREADY_SIGNED', 409);
}
/**
 * AM-F-05: a sign-off whose period ends in a month the books have locked (soft or hard) is refused by the entries' own lock rule: the period engine's postingDate, strict, over the
 * months the shop stores (books.periodsOf) - PERIOD_LOCKED or YEAR_CLOSED in the engine's own words. Only the LOCK is asked: not the entries' future or before-the-ledger date gates.
 */
async function mustBeOpen(db, e, to) {
  const B = require('./books'),
    E = require('./books-engines'),
    ctx = await B.ledgerCtx(db, e),
    fy = E.packs().fiscalYearOf(to, ctx.pack);
  const verdict = E.period().postingDate({ type: 'posting', date: to }, B.periodsOf([await B.ensureYear(db, e, fy, ctx.pack, true)]), { strict: true, pack: ctx.pack });
  if (!verdict.ok) throw refuse(verdict.why, verdict.code, 409);
}

/** a month that ends before the books start holds nothing of the shop's: it is not signed off (one that starts before and ends after still is) */
async function mustBeOnBooks(db, e, setting, to) {
  if (!DATE.test(String(to))) return; /* the reader of the body says what is wrong with it */
  const begin = await require('./books-start').liveStartOf(db, e, setting);
  if (begin && String(to).slice(0, 7) < String(begin).slice(0, 7)) throw refuse(to + ' is before your books start (' + begin + '), so there is nothing here to sign off. Nothing was saved.', 'BEFORE_BOOKS_START');
}

/** the sign-off door's two questions about the period's last day: refused when its month is before the books start, else the lock it must wait behind (or null) */
async function heldOnTheBooks(db, e, setting, to) {
  if (!DATE.test(String(to || ''))) return null;
  await mustBeOnBooks(db, e, setting, to);
  return require('./books-locked-wait').heldIfLocked(db, e, setting, to);
}

/** the sign-off body, read and checked in the one order the route always used: currency · period · the four figures · the file hash · tied · unmatched lines · the statement's end. Throws a refusal in words. */
function readStatement(body, currency, fileHash) {
  const given = String(body.currency == null ? '' : body.currency).trim().slice(0, 4).toUpperCase();
  if (given !== currency) throw Object.assign(refuse('This statement is in ' + (given || 'no currency') + ' but the account is kept in ' + currency + '.', 'CURRENCY_MISMATCH', 409), { field: 'currency' });
  const periodStart = dateField(body.period_from, 'period_from'),
    periodEnd = dateField(body.period_to, 'period_to');
  if (periodEnd < periodStart) throw refuse('The period ends before it starts.');
  const figures = ['opening_minor', 'closing_bank_minor', 'closing_books_minor', 'difference_minor'].map((name) => whole(body[name], name)),
    hash = fileHash(body.file_hash);
  if (!hash) throw refuse('The statement file hash is needed (the file itself stays on the device).');
  tiedFigures(body, figures, periodEnd, currency);
  unmatchedLinesRefused(body);
  differenceRefused(body, figures, currency);
  return { from: periodStart, to: periodEnd, figures, hash, statementTo: statementEndOf(body, periodEnd), openLines: openLinesOf(body), typed: closingTypedOf(body), keptLookup: fullHashOf(body) || hash };
}

/** the statement may only be signed against the books' own figure on that day (WALK U U-F-01/02), refused in words with the code BOOKS_FIGURE_DIFFERS otherwise */
async function booksMustMatch(db, e, account, to, currency, carried) {
  const books = await booksBalanceAt(db, e, account, to, currency);
  if (books !== carried) throw refuse('The books show ' + minorWords(books, currency) + ' in this account on ' + to + ', not ' + minorWords(carried, currency) + '. Open the Bank page again so the figures are read from the books, then sign off.', 'BOOKS_FIGURE_DIFFERS', 409);
}

/**
 * BNK-new-4 (14 Dec 2026): the listed-items net is PROVEN, not taken from the page. The page lists the books entries it holds as timing items (cheques issued, deposits not yet credited): `timing_items` = [{ entry_id }].
 * SIGN RULE, stated once: exceptions_minor = -(the sum of the listed entries' Dr - Cr on this account) = cheques issued less deposits not credited; tiedFigures reads left = bank - books - exceptions.
 * Each listed entry must be a real entry of this account up to `to`, not reversed, not accepted against a statement line or posted from one, not listed twice; the AMOUNT is the ledger's, never the page's.
 * It must also pass the date rule: dated after the previous live sign-off's period_to, or created after it, or one of ITS stored items (so a cheque open for months is carried: every sign-off stores ALL its listed items).
 * What this proves: real, unreversed, unmarked entries, listed by the page. NOT that they are outstanding on the statement (the auto-match runs only on the page) and NOT the statement-side lines. A request without the list (an older page) signs only a nil difference.
 * Refused 409 BANK_SIGNOFF_NET_UNPROVEN. Runs in appendStatement after booksMustMatch. Reads: outstandingOf (the listed ids only, one query) and previousOf (one query); both are called as module.exports.* so a test can swap them.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TIMING_ITEMS = 500; /* ONE number: the api's cap on a sign-off's list and migrations/b937 (jsonb_array_length(timing_items) <= 500); tests/bank-signoff-net.test.cjs pins the two equal. Chosen as a few hundred a busy shop could have at most; never cut silently */
const NET_CODE = 'BANK_SIGNOFF_NET_UNPROVEN';
const NET_WORDS = {
  absent: 'Update this page, then sign off: a month with a difference needs the items that explain it listed.',
  notInBooks: 'Check the items you listed: one is not in this account\'s books, is reversed or matched, or is listed twice. Fix it under Needs you on the Bank page, then sign off.',
  older: 'Check the items you listed: one is an older entry that your last sign-off did not list. Match it under Needs you on the Bank page, then sign off.'
};
const LISTED_WORDS = 'Items listed by the page, checked against your books, not against the statement.';
const NOT_KEPT_WORDS = 'The list of items was checked but is not kept until the next update.';
const LEGACY_WORDS = 'The date limit was not applied: the previous sign-off kept no list of items.';
const netRefused = (reason) => refuse(reason, NET_CODE, 409);

/** the listed items of the body → null (none sent: an older page) or [{ entry_id }]; the shape is checked in words */
function listedOf(body) {
  if (body.timing_items == null) return null;
  const list = body.timing_items;
  if (!Array.isArray(list) || list.some((item) => !item || typeof item.entry_id !== 'string' || !item.entry_id)) throw refuse('timing_items is a list of items, each { entry_id }.');
  if (list.length > MAX_TIMING_ITEMS) throw netRefused('You listed ' + list.length + ' items; a sign-off carries up to ' + MAX_TIMING_ITEMS + '. Match the older ones under Needs you on the Bank page, then sign off.');
  return list;
}

/**
 * which of these entries were posted from a statement line of THIS account → Set of entry ids. A move between two own accounts is one entry and books_bank_line (b988) says whose line each side is: it counts here
 * only when the line it was posted from is this account's. No side held (not a move, or b988 not run) = as before: posted from a line counts.
 */
async function postedHere(db, e, account, rows) {
  const { bankRefIn } = require('./bank-source-ref'),
    fromLine = rows.map((row) => ({ id: row.entry_id, ref: bankRefIn(row.source_ref, row.pay_ref) })).filter((item) => item.ref);
  if (!fromLine.length || !(await require('./schema').hasColumn('books_bank_line', 'transfer_side'))) return new Set(fromLine.map((item) => item.id));
  const sides = (await db.query('SELECT entry_id::text AS entry_id, bank_line, account_id::text AS account_id FROM books_bank_line WHERE entity_id = $1 AND entry_id = ANY($2::uuid[]) AND transfer_side AND account_id IS NOT NULL', [e, fromLine.map((item) => item.id)])).rows;
  const here = fromLine.filter((item) => {
    const held = sides.filter((side) => side.entry_id === item.id);
    return !held.length || held.some((side) => side.account_id === String(account.account_id) && side.bank_line === item.ref);
  });
  return new Set(here.map((item) => item.id));
}

/**
 * THE VERIFIER (the one seam): the listed ids' own figures on this account up to `to` → [{ entry_id, entry_no, net_minor (Dr - Cr, whole minor units), posting_date, created_at, reversed, marked }].
 * marked = accepted against a statement line of THIS account dated up to `to` (acceptedLinksIn, the rule the Day book reads) or posted from a line of this account (postedHere: a move between two accounts is one entry, FIN-261). Only valid ids are asked; an id that is not an entry of this account is simply not returned.
 */
async function outstandingOf(db, e, account, to, ids, currency) {
  const valid = (ids || []).filter((id) => UUID.test(String(id)));
  if (!valid.length) return [];
  const { chitBankRefSql } = require('./bank-source-ref'),
    MoneyOps = require('./books-money-ops'); /* the net is added in JS through the one money path (the readers-one-rule ban: no SQL SUM of dr/cr here) */
  const found = await db.query(
    `SELECT DISTINCT ON (en.entry_id) en.entry_id::text AS entry_id, en.entry_no, en.posting_date::text AS posting_date, en.created_at::text AS created_at, en.source_ref, COALESCE(pay.client_ref, ${chitBankRefSql('bch')}) AS pay_ref,
            (SELECT json_agg(json_build_object('dr', li.dr_minor, 'cr', li.cr_minor)) FROM journal_line li WHERE li.entry_id = en.entry_id AND li.entity_id = en.entity_id AND li.account_id = $2) AS account_lines, (en.reverses_entry_id IS NOT NULL OR EXISTS (SELECT 1 FROM journal_entry rv WHERE rv.entity_id = en.entity_id AND rv.reverses_entry_id = en.entry_id)) AS reversed
       FROM journal_entry en
       LEFT JOIN books_payment pay ON pay.entity_id = en.entity_id AND en.source_ref = 'pay:' || pay.payment_id::text AND pay.client_ref LIKE 'bank:%' LEFT JOIN chit_header bch ON bch.entity_id = en.entity_id AND en.source_ref LIKE 'chit:%' AND en.source_ref = 'chit:' || bch.chit_id::text
      WHERE en.entity_id = $1 AND en.entry_id = ANY($3::uuid[]) AND en.posting_date <= $4::date AND EXISTS (SELECT 1 FROM journal_line q WHERE q.entry_id = en.entry_id AND q.entity_id = en.entity_id AND q.account_id = $2)
      ORDER BY en.entry_id LIMIT ${MAX_TIMING_ITEMS}`,
    [e, account.account_id, valid, to]
  );
  const probes = found.rows.map((row) => ({ entry_no: row.entry_no, entry_id: row.entry_id, bank_line: null })),
    posted = await postedHere(db, e, account, found.rows);
  await require('./bank-rec-log').acceptedLinksIn(db, e, probes, { account_id: account.account_id, to });
  return found.rows.map((row, at) => ({ entry_id: row.entry_id, entry_no: row.entry_no, net_minor: MoneyOps.sumMinor(row.account_lines, currency, (line) => MoneyOps.diffMinor(line.dr, line.cr, currency)), posting_date: row.posting_date, created_at: row.created_at, reversed: !!row.reversed, marked: posted.has(row.entry_id) || !!probes[at].bank_line }));
}
/** the newest LIVE sign-off of this account whose period ends STRICTLY before `to` (a re-sign of the same period or an earlier one is never its own base) → { period_to, made_at, items (array, or null = it kept none) } or null */
async function previousOf(db, e, account, to) {
  const kept = await require('./schema').hasColumn('bank_rec_log', 'timing_items');
  const result = await db.query(
    `SELECT period_to::text AS period_to, made_at::text AS made_at${kept ? ', timing_items' : ''} FROM bank_rec_log
      WHERE entity_id = $1 AND account_id = $2 AND kind = 'statement' AND ${require('./bank-rec-reopen').LIVE('bank_rec_log')} AND period_to < $3::date ORDER BY period_to DESC, seq DESC LIMIT 1`,
    [e, account.account_id, to]
  );
  const row = result.rows[0];
  return row ? { period_to: row.period_to, made_at: row.made_at, items: Array.isArray(row.timing_items) ? row.timing_items : null } : null;
}
/** the date rule over the listed rows against the previous sign-off: each is dated after it, or created after it, or was one of its own items */
function olderThanLast(rows, prev) {
  const carried = new Set(prev.items.map((item) => String(item.entry_id))),
    since = prev.made_at || prev.period_to;
  return rows.some((row) => !(row.posting_date > prev.period_to || (row.created_at && String(row.created_at) > since) || carried.has(String(row.entry_id))));
}
/** the listed ids' rows, in the page's order: each listed once, a real entry of this account up to `to`, not reversed, not matched; refused in words otherwise */
async function listedRowsOf(db, e, account, to, ids, currency) {
  if (new Set(ids).size !== ids.length) throw netRefused(NET_WORDS.notInBooks);
  const rows = ids.length ? await module.exports.outstandingOf(db, e, account, to, ids, currency) : [],
    byId = new Map(rows.map((row) => [String(row.entry_id), row]));
  if (ids.some((id) => !byId.has(id) || byId.get(id).reversed || byId.get(id).marked)) throw netRefused(NET_WORDS.notInBooks);
  return ids.map((id) => byId.get(id));
}
/**
 * the proof, in appendStatement after booksMustMatch → null (no list and nothing to explain) or { items: [{ entry_id, entry_no, posting_date, net_minor }], minor, legacy }; throws BANK_SIGNOFF_NET_UNPROVEN in words.
 * `legacy` = the previous sign-off kept no list, so the date limit could not be applied (said in the answer).
 */
async function timingMustBeReal(db, e, account, to, currency, body) {
  const listed = listedOf(body),
    stated = body.exceptions_minor == null ? 0 : whole(body.exceptions_minor, 'exceptions_minor');
  if (listed == null) {
    if (stated === 0) return null;
    throw netRefused(NET_WORDS.absent);
  }
  const found = await listedRowsOf(db, e, account, to, listed.map((item) => String(item.entry_id)), currency),
    MoneyOps = require('./books-money-ops'),
    booksNet = MoneyOps.diffMinor(0, MoneyOps.sumMinor(found, currency, (row) => row.net_minor), currency);
  if (booksNet !== stated) throw netRefused('The page counted ' + minorWords(stated, currency) + ', your listed items come to ' + minorWords(booksNet, currency) + '. Record any statement line not in your books yet, then sign off.');
  const prev = await module.exports.previousOf(db, e, account, to);
  if (prev && Array.isArray(prev.items) && olderThanLast(found, prev)) throw netRefused(NET_WORDS.older);
  return { items: found.map((row) => ({ entry_id: row.entry_id, entry_no: row.entry_no, posting_date: row.posting_date, net_minor: Number(row.net_minor) })), minor: stated, legacy: !!(prev && !Array.isArray(prev.items)) };
}
/** what the saved row and the answer say about the list: { timing_minor, timing_items, timing_source, timing_words } (nulls when no list was sent) */
function timingAnswer(timing, kept) {
  if (!timing) return { timing_minor: null, timing_items: null, timing_source: null, timing_words: null };
  const words = (kept ? LISTED_WORDS : NOT_KEPT_WORDS) + (timing.legacy ? ' ' + LEGACY_WORDS : '');
  return { timing_minor: kept ? timing.minor : null, timing_items: kept ? timing.items : null, timing_source: kept ? 'page_list' : null, timing_words: words };
}

/** how a reader reads the bank record: false (table absent), true (rows as before b916) or 'end' (rows carry statement_to, so signed_to is the one day) */
async function bankModeOf(present) {
  if (!present) return false;
  return (await require('./bank-rec-log').evidenceReady()) ? 'end' : true;
}

/** b937: the listed timing items a sign-off rested on (net, the items, where the list came from; nullable; absent before the file is run) */
const timingReady = () => require('./schema').hasColumn('bank_rec_log', 'timing_items');

/** b937: a stored row's list says where it came from, and its net is a whole number (bigint arrives as text); a row from before b937 has no such keys */
function timingShown(out) {
  if (!('timing_items' in out)) return;
  out.timing_minor = out.timing_minor == null ? null : Number(out.timing_minor);
  out.timing_words = Array.isArray(out.timing_items) ? LISTED_WORDS : null;
}

/** b922: closing_source as the INSERT's extra column, its placeholder (at `at`) and value; nothing when there is no source to say */
function sourceStored(source, at) {
  return source ? { cols: ', closing_source', mark: ', $' + at, args: [source] } : { cols: '', mark: '', args: [] };
}
/** b937: the listed items as the INSERT's extra columns, placeholders (from `at`) and values; { on: false } with nothing when no list was sent or the columns are not there yet */
async function timingStored(timing, at) {
  if (!timing || !(await timingReady())) return { on: false, cols: '', marks: '', args: [] };
  return { on: true, cols: ', timing_minor, timing_items, timing_source', marks: ', $' + at + ', $' + (at + 1) + '::jsonb, $' + (at + 2), args: [timing.minor, JSON.stringify(timing.items), 'page_list'] };
}

module.exports = { timingReady, timingShown, sourceStored, timingStored, MAX_TIMING_ITEMS, outstandingOf, previousOf, timingMustBeReal, timingAnswer, LISTED_WORDS, NET_CODE, closingSourceOf, bankModeOf, refuse, whole, dateField, booksBalanceAt, minorWords, readStatement, mustBeOpen, mustBeOnBooks, heldOnTheBooks, booksMustMatch, mustBeNew, otherStatementsAnswered, linesCountFrom };
