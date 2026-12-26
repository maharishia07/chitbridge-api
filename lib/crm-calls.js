// @stage tested
// @stage-note [CB CRM L2] The call desk: today's queue (ONE query) and the one-tap outcome (call logged + next follow-up + stage, ONE transaction). The outcome table lives HERE.
'use strict';
/**
 * lib/crm-calls.js — LEAD-ENGINE-PLAN §3. No new table: party_interaction + party_followup (b276) and memberships (b297) are the stores.
 *
 * ⭐ THE OUTCOME TABLE IS HERE AND ONLY HERE (OUTCOMES). The web asks GET /calls for it and paints the labels; it holds no days, no stages.
 * ⭐ NO SCORE: the queue is ranked by due date (mine first), never by a hidden score (LEAD-ENGINE-PLAN §4 guard).
 * ⭐ REUSE: interaction → followups.addInteraction, next follow-up → followups.create (source 'interaction'), stage → stageStore.add (the one writer), late → followups.isLate, the shop's day → followups.dayOf.
 * ⚠️ BEFORE b276 → CRM_NOT_MIGRATED; an outcome that moves a stage BEFORE b297 → LEADS_NOT_MIGRATED with nothing written (checked first).
 * Trips: queue() = 1 statement for any number of leads (+ the shop's country, cached by books-store); outcome() = ONE transaction:
 *   party check · lead check · last calls · close open follow-ups · interaction · follow-up (country, team check, insert, read) · stage insert.
 *
 * OWNS  the OUTCOMES table (no table of its own — party_interaction · party_followup · memberships are the stores).
 * CALLED BY  routes/crm.js GET /calls (queue) · POST /parties/:id/outcome (outcome).
 * FLOW  GET /calls → followups.todayOf() → queue() [ONE statement: the page + total · late · today window counts, page-limit] → callOf() → pageOut
 *       POST outcome → byKey() → nextDay(AFTER) → followups.addInteraction() → followups.create() → stageStore.add()
 * // CARD 11-crm-and-marketing/crm-calls
 */
const followups = require('./crm-followups');
const stageStore = require('./memberships');
const { CUSTOMER_ROLE_SQL } = require('./customer-groups'); /* the one customer-or-supplier predicate */
const refusal = followups.bad;

/** days = from the shop's today; presets = the "when?" WORDS an asking outcome offers (crm-followups AFTER holds their days; a body's `after` names one, or `due_at` gives a date); stage = the lead stage it moves to */
const OUTCOMES = [
  { key: 'no_answer', label: 'No answer', days: 1, stage: null, then: 'Ring again' },
  { key: 'call_back', label: 'Call back', days: null, stage: null, then: 'Ring back', ask: true, presets: ['today', 'tomorrow', '3days'] },
  { key: 'will_pay', label: 'Will pay', days: null, stage: null, then: 'Check the payment', ask: true, presets: ['today', 'tomorrow', '3days'], promise: true }, /* a promise: a day AND an amount */
  { key: 'interested', label: 'Interested', days: 2, stage: null, then: 'Follow up' },
  { key: 'demo_booked', label: 'Demo booked', days: null, stage: 'demo', then: 'Demo', ask: true, presets: ['tomorrow', '3days'] },
  { key: 'not_now', label: 'Not now', days: 30, stage: 'parked', then: 'Ring again' },
  { key: 'wrong_number', label: 'Wrong number', days: null, stage: 'lost', then: null }
];
const NO_ANSWER_LONG = 3; // the 3rd no-answer in a row: next try in 3 days, and the Parked move is suggested
const byKey = (k) => OUTCOMES.find((item) => item.key === k);
/** what the web reads: labels and the picks, never the days */
/** the outcome buttons; a promise needs an amount, so it is offered only to a page that says it can ask for one (?amounts=1) */
const publicTable = (amounts) =>
  OUTCOMES.filter((item) => amounts || !item.promise).map((item) => ({ key: item.key, label: item.label, ask: !!item.ask, presets: item.presets || [], moves: item.stage || null, money: !!item.promise }));

