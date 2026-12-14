'use strict';
/**
 * lib/books-cheques-list.js — THE CHEQUE LIST'S ROWS (GET /api/books/cheques): each cheque of the page with its party's name, its status and the steps the engine will accept next, and the post-dated reminders.
 * OWNER     cb-finance
 * OWNS      chequeListOf(handle, entity, rows, { remind, day }) → { list, pdc }: the cheques as the list shows them (payment_id, party, amount, cheque_no · bank · date, status, next) and CBReceivables.pdcReminders over the same rows.
 * CALLED BY routes/books.js GET /cheques · tests/books-paged-rest.test.cjs.
 * FLOW      the page's cheque rows → ONE names read, ONE items read per control account (never per party) → receivables.itemsOfCheque decides each `next` → list + pdc.
 * CARD      16-finance/collections
 * RISK      plain · read only; the engine (CBReceivables) decides what is a next step, nothing here posts.
 */
const store = require('./books-store');
const booksEngines = require('./books-engines');
const logger = require('./logger');
const { partyNames } = require('./books-daybook');

const NEXT_STEPS = ['deposited', 'cleared', 'bounced'];
const controlRoleOf = (cheque) => (cheque.direction === 'in' ? 'debtors' : 'creditors');

/** PERF1: every listed party's items on each control account in ONE read per account (at most 2) — never one read per party: Map('party|account' → the engine's items) */
async function keptItemsOf(handle, entity, rows, chart) {
  const kept = new Map();
  for (const role of ['debtors', 'creditors']) {
    const account = chart.find((link) => link.role === role),
      ids = Array.from(new Set(rows.filter((item) => controlRoleOf(item) === role).map((item) => String(item.party_id))));
    if (!account || !ids.length) continue;
    ids.forEach((partyId) => kept.set(partyId + '|' + account.account_id, []));
    (await store.items(handle, entity, ids, account.account_id)).forEach((item) => {
      const slot = String(item.party_id) + '|' + account.account_id;
      if (kept.has(slot)) kept.get(slot).push(booksEngines.itemOf(item));
    });
  }
  return kept;
}
/** the post-dated reminders of the received cheques: the engine's credit shape from the same rows, the amount back from the row by id so no second rounding */
function reminderRowsOf(receivables, rows, remind, shopDay) {
  const byId = new Map(rows.map((item) => [String(item.payment_id), item]));
  const credits = rows
    .filter((item) => item.direction === 'in')
    .map((item) => ({ id: String(item.payment_id), amount: Number(item.amount_minor), cheque: { no: item.cheque_no || null, date: booksEngines.ymd(item.cheque_date), status: item.status || 'received' } }));
  return (receivables.pdcReminders(credits, shopDay, { on: remind.on, lead_days: remind.lead_days }) || []).map((item) => {
    const cheque = byId.get(String(item.credit)) || {};
    return { payment_id: item.credit, cheque_no: item.no, cheque_date: item.date, amount_minor: Number(cheque.amount_minor || 0), state: item.state };
  });
}
/** the steps the ENGINE will accept for one cheque now (received → deposited → cleared | bounced): the ones it does not refuse */
function nextStepsOf(receivables, items, cheque, shopDay) {
  return NEXT_STEPS.filter((step) => {
    try {
      receivables.itemsOfCheque(items, 'pay:' + cheque.payment_id, step, shopDay);
      return true;
    } catch (notNext) {
      logger.fellBack('books cheques: not a next step for this cheque — not offered', notNext, 'debug');
      return false;
    }
  });
}
/** one cheque as the list shows it */
function chequeRowOf(cheque, party, next) {
  return {
    payment_id: cheque.payment_id,
    party_id: cheque.party_id,
    party_no: party.party_no || null,
    name: party.nickname || party.name || null,
    direction: cheque.direction,
    amount_minor: Number(cheque.amount_minor),
    currency: cheque.currency,
    reference: cheque.reference || null,
    cheque_no: cheque.cheque_no || null,
    cheque_bank: cheque.cheque_bank || null,
    cheque_date: booksEngines.ymd(cheque.cheque_date),
    received_at: booksEngines.ymd(cheque.received_at),
    status: cheque.status || 'received',
    next
  };
}
/** the cheques on this page as the list shows them, and the reminders for the post-dated ones among them */
async function chequeListOf(handle, entity, rows, { remind, day: shopDay }) {
  const names = await partyNames(handle, entity, Array.from(new Set(rows.map((item) => String(item.party_id))))),
    chart = await store.accounts(handle, entity),
    receivables = booksEngines.receivables(),
    kept = await keptItemsOf(handle, entity, rows, chart);
  const list = rows.map((cheque) => {
    const account = chart.find((link) => link.role === controlRoleOf(cheque)),
      slot = cheque.party_id + '|' + (account ? account.account_id : '');
    if (!kept.has(slot)) kept.set(slot, []);
    return chequeRowOf(cheque, names.get(String(cheque.party_id)) || {}, nextStepsOf(receivables, kept.get(slot), cheque, shopDay));
  });
  return { list, pdc: reminderRowsOf(receivables, rows, remind, shopDay) };
}
module.exports = { chequeListOf };
