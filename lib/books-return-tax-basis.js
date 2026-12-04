/**
 * books-return-tax-basis.js — the shop's tax basis (accrual | cash, DATED) as the BAS reads it (AU pack 1.0.6, REQ-CASH-BASIS-GST-AU-2026-12-04)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      timelineOf(asked) (the dated tax_basis rows: asked.basis_history when stored, else the one held asked.basis from the beginning) · refuseSwitch (no change once the books hold entries) · optionsFor(...) (opts.basis + opts.cash for returnFor) · sentenceOf(basis) (the basis words, ONE home) · answerKeys(filed)
 * CALLED BY lib/books-period.js taxReturn (the return read); lib/country-setup.js save (the switch refusal)
 * FLOW      entity_governance.tax_registration.asked ──▶ timelineOf ──▶ optionsFor (cash for the period: documents and payments from books-cash-docs) ──▶ gst-returns.returnFor(opts.basis) ──▶ the boxes + tax_basis + cash_waiting
 * CARD      14-accounting/README
 * No figure is worked out here; the engine's returns.basis does it. A pack that cannot read the basis refuses in words, never reads accrual silently on a cash shop.
 */
'use strict';
const FAR_PAST = '1900-01-01';
const SENTENCES = {
  accrual: 'Basis: non-cash (accrual): GST in the period of the invoice or the payment, whichever comes first',
  cash: 'Basis: cash: GST on what you were paid and what you paid, in the period of the payment'
};
/** a day text 'YYYY-MM-DD' or null */
const dayOf = (value) => { const found = /^(\d{4}-\d{2}-\d{2})/.exec(String(value == null ? '' : value)); return found ? found[1] : null; };
/** the dated rows [{ from, basis }]: the held history, else the one held answer from the beginning (an absent value reads accrual) */
function timelineOf(asked) {
  const held = asked && typeof asked === 'object' ? asked : {};
  if (Array.isArray(held.basis_history)) {
    const rows = held.basis_history.filter((row) => row && dayOf(row.from) && (row.basis === 'cash' || row.basis === 'accrual')).map((row) => ({ from: dayOf(row.from), basis: row.basis }));
    if (rows.length) return rows.sort((a, b) => (a.from < b.from ? -1 : 1));
  }
  return held.basis === 'cash' ? [{ from: FAR_PAST, basis: 'cash' }] : [];
}
/** the held setup answers of the shop, read inside the caller's transaction */
async function heldAsked(handle, entity) {
  const row = (await handle.query('SELECT tax_registration FROM entity_governance WHERE entity_id = $1', [entity])).rows[0];
  return row && row.tax_registration ? row.tax_registration.asked || null : null;
}
/** the day before a day: the books' one day arithmetic (books.addDays), never a private Date */
const dayBefore = (day) => require('./books').addDays(day, -1);
/**
 * optionsFor(handle, entity, ctx, pack, period) → { opts } to merge into returnFor's options, or { refusal } in words.
 * No cash row at all → {} (accrual, nothing changes). A cash row the pack of that period cannot read → a refusal (a pack before 1.0.6 has no returns.basis).
 */
async function optionsFor(handle, entity, ctx, pack, period) {
  const timeline = timelineOf(await heldAsked(handle, entity));
  if (!timeline.some((row) => row.basis === 'cash')) return {};
  const rule = pack.returns && pack.returns.basis;
  const basisAt = (day) => { const latest = timeline.filter((row) => row.from <= day).pop(); return latest ? latest.basis : 'accrual'; }; /* the latest dated row on or before the day */
  const onCash = (day) => (rule ? rule.basisOn(timeline, day) : basisAt(day)) === 'cash';
  if (!onCash(period.start) && !onCash(dayBefore(period.start))) return {};
  if (!rule) return { refusal: 'This period is on the cash basis, and the tax rules in force for it do not read the cash basis yet. Nothing is shown rather than a figure worked on the wrong basis.' };
  const inputs = await require('./books-cash-docs').cashInputs(handle, entity, ctx, period.start, period.end);
  return { opts: { basis: 'cash', cash: Object.assign({ start: period.start, end: period.end, timeline }, inputs) } };
}
/**
 * refuseSwitch(db, entity, held, next, constitution) — the tax basis is chosen BEFORE the books hold an entry. A change after that is refused in words (a switch takes effect only from the first
 * day of a period, s 29-40(1) GST Act 1999, and the dated history that would carry it is not stored yet: until it is, the safe default is no switch). Setting it the first time is not a switch.
 */