const { addDays, ymd: dayOfDate } = require('./books-engines'); /* T2-NATDEF: the one day arithmetic · the one date reader */
const pager = require('./page-limit'); /* the one pager (W2-CRM): the queue is a page with a total, never a silent cut at 300 */
const isoOf = (date) => (date == null ? null : date instanceof Date ? date.toISOString() : String(date));
const booksHooks = () => require('./books-hooks');

/** the holders shape of /practice (holdersAmong): [] = Unassigned; read in the queue's own statement, the follow-up's one holder column */
const holdersOf = (x) => (x.assignee_user_id ? [{ actor_id: String(x.assignee_user_id), name: x.holder_name || null }] : []);
/** the queue's row as the web reads it: the shop's day decides late · today; a 'new' row (an untouched lead) has no due */
function callOf(x, todayCtx) {
  const dueDay = x.due_at ? followups.dayOf(x.due_at, todayCtx.country) : null;
  return {
    party_id: x.party_id,
    party_name: x.party_name || null,
    phone: x.phone || null,
    stage: x.stage || 'lead',
    followup_id: x.followup_id || null,
    what: x.what || null,
    due_day: dueDay,
    assignee_user_id: x.assignee_user_id || null,
    holders: holdersOf(x),
    new: x.src === 'new',
    last_outcome: x.last_outcome || null,
    last_at: isoOf(x.last_at),
    late: !!dueDay && followups.isLate(dueDay, todayCtx.today),
    today: dueDay === todayCtx.today
  };
}

/** the queue statement: due or late follow-ups (`mine` narrows to one holder) and the untouched leads, one row each, with the page + the whole queue's window counts; the stage join only once b297 is run */
function queueSql(stages, mine) {
  return `SELECT q.followup_id, q.party_id, q.what, q.due_at, q.assignee_user_id, q.src, i.display_name AS party_name, i.otp_contact AS phone,
            li.body AS last_outcome, li.at AS last_at, ha.display_name AS holder_name${stages ? ', st.grp AS stage' : ''},
            count(*) OVER ()::int AS ${pager.TOTAL_COLUMN}, count(*) FILTER (WHERE q.due_at < $4) OVER ()::int AS late_rows, count(*) FILTER (WHERE q.due_at >= $4) OVER ()::int AS today_rows
       FROM (SELECT f.followup_id, f.party_id, f.what, f.due_at, f.assignee_user_id, 'followup' AS src
               FROM party_followup f WHERE f.owner_entity_id = $1 AND f.done_at IS NULL AND f.due_at < $2${mine}
             UNION ALL
             SELECT NULL::uuid, cl.customer_identity_id, NULL, NULL::timestamptz, NULL::uuid, 'new'
               FROM customer_list cl
              WHERE cl.owner_entity_id = $1 AND cl.added_via = 'lead' AND cl.txn_count = 0
                AND ${CUSTOMER_ROLE_SQL} /* isLead: not a supplier (customer-groups, the one role predicate) */
                AND to_jsonb(cl)->>'hidden_at' IS NULL AND to_jsonb(cl)->>'merged_into' IS NULL
                AND NOT EXISTS (SELECT 1 FROM party_interaction x WHERE x.owner_entity_id = $1 AND x.party_id = cl.customer_identity_id)
                AND NOT EXISTS (SELECT 1 FROM party_followup y WHERE y.owner_entity_id = $1 AND y.party_id = cl.customer_identity_id AND y.done_at IS NULL)) q
       JOIN identities i ON i.identity_id = q.party_id
       LEFT JOIN identities ha ON ha.identity_id = q.assignee_user_id
       LEFT JOIN LATERAL (SELECT p.body, p.at FROM party_interaction p WHERE p.owner_entity_id = $1 AND p.party_id = q.party_id AND p.kind = 'call'
                           ORDER BY p.at DESC LIMIT 1) li ON true
       ${
         stages
           ? `LEFT JOIN LATERAL (SELECT m.grp FROM memberships m WHERE m.entity_id = $1 AND m.kind = 'lead_stage' AND m.item_id = q.party_id
                           ORDER BY m.at DESC, m.membership_id DESC LIMIT 1) st ON true`
           : ''
       }
      ${stages ? `WHERE (q.src <> 'new' OR st.grp IS DISTINCT FROM 'customer')` : ''} /* W-46: a lead moved to Customer leaves the untouched-leads list (stage 'customer' = the Parties list's isLead rule) */
      ORDER BY (q.assignee_user_id IS NOT DISTINCT FROM $3::uuid) DESC, q.due_at ASC NULLS LAST, i.display_name ASC LIMIT $5 OFFSET $6`;
}
/**
 * the queue: open follow-ups due today or late, mine first, then leads nobody has touched. ONE statement: the page asked for (`page`, a
 * page-limit pageArgs; none asked = every row) with the whole queue's total · late · today as window counts — the badge counts the queue, not the page.
 */
