'use strict';
/**
 * lib/books-bill-twins.js — TWO SUPPLIER BILLS UNDER ONE NUMBER STAY TWO BILLS, marked -01 and -02 (Athi, 30 Dec 2026). It warns, it never blocks.
 * OWNS      keyOf (a printed number as compared) · heldBills (the ONE read of the numbers a supplier's booked bills carry) · place (the save: its own reference and the mark) ·
 *           lookAhead (before saving) · payWarnings (before paying) · carryPayments (a reversed twin's payment goes to the other) · askWhich (a typed number two bills carry) · decorate (the mark on a list row)
 * CALLED BY lib/books.js planItems and duplicateWarnings · lib/books-manual.js judgeComposed · lib/books-bill-ref.js namedRef · lib/books-party-bills.js decoratePage
 * FLOW      a new supplier bill ──▶ its printed number ──▶ lock supplier + number, then the supplier's rows ──▶ heldBills ──▶ numbering ──▶ its own reference + supplier_bill_twin rows
 * CARD      14-accounting/books-posting
 * OWNER     cb-accounting
 * RISK      money
 * ⚠️ Supplier bills only: our own sales number is a unique tax invoice number. The mark is never part of the printed number: tax records, bank matching and exports use the number as printed.
 *    The same number without punctuation is enough to WARN and MARK, never to join or refuse. Without the table (b996 not run) every function here answers "nothing" and the books act as before.
 */
const crypto = require('crypto');
const lock = require('./xact-lock');
const money = require('./books-money-ops');
const engines = require('./books-engines');
const { billNoOf, refWithoutParty } = require('./bill-no');

const TABLE = 'supplier_bill_twin';
const BILL_EVENTS = new Set(['expense', 'purchase_bill', 'bank_expense_supplier']);
const NOT_A_BILL = new Set(['allocation', 'status', 'reversal', 'payment', 'return', 'credit_note', 'write_off', 'on_account']);

const tableThere = () => require('./schema').hasTable(TABLE);
const store = () => require('./books-store');
/** a printed number as compared: spaces, case and punctuation aside ('CB 120' = 'cb-120') */
const keyOf = (number) => billNoOf({ bill_no: number }).replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const labelOf = (number, ordinal) => number + '-' + String(ordinal).padStart(2, '0');

/** a supplier's party rows (engine shape) → { ref: one booked bill }, oldest first; live false when every row of it is reversed */
function documentsOf(items) {
  const undone = new Set(items.filter((row) => row.ref_kind === 'reversal').map((row) => String(row.reverses)));
  const bills = new Map();
  items.filter((row) => row.ref === row.against_ref && !NOT_A_BILL.has(row.ref_kind) && row.amount_minor > 0).forEach((row) => {
    const bill = bills.get(row.ref) || { ref: row.ref, entry_id: row.entry_id, date: row.date, currency: row.currency, amount_minor: 0, live: false };
    if (!undone.has(String(row.item_id))) Object.assign(bill, { live: true, amount_minor: money.addMinor(bill.amount_minor, row.amount_minor, row.currency) });
    bills.set(row.ref, bill);
  });
  return bills;
}

/** the numbers of some references, through Store.billNos (a typed bill's reference is its number, a receipt or network bill's is read from its paper) → { ref: printed number } */
async function numbersOf(handle, entity, refs) {
  const bases = refs.map(refWithoutParty);
  const read = bases.length ? await store().billNos(handle, entity, bases) : {};
  return Object.fromEntries(refs.map((ref, at) => [ref, read[bases[at]] || null]));
}

/** the supplier's booked bills, each with the number printed on it */
async function heldBills(handle, entity, items) {
  const bills = Array.from(documentsOf(items).values());
  const numbers = await numbersOf(handle, entity, bills.map((bill) => bill.ref));
  return bills.map((bill) => Object.assign(bill, { number: numbers[bill.ref], key: numbers[bill.ref] ? keyOf(numbers[bill.ref]) : '' }));
}

/** two bills look like one typed twice when they share the day or the amount */
const looksSame = (one, other) => one.date === other.date || (one.currency === other.currency && one.amount_minor === other.amount_minor);

/** the marks of one supplier's bills under some compared numbers (all of the supplier's when no key is given) */
async function marksOf(handle, entity, party, key) {
  const found = await handle.query(`SELECT ref, number_key, ordinal, printed FROM ${TABLE} WHERE entity_id = $1 AND party_id = $2 AND ($3::text IS NULL OR number_key = $3) ORDER BY ordinal`, [entity, party, key || null]);
  return found.rows;
}