async function refuseSwitch(db, entity, held, next, constitution) {
  const before = (held && held.basis) || null, after = (next && next.basis) || null;
  if (before === after || (before === null && after === 'accrual') || (before === 'accrual' && after === null)) return;
  const fixed = await constitution(db, entity);
  if (!fixed.by.entries) return;
  const error = new Error('The tax basis cannot be changed once the books hold entries. A change takes effect from the first day of a return period; ask your accountant, then contact support.');
  error.code = 'COUNTRY_SETUP_BAD'; error.status = 400; error.refused = true; error.say = error.message;
  throw error;
}
/** is the shop on the cash basis NOW (its latest dated row)? — the bad-debt door asks this: no adjustment on cash (s 21-5(2)) */
async function isCashNow(handle, entity) {
  const timeline = timelineOf(await heldAsked(handle, entity));
  return timeline.length > 0 && timeline[timeline.length - 1].basis === 'cash';
}
const CASH_CLOSE_WORDS = 'This shop reports GST on the cash basis, and the tax rules in force for this period do not read the cash basis yet. Nothing is set off or shown from the ledger balance, which also holds the GST on unpaid sales.';
/**
 * pendingFor(handle, entity, pack, heads, asOf) → { output: { head: minor }, input: { head: minor } } | null — the GST still sitting in the tax ledgers for sales and purchases NOT yet attributed on the cash
 * basis at `asOf` (the pack's returns.basis.pending over the cash documents); null when the shop is not on cash at that day or the pack cannot read it. The GST close and the payable figure take it off
 * the ledger balance, so a cash shop sets off only what the BAS shows; the heads come from the pack's tax ledgers, never typed here.
 */
async function pendingFor(handle, entity, pack, heads, asOf) {
  const timeline = timelineOf(await heldAsked(handle, entity)), rule = pack.returns && pack.returns.basis;
  if (!timeline.some((row) => row.basis === 'cash')) return null;
  if (!rule) return { refusal: CASH_CLOSE_WORDS }; /* a cash shop under a pack that cannot read cash: no figure from the ledger balance */
  if (rule.basisOn(timeline, asOf) !== 'cash') return null;
  const ctx = await require('./books').ledgerCtx(handle, entity);
  const inputs = await require('./books-cash-docs').cashInputs(handle, entity, ctx, FAR_PAST, asOf);
  const found = rule.pending({ asOf, timeline, documents: inputs.documents, allocations: inputs.allocations });
  if (!found.ok) return null;
  return unattributedSums(found.rows, heads, pack.currency);
}
/** the GST not yet attributed, per head, from the engine's rows: output = the credit balance of the head's output ledger, input = the debit balance of its input ledger; money through the books' value-type door, never below nothing */
function unattributedSums(rows, heads, currency) {
  const MoneyOps = require('./books-money-ops');
  const credit = (role) => {
    const lines = rows.filter((item) => item.role === role);
    return MoneyOps.diffMinor(MoneyOps.sumMinor(lines, currency, (item) => item.cr_minor), MoneyOps.sumMinor(lines, currency, (item) => item.dr_minor), currency);
  };
  const sum = { output: {}, input: {} };
  heads.forEach((head) => {
    sum.output[head.head] = Math.max(0, credit(head.output));
    sum.input[head.head] = Math.max(0, MoneyOps.diffMinor(0, credit(head.input), currency));
  });
  return sum;
}
/** the one basis sentence for the answer's notes, by the basis the engine worked on */
const sentenceOf = (basis) => SENTENCES[basis === 'cash' ? 'cash' : 'accrual'];
/** the keys a return answer carries beside its boxes: tax_basis always, cash_waiting when the engine listed held documents */
function answerKeys(filed) {
  const out = { tax_basis: filed.tax_basis || 'accrual' };
  if (filed.cash_waiting) out.cash_waiting = filed.cash_waiting;
  return out;
}
module.exports = { timelineOf, optionsFor, refuseSwitch, isCashNow, pendingFor, sentenceOf, answerKeys, CASH_CLOSE_WORDS, SENTENCES, FAR_PAST };
