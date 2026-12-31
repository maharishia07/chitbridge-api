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
const READABLE = ['accrual', 'cash', 'invoice']; /* the held basis words a reader exists for (invoice = NZ, read as non-cash) */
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
    if (rows.length) return rows.sort((earlier, later) => (earlier.from < later.from ? -1 : 1));
  }
  return held.basis === 'cash' ? [{ from: FAR_PAST, basis: 'cash' }] : [];
}
/** the first day of the cash stretch that holds `day` (the dated rows' own order); null when `day` is not on cash */
function cashStretchStart(timeline, day) {
  let start = null;
  (timeline || []).filter((row) => row.from <= day).forEach((row) => { start = row.basis === 'cash' ? (start === null ? row.from : start) : null; });
  return start;
}
/** the held setup answers of the shop, read inside the caller's transaction */
async function heldAsked(handle, entity) {
  const row = (await handle.query('SELECT tax_registration FROM entity_governance WHERE entity_id = $1', [entity])).rows[0];
  return row && row.tax_registration ? row.tax_registration.asked || null : null;
}
/** the day before a day: the books' one day arithmetic (books.addDays), never a private Date */
const dayBefore = (dateText) => require('./books').addDays(dateText, -1);
/** is a period starting on `day` read on cash (the pack's own basisOn over the dated rows; the day before counts too)? ONE reading: optionsFor and the moved-in BAS reader both ask it */
function cashAt(timeline, pack, day) {
  const rule = pack.returns && pack.returns.basis;
  const basisAt = (dateText) => { const latest = timeline.filter((row) => row.from <= dateText).pop(); return latest ? latest.basis : 'accrual'; }; /* the latest dated row on or before the day */
  const onCash = (dateText) => (rule ? rule.basisOn(timeline, dateText) : basisAt(dateText)) === 'cash';
  return onCash(day) || onCash(dayBefore(day));
}
/**
 * optionsFor(handle, entity, ctx, pack, period) → { opts } to merge into returnFor's options, or { refusal } in words.
 * No cash row at all, or period.accrual === true (the explicit accrual option) → {} (accrual, nothing changes). A cash row the pack of that period cannot read → a refusal (a pack before 1.0.6 has no returns.basis).
 */
async function optionsFor(handle, entity, ctx, pack, period) {
  if (period && period.accrual === true) return {}; /* CTRY-149: the explicit accrual option (the shop's own-turnover read is an ACCRUAL reading, whatever basis the shop is on) */
  const held = await heldAsked(handle, entity), word = held && held.basis;
  if (word && !READABLE.includes(word)) return { refusal: 'The tax basis on file (' + word + ') is not one the books can return yet. Nothing is shown rather than an invoice-basis figure for a shop on another basis.' }; /* NZ-BASIS-ASK: a held word with no reader is refused, never read as accrual */
  const timeline = timelineOf(held);
  if (!timeline.some((row) => row.basis === 'cash')) return {};
  const rule = pack.returns && pack.returns.basis;
  if (!cashAt(timeline, pack, period.start)) return {};
  if (!rule) return { refusal: 'This period is on the cash basis, and the tax rules in force for it do not read the cash basis yet. Nothing is shown rather than a figure worked on the wrong basis.' };
  const inputs = await require('./books-cash-docs').cashInputs(handle, entity, ctx, period.start, period.end);
  return { opts: { basis: 'cash', cash: Object.assign({ start: period.start, end: period.end, timeline }, inputs) } };
}
/**
 * refuseSwitch(db, entity, held, next, constitution) — the tax basis is chosen BEFORE the books hold an entry. A change after that is refused in words (a switch takes effect only from the first
 * day of a period, s 29-40(1) GST Act 1999, and the dated history that would carry it is not stored yet: until it is, the safe default is no switch). Setting it the first time is not a switch.
 */
