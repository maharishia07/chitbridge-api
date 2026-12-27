'use strict';
// CALLED BY lib/risk-view (the compliance kind of GET /api/books/risk)
// @stage-note [BOOKS · RISK] the compliance list: in order, not in order, not looked at
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/compliance-register.js - every compliance matter checked here as one row each, the good ones too, and the three counts over ALL rows.
 * OWNS      register(read, facts) → { register, counts, more_older } · closedPeriods(pack, held, rows, asOf)
 * FLOW      the reads of lib/books-risk-route (returns · dues · privacy · papers · evidence) ──▶ rows ──▶ ordered: not in order, coming by date, in order, not looked at
 * RULES     "in order" only with what the server holds (what, when); "Closed in the books" is never "lodged"; a coming matter is in no count;
 *           a read that failed or does not apply is "not looked at", never good.
 * OWNER     cb-compliance
 * RISK      it says a shop is in order: never say it without the record
 */
const { paperState } = require('./days-left');

const MONTHS_SHOWN = 12;
const ORDER = { not_in_order: 0, coming: 1, in_order: 2, not_looked: 3 };

const row = (check, id, what, state, more) => Object.assign({ key: check + '|' + id, check, what, state, coming: state === 'coming' }, more);

/** the same day, `months` earlier, as text (lib/books-months, the one month arithmetic) */
const monthsBefore = (day, months) => require('./books-months').addMonths(day, -months);

/** whether a return period is shown as closed: it has a due day, has ended, falls in the books' time and its months are closed */
const isClosed = (item, held, asOf) => !!item.due && item.end < asOf && !(held.start && item.end < held.start) && held.closedOf(item);

/** when the last of a period's months was locked; null when none is */
function lockedAt(rows, item) {
  const Engines = require('./books-engines');
  const locks = rows.filter((entry) => entry.locked_at && Engines.ymd(entry.end_date) >= item.start && Engines.ymd(entry.end_date) <= item.end).map((entry) => entry.locked_at);
  return locks.sort((first, second) => new Date(second) - new Date(first))[0] || null; /* the latest first */
}

/** the return periods the books hold closed: ended, not before the books, their months locked → [{ form, period, label, due, closed_at }] */
function closedPeriods(pack, held, rows, asOf) {
  if (held.unregistered) return [];
  const { periodsOfYear } = require('./books-period');
  const closed = [];
  for (const year of new Set((rows || []).map((entry) => entry.fiscal_year))) {
    const table = periodsOfYear(pack, year, held.frequency === 'monthly' ? 'monthly' : 'quarterly');
    if (!table.ok) continue;
    for (const item of table.periods) {
      const at = isClosed(item, held, asOf) ? lockedAt(rows, item) : null;
      if (at) closed.push({ form: table.form, period: item.period, label: item.label, due: item.due, closed_at: at });
    }
  }
  return closed;
}

/** late returns, the one that comes next, and the closed ones */
function returnRows(read, facts) {
  if (read === null) return [row('returns', 'not_followed', 'Tax returns are not followed here for this country', 'not_looked')];
  if (read.unregistered) return [row('returns', 'unregistered', 'The shop says it is not registered for this tax', 'not_looked')];
  const name = (one) => [one.form, one.label].filter(Boolean).join(' ');
  const late = read.overdue.map((one) => row('returns', one.period, name(one), 'not_in_order', { period: one.label, period_key: one.period, due: one.due, days: one.days_late, screen: 'gstclose' }));
  const next = read.next ? [row('returns', read.next.period, name(read.next), 'coming', { period: read.next.label, period_key: read.next.period, due: read.next.due, screen: 'gstclose' })] : [];
  const closed = (read.closed || []).map((one) => row('returns', one.period, name(one), 'in_order', {
    period: one.label, period_key: one.period, due: one.due, screen: 'gstclose', proof: { what: 'Closed in the books', at: facts.day(one.closed_at, facts.zone) }
  }));
  return late.concat(next, closed);
}

/** open supplier bills and their tax invoices: the Dues read's own flag; with no open supplier bill there is nothing to say */
function invoiceRows(dues, facts) {
  if (dues.noTaxInvoice === null) throw new Error('the tax-invoice flag could not be read');
  const what = 'Tax invoices for the supplier bills not yet paid';
  if (dues.noTaxInvoice) return [row('tax_invoices', 'open', what, 'not_in_order', { count: dues.noTaxInvoice, screen: 'payables' })];
  if (!dues.rows.some((one) => one.side !== 'customer')) return [];
  return [row('tax_invoices', 'open', what, 'in_order', { screen: 'payables', proof: { what: 'No open supplier bill lacks one', at: facts.asOf } })];
}

/** each open privacy request with a day to answer by */
function privacyRows(read, facts) {
  return read.requests.filter((one) => one.due_at).map((one) => row('privacy', one.request_id, 'Privacy request to answer', one.late ? 'not_in_order' : 'coming', {
    due: facts.day(one.due_at, read.zone), screen: 'privacy'
  }));
}

