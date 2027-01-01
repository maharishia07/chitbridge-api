'use strict';
/**
 * lib/books-bill-twins.js — TWO SUPPLIER BILLS UNDER ONE NUMBER STAY TWO BILLS, marked -01 and -02 (the accepted drawing of 30 Dec 2026). It warns, it never blocks.
 * OWNS      keyOf (a printed number as compared) · heldBills (the ONE read of the numbers a supplier's booked bills carry) · place (the save: its own reference and the mark) ·
 *           lookAhead (before saving) · payWarnings (before paying) · afterReversal (a reversed twin's payment goes to the other; freed money is always said) · keepPayments + keepMarks (a corrected bill keeps both) · askWhich (a typed number two bills carry) · decorate (the mark on a list row)
 * ROUTE     POST /api/books/party/:id/bills/both-real (routes/books-correct.js → bothReal)
 * CALLED BY lib/books.js planItems, writeReversalItems and duplicateWarnings · lib/books-correct.js · lib/books-manual.js judgeComposed · lib/books-bill-ref.js namedRef · lib/books-party-bills.js decoratePage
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
  items.filter((row) => row.ref === row.against_ref && !NOT_A_BILL.has(row.ref_kind) && money.signMinor(row.amount_minor) === 1).forEach((row) => {
    const bill = bills.get(row.ref) || { ref: row.ref, side: row.side, entry_id: row.entry_id, date: row.date, currency: row.currency, amount_minor: 0, live: false };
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
  let highest = Math.max(0, ...marks.map((mark) => Number(mark.ordinal)));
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
  return Array.from(docs.values()).filter((doc) => money.signMinor(doc.amount_minor) === 1);
}

const addMark = (handle, entity, party, key, mark) =>
  handle.query(`INSERT INTO ${TABLE} (entity_id, party_id, number_key, ref, ordinal, printed) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING` /* a save never fails on a mark: one already there stays as it is */, [entity, party, key, mark.ref, mark.ordinal, mark.printed]);

/** the supplier's other bills under this number, read under both locks: the number's first, then the supplier's own */
async function holdersOf(handle, entity, doc, number) {
  const key = keyOf(number);
  await lock.lockKeys(handle, entity, ['bill-twin|' + doc.party + '|' + key]);
  await store().lockParty(handle, entity, doc.party, doc.account_id);
  const rows = await store().items(handle, entity, doc.party, null); /* every creditors ledger the supplier has bills on: a reference is one bill across them */
  const bills = await heldBills(handle, entity, rows.map(engines.itemOf));
  return { key, bills, marks: await marksOf(handle, entity, doc.party, key) };
}

/** a receipt booked in parts: its bill is marked already, under this number or the one its paper read before */
async function markedAlready(handle, entity, doc, samePaper) {
  return samePaper && (await marksOf(handle, entity, doc.party)).some((mark) => mark.ref === doc.ref);
}

/** writes the marks of the bills under one number, and gives the new bill a reference of its own where another holds its reference → the marks added */
async function markTwins(handle, entity, doc, { number, key, bills, marks, others, samePaper }) {
  const taken = !samePaper && bills.some((bill) => bill.ref === doc.ref);
  const ref = taken ? refWithoutParty(doc.ref) + ':' + crypto.randomUUID() : doc.ref;
  const given = numbering(others, marks, new Set(bills.map((bill) => bill.key)));
  const added = given.earlier.concat({ ref, printed: number, ordinal: given.own(number) });
  for (const mark of added) await addMark(handle, entity, doc.party, key, mark);
  if (ref !== doc.ref) doc.rows.forEach((row) => { row.twin = ref; });
  return added;
}