async function queue(db, owner, opts) {
  await followups.need(db);
  const asked = opts || {},
    todayCtx = await followups.todayOf(db, owner),
    pg = asked.page || pager.pageArgs(null, 0, 0);
  const bounds = booksHooks().dayBounds(todayCtx.today, todayCtx.country),
    stages = await stageStore.ready();
  const args = [owner, bounds.to, asked.me || null, bounds.from];
  let mine = '';
  if (asked.scope === 'mine' && asked.me) mine = ' AND f.assignee_user_id = $3';
  const sql = queueSql(stages, mine);
  const rows = (await db.query(sql, args.concat([pg.limit, pg.offset]))).rows;
  const again = async (limit, offset) => (await db.query(sql, args.concat([limit, offset]))).rows;
  const total = await pager.totalOf(rows, pg, again),
    first = rows[0] || {};
  const callable = await phoneVerdicts(
    db,
    owner,
    rows.map((x) => x.party_id)
  );
  return queueAnswer(
    rows.map((x) => Object.assign(callOf(x, todayCtx), callable(x.party_id))),
    pg,
    total,
    first,
    stages,
    asked,
    todayCtx
  );
}
/** R4: may the shop ring each party? ONE statement (the newest consent rows, as the Parties list reads them) → a function party_id → { may_call, call_why } (before b306 everyone may: service passes) */
async function phoneVerdicts(conn, owner, ids) {
  const privacy = require('./privacy');
  const read = ids.length
    ? await require('../db').trySavepoint(conn, () => conn.query(privacy.LATEST_SQL(false), [owner]), null)
    : null; /* b306 not run → null → everyone may (service passes) */
  const prefs = read ? privacy.contactPrefs(read.rows) : null;
  return (id) => {
    const mayCall = privacy.contactPrefsOf(prefs, id).may.phone.service;
    return { may_call: !!mayCall.may, call_why: mayCall.may ? null : mayCall.why, call_code: mayCall.may ? null : mayCall.code };
  };
}

/** the queue's envelope: the page (pageOut) + the whole set's late · today counts, the outcome table, may and the shop's day.
 *  may.ok / may.why = may a stage move be written (b297); may.write = may THIS login write at all (the rail's own answer, when the route hands it in) */
function queueAnswer(calls, pg, total, first, stages, asked, todayCtx) {
  const mayAnswer = Object.assign(stages ? { ok: true } : { ok: false, why: stageStore.NOT_READY }, asked.write ? { write: asked.write } : {});
  return Object.assign(pager.pageOut('calls', calls, pg, total), {
    count: calls.length,
    late: Number(first.late_rows) || 0,
    today: Number(first.today_rows) || 0,
    outcomes: publicTable(asked.amounts),
    may: mayAnswer,
    shop_day: todayCtx.today
  });
}