/** the proof of a paper in order: what is held, when it was checked, by whom. A UUID is the evidence chit's own id and is never answered: the document is said to be attached */
const CHIT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;
const heldWords = (entry) => {
  const held = String(entry.evidence_ref || '');
  if (CHIT_ID.test(held)) return 'Document attached';
  if (!held || held === 'recorded' || held === 'ai-drafted') return 'No document'; /* the two words older saves wrote where there was nothing */
  return entry.verified_by ? held : held + ' (number given, no document)';
};
const proofOf = (entry, facts) => {
  return { what: heldWords(entry), at: entry.verified_at ? facts.day(entry.verified_at, facts.zone) : null, by: entry.verified_by || null };
};

/** CMP-62: whether a record from before the last save is kept, and until when it ran */
const earlierOf = (entry, facts) => (entry.earlier ? { earlier: true, earlier_until: entry.earlier.valid_until ? facts.day(entry.earlier.valid_until) : null, ...(entry.earlier.replaced_at ? { earlier_at: new Date(entry.earlier.replaced_at).toISOString() } : {}) } : {});

/** the statuses readiness counts as met (lib/readiness summarize): only these are in order */
const HELD_STATUSES = ['gathered', 'expiring'];

/** one paper: held is in order until its last valid day; a bare self-declaration says so; anything else has not been looked at */
function paperRow(entry, facts) {
  return Object.assign(ownPaperRow(entry, facts), entry.other ? { other: true } : {}); /* neither on record nor one that applies to this shop: listed apart, in no count */
}
/** a paper with no standing: what is recorded stays, its end date beside it; it has not been looked at */
function unmetRow(entry, facts, id, earlier) {
  const more = { screen: 'readiness' };
  if (entry.status === 'declared') more.paper = 'declared';
  if (entry.valid_until) more.valid_until = facts.day(entry.valid_until);
  return row('own_papers', id, entry.title, 'not_looked', Object.assign(more, earlier));
}
function ownPaperRow(entry, facts) {
  const id = entry.standard + '|' + entry.doc;
  const { days_left, paper } = paperState(entry.valid_until, facts.asOf);
  const lapsed = entry.status === 'expired' || (HELD_STATUSES.includes(entry.status) && paper === 'expired');
  const earlier = earlierOf(entry, facts);
  if (!lapsed && !HELD_STATUSES.includes(entry.status)) return unmetRow(entry, facts, id, earlier);
  const more = { valid_until: entry.valid_until ? facts.day(entry.valid_until) : null, days_left, paper: lapsed ? 'expired' : paper, coming: paper === 'renew_soon', screen: 'readiness' };
  if (!lapsed) more.proof = proofOf(entry, facts);
  return row('own_papers', id, entry.title, lapsed ? 'not_in_order' : 'in_order', Object.assign(more, earlier));
}

/** the shop's own papers (lib/readiness), a row each */
const paperRows = (read, facts) => read.clearances.map((entry) => paperRow(entry, facts));

/** entries of this year with no bill or receipt: the count the Day book and the To do say (never a second count). It takes in entries that need no paper from outside, so it is
 * neither good nor bad here: "not looked at" until the books say which kinds expect one */
function receiptRows(read, facts) {
  if (!read) throw new Error('the evidence counts could not be read');
  const count = (read.no_file || 0) + (read.no_source || 0); /* sum-ok: a count of entries, not money; the two never overlap */
  return count ? [row('receipts', 'year', 'Entries this year with no bill or receipt attached; some may need no paper', 'not_looked', { count, screen: 'daybook' })] : [];
}

const SOURCES = [['returns', returnRows, 'Tax returns'], ['dues', invoiceRows, 'Supplier tax invoices'], ['privacy', privacyRows, 'Privacy requests'], ['papers', paperRows, 'The shop\'s own papers'], ['evidence', receiptRows, 'Entries with no receipt']];

const dateOf = (one) => one.due || one.valid_until || '';

/** read(name) is the risk view's own cached read; facts = { asOf, currency, zone, day(moment, zone) → shop day (a date without a time takes no zone), report(err) } */
async function register(read, facts) {
  const rows = [];
  for (const [need, make, words] of SOURCES) { /* one at a time, as the checks are run: a small database pool */
    try {
      rows.push(...make(await read(need), facts));
    } catch (err) {
      facts.report(err);
      rows.push(row(need, 'failed', words + ': could not be read', 'not_looked'));
    }
  }
  const counts = { in_order: 0, not_in_order: 0, not_looked: 0 };
  rows.forEach((one) => { if (one.state in counts && !one.other) counts[one.state] += 1; });
  const oldest = monthsBefore(facts.asOf, MONTHS_SHOWN);
  const old = (one) => one.check === 'returns' && one.state === 'in_order' && one.due < oldest; /* only a good old row is left out; a late one always shows */
  const shown = rows.filter((one) => !old(one)).sort((first, second) => ORDER[first.state] - ORDER[second.state] || dateOf(first).localeCompare(dateOf(second)));
  return { register: shown, counts, more_older: shown.length < rows.length };
}

module.exports = { register, closedPeriods };