/**
 * the ordinals a save writes: `bills` = the supplier's held bills with this number, `marks` = those already marked, `printedKeys` = every number this supplier has printed.
 * → { earlier: live bills not yet marked, oldest first; own: the new bill's }. Always above the highest ever given; an ordinal that reads as a printed number is passed over.
 */
function numbering(bills, marks, printedKeys) {
  const marked = new Set(marks.map((mark) => mark.ref));
  let highest = marks.reduce((top, mark) => Math.max(top, Number(mark.ordinal)), 0);
  const next = (number) => {
    do highest += 1;
    while (printedKeys.has(keyOf(labelOf(number, highest))));
    return highest;
  };
  const earlier = bills.filter((bill) => bill.live && !marked.has(bill.ref)).map((bill) => ({ ref: bill.ref, printed: bill.number, ordinal: next(bill.number) }));
  return { earlier, own: next };
}

/** the supplier bills an entry is about to book: one per supplier, account and reference → { ref, party, account_id, currency, date, amount_minor, rows } */
function newBills(plan, docOf, date) {
  const docs = new Map();
  plan.filter((row) => row.l.role === 'creditors' && docOf(row)).forEach((row) => {
    const ref = docOf(row), id = row.l.party_id + '|' + row.l.account_id + '|' + ref;
    const doc = docs.get(id) || { ref, party: row.l.party_id, account_id: row.l.account_id, currency: row.l.currency, date, amount_minor: 0, rows: [] };
    doc.rows.push(row);
    if (row.signed > 0) doc.amount_minor = money.addMinor(doc.amount_minor, row.signed, doc.currency);
    docs.set(id, doc);
  });
  return Array.from(docs.values()).filter((doc) => doc.amount_minor > 0);
}

const addMark = (handle, entity, party, key, mark) =>
  handle.query(`INSERT INTO ${TABLE} (entity_id, party_id, number_key, ref, ordinal, printed) VALUES ($1, $2, $3, $4, $5, $6)`, [entity, party, key, mark.ref, mark.ordinal, mark.printed]);

/** the supplier's other bills under this number, read under both locks: the number's first, then the supplier's own */
async function holdersOf(handle, entity, doc, number) {
  const key = keyOf(number);
  await lock.lockKeys(handle, entity, ['bill-twin|' + doc.party + '|' + key]);
  await store().lockParty(handle, entity, doc.party, doc.account_id);
  const rows = await store().items(handle, entity, doc.party, doc.account_id);
  const bills = await heldBills(handle, entity, rows.map(engines.itemOf));
  return { key, bills, marks: await marksOf(handle, entity, doc.party, key) };
}

/** one new bill: when its number is taken, it gets a reference of its own (never shown) and the pair is marked → the warning, or null */
async function placeOne(handle, entity, event, doc) {
  const number = (await numbersOf(handle, entity, [doc.ref]))[doc.ref];
  if (!number || !keyOf(number)) return null;
  const { key, bills, marks } = await holdersOf(handle, entity, doc, number);
  const samePaper = doc.ref === String(event.source_chit_id || ''); /* one receipt booked in parts is one bill */
  if (samePaper && marks.some((mark) => mark.ref === doc.ref)) return null;
  const others = bills.filter((bill) => bill.key === key && !(samePaper && bill.ref === doc.ref));
  const live = others.filter((bill) => bill.live);
  if (!live.length && !marks.length) return null;
  const taken = !samePaper && bills.some((bill) => bill.ref === doc.ref);
  const ref = taken ? refWithoutParty(doc.ref) + ':' + crypto.randomUUID() : doc.ref;
  const given = numbering(others, marks, new Set(bills.map((bill) => bill.key)));
  const own = { ref, printed: number, ordinal: given.own(number) };
  for (const mark of given.earlier.concat(own)) await addMark(handle, entity, doc.party, key, mark);
  if (ref !== doc.ref) doc.rows.forEach((row) => { row.twin = ref; });
  if (!live.some((bill) => looksSame(bill, doc))) return null;
  const labels = marks.filter((mark) => live.some((bill) => bill.ref === mark.ref)).concat(given.earlier, own).map((mark) => labelOf(mark.printed, mark.ordinal));
  return 'Seems duplicated: this supplier already has bill ' + number + '. Both are kept, as ' + labels.join(' and ') + '.';
}