/** a chosen day ('YYYY-MM-DD'): today or later, or a refusal in words */
function dueDayOf(answer, today) {
  const dueDay = dayOfDate(answer.due_at);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDay) || dueDay < today) throw refusal('Pick a day from today.', 400, 'BAD_DUE');
  return dueDay;
}
/** the "when?" word the answer names; a Call back with none means tomorrow, a Demo with none is unanswered (null) */
function pickOf(call, answer) {
  if (answer.after != null && answer.after !== '') return String(answer.after);
  return call.key === 'call_back' ? 'tomorrow' : null;
}
/** the day an asking outcome (Call back, Demo) lands on: a date given, else a WORD from the outcome's presets */
function askedDay(call, answer, today) {
  if (answer.due_at) return dueDayOf(answer, today);
  const pick = pickOf(call, answer);
  if (pick == null) throw refusal(call.promise ? 'When will they pay?' : 'When is the demo?', 400, 'NEED_DAY');
  if (!(call.presets && call.presets.indexOf(pick) >= 0)) throw refusal('Pick today, tomorrow or 3 days.', 400, 'BAD_AFTER');
  return followups.afterDay(pick, today); /* the one AFTER table (crm-followups): the word's days live there */
}
/** when is the next call? → 'YYYY-MM-DD' in the shop's day, or null for none. Throws a shopkeeper sentence for a missing/foreign pick. */
function nextDay(call, answer, today, repeats) {
  if (call.key === 'wrong_number') return null;
  if (call.ask) return askedDay(call, answer, today);
  if (call.key === 'no_answer' && repeats + 1 >= NO_ANSWER_LONG) return addDays(today, 3);
  return addDays(today, call.days);
}

/** how many no-answers in a row the party's last calls hold (a 3rd one lengthens the wait) */
async function noAnswerRun(conn, owner, party_id) {
  const recent = await conn.query(
    `SELECT body FROM party_interaction WHERE owner_entity_id = $1 AND party_id = $2 AND kind = 'call' ORDER BY at DESC LIMIT ${NO_ANSWER_LONG - 1}`,
    [owner, party_id]
  );
  let streak = 0;
  for (const call of recent.rows) {
    if (call.body === byKey('no_answer').label) streak++;
    else break;
  }
  return streak;
}

/** R4: the call desk asks the ONE consent gate before ringing, as POST /interactions does — a "do not call" is refused 403 with its code */
async function mustMayCall(conn, owner, party_id) {
  const privacy = require('./privacy'),
    verdict = await privacy.gate(conn, owner, { party_id }, 'phone', 'service');
  if (!verdict.may) throw privacy.refusal(verdict);
}

/** R5: the call answers ONE follow-up — the one its queue row came from; a colleague's other follow-up for the same party stays open (a new lead's row has none) */
async function closeAnswered(conn, owner, party_id, followup_id, by) {
  if (!followup_id || !require('./namedentity').UUID.test(String(followup_id))) return; /* K-1: a value that is no uuid closes nothing, as an unknown one closes nothing */
  await conn.query(
    `UPDATE party_followup SET done_at = now(), done_by = $3 WHERE owner_entity_id = $1 AND party_id = $2 AND followup_id = $4 AND done_at IS NULL`,
    [owner, party_id, by || null, String(followup_id)]
  );
}

