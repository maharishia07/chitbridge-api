// @stage tested
// @stage-note RAIL-216: has money been applied to this invoice? The ONE fact the sender's withdraw (void / own cancel) asks before it may reverse a sale.
// CARD 01-rail-core-the-chit/status-the-one-status-writer
// OWNS  the "paid" fact of the invoice I sent (side 'received', RAIL-218: the bill I received and paid) (tender on my copy · a receipt allocated in my books · the buyer's payment notice in my own timeline); the notice's two words.
// CALLED BY  lib/rail-status.js (paidRefusal) · routes/chits.js POST/DELETE /:chit_id/payment (tellPaid) · tests/rail-216-void-paid.test.cjs.
// FLOW  seller withdraws → statusGate → paidRefusal → paidFactsOf (3 reads on MY handle, nothing crosses) → 409 paid → credit note.
'use strict';
/**
 * lib/chit-paid.js — ⭐ RAIL-216 (P1, 2026-11-09): THE SELLER CANNOT VOID AN INVOICE THAT HAS A PAYMENT ON IT.
 *
 * THE RULE (the owner's own wording on the backlog line, the general counter-document principle of the books): a payment is an event on the record;
 * what it settled is undone by a visible credit note, never by making the sale disappear. Any applied amount above 0 counts (a half-paid
 * invoice is not withdrawable). A receipt the seller reversed in the seller's own books no longer counts; the buyer's notice and the till's tender never un-say (refund = credit note).
 *
 * THREE READS, EACH ON THE CALLER'S OWN HANDLE (core principle: never a shared row, never another party's row):
 *   tender   my copy carries business_json.payment (a counter bill's tender parts, or a mark on my copy)
 *   books    my books hold a PAYMENT allocated to the bill (party_item rows through the receivables engine's own view — not a second calculation;
 *            a reversed receipt nets out inside the engine)
 *   notice   the buyer's Mark-paid DELIVERED a timeline row into my copy (SECURITY DEFINER chit_log_targets — the rail's own delivery of an event into
 *            another party's copy, as the cancel message does); payment_marked, once delivered, stays (monotonic)
 */
const NOTICE = Object.freeze({ marked: 'payment_marked' });
/** the thread message kind of a payment advice (written only here; the database's list of kinds is widened by its migration) */
const ADVICE_TYPE = 'payment_advice';

/** the words a refusal says (a screen branches on `why`, never on this sentence) */
const PAID_SAID = Object.freeze({
  error: 'Cannot withdraw',
  message: 'This invoice has a payment on it, so it cannot be withdrawn or rejected. A credit note for the amount is the way out.',
  why: 'paid'
});

/** ACC-265: the words a refusal says when a live credit note stands against the bill (a screen branches on `why`, never on this sentence); `notes` = the note chit ids */
const CREDIT_NOTE_SAID = (notes) => ({
  error: 'Cannot withdraw',
  message: 'This bill has a credit note against it, so it cannot be cancelled or rejected yet. Cancel the credit note first, then the bill.',
  why: 'has_credit_note',
  notes: notes || []
});

/** tender: my copy of the invoice says money came — a counter bill's parts other than credit (a credit part is a promise) and UPI still waiting (books-hooks modesOf holds them back), or a mark on my copy */
async function tenderOn(db, entity_id, chit_id) {
  const read = await db.query(`SELECT business_json->'payment' AS payment FROM chit_header WHERE chit_id = $1 AND entity_id = $2`, [chit_id, entity_id]);
  const payment = read.rows[0] && read.rows[0].payment;
  if (!(payment && typeof payment === 'object' && Object.keys(payment).length)) return false;
  if (!Array.isArray(payment.parts)) return true; /* a mark: method · amount · when */
  const { modes } = require('./books-hooks').modesOf(payment.parts, true);
  return Object.keys(modes).some((mode) => mode !== 'credit' && modes[mode] > 0);
}

/** the other side of an allocation that touches this bill: the bill is the debit on the invoice I issued, may stand as the credit on one I received (RAIL-218: one reader, either side); null = not this bill, or nothing allocated */
function settledBy(alloc, chit_id) {
  if (!(Number(alloc.amount) > 0)) return null;
  if (String(alloc.debit) === String(chit_id)) return String(alloc.credit);
  return String(alloc.credit) === String(chit_id) ? String(alloc.debit) : null;
}

