'use strict';
/**
 * tests/support/books-memory-cheques.cjs — THE STAND-IN STORE'S CHEQUES (split out of books-memory.cjs, whose size may not grow).
 * OWNS      chequesPageOf(tables, entity, { all, limit, partyId, offset }) → { rows, total }: what lib/books-store.js chequesPage answers, over the in-memory tables.
 * CALLED BY tests/support/books-memory.cjs (cheques and chequesPage).
 * CARD      16-finance/collections
 */
const STEPS = ['received', 'deposited', 'cleared', 'bounced'];
const HELD = ['received', 'deposited'];

/** the latest status row of one cheque, or null when it has none */
function statusOf(tables, paymentId) {
  const last = tables.items.filter((item) => item.payment_id === paymentId && item.ref_kind === 'status' && STEPS.includes(item.status)).slice(-1)[0];
  return last ? last.status : null;
}

/** one page of cheques, newest first, with the whole list's count; without `all` only those still held */
function chequesPageOf(tables, entity, { all, limit, partyId, offset }) {
  const from = offset || 0;
  const listed = tables.payments
    .filter((payment) => payment.entity_id === entity && payment.mode === 'cheque' && (!partyId || payment.party_id === partyId))
    .map((payment) => Object.assign(JSON.parse(JSON.stringify(payment)), { status: statusOf(tables, payment.payment_id) }))
    .filter((cheque) => all || !cheque.status || HELD.includes(cheque.status))
    .sort((a, b) => String(b.received_at).localeCompare(String(a.received_at)));
  return { rows: listed.slice(from, from + (limit || 200)), total: listed.length };
}

module.exports = { chequesPageOf };
