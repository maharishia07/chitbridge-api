'use strict';
/**
 * lib/bank-rec-signoff.js - the checks a bank sign-off (a signed statement) must pass before bank-rec-log stores it (split out of lib/bank-rec-log.js, 28 Nov 2026: develop clean-up 2, filesize ratchet; behaviour unchanged).
 * OWNER     cb-finance
 * OWNS      refuse (a refusal in words) · whole · dateField · booksBalanceAt (the books' figure on a day) · tiedFigures · unmatchedLinesRefused · statementEndOf · openLinesOf · mustBeNew · mustBeOpen · readStatement (the body's figures, parsed and checked, one call) · booksMustMatch
 * CALLED BY lib/bank-rec-log.js appendStatement (and signedAsAt's books read); every refusal keeps its code, status and words.
 * RISK      money
 * FLOW      body → readStatement (currency, period, the four figures, the file hash, tied, the unmatched count, the statement's end) → mustBeOpen (period lock) → booksMustMatch → mustBeNew → the INSERT (in bank-rec-log)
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
  if (typed == null) return { source: null, on: false };
  const schema = require('./schema');
  if (!(await schema.hasColumn('bank_rec_log', 'closing_source'))) {
    if (typed) throw Object.assign(refuse('A closing you typed cannot be signed off yet: this part of the books arrives after the next update. Nothing was saved. Load the statement file instead.', 'BOOKS_NOT_MIGRATED', 503), { field: 'closing_typed' });
    return { source: null, on: false };
  }
  if (typed) return { source: 'typed', on: true };
  if (!(await schema.hasColumn('bank_statement_file', 'closing_minor'))) return { source: null, on: true };
  const kept = (await db.query('SELECT closing_minor FROM bank_statement_file WHERE entity_id = $1 AND account_id = $2 AND sha256 = $3 LIMIT 1', [e, account.account_id, hash])).rows[0];
  if (!kept || kept.closing_minor == null) return { source: null, on: true };
  if (Number(kept.closing_minor) !== bankClosing)
    throw Object.assign(refuse('The statement file you kept says it closes at ' + minorWords(Number(kept.closing_minor), currency) + ', but you are signing ' + minorWords(bankClosing, currency) + '. Nothing was saved. Check the closing balance on the statement, then sign off.', 'BANK_SIGNOFF_CLOSING_DIFFERS', 409), { field: 'closing_bank_minor' });
  return { source: 'file', on: true };
}

/** append a signed statement: the figures as the page's BRS carried them, in the account's own currency. tied is the server's own sum (the figures must add; tied = nothing unexplained). */
/**
 * AM-F-04: a statement's identity is its account + period + the hash of its lines (the file hash). The same statement signed again with the same carried books and bank figures
 * is nothing new to sign: refused 409 STATEMENT_ALREADY_SIGNED, in words, nothing stored. A re-sign is still a new row when the books moved since (a different books figure is a different sign-off).
 */
async function mustBeNew(db, e, account, from, to, hash, figures) {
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

/** the sign-off body, read and checked in the one order the route always used: currency · period · the four figures · the file hash · tied · unmatched lines · the statement's end. Throws a refusal in words. */
function readStatement(body, currency, fileHash) {
  const given = String(body.currency == null ? '' : body.currency).trim().slice(0, 4).toUpperCase();
  if (given !== currency) throw Object.assign(refuse('This statement is in ' + (given || 'no currency') + ' but the account is kept in ' + currency + '.', 'CURRENCY_MISMATCH', 409), { field: 'currency' });
  const from = dateField(body.period_from, 'period_from'),
    to = dateField(body.period_to, 'period_to');
  if (to < from) throw refuse('The period ends before it starts.');
  const figures = ['opening_minor', 'closing_bank_minor', 'closing_books_minor', 'difference_minor'].map((name) => whole(body[name], name)),
    hash = fileHash(body.file_hash);
  if (!hash) throw refuse('The statement file hash is needed (the file itself stays on the device).');
  tiedFigures(body, figures, to, currency);
  unmatchedLinesRefused(body);
  differenceRefused(body, figures, currency);
  return { from, to, figures, hash, statementTo: statementEndOf(body, to), openLines: openLinesOf(body), typed: closingTypedOf(body) };
}

/** the statement may only be signed against the books' own figure on that day (WALK U U-F-01/02), refused in words with the code BOOKS_FIGURE_DIFFERS otherwise */
async function booksMustMatch(db, e, account, to, currency, carried) {
  const books = await booksBalanceAt(db, e, account, to, currency);
  if (books !== carried) throw refuse('The books show ' + minorWords(books, currency) + ' in this account on ' + to + ', not ' + minorWords(carried, currency) + '. Open the Bank page again so the figures are read from the books, then sign off.', 'BOOKS_FIGURE_DIFFERS', 409);
}

/** how a reader reads the bank record: false (table absent), true (rows as before b916) or 'end' (rows carry statement_to, so signed_to is the one day) */
async function bankModeOf(present) {
  if (!present) return false;
  return (await require('./bank-rec-log').evidenceReady()) ? 'end' : true;
}

module.exports = { closingSourceOf, bankModeOf, refuse, whole, dateField, booksBalanceAt, minorWords, readStatement, mustBeOpen, booksMustMatch, mustBeNew };