/** one new bill: when its number is taken, it gets a reference of its own (never shown) and the pair is marked → the warning, or null */
async function placeOne(handle, entity, event, doc) {
  const number = (await numbersOf(handle, entity, [doc.ref]))[doc.ref];
  if (!number || !keyOf(number)) return null;
  const { key, bills, marks } = await holdersOf(handle, entity, doc, number);
  const samePaper = doc.ref === String(event.source_chit_id || ''); /* one receipt booked in parts is one bill */
  if (await markedAlready(handle, entity, doc, samePaper)) return null;
  const others = bills.filter((bill) => bill.key === key && !(samePaper && bill.ref === doc.ref));
  const live = others.filter((bill) => bill.live);
  if (!live.length && !marks.length) return null;
  const added = await markTwins(handle, entity, doc, { number, key, bills, marks, others, samePaper });
  if (!live.some((bill) => looksSame(bill, doc))) return null;
  const labels = marks.filter((mark) => live.some((bill) => bill.ref === mark.ref)).concat(added).map((mark) => labelOf(mark.printed, mark.ordinal));
  return 'Seems duplicated: this supplier already has bill ' + number + '. Both are kept, as ' + labels.join(' and ') + '.';
}

/** the save (lib/books planItems, before any row): marks the new supplier bills of `plan`, sets row.twin where one needs a reference of its own → the warning words, or null */
async function place(handle, entity, event, plan, { docOf, date }) {
  if (!(BILL_EVENTS.has(event.type) || event.corrects) || !(await tableThere())) return null;
  if (event.corrects) return keepMarks(handle, entity, event, plan);
  const said = [];
  for (const doc of newBills(plan, docOf, date)) {
    const words = await placeOne(handle, entity, event, doc);
    if (words) said.push(words);
  }
  return said.join(' ') || null;
}

/** before saving (POST /preview): the same look with no lock and no write → the warning, or null; the save looks again */
async function lookAhead(entity, event, composed) {
  /* a debit line carries no credit figure: blank is nothing on that side */
  const line = (composed.lines || []).find((one) => one.role === 'creditors' && one.party_id && money.signMinor(one.cr_minor, { blank: 'zero' }) === 1);
  const key = event.doc_ref ? keyOf(event.doc_ref) : '';
  if (!line || !key || !BILL_EVENTS.has(event.type) || !(await tableThere())) return null;
  const draft = { date: composed.docDate, currency: line.currency, amount_minor: line.cr_minor };
  return require('../db').withEntity(entity, async (handle) => {
    const rows = await store().items(handle, entity, line.party_id, null);
    const bills = await heldBills(handle, entity, rows.map(engines.itemOf));
    /* asked for ANY open bill of this supplier under this number, the look-alike one named first: another day and amount is still worth a look before it is saved */
    const same = bills.filter((bill) => bill.live && bill.key === key);
    const first = same.find((bill) => looksSame(bill, draft)) || same[0];
    return first ? 'Seems duplicated: this supplier already has bill ' + first.number + ' (' + require('./money-words').moneyNamed(first.amount_minor, first.currency) + ', ' + require('./books-lock-note').dayWords(first.date) + '). Saving keeps both, marked apart.' : null;
  });
}

/** the live marked bills of one supplier that look typed twice → { ref: { label, group } } */
function doubledOf(items, marks, answers = []) {
  const said = (one, other) => answers.some((answer) => answer.number_key === one.number_key && one.ordinal <= answer.upto_ordinal && other.ordinal <= answer.upto_ordinal);
  const bills = documentsOf(items);
  const live = marks.filter((mark) => bills.get(mark.ref) && bills.get(mark.ref).live);
  const doubled = {};
  live.forEach((mark) => {
    const pair = live.filter((other) => other.number_key === mark.number_key && other.ref !== mark.ref && !said(mark, other) && looksSame(bills.get(mark.ref), bills.get(other.ref)));
    if (pair.length) doubled[mark.ref] = { key: mark.number_key, printed: mark.printed, labels: [mark].concat(pair).sort((a, b) => a.ordinal - b.ordinal).map((one) => labelOf(one.printed, one.ordinal)) };
  });
  return doubled;
}

/** the "both are real" answers of one supplier, newest last */
async function answersOf(handle, entity, party) {
  const found = await handle.query(`SELECT number_key, upto_ordinal, reason, said_name, said_at::date::text AS said_on FROM ${TABLE}_real WHERE entity_id = $1 AND party_id = $2 ORDER BY said_at`, [entity, party]);
  return found.rows;
}