/** books: a payment still allocated to this bill in my ledger (read through the engine's own view of the party's rows). The bill's own live credit notes are allocated to it too and are no payment: the has_credit_note refusal names them (ACC-265) */
async function receiptInBooks(db, entity_id, chit_id) {
  const booksStore = require('./books-store');
  const owners = await booksStore.billParties(db, entity_id, chit_id);
  const booksEngines = require('./books-engines');
  for (const party of owners) {
    const rows = (await booksStore.items(db, entity_id, party, null)).map(booksEngines.itemOf);
    const view = booksEngines.receivables().fromItems(rows);
    const settling = view.allocations.map((alloc) => settledBy(alloc, chit_id)).filter(Boolean);
    if (!settling.length) continue;
    const notes = (await require('./credit-cap').liveNotesAgainst(db, entity_id, chit_id)).map((note) => String(note.chit_id));
    if (settling.some((source) => !notes.includes(source))) return true;
  }
  return false;
}

/** RAIL-218: the Mark-paid press the BUYER's books recorded for this bill (books_payment chitpay:<chit>[:ref], insert-only, so it outlives Mark unpaid) and no reversal has undone (the payment's journal entry pay:<id> reversed by another entry: the books' own test, as books-store paymentsNeedingAdvice reads it). Read on my own handle. */
async function pressInBooks(db, entity_id, chit_id) {
  const key = 'chitpay:' + String(chit_id);
  const read = await db.query(
    `SELECT 1 FROM books_payment p WHERE p.entity_id = $1 AND (p.client_ref = $2 OR p.client_ref LIKE $2 || ':%')
        AND NOT EXISTS (SELECT 1 FROM journal_entry o JOIN journal_entry r ON r.entity_id = o.entity_id AND r.reverses_entry_id = o.entry_id
                         WHERE o.entity_id = p.entity_id AND o.source_ref = 'pay:' || p.payment_id::text) LIMIT 1`,
    [entity_id, key]
  );
  return read.rows.length > 0;
}

/** notice: the buyer's payment mark was DELIVERED into my timeline. MONOTONIC — nothing un-says it: clearing the mark on the buyer's copy leaves the buyer's books holding the payment (drift D1), so a refund is a credit note, not a void. Level-independent (Athi, DECISIONS c58aa8a8 (3)): a buyer who restricted R-1400 still counts. */
async function noticeOn(db, entity_id, chit_id) {
  const read = await db.query(`SELECT 1 FROM state_log WHERE chit_id = $1 AND entity_id = $2 AND action = '${NOTICE.marked}' LIMIT 1`, [chit_id, entity_id]);
  return read.rows.length > 0;
}

/** RAIL-218: is this copy an invoice I RECEIVED (docOf bill_received, purpose invoice)? */
async function isBillIReceived(db, entity_id, chit_id) {
  const read = await db.query(`SELECT purpose, sender_entity_id, business_json FROM chit_header WHERE chit_id = $1 AND entity_id = $2`, [chit_id, entity_id]);
  const row = read.rows[0];
  return !!row && row.purpose === 'invoice' && require('./folder-inventory').docOf(row, entity_id) === 'bill_received';
}

/**
 * is this copy an invoice I ISSUED? Two shapes, both mine as sender: a counter bill / named counter bill (folder-inventory docOf 'bill_issued' — purpose order·offer·subscription
 * + bill_no + till) and a B2B invoice sent over the rail (purpose 'invoice', sender me — docOf has no word for it, so it is asked by its own two columns). Credit and debit notes,
 * and an order that is no counter bill, are neither.
 */
async function isMyInvoice(db, entity_id, chit_id) {
  const read = await db.query(`SELECT purpose, sender_entity_id, business_json FROM chit_header WHERE chit_id = $1 AND entity_id = $2`, [chit_id, entity_id]);
  return isMyInvoiceRow(read.rows[0], entity_id);
}
/** the rule of isMyInvoice over a chit row already read (the Day book's evidence asks it too: lib/chit-document): a counter bill I issued, or an invoice I sent */
function isMyInvoiceRow(row, entity_id) {
  if (!row) return false;
  if (require('./folder-inventory').docOf(row, entity_id) === 'bill_issued') return true;
  return row.purpose === 'invoice' && String(row.sender_entity_id || '') === String(entity_id);
}

