// @stage tested
// @stage-note [CB FINANCE] What customers have promised to pay (a day AND an amount, the call outcome "Will pay"), read for the cash view.
'use strict';
/**
 * lib/books-cashflow-promises.js — the ONE reader of promises and the ONE rule for how much of an overdue bill they count.
 *
 * OWNS      promisesSql(shop) → the column both the shop's and the firm's read use · rowsOf(stored, currency) → [{ party_id, due_day, amount_minor still promised }] · read(db, entity, currency) · bookOf(promises, today, currency) → take(party, open)
 * CALLED BY lib/books-cashflow (read, datedSide) · lib/books-practice (the firm's client list)
 * FLOW      party_followup.promise_* + payments taken in since ──▶ what is still promised per party ──▶ the cash view counts it on the promised day
 * OWNER     cb-finance
 * RISK      money
 * CARD      16-finance/books-cashflow
 * ⚠️ A follow-up is what WE will do: only one that carries an amount, a currency and a day (party_followup.promise_*) is a promise. A promise whose day has passed counts nothing.
 */
const moneyOps = require('./books-money-ops');
const { dayNumber } = require('./books-cashflow-days');

/* what was promised in the books' currency, and every payment taken in since the oldest of those promises. A cheque is taken in the day it is handed over, whatever becomes of it.
   to_jsonb(f)->>'promise_minor' answers NULL until b970 has run: a shop without the columns has no promise, never an error */
const currencySql = (shop) => `(SELECT functional_currency FROM books_setting WHERE entity_id = ${shop})`;
const promisedSql = (shop) => `FROM party_followup f WHERE f.owner_entity_id = ${shop} AND f.done_at IS NULL AND to_jsonb(f)->>'promise_minor' IS NOT NULL AND to_jsonb(f)->>'promise_currency' = ${currencySql(shop)}`;
/** shop (an SQL expression for the entity) → the SELECT that answers { promises, receipts } as one JSON value */
const promisesSql = (shop) => `SELECT jsonb_build_object(
  'promises', (SELECT COALESCE(jsonb_agg(jsonb_build_object('party_id', f.party_id, 'day', to_jsonb(f)->>'promise_day', 'taken_at', f.created_at, 'amount_minor', to_jsonb(f)->>'promise_minor')), '[]'::jsonb) ${promisedSql(shop)}),
  'receipts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('party_id', m.party_id, 'at', m.created_at, 'amount_minor', m.amount_minor)), '[]'::jsonb) FROM books_payment m
     WHERE m.entity_id = ${shop} AND m.direction = 'in' AND m.currency = ${currencySql(shop)}
       AND m.party_id IN (SELECT f.party_id ${promisedSql(shop)}) AND m.created_at > (SELECT min(f.created_at) ${promisedSql(shop)})))`;

/**
 * what is still promised: a payment recorded after a promise was taken uses it up, earliest promised day first, so the same money is not counted
 * once as a payment or a cheque in hand and again as promised. One payment is used once, never below 0; a bounced cheque does not bring the promise back
 */
function stillPromised(stored, currency) {
  const promises = ((stored && stored.promises) || []).map((item) => Object.assign({}, item, { amount_minor: Number(item.amount_minor) }));
  promises.sort((first, second) => String(first.day).localeCompare(String(second.day)));
  ((stored && stored.receipts) || []).forEach((paid) => {
    let rest = Number(paid.amount_minor) || 0;
    promises.forEach((promise) => {
      if (rest <= 0 || promise.party_id !== paid.party_id || !(Date.parse(paid.at) > Date.parse(promise.taken_at))) return;
      const used = least(rest, promise.amount_minor, currency);
      promise.amount_minor = moneyOps.diffMinor(promise.amount_minor, used, currency);
      rest = moneyOps.diffMinor(rest, used, currency);
    });
  });
  return promises.filter((item) => moneyOps.signMinor(item.amount_minor) === 1);
}

/** the stored column as the cash view takes it: the promised day and the amount still promised in whole minor units */
function rowsOf(stored, currency) {
  return stillPromised(stored, currency).map((item) => ({ party_id: item.party_id, due_day: item.day, amount_minor: item.amount_minor }));
}

/** the shop's own read ([] before b276 ran, never a 500) */
async function read(db, entity, currency) {
  const followups = require('./crm-followups');
  if (!(await followups.migrated(db))) return [];
  const found = await db.query(`SELECT (${promisesSql('$1::uuid')}) AS promises`, [entity]);
  return rowsOf(found.rows[0] && found.rows[0].promises, currency);
}

/** the smaller of two amounts of minor units */
const least = (first, second, currency) => (moneyOps.signMinor(moneyOps.diffMinor(first, second, currency)) > 0 ? second : first);

/**
 * the promises still to come, per party, earliest day first. take(party, open) uses them up against one overdue amount:
 * → { parts: [{ day (a day number), amount_minor }], rest } — never more than is open, never more than was promised
 */
function bookOf(promises, today, currency) {
  const byParty = Object.create(null);
  (promises || []).forEach((item) => {
    const day = dayNumber(item.due_day),
      left = Number(item.amount_minor) || 0;
    if (day === null || day < today || left <= 0) return;
    (byParty[String(item.party_id)] = byParty[String(item.party_id)] || []).push({ day, left });
  });
  Object.values(byParty).forEach((list) => list.sort((first, second) => first.day - second.day));
  return {
    /* uses up this party's promises against one overdue amount, earliest day first */
    take(party, open) {
      const parts = [];
      let rest = open;
      (byParty[party] || []).forEach((promise) => {
        const amount = least(rest, promise.left, currency);
        if (amount <= 0) return;
        parts.push({ day: promise.day, amount_minor: amount });
        promise.left = moneyOps.diffMinor(promise.left, amount, currency);
        rest = moneyOps.diffMinor(rest, amount, currency);
      });
      return { parts, rest };
    }
  };
}

module.exports = { promisesSql, rowsOf, read, bookOf };