/** which of these entries hold their paper: a file on the entry, or the document it was made from → Set of entry ids */
async function papered(handle, entity, ids) {
  const files = (await require('./books-evidence').entryFilesFor(handle, ids)).files;
  const made = ids.length ? await handle.query('SELECT entry_id FROM journal_entry WHERE entity_id = $1 AND entry_id = ANY($2::uuid[]) AND source_chit_id IS NOT NULL', [entity, ids]) : { rows: [] };
  return new Set(ids.filter((id) => files.has(id)).concat(made.rows.map((row) => String(row.entry_id))));
}

/** the doubled pair `ref` belongs to, read under its number's lock → { key, labels, upto (its highest mark), entries }; refused when nothing is asked about that bill */
async function askedPair(handle, entity, party, ref) {
  const none = () => Object.assign(new Error('These bills are not asked about. Nothing was changed.'), { code: 'BOOKS_NOT_FOUND', status: 404 });
  if (!(await tableThere())) throw none();
  const marks = await marksOf(handle, entity, party);
  const mine = marks.find((mark) => mark.ref === ref);
  if (!mine) throw none();
  await lock.lockKeys(handle, entity, ['bill-twin|' + party + '|' + mine.number_key]);
  const items = (await store().items(handle, entity, party, null)).map(engines.itemOf);
  const pair = doubledOf(items, marks, await answersOf(handle, entity, party))[ref];
  if (!pair) throw none();
  const group = marks.filter((mark) => mark.number_key === mine.number_key && pair.labels.includes(labelOf(mark.printed, mark.ordinal)));
  const bills = documentsOf(items);
  return { key: mine.number_key, labels: pair.labels, upto: Math.max(...group.map((mark) => Number(mark.ordinal))), entries: group.map((mark) => String(bills.get(mark.ref).entry_id)) };
}

/**
 * "Both are real" for the pair `ref` belongs to → { ok, words }. Without the paper of every bill a reason is needed. Kept with the person's name and noted for the accountant;
 * the question then ends for these bills (a later one under the number is asked again). Said once already → the same answer, nothing added.
 */
async function bothReal(handle, entity, { party, ref, reason, by, name }) {
  const pair = await askedPair(handle, entity, party, ref);
  const typedReason = String(reason || '').trim();
  if (!typedReason && (await papered(handle, entity, pair.entries)).size < pair.entries.length)
    throw Object.assign(new Error('Both need their paper first. If a paper is lost, say why. Nothing was changed.'), { code: 'BOOKS_CONFLICT', status: 409 });
  await handle.query(`INSERT INTO ${TABLE}_real (entity_id, party_id, number_key, upto_ordinal, reason, said_by, said_name) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`, [entity, party, pair.key, pair.upto, typedReason || null, by || null, name || null]);
  const words = pair.labels.join(' and ') + ': both real, said by ' + (name || 'the owner') + (typedReason ? ' (' + typedReason + ')' : '') + '.';
  await store().logChange(handle, entity, { by, table_name: 'supplier_bill', row_id: party, field: 'both_real', new: words });
  return { ok: true, words };
}

/** one warning a doubled number among `refs` → [{ code: 'seems_duplicated', words }] */
function warningsOf(doubled, refs) {
  const seen = new Map(refs.filter((ref) => doubled[ref]).map((ref) => [doubled[ref].key, doubled[ref]]));
  return Array.from(seen.values()).map((pair) => ({ code: 'seems_duplicated', words: 'Seems duplicated: bill ' + pair.printed + ' is entered twice (' + pair.labels.join(', ') + ').' }));
}