/** the save (lib/books planItems, before any row): marks the new supplier bills of `plan`, sets row.twin where one needs a reference of its own → the warning words, or null */
async function place(handle, entity, event, plan, { docOf, date }) {
  if (!BILL_EVENTS.has(event.type) || !(await tableThere())) return null;
  const said = [];
  for (const doc of newBills(plan, docOf, date)) {
    const words = await placeOne(handle, entity, event, doc);
    if (words) said.push(words);
  }
  return said.join(' ') || null;
}

/** before saving (POST /preview): the same look with no lock and no write → the warning, or null; the save looks again */
async function lookAhead(entity, event, composed) {
  const line = (composed.lines || []).find((one) => one.role === 'creditors' && one.party_id && one.cr_minor > 0);
  const key = event.doc_ref ? keyOf(event.doc_ref) : '';
  if (!line || !key || !BILL_EVENTS.has(event.type) || !(await tableThere())) return null;
  const draft = { date: composed.docDate, currency: line.currency, amount_minor: line.cr_minor };
  return require('../db').withEntity(entity, async (handle) => {
    const rows = await store().items(handle, entity, line.party_id, line.account_id);
    const bills = await heldBills(handle, entity, rows.map(engines.itemOf));
    const first = bills.find((bill) => bill.live && bill.key === key && looksSame(bill, draft));
    return first ? 'Seems duplicated: this supplier already has bill ' + first.number + '. Saving keeps both, marked apart.' : null;
  });
}

/** the live marked bills of one supplier that look typed twice → { ref: { label, group } } */
function doubledOf(items, marks) {
  const bills = documentsOf(items);
  const live = marks.filter((mark) => bills.get(mark.ref) && bills.get(mark.ref).live);
  const doubled = {};
  live.forEach((mark) => {
    const pair = live.filter((other) => other.number_key === mark.number_key && other.ref !== mark.ref && looksSame(bills.get(mark.ref), bills.get(other.ref)));
    if (pair.length) doubled[mark.ref] = { key: mark.number_key, printed: mark.printed, labels: [mark].concat(pair).sort((a, b) => a.ordinal - b.ordinal).map((one) => labelOf(one.printed, one.ordinal)) };
  });
  return doubled;
}

/** before paying: one warning per doubled number among the bills this payment would settle → [{ code: 'seems_duplicated', words }] */
async function payWarnings(handle, entity, question, prop) {
  if (question.direction === 'in' || !question.party || !(await tableThere())) return [];
  const marks = await marksOf(handle, entity, question.party);
  if (!marks.length) return [];
  const doubled = doubledOf(prop.items, marks);
  const named = (question.allocations || []).map((one) => String(one.against_ref));
  const paying = named.length ? named : question.allocate === 'none' ? [] : Object.keys(doubled);
  const seen = new Map(paying.filter((ref) => doubled[ref]).map((ref) => [doubled[ref].key, doubled[ref]]));
  return Array.from(seen.values()).map((pair) => ({ code: 'seems_duplicated', words: 'Seems duplicated: bill ' + pair.printed + ' is entered twice (' + pair.labels.join(', ') + ').' }));
}

/**
 * a typed name two marked bills carry (debit note, dispute): '<number>-02' names that one → its ref; the plain number → 409 with both; anything else → null (books-bill-ref reads it as before).
 * A reference the books gave out, sent back exactly, is answered by books-bill-ref first and never reaches here.
 */
async function askWhich(handle, entity, items, typed) {
  if (!items.length || !(await tableThere())) return null;
  const marks = await marksOf(handle, entity, items[0].party);
  const bills = documentsOf(items), wanted = keyOf(typed);
  const live = marks.filter((mark) => bills.get(mark.ref) && bills.get(mark.ref).live);
  const byLabel = live.find((mark) => keyOf(labelOf(mark.printed, mark.ordinal)) === wanted);
  const same = live.filter((mark) => mark.number_key === wanted);
  const printed = !same.length && Array.from(bills.keys()).some((ref) => keyOf(refWithoutParty(ref)) === wanted); /* a real number that reads like a label is that bill */
  if (!same.length) return byLabel && !printed ? byLabel.ref : null;
  if (same.length === 1) return same[0].ref;
  const choices = same.map((mark) => ({ against_ref: mark.ref, label: labelOf(mark.printed, mark.ordinal), date: bills.get(mark.ref).date }));
  const words = choices.map((one) => one.label + ' of ' + require('./books-lock-note').dayWords(one.date)).join(' or ');
  throw Object.assign(new Error('Two bills carry number ' + same[0].printed + '. Which one: ' + words + '? Nothing was changed.'), { code: 'BOOKS_CONFLICT', status: 409, bills: choices });
}