async function refuseSwitch(db, entity, held, next, constitution) {
  const reads = (word) => (word === 'cash' ? 'cash' : 'accrual'); /* every non-cash word (accrual, NZ invoice) reads accrual: saving NZ's 'invoice' over an unanswered basis is no switch */
  const before = reads(held && held.basis), after = reads(next && next.basis);
  if (before === after) return;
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
const PENDING_CHUNK = 2000; /* documents handed to the engine's pending reader at a time */
/**
 * SPEED (returns-speed-1218): the pack's pending reader folds its documents one by one and joins each one's rows onto the rows so far, so on a book of tens of thousands of documents it copies the growing list once per document (5 s of 3 returns at 43,000 documents).
 * The same reader over slices of the documents, each with its own allocations, answers the same rows in the same order: a document's rows depend on that document and its allocations only. A refusal (no day) is the first slice's answer, as it is for the whole.
 */
function pendingInChunks(rule, given) {
  const documents = given.documents || [];
  if (documents.length <= PENDING_CHUNK) return rule.pending(given);
  const rows = [];
  for (let from = 0; from < documents.length; from += PENDING_CHUNK) {
    const slice = documents.slice(from, from + PENDING_CHUNK), refs = new Set(slice.map((doc) => doc && doc.ref));
    const part = rule.pending(Object.assign({}, given, { documents: slice, allocations: (given.allocations || []).filter((item) => item && refs.has(item.doc)) }));
    if (!part.ok) return part;
    for (const row of part.rows) rows.push(row);
  }
  return { ok: true, rows };
}
const CASH_CLOSE_WORDS = 'This shop reports GST on the cash basis, and the tax rules in force for this period do not read the cash basis yet. Nothing is set off or shown from the ledger balance, which also holds the GST on unpaid sales.';
/**
 * pendingFor(handle, entity, pack, heads, asOf) → { output: { head: minor }, input: { head: minor } } | null — the GST still sitting in the tax ledgers for sales and purchases NOT yet attributed on the cash
 * basis at `asOf` (the pack's returns.basis.pending over the cash documents); null when the shop is not on cash at that day or the pack cannot read it. The GST close and the payable figure take it off
 * the ledger balance, so a cash shop sets off only what the BAS shows; the heads come from the pack's tax ledgers, never typed here.
 */
async function pendingFor(handle, entity, pack, heads, asOf, position) {
  const timeline = timelineOf(await heldAsked(handle, entity)), rule = pack.returns && pack.returns.basis;
  if (!timeline.some((row) => row.basis === 'cash')) return null;
  if (!rule) return { refusal: CASH_CLOSE_WORDS }; /* a cash shop under a pack that cannot read cash: no figure from the ledger balance */
  if (rule.basisOn(timeline, asOf) !== 'cash') return null;
  const ctx = await require('./books').ledgerCtx(handle, entity);
  const inputs = await require('./books-cash-docs').cashInputs(handle, entity, ctx, FAR_PAST, asOf);
  const CreditWaits = require('./books-credit-waits');
  CreditWaits.applyToCash(position, inputs, { cashFrom: cashStretchStart(timeline, asOf) }); /* the same hold the BAS applies: a purchase with no tax invoice is not set off (one finder, both bases) */
  const stillBooked = inputs.documents.filter((doc) => !(doc.reversed_on && doc.reversed_on <= asOf)); /* a bill reversed by this day holds no GST in the ledger any more: it is not pending */
  const found = pendingInChunks(rule, { asOf, timeline, documents: stillBooked, allocations: inputs.allocations });
  if (!found.ok) return { refusal: found.why || CASH_CLOSE_WORDS }; /* ACC-515: a CASH shop whose engine cannot answer (the engine says so only for a missing or unreadable day) is refused in the engine's words, never read as null = the plain ledger balance, which holds the GST on unpaid sales */
  const sums = unattributedSums(found.rows.concat(heldNoteLines(rule, { asOf, timeline, documents: stillBooked, allocations: inputs.allocations })), heads, pack.currency);
  if (position && heads.length) { /* the waiting purchases that are no document (an expense paid at once) are held; a waiting bill is held whole by the engine, less what its returns already took back (the ledger holds only the rest) */
    const MoneyOps = require('./books-money-ops'), head = heads[0].head;
    sums.input[head] = Math.max(0, MoneyOps.diffMinor(MoneyOps.addMinor(sums.input[head], CreditWaits.holdBackAt(position, asOf), pack.currency), CreditWaits.documentReturnsAt(position, asOf), pack.currency));
  }
  return sums;
}
/**
 * the notes' own lines of the documents held for their note: the ledger holds such a bill or invoice LESS its note, so what is pending is less the note too, on both sides (the BAS takes the same lines out of its rows).
 * Only a document the pack's reader still lists as pending (a sale paid in full before its note is released: nothing pending, its note stays counted); a note held by two documents is taken once.
 */
function heldNoteLines(rule, given) {
  const noted = given.documents.filter((doc) => (!doc.held || doc.held === 'credit_note') && (doc.notes || []).some((note) => note.posted.length));
  if (!noted.length) return [];
  const allocsOf = new Map();
  given.allocations.forEach((row) => (allocsOf.get(row.doc) || allocsOf.set(row.doc, []).get(row.doc)).push(row));
  const lines = new Map();
  noted.forEach((doc) => {
    const own = rule.pending(Object.assign({}, given, { documents: [doc], allocations: allocsOf.get(doc.ref) || [] }));
    if (own.ok && own.rows.length) doc.notes.forEach((note) => lines.set(note.entry, note.posted));
  });
  return [].concat(...lines.values());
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
/**
 * unmatchedNotes(handle, entity, period, currency) → [sentence]: on the cash basis a payment is counted only once it is matched to an invoice (reg-au R13), so money received (or paid) in the period that sits on the
 * party's account unmatched is NAMED (a CREDIT NOTE on account is not money received: the cash basis holds the document with one in its own words, R9, so it is not named here as a receipt), one sentence each ("A$1,100.00 received from X is not matched to an invoice, so the cash basis does not count it yet. Match it to the invoice."). Receivables says the party is
 * settled; the cash return says short: the words close that mismatch. Reads the party items (the payer's own row against what was applied to it); no figure of the return moves.
 */
async function unmatchedNotes(handle, entity, period, currency) {
  const rows = await require('./books-unmatched-receipts').unmatchedReceiptsIn(handle, entity, period, currency, { classify: false }); /* the ONE read of unmatched receipts (REQ-CASH-UNLINKED-RECEIPTS): this makes the sentences only */
  if (!rows.length) return [];
  const names = await require('./books-store-parties').partyNames(handle, entity, rows.map((row) => row.party_id));
  const moneyWords = (minor, currencyCode) => require('./bill-privacy').money(Number(minor), currencyCode || currency);
  return rows.map((row) => moneyWords(row.open_minor, row.currency) + (row.side === 'payable' ? ' paid to ' : ' received from ') + (names[row.party_id] || 'a party') + ' is not matched to an invoice, so the cash basis does not count it yet. Match it to the invoice.');
}
/** RULE-E-1218 A, per kind (Athi's rule, 18 Dec: a sentence must be true of what it counts): the sentences for the period's receipts the assumed-links planner left on account, read through the ONE reader; [] when none */
async function excessNote(given) {
  const Unmatched = require('./books-unmatched-receipts'), Linked = require('./books-reversed-linked');
  const moneyWords = (minor) => require('./bill-privacy').money(Number(minor), given.currency);
  const rows = await Unmatched.unmatchedReceiptsIn(given.handle, given.entity, given.period, given.currency);
  const stale = await Linked.reversedLinkedIn(given.handle, given.entity, rows.filter((row) => row.kind === Unmatched.REVERSAL), given.currency); /* receipts the bank paid back whose older link still shows invoices paid: named, nothing dropped (9zs b) */
  const names = stale.length ? await require('./books-store-parties').partyNames(given.handle, given.entity, stale.map((row) => row.party_id)) : {};
  return Unmatched.kindNotes(rows, given.currency, moneyWords).concat(Linked.notesOf(stale, names, moneyWords));
}
/** the notes a return answer carries: the engine's (`notes`), the marked and basis words, the bad-debt note, and (on the cash basis) each payment not matched to an invoice, named */
async function notesWith(notes, given) {
  const unmatched = given.cash ? await unmatchedNotes(given.handle, given.entity, given.period, given.currency) : [];
  const excess = given.cash && given.chart ? await excessNote(given) : []; /* RULE-E-1218 A: receipts above what the customer had open, one sentence */
  return notes.concat(given.marked.notes, given.based.notes, [require('./books-return-bad-debt-note').noteOf(given.ledgerRows, given.currency)].filter(Boolean), unmatched, excess, [require('./books-credit-waits').unlinkedNote(given.position, given.currency)].filter(Boolean));
}
/** SPD-63: the sentences, unless the caller asked for amounts only (they read the whole debtors book): then they are not built at all */
const notesAsked = (inner, make) => (inner && inner.amountOnly ? undefined : make());
/** the keys a return answer carries beside its boxes: the unsupported input (credit claimed with no tax invoice held, off the cash basis), credit_waiting, tax_basis and cash_waiting */
async function addBasisKeys(out, given) {
  const { position, basis, filed, currency } = given;
  if (!position && !basis.opts) out.unsupported_input = await require('./books-period-taxed').unsupportedInputWithNet(given.handle, given.entity, { pack: given.pack, cur: currency, period: given.period, boxes: given.boxes }, filed.net_minor);
  Object.assign(out, require('./books-credit-waits').answerKey(position, currency), answerKeys(filed));
  if (out.notes) out.notes = out.notes.concat(heldNotes(filed.cash_waiting, currency, basis.opts && basis.opts.cash && basis.opts.cash.documents)); /* the held documents are NAMED on the page, with their amount and the pack's own reason */
  if (basis.opts) Object.assign(out, await require('./books-return-waiting').flagLinksWaiting(given.handle, given.entity, out)); /* PLAN-ONCE-1222: a cash return says so while the last move-in file has not come */
  if (given.booksNet !== undefined) Object.assign(out, await require('./books-return-bridge').bridgeOf(given.handle, given.entity, given.shop, { pack: given.pack, period: given.period, currency, booksNet: given.booksNet, net_minor: filed.net_minor, asOfDay: given.asOfDay })); /* BAS-BRIDGE: books GST + what the return holds back or brings in = the return's GST, every cent named */
  if (given.inner && given.inner.amountOnly) delete out.notes; /* an amount-only caller reads no sentence: the field is left out, never empty, whatever was added above */
}
/** the one basis sentence for the answer's notes, by the basis the engine worked on */
const sentenceOf = (basis) => SENTENCES[basis === 'cash' ? 'cash' : 'accrual'];
/** what the held documents of one side are called (the engine's items carry a ref; the document read for it says sale or purchase) */
const heldNoun = (kind, count) => (kind === 'purchase' ? 'bill' : kind === 'sale' ? 'invoice' : 'document') + (count === 1 ? '' : 's');
/** one sentence per side and reason the engine holds documents: how many, their amount (tax included) and the pack's words for it; nothing when nothing is held */
function heldNotes(waiting, currency, documents) {
  const kinds = new Map((documents || []).map((doc) => [doc.ref, doc.kind]));
  const items = (waiting && waiting.items) || [], money = (minor) => require('./bill-privacy').money(minor, currency);
  const byCode = new Map();
  items.forEach((item) => { const key = (kinds.get(item.ref) || '') + ' ' + item.code; byCode.set(key, (byCode.get(key) || []).concat(item)); }); /* sales and purchases are never added together */
  return Array.from(byCode.values(), (held) => 'Not counted yet on the cash basis: ' + held.length + ' ' + heldNoun(kinds.get(held[0].ref), held.length) + ', ' +
    money(require('./books-return-split').sumOf(held, 'amount_minor', currency)) + ' tax included. ' + held[0].words);
}
/** the keys a return answer carries beside its boxes: tax_basis always, cash_waiting when the engine listed held documents */
function answerKeys(filed) {
  const out = { tax_basis: filed.tax_basis || 'accrual' };
  if (filed.cash_waiting) out.cash_waiting = filed.cash_waiting;
  return out;
}
module.exports = { heldNotes, pendingInChunks, PENDING_CHUNK, cashStretchStart, heldAsked, addBasisKeys, notesAsked, notesWith, unmatchedNotes, timelineOf, cashAt, optionsFor, refuseSwitch, isCashNow, pendingFor, sentenceOf, answerKeys, CASH_CLOSE_WORDS, SENTENCES, FAR_PAST };
