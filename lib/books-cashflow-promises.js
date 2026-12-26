// @stage tested
// @stage-note [CB FINANCE] What customers have promised to pay (a day AND an amount, the call outcome "Will pay"), read for the cash view.
'use strict';
/**
 * lib/books-cashflow-promises.js — the ONE reader of promises and the ONE rule for how much of an overdue bill they count.
 *
 * OWNS      promisesSql(shop) → the column both the shop's and the firm's read use · rowsOf(stored, zone, currency) → [{ party_id, due_day, amount_minor still promised }] · read(db, entity, currency) · bookOf(promises, today, currency) → take(party, open)
 * CALLED BY lib/books-cashflow (read, datedSide) · lib/books-practice (the firm's client list)
 * CARD      16-finance/books-cashflow
 * ⚠️ A follow-up is what WE will do: only one that carries an amount (party_followup.promise_minor) is a promise. A promise whose day has passed counts nothing.
 *    to_jsonb(f)->>'promise_minor' answers NULL until migration b970 has run, so no reader fails before it.
 */
const moneyOps = require('./books-money-ops');
const { dayNumber } = require('./books-cashflow-days');

/* what was promised, and every payment recorded since the oldest of those promises (one figure per payment, all its rows netted) */
const promisedSql = (shop) => `FROM party_followup f WHERE f.owner_entity_id = ${shop} AND f.done_at IS NULL AND to_jsonb(f)->>'promise_minor' IS NOT NULL`;
const promisesSql = (shop) => `SELECT jsonb_build_object(
  'promises', (SELECT COALESCE(jsonb_agg(jsonb_build_object('party_id', f.party_id, 'due_at', f.due_at, 'taken_at', f.created_at, 'amount_minor', to_jsonb(f)->>'promise_minor')), '[]'::jsonb) ${promisedSql(shop)}),
  'receipts', (SELECT COALESCE(jsonb_agg(jsonb_build_object('party_id', r.party_id, 'at', r.at, 'amount_minor', r.amount_minor)), '[]'::jsonb) FROM (
    SELECT m.party_id, min(m.created_at) AS at, -sum(m.amount_minor) AS amount_minor FROM party_item m
     WHERE m.entity_id = ${shop} AND m.side = 'receivable' AND m.payment_id IS NOT NULL AND m.ref_kind <> 'status' AND m.currency = (SELECT functional_currency FROM books_setting WHERE entity_id = ${shop})
       AND m.party_id IN (SELECT f.party_id ${promisedSql(shop)})
     GROUP BY m.party_id, m.payment_id HAVING min(m.created_at) > (SELECT min(f.created_at) ${promisedSql(shop)})) r))`;

/**
 * what is still promised: a payment recorded after a promise was taken uses it up, earliest promised day first, so the same money is not counted
 * once in the bank and again as promised. One payment is used once, never below 0
 */
function stillPromised(stored, currency) {
  const promises = ((stored && stored.promises) || []).map((item) => Object.assign({}, item, { amount_minor: Number(item.amount_minor) }));
  promises.sort((first, second) => Date.parse(first.due_at) - Date.parse(second.due_at));
  ((stored && stored.receipts) || []).forEach((paid) => {
    let rest = Number(paid.amount_minor) || 0;
    promises.forEach((promise) => {
      if (rest <= 0 || promise.party_id !== paid.party_id || !(Date.parse(paid.at) > Date.parse(promise.taken_at))) return;
      const used = least(rest, promise.amount_minor, currency);
      promise.amount_minor = moneyOps.diffMinor(promise.amount_minor, used, currency);
      rest = moneyOps.diffMinor(rest, used, currency);
    });
  });
  return promises.filter((item) => item.amount_minor > 0);
}

/** the stored column as the cash view takes it: the day in the shop's zone, the amount still promised in whole minor units */
function rowsOf(stored, zone, currency) {
  const { dayOf } = require('./books-hooks');
  return stillPromised(stored, currency).map((item) => ({ party_id: item.party_id, due_day: dayOf(item.due_at, zone), amount_minor: item.amount_minor }));
}

/** the shop's own read ([] before b276 ran, never a 500) */
async function read(db, entity, currency) {
  const followups = require('./crm-followups');
  if (!(await followups.migrated(db))) return [];
  const found = await db.query(`SELECT (${promisesSql('$1::uuid')}) AS promises`, [entity]);
  const stored = found.rows[0] && found.rows[0].promises;
  if (!stored || !stored.promises || !stored.promises.length) return [];
  return rowsOf(stored, await followups.zoneOfShop(db, entity), currency);
}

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