/** "Will pay" carries the amount promised, in whole minor units: refused before anything is written */
function mustSayAmount(choice, answer) {
  if (choice.promise && !(Number.isSafeInteger(answer.amount_minor) && require('./books-money-ops').signMinor(answer.amount_minor) === 1)) throw refusal('How much will they pay?', 400, 'NEED_AMOUNT');
}
/** → { promise: { minor, currency, day } } to keep · { note } when this database cannot keep it yet (the reminder still saves) · {} for other outcomes */
async function promiseOf(db, owner, choice, amount, day) {
  if (!choice.promise) return {};
  if (!(await require('./schema').hasColumn('party_followup', 'promise_day'))) return { note: 'The reminder is saved. The promise is not kept yet: it starts after the next update.' };
  const setting = await require('./books-store').setting(db, owner);
  if (!setting || !setting.functional_currency) return { note: 'The reminder is saved. A promise needs Accounts switched on.' };
  return { promise: { minor: amount, currency: setting.functional_currency, day } };
}
/** what the reply says of a promise: the day and amount kept, or the words why it is not kept (the window says "Promise noted" only for the first) */
const promiseSaid = (kept) => Object.assign({}, kept.promise && { promise: { day: kept.promise.day, amount_minor: kept.promise.minor, currency: kept.promise.currency } }, kept.note && { promise_note: kept.note });
/** the day to ring again after a promised day: the next Monday to Friday */
function workdayAfter(day) {
  let next = addDays(day, 1);
  while ([0, 6].includes(new Date(next + 'T00:00:00Z').getUTCDay())) next = addDays(next, 1);
  return next;
}
/** the outcome the answer names, after every check that writes nothing: the outcome is known · the tables are run · the party is the shop's · the one consent gate lets the call go */
async function checkedChoice(db, owner, party_id, answer) {
  const choice = byKey(String(answer.outcome || ''));
  if (!choice) throw refusal('Pick what happened on the call.', 400, 'BAD_OUTCOME');
  await followups.need(db);
  if (choice.stage) await stageStore.need();
  const on = await require('./books-store').partyOn(db, owner, party_id);
  if (!on.customer && !on.supplier) throw refusal('Not your party.', 404, 'NOT_FOUND');
  await mustMayCall(db, owner, party_id);
  return choice;
}
/** a lead moves stage; someone who has traded is a customer — their call is logged, their stage is not touched */
async function isUntradedLead(db, owner, party_id) {
  const leadRow = await db.query(`SELECT txn_count FROM customer_list WHERE owner_entity_id = $1 AND customer_identity_id = $2 AND added_via = 'lead'`, [owner, party_id]);
  return !!leadRow.rows.length && Number(leadRow.rows[0].txn_count) === 0;
}
/** the lead's new stage row, as the outcome answers it */
async function moveStage(db, owner, party_id, choice, by) {
  const moved = await stageStore.add(db, owner, { kind: 'lead_stage', item_id: party_id, group: choice.stage, by });
  return { stage: moved.grp, since: isoOf(moved.at) };
}

/**
 * outcome(db, owner, party_id, body, by) → { interaction, followup, stage, suggest } — ONE transaction (the caller's withEntity handle).
 * Body { outcome, followup_id?, after? | due_at?, amount_minor? (Will pay) }. The follow-up the queue row came from is closed (the call answered it) and the next one is made; a lead's stage moves per the table.
 */
async function outcome(db, owner, party_id, body, by) {
  const answer = body || {},
    choice = await checkedChoice(db, owner, party_id, answer);
  const shopToday = await followups.todayOf(db, owner);
  /* the last calls: how many no-answers in a row (a 3rd one lengthens the wait) */
  const repeats = choice.key === 'no_answer' ? await noAnswerRun(db, owner, party_id) : 0;
  const nextDue = nextDay(choice, answer, shopToday.today, repeats);
  mustSayAmount(choice, answer);
  const kept = await promiseOf(db, owner, choice, answer.amount_minor, nextDue);
  const leadOk = choice.stage ? await isUntradedLead(db, owner, party_id) : false;
  await closeAnswered(db, owner, party_id, answer.followup_id, by);
  const interaction = await followups.addInteraction(db, owner, party_id, { kind: 'call', direction: 'out', body: choice.label }, by);
  const callDay = choice.promise ? workdayAfter(nextDue) : nextDue; /* "will pay on Friday, I call on Monday" are two days */
  const followup = callDay ? await followups.create(db, owner, { party_id, what: choice.then, due_at: callDay, source: 'interaction' }, by, kept.promise) : null;
  const stage = leadOk ? await moveStage(db, owner, party_id, choice, by) : null;
  return Object.assign({ interaction, followup, stage, suggest: choice.key === 'no_answer' && repeats + 1 >= NO_ANSWER_LONG ? { stage: 'parked' } : null }, promiseSaid(kept));
}

module.exports = { OUTCOMES, publicTable, queue, outcome, nextDay, addDays };
