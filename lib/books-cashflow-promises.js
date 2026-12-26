// @stage tested
// @stage-note [CB FINANCE] What customers have promised to pay (a day AND an amount, the call outcome "Will pay"), read for the cash view.
'use strict';
/**
 * lib/books-cashflow-promises.js — the ONE reader of promises and the ONE rule for how much of an overdue bill they count.
 *
 * OWNS      promisesSql(shop) → the column both the shop's and the firm's read use · rowsOf(list, zone) → [{ party_id, due_day, amount_minor }] · read(db, entity) · bookOf(promises, today, currency) → take(party, open)
 * CALLED BY lib/books-cashflow (read, datedSide) · lib/books-practice (the firm's client list)
 * CARD      16-finance/books-cashflow
 * ⚠️ A follow-up is what WE will do: only one that carries an amount (party_followup.promise_minor) is a promise. A promise whose day has passed counts nothing.
 *    to_jsonb(f)->>'promise_minor' answers NULL until migration b970 has run, so no reader fails before it.
 */
const moneyOps = require('./books-money-ops');
const { dayNumber } = require('./books-cashflow-days');

const promisesSql = (shop) => `SELECT COALESCE(jsonb_agg(jsonb_build_object('party_id', f.party_id, 'due_at', f.due_at, 'amount_minor', to_jsonb(f)->>'promise_minor')), '[]'::jsonb)
  FROM party_followup f WHERE f.owner_entity_id = ${shop} AND f.done_at IS NULL AND to_jsonb(f)->>'promise_minor' IS NOT NULL`;

/** the stored rows as the cash view takes them: the day in the shop's zone, the amount a whole number of minor units */
function rowsOf(list, zone) {
  const { dayOf } = require('./books-hooks');
  return (list || []).map((item) => ({ party_id: item.party_id, due_day: dayOf(item.due_at, zone), amount_minor: Number(item.amount_minor) }));
}

/** the shop's own read ([] before b276 ran, never a 500) */
async function read(db, entity) {
  const followups = require('./crm-followups');
  if (!(await followups.migrated(db))) return [];
  const found = await db.query(`SELECT (${promisesSql('$1::uuid')}) AS promises`, [entity]);
  const list = (found.rows[0] && found.rows[0].promises) || [];
  return list.length ? rowsOf(list, await followups.zoneOfShop(db, entity)) : [];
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
