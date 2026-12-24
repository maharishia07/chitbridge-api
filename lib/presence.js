'use strict';
/**
 * lib/presence.js — who is on approved leave TODAY, on the shop's own day: the one answer the People list, the Home card, the suggestion and the auto-assign door read (people; PAY-SUITE S13b).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      shopColumns(a) what a statement carries of the shop · leaveRead(entity) the one statement · onLeaveToday(shop, rows) → Set of ids · onLeaveIn(run, entity, shop) the read inside a transaction · onLeaveOf(entity, shop) the same outside one; both sent only when the switch is on
 * CALLED BY routes/people.js · lib/home-facts.js · routes/actors.js · lib/auto-assign.js
 * FLOW      approved leave_request rows around today + the shop's switch and zone (from the caller's own statement) ──▶ suiteOn ──▶ the shop's day (lib/shop-clock) ──▶ lib/leave.js coversDay ──▶ the ids
 * CARD      17-people-employees-hr-and-payroll/leave
 * ⭐ IDS ONLY leave this file: never a type, a date or a note (cb-security, 23 Dec). A break set by hand (identities.break_status) is the caller's business: approved leave only moves a person who is otherwise at work.
 * ⭐ The SQL window (yesterday to tomorrow) is only wide enough for any zone; the day itself is judged here, once.
 */
const { boundRead } = require('./bound-read');
const clock = require('./shop-clock');
const leave = require('./leave');
const { suiteOn } = require('./policy-payroll');

const DAY_MS = 86400000;
const NOBODY = new Set();
const LEAVE_SQL = "SELECT person_id, state, from_day::text AS from_day, to_day::text AS to_day FROM leave_request WHERE entity_id = $1 AND state = 'approved' AND from_day <= $3::date AND to_day >= $2::date";

/** the shop as a caller's own statement carries it (`a` = the shop's row): its switch, its zone, and whether b968 is there, so nothing extra is asked while the switch is off */
const shopColumns = (a) => `${a}.policy_flags, ${a}.timezone, ${a}.country, to_regclass('public.leave_entry') IS NOT NULL AS leave_there`;

/** the one statement → { text, params }: the shop's approved leave that touches yesterday, today or tomorrow */
function leaveRead(entity) {
  const dayAt = (shift) => clock.bizDay(new Date(clock.nowMs() + shift * DAY_MS), 'UTC');
  return { text: LEAVE_SQL, params: [entity, dayAt(-1), dayAt(1)] };
}

/** the rows of leaveRead → the ids on approved leave on the shop's own day; nobody while its switch is off. `shop` = { policy_flags, timezone, country }, carried by a statement the caller already sends */
function onLeaveToday(shop, rows) {
  if (!shop || !suiteOn(shop.policy_flags)) return NOBODY;
  const today = clock.today(shop);
  return new Set((rows || []).filter((row) => leave.coversDay(row, today)).map((row) => String(row.person_id)));
}

/** who is on approved leave today → Set of ids: nothing is sent while the switch is off or before b968. `shop` = the row of shopColumns, `run` = (text, params) → { rows }, bound to the shop */
async function onLeaveIn(run, entity, shop) {
  if (!shop || !shop.leave_there || !suiteOn(shop.policy_flags)) return NOBODY;
  const { text, params } = leaveRead(entity);
  return onLeaveToday(shop, (await run(text, params)).rows);
}

/** the same for a caller outside a transaction: one trip of its own, under the shop's binding */
const onLeaveOf = (entity, shop) => onLeaveIn((text, params) => boundRead(require('../db').query, entity, text, params), entity, shop);

module.exports = { NOBODY, shopColumns, leaveRead, onLeaveToday, onLeaveIn, onLeaveOf };