/** what this reversal took off a marked bill: { freed: the payment halves set against it, bills: ref → { date, amount_minor, currency } of each bill it reversed } */
function takenBy(items, entryId) {
  const now = new Set(items.filter((row) => row.ref_kind === 'reversal' && String(row.entry_id) === String(entryId)).map((row) => String(row.reverses)));
  const gone = items.filter((row) => now.has(String(row.item_id)));
  const freed = gone.filter((row) => row.ref_kind === 'allocation' && row.payment_id && row.ref !== row.against_ref && row.amount_minor < 0);
  return { freed, bills: documentsOf(gone.filter((row) => row.ref === row.against_ref)) };
}

/** the other live bills that look like `gone` under its number, in mark order */
function otherTwins(items, marks, ref, gone) {
  const mine = marks.find((mark) => mark.ref === ref), bills = documentsOf(items);
  if (!mine || !gone) return [];
  return marks.filter((mark) => mark.number_key === mine.number_key && mark.ref !== ref && bills.get(mark.ref) && bills.get(mark.ref).live && looksSame(bills.get(mark.ref), gone));
}

/** one freed payment set on the other twins, up to what each still owes, through the books' own allocation (tools.allocate); a refusal leaves it on account → the words */
async function carryOne(handle, entity, tools, { party, account_id, payment, twins, side }) {
  const receivables = engines.receivables(), openOf = require('./books-debit-check').openOf;
  let left = -payment.amount_minor;
  const said = [];
  for (const mark of twins) {
    const items = (await tools.lockedItems(handle, entity, party, account_id));
    const amount = Math.min(left, Math.max(0, openOf(items, mark.ref, receivables) || 0));
    if (!amount) continue;
    try {
      await tools.allocate({ party, side, credit_ref: payment.ref, payment_id: payment.payment_id, allocations: [{ against_ref: mark.ref, amount_minor: amount }], currency: payment.currency, date: tools.on, by: tools.by });
    } catch (failure) {
      if (!failure.refused) throw failure;
      require('./logger').fellBack('bill twins: the payment stays on account, the other bill refused it', failure, 'debug');
      continue;
    }
    left = money.diffMinor(left, amount, payment.currency);
    said.push(require('./money-words').moneyNamed(amount, payment.currency) + ' paid now sits on ' + labelOf(mark.printed, mark.ordinal) + '.');
  }
  if (said.length && left > 0) said.push(require('./money-words').moneyNamed(left, payment.currency) + ' stays on account.');
  return said.join(' ');
}

/**
 * after a reversal's rows are written (lib/books writeReversalItems, same transaction): a payment freed from one of a pair goes to the other → one line, or null.
 * tools = { rows: the reversal's rows, entryId, on, by, lockedItems, allocate }, handed in so this file never requires its parent.
 */
async function carryPayments(handle, entity, tools) {
  if (!tools.rows.length || !(await tableThere())) return null;
  const accounts = new Map(tools.rows.map((row) => [row.party_id + '|' + row.account_id, row]));
  const said = [];
  for (const { party_id, account_id } of accounts.values()) {
    const marks = await marksOf(handle, entity, party_id);
    if (!marks.length) continue;
    const items = await tools.lockedItems(handle, entity, party_id, account_id);
    const { freed, bills } = takenBy(items, tools.entryId);
    for (const payment of freed) {
      const twins = otherTwins(items, marks, payment.against_ref, bills.get(payment.against_ref));
      if (twins.length) said.push(await carryOne(handle, entity, tools, { party: party_id, account_id, payment, twins, side: 'supplier' }));
    }
  }
  return said.filter(Boolean).join(' ') || null;
}

/** the mark on list rows of ONE supplier: row.duplicate = { label, words } where the row's bill is marked; `items` = the supplier's rows already read */
async function decorate(handle, entity, party, items, rows, refOf) {
  if (!rows.length || !(await tableThere())) return rows;
  const marks = await marksOf(handle, entity, party);
  if (!marks.length) return rows;
  const doubled = doubledOf(items, marks);
  rows.forEach((row) => {
    const ref = String(refOf(row)), mark = marks.find((one) => one.ref === ref);
    if (mark) row.duplicate = { label: labelOf(mark.printed, mark.ordinal), words: doubled[ref] ? 'Seems duplicated' : null };
  });
  return rows;
}

module.exports = { keyOf, labelOf, documentsOf, numbering, newBills, doubledOf, looksSame, takenBy, otherTwins, heldBills, place, lookAhead, payWarnings, askWhich, carryPayments, decorate };