/**
 * → true when money has been applied to the bill: side 'issued' (default) = the invoice I sent (stamp · books · the buyer's notice); side 'received' (RAIL-218) = the invoice I received and paid (stamp on MY copy · the press my books recorded · an allocation in my books; the notice is the seller's own row, never read from here).
 * ONE definition of paid; an order, a note, an unpaid invoice → false
 */
async function paidFactsOf(db, entity_id, chit_id, side) {
  const received = side === 'received';
  if (!(received ? await isBillIReceived(db, entity_id, chit_id) : await isMyInvoice(db, entity_id, chit_id))) return false;
  return (await tenderOn(db, entity_id, chit_id)) || (!received && (await noticeOn(db, entity_id, chit_id))) || (received && (await pressInBooks(db, entity_id, chit_id))) || (await receiptInBooks(db, entity_id, chit_id));
}

/**
 * the buyer pressed Mark paid on THEIR copy: tell the sender's copy, in the same transaction (their own timeline row, no shared row; hidden from readers as another shop's internal step).
 * NO actor on the row (action_by_identity_id NULL): the bell's feed and badge count only rows done by someone else (`action_by_identity_id <> me`), and NULL is neither — the marker is a fact for the withdraw check, never news. `db` = the buyer's handle. Another installation's sender is not reached here (RAIL-216 phase B: the CTP return leg). A failure throws: the mark is not saved without the notice.
 */
async function tellPaid(db, buyer_id, chit_id) {
  const word = NOTICE.marked;
  const sent = await db.query(`SELECT sender_entity_id FROM chit_header WHERE chit_id = $1 AND entity_id = $2`, [chit_id, buyer_id]);
  const sender = sent.rows[0] && sent.rows[0].sender_entity_id;
  if (!sender || sender === buyer_id) return false;
  await db.query(`SELECT chit_log_targets($1::uuid, ARRAY[$2]::uuid[], $3, $4::uuid, $5, $6)`, [chit_id, sender, word, null, null, 'The buyer marked this paid']);
  return true;
}

/** the words of the payment advice: the FACT and the DATE only, never the amount or the method (Athi, 5 Dec 2026). One builder; a screen branches on msg_type, never on this sentence. */
const adviceWords = (name, day) => String(name || 'The other side').trim() + ' marked this paid on ' + day + '.';

/**
 * TS-4 (Athi 5 Dec 2026) · A READ-ONLY LINE IN THE CHIT THREAD, beside the hidden payment_marked marker (tellPaid), in the SAME transaction: "<name> marked this paid on <day>". Both directions
 * (the buyer paid a bill, the seller received on its invoice): the one Mark-paid door calls it. The other side's copy is untouched and nothing is posted: each side books its own money (never a shared row).
 * NOT a fact anyone reads: paidFactsOf / noticeOn / the books never read thread messages, so withdrawing is unchanged (tests/ts-settle-advice.test.cjs).
 * shop = { name, zone }: the presser's own name and the row that names its zone (the shop's day, books-hooks.dayOf). The new thread kind needs its migration; before it runs the CHECK refuses inside a
 * savepoint, the refusal is logged and the thread has no line (the payment itself stands). → true when the line was written.
 */
async function adviceLine(db, entity_id, chit_id, payment, shop) {
  const paidDay = require('./books-hooks').dayOf(payment && payment.at, shop && shop.zone);
  if (!paidDay) return false;
  await db.query('SAVEPOINT payment_advice');
  try {
    await require('./chit-crossing').postMessageCopies({ chit_id, sender_entity_id: entity_id, sender_display_name: (shop && shop.name) || 'ChitBridge', thread_type: 'external', msg_type: ADVICE_TYPE, message_text: adviceWords(shop && shop.name, paidDay) }, db);
    await db.query('RELEASE SAVEPOINT payment_advice');
    return true;
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT payment_advice');
    require('./logger').warn('chit-paid.advice-not-written', { chit_id, entity_id, error: String((e && e.message) || e), then: 'the payment stands; the thread has no advice line (its migration not run?)' });
    return false;
  }
}

module.exports = { isMyInvoiceRow, tenderOn, paidFactsOf, tellPaid, adviceLine, adviceWords, ADVICE_TYPE, NOTICE, PAID_SAID, CREDIT_NOTE_SAID };
