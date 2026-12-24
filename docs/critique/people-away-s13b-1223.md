# S13b · approved leave counts as away (api) · plan v2, 23 Dec 2026, cb-people lane payroll-remote-1223
Branch people/s13b-away-1223, stacked on people/s13-leave-1223 (PR #2084). No migration, no new route, no new setting. Behind payroll_suite.
Reviews of v1: cb-critic CHANGE (1-4 taken as written, no second round needed), cb-orders GO on the auto door. cb-security confirms the privacy point below before code.

## Job
While a person's approved leave covers today (the shop's own day), the People list and the Home card count them as away, and THE AUTO-ASSIGN DOOR AND THE SUGGESTION skip them.

## One reader
- lib/leave.js `coversDay(request, day)` beside stateOn: approved and from_day <= day <= to_day. Pure.
- lib/presence.js:
  - `leaveRead(entity)` → { text, params }: approved leave_request rows overlapping yesterday to tomorrow (bounds from lib/shop-clock) of people otherwise at work (people.peopleSql, break_status = 'active').
  - `onLeaveToday(shop, rows)` → Set of ids: empty unless suiteOn(shop.policy_flags), judged on shop-clock.today(shop).
  - `ready` is leave-store's own ready(), never a second definition. People and Home ask it before their batch; actors and the auto door read it as a column of the shop row they already fetch (to_regclass), so the switch off costs them no statement. A failed probe answers "no": today's answer plus the log line lib/schema already writes.

## Readers
1. GET /api/people: the leave statement carries the shop's flags and zone and rides in the same readBatch. State 'away', `away` null, counts.away. may.away: ok false, to null, for the owner: "On approved leave. If they are back early, call off the leave, then enter the days they took." Others keep the owner-only sentence.
2. Home people card: that many move from at_work to away. Same readBatch.
3. GET /api/actors: policy_flags, timezone and country are carried by a statement already sent there; the leave statement is sent only when suiteOn. factsOf / suggestAmong skip people on leave.
4. lib/auto-assign.js: the settings SELECT carries the three columns; the leave statement is sent only when suiteOn, after "mode is not off" and "still unassigned", on the transaction's own client. Least-loaded adds `AND NOT (identity_id = ANY($2))` before LIMIT 10 only when someone is on leave. The walk treats them as away: their cover, then the cover's cover, then the pool.

## Flag off
- Actors and auto door: no extra statement. Two texts gain columns and are pinned as they are now; pick and walk SQL identical.
- People and Home: one more statement in the same batch once b968 has run. Remaining risk, said in the PR: an error on leave_request would fail those two reads. Tested with the flag off and the table there.

## Deliberately unchanged, said in the PR
- GET /api/actors rows, order, filter, counts. So the Workforce screen and the assign picker still show a person on approved leave as on shift. No new field here: cb-security ruled that this route carries no derived leave (cb-orders would like a neutral away_today; Athi C).
- Manual push, bulk, self pull stay allowed. A warning in the push answer is a later cb-orders slice.
- KNOWN GAPS, automatic hand-overs that still reach someone on approved leave: signals (routes/connectors.js:407), tickets (lib/raiseticket.js:481), the follow-up heir's default (lib/crm-followup-heir.js:18, cb-crm's file). To close before the flag goes on for a real shop.
- "End break" for someone also on approved leave says they are active while People still says away; coverConflict does not see approved leave.
- The derived state writes no access log line: it shows no leave detail (cb-security: right).

## Privacy, for cb-security
A colleague sees state 'away' with away null. Hand-set breaks carry 'short_break' or 'leave', so null can only mean approved leave: a careful reader can infer it. No type, date or word is sent.

## Tests, red first
- Pure: day before / first / last / after, Sydney at UTC midnight; pending, declined, cancelled ignored; flag off.
- People view: colleague's answer has no leave word, type or date; may.away; break AND leave → 'short_break' with may.away open, after end_break → away with the leave sentence; deactivated with leave → 'off'.
- Statements pinned as described.
- Auto door unit: more than 10 on leave ranked first → the 11th is picked; all on leave, default on leave → cover, cover's cover, else pool; suggested null when everyone is on leave. Own stub, not tests/readab-units.test.cjs:64 (it no longer matches).
- Realstack as cb_app: approve → People, Home, suggested, least-loaded all skip; cancel → back; another shop never counts; flag off with the table there → as today; 10 days approved, cancelled, 4 re-entered and approved → balance down by exactly 4 days and the person is on again.
- Mutants: flag ignored; last day excluded; pick filter dropped; walk check dropped.
- `trips` and `wire` measured before and after, flag off and on: GET /api/people, GET /api/actors, Home, and tests/assign1-trips.realstack.cjs.

## Reviews (23 Dec 2026)
- cb-critic, v1: CHANGE. Taken: the owner's way back is "call off the leave, then enter the days they took" (a cancel gives back every day); the switch off sends no leave statement; the screens that still disagree are named; the known gaps are named.
- cb-orders: GO on the auto door. A neutral mark for the assign picker and a warning on a manual push are later slices. The follow-up heir's default is a gap for cb-crm.
- cb-security: passed. A null `away` can be read as approved leave, and so can "away on People, active on the actor list"; accepted, because no type, date or word is sent. No access log line for the derived state. A later `away_today` boolean on GET /api/actors is allowed, for every kind of away.

## As built
- All four readers work one way: the shop row they already fetch carries the switch, the zone and whether b968 is there (`presence.shopColumns`), and the leave statement is sent only when the switch is on. People and Home send it as one trip of their own.