/** the bills THIS payment would settle, still open: those the person named, else the books' own proposal (none when the money is left on account) → [ref] */
function wouldSettle(question, prop) {
  const byRef = (prop.outstanding && prop.outstanding.by_ref) || {};
  /* an allocation the person left empty names nothing on that bill */
  const named = (question.allocations || []).filter((one) => money.signMinor(one.amount_minor, { blank: 'zero' }) === 1);
  const settled = named.length ? named : question.allocate === 'none' ? [] : (prop.proposal || []).filter((one) => money.signMinor(one.apply_minor) === 1);
  return settled.map((one) => String(one.against_ref)).filter((ref) => byRef[ref] && money.signMinor(byRef[ref].outstanding_minor) === 1);
}

/** before paying: one warning per doubled number among the bills this payment would settle → [{ code: 'seems_duplicated', words }] */
async function payWarnings(handle, entity, question, prop) {
  if (question.direction === 'in' || question.mode === 'cheque' || !question.party || !(await tableThere())) return []; /* a cheque is asked when it settles (chequeAsk) */
  const marks = await marksOf(handle, entity, question.party);
  if (!marks.length) return [];
  return warningsOf(doubledOf(prop.items, marks, await answersOf(handle, entity, question.party)), wouldSettle(question, prop));
}

/**
 * clearing a cheque that settles one of a look-alike pair is asked first: 409 unless `acknowledge` names seems_duplicated. `items` = the supplier's rows before the step,
 * `rows` = what the step would add, `ref` = the cheque's payment.
 */
async function chequeAsk(handle, entity, { party, ref, items, rows, acknowledge }) {
  if (!(await tableThere()) || (acknowledge || []).some((one) => (one && one.code ? one.code : one) === 'seems_duplicated')) return;
  const marks = await marksOf(handle, entity, party);
  if (!marks.length) return;
  const doubled = doubledOf(items, marks, await answersOf(handle, entity, party)), receivables = engines.receivables(), openOf = require('./books-debit-check').openOf;
  const settles = items.concat(rows).filter((row) => row.ref === ref && row.against_ref !== ref).map((row) => String(row.against_ref));
  const warnings = warningsOf(doubled, settles.filter((one) => doubled[one] && openOf(items, one, receivables) > 0));
  if (!warnings.length) return;
  throw Object.assign(new Error(warnings.map((one) => one.words).join(' ') + ' Pay anyway?'), { code: 'ALREADY_PAID', status: 409, warnings, title: 'Seems duplicated', direction: 'out' });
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

/** what this reversal took off a bill it reversed and left standing: { freed: the payment and debit-note halves, bills: ref → { side, date, amount_minor, currency } } */
function takenBy(items, entryId) {
  const now = new Set(items.filter((row) => row.ref_kind === 'reversal' && String(row.entry_id) === String(entryId)).map((row) => String(row.reverses)));
  const gone = items.filter((row) => now.has(String(row.item_id)));
  const bills = documentsOf(gone.filter((row) => row.ref === row.against_ref));
  const payerGone = new Set(gone.filter((row) => row.ref === row.against_ref && row.ref_kind !== 'allocation').map((row) => row.ref)); /* a payment whose OWN row is reversed leaves nothing behind; an allocation's second half is not that row */
  const freed = gone.filter((row) => row.ref_kind === 'allocation' && row.ref !== row.against_ref && money.signMinor(row.amount_minor) === -1 && bills.has(row.against_ref) && !payerGone.has(row.ref));
  return { freed, bills };
}

/** the other live bills that look like `gone` under its number, in mark order */
function otherTwins(items, marks, ref, gone) {
  const mine = marks.find((mark) => mark.ref === ref), bills = documentsOf(items);
  if (!mine || !gone) return [];
  return marks.filter((mark) => mark.number_key === mine.number_key && mark.ref !== ref && bills.get(mark.ref) && bills.get(mark.ref).live && looksSame(bills.get(mark.ref), gone));
}

const later = (one, other) => (one && one > other ? one : other);

/** one freed payment set on `twins`, up to what each still owes, through the books' own allocation (tools.allocate), dated the later of its own day and the reversal's → { words, moved } */
async function carryOne(handle, entity, tools, { party, account_id, payment, twins }) {
  const receivables = engines.receivables(), openOf = require('./books-debit-check').openOf;
  const amountPaid = -payment.amount_minor;
  let left = amountPaid;
  const words = [];
  for (const mark of twins) {
    const items = await lockedRows(handle, entity, party, account_id);
    const amount = Math.min(left, Math.max(0, openOf(items, mark.ref, receivables) || 0));
    if (!amount) continue;
    try {
      await tools.allocate({ party, side: 'supplier', credit_ref: payment.ref, payment_id: payment.payment_id, allocations: [{ against_ref: mark.ref, amount_minor: amount }], currency: payment.currency, date: later(payment.date, engines.ymd(tools.on)), by: tools.by });
    } catch (failure) {
      if (!failure.refused) throw failure;
      require('./logger').fellBack('bill twins: the payment stays on account, the other bill refused it', failure, 'debug');
      continue;
    }
    left = money.diffMinor(left, amount, payment.currency);
    words.push(require('./money-words').moneyNamed(amount, payment.currency) + ' paid now sits on ' + labelOf(mark.printed, mark.ordinal) + '.');
  }
  return { words, moved: money.diffMinor(amountPaid, left, payment.currency) };
}

/** a supplier's rows, read under the supplier's lock */
async function lockedRows(handle, entity, party, account_id) {
  await store().lockParty(handle, entity, party, account_id);
  return (await store().items(handle, entity, party, account_id)).map(engines.itemOf);
}

/** one freed half: carried to the bills `twins` if it is a payment, and what is left is always said → the sentences */
async function settleFreed(handle, entity, tools, { party, account_id, payment, twins, name, side }) {
  const done = payment.payment_id && twins.length ? await carryOne(handle, entity, tools, { party, account_id, payment, twins }) : { words: [], moved: 0 };
  const left = money.diffMinor(-payment.amount_minor, done.moved, payment.currency);
  const how = side === 'receivable' ? [' received on ', ' of a credit note on ', ' stays on account with this customer.'] : [' paid on ', ' of a debit note on ', ' stays on account with this supplier.'];
  if (left > 0) done.words.push(require('./money-words').moneyNamed(left, payment.currency) + how[payment.payment_id ? 0 : 1] + name + how[2]);
  return done.words;
}

/** every payment a reversal freed from a supplier bill (and, with tools.customers, from a customer's): set on the bills `choose` picks for it, the rest said → the words, or null */
async function moveFreed(handle, entity, tools, accounts, choose) {
  const said = [];
  const table = await tableThere();
  for (const { party_id, account_id } of new Map(accounts.map((row) => [row.party_id + '|' + row.account_id, row])).values()) {
    const items = await lockedRows(handle, entity, party_id, account_id);
    const { freed, bills } = takenBy(items, tools.entryId);
    const owed = freed.filter((payment) => bills.get(payment.against_ref).side === 'payable' || tools.customers);
    if (!owed.length) continue;
    const marks = table ? await marksOf(handle, entity, party_id) : [];
    const numbers = await numbersOf(handle, entity, owed.map((payment) => payment.against_ref));
    for (const payment of owed) {
      const ref = payment.against_ref, mark = marks.find((one) => one.ref === ref);
      const name = mark ? labelOf(mark.printed, mark.ordinal) : numbers[ref] || refWithoutParty(ref);
      said.push(...(await settleFreed(handle, entity, tools, { party: party_id, account_id, payment, twins: choose(items, marks, ref, bills.get(ref)), name, side: bills.get(ref).side })));
    }
  }
  return said.join(' ') || null;
}

/**
 * after a reversal's rows are written (lib/books writeReversalItems, same transaction) → what became of the money it freed, or null.
 * With tools.carry a payment freed from one of a look-alike pair goes to the other. tools = { rows: the reversal's rows, entryId, on, by, carry, allocate }.
 */
async function afterReversal(handle, entity, tools) {
  if (!tools.rows.some((row) => row.reverses_kind === 'bill')) return null; /* only an entry that takes a bill back can free money from one: a payment taken back reads nothing more */
  return moveFreed(handle, entity, tools, tools.rows, tools.carry ? otherTwins : () => []);
}

/** after a CORRECTION (lib/books-correct): a marked bill was booked again under its own reference, so what was paid on it goes back on it, never to the other one. tools = { entryId: the reversal's, on, by, allocate } */
async function keepPayments(handle, entity, tools) {
  const held = await store().entryHolders(handle, entity, tools.entryId);
  const same = (items, marks, ref) => {
    const bill = documentsOf(items).get(ref);
    return bill && bill.live ? marks.filter((mark) => mark.ref === ref) : [];
  };
  return moveFreed(handle, entity, tools, held, same);
}

/** a corrected entry (event.corrects) books a marked bill again: under the same reference, so the mark and its -01 stay */
async function keepMarks(handle, entity, event, plan) {
  for (const row of plan.filter((one) => one.l.role === 'creditors' && one.signed > 0)) {
    const marks = await marksOf(handle, entity, row.l.party_id);
    if (!marks.length) continue;
    const items = await lockedRows(handle, entity, row.l.party_id, row.l.account_id);
    const old = Array.from(documentsOf(items.filter((item) => String(item.entry_id) === String(event.corrects))).keys()).find((ref) => marks.some((mark) => mark.ref === ref));
    if (old) row.twin = old;
  }
  return null;
}

/** what the opened pair needs of each bill of a doubled number: which it is, its entry and whether its paper is held. No money: the list's own rows carry the amounts */
async function pairsOf(handle, entity, bills, marks, doubled) {
  const refs = marks.filter((mark) => doubled[mark.ref]);
  if (!refs.length) return {};
  const ids = refs.map((mark) => String(bills.get(mark.ref).entry_id));
  const held = await papered(handle, entity, ids);
  const numbers = await handle.query('SELECT entry_id, entry_no FROM journal_entry WHERE entity_id = $1 AND entry_id = ANY($2::uuid[])', [entity, ids]);
  const noOf = new Map(numbers.rows.map((row) => [String(row.entry_id), row.entry_no]));
  const out = {};
  refs.forEach((mark, at) => {
    (out[mark.number_key] = out[mark.number_key] || []).push({ ref: mark.ref, label: labelOf(mark.printed, mark.ordinal), entry_id: ids[at], entry_no: noOf.get(ids[at]) || null, paper: held.has(ids[at]) });
  });
  return out;
}

/** the mark on list rows of ONE supplier: row.duplicate = { label, words, twins?, answered? } where the row's bill is marked; `items` = the supplier's rows already read */
async function decorate(handle, entity, party, items, rows, refOf) {
  if (!rows.length || !(await tableThere())) return rows;
  const marks = await marksOf(handle, entity, party);
  if (!marks.length) return rows;
  const answers = await answersOf(handle, entity, party);
  const doubled = doubledOf(items, marks, answers);
  const pairs = await pairsOf(handle, entity, documentsOf(items), marks, doubled);
  rows.forEach((row) => {
    const ref = String(refOf(row)), mark = marks.find((one) => one.ref === ref);
    if (!mark) return;
    row.duplicate = { label: labelOf(mark.printed, mark.ordinal), words: doubled[ref] ? 'Seems duplicated' : null };
    if (doubled[ref]) row.duplicate.twins = pairs[mark.number_key];
    const said = answers.filter((answer) => answer.number_key === mark.number_key && mark.ordinal <= answer.upto_ordinal).pop();
    if (said) row.duplicate.answered = 'Both real, said by ' + (said.said_name || 'the owner') + ', ' + require('./books-lock-note').dayWords(said.said_on) + (said.reason ? ' (' + said.reason + ')' : '') + '.';
  });
  return rows;
}

module.exports = { keyOf, labelOf, documentsOf, numbering, newBills, doubledOf, looksSame, takenBy, otherTwins, heldBills, place, lookAhead, payWarnings, askWhich, chequeAsk, afterReversal, keepPayments, bothReal, decorate };
