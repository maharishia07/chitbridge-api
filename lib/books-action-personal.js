'use strict';
/**
 * lib/books-action-personal.js — the personal body of a held pay run (PPL-68, people): names and pay inside books_action_step.body.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      isPersonal(kind, body) (THE ONE test "is this a pay run": an event whose kind, read by the writer's own reader lib/books-event-kind.kindOfBody, is pay_run: every spelling the events door takes) · storedBodyOf(kind, body) (a pay run in the one stored spelling) · retainOf(kind, body) and retainUntilOf(body) (period_to + 7 years, or a refusal) · hashOf(store, kind, body) (keyed, so a guessed paste cannot be checked offline) ·
 *           redactClosed(handle) (the closing step's own transaction) · seenBy(view, owner) (the ONE read gate: only the owner seat sees the body)
 *           figuresCut(view, actor) · refuseNoSight(actor) (the same place for a firm reader without cost sight: no amounts, lines or totals of somebody else's, and no review or approval)
 * CALLED BY lib/books-action.js (eventBodyOf, prepare, addStep, viewOf, withdrawEnded) · lib/books-approval.js (heldAmong: the owner-approves gate of the single door and the batch door)
 * FLOW      prepare ──▶ retain_until stored on the prepared row ──▶ the closing step ──▶ public.books_action_redact_closed() (migration b936) ──▶ body = the stub (totals and references only)
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * Needs b936 (retain_until + the functions); before it runs a held pay run is refused in words (schema.hasColumn), never a 500, and nothing personal is stored.
 */
const schema = require('./schema');
const canon = require('./canon');
const vault = require('./vaultcrypto');

const { kindOfBody, flatBody } = require('./books-event-kind');
const PAY_RUN = 'pay_run';

/** FW24-W01: is this request body a pay run. The kind is read by the event writer's own reader, so `kind:`, `event: 'pay_run'` and `event: { kind | type }` are one answer and a spelling the writer posts is never one the gate misses */
const isPersonal = (kind, body) => kind === 'event' && kindOfBody(body) === PAY_RUN;
/** a pay run as it is held: fields flat and `kind` named (what retain_until, the b936 stub and the owner's accept read); any other body is returned as it came */
const storedBodyOf = (kind, body) => (isPersonal(kind, body) ? flatBody(body, PAY_RUN) : body);
const refusal = (words) => Object.assign(new Error(words), { code: 'ACTION_BODY_INVALID', status: 422, words });

/** the day the body's people may go: period_to + 7 years (as the pay-run line table), as YYYY-MM-DD; the year rule is books-engines addYears (29 Feb into a common year is 28 Feb). A body with no real period_to is refused (never a default) and so is a database without b936 */
async function retainUntilOf(body) {
  const day = realDayOf(body.period_to);
  if (!day) throw refusal('A pay run needs the day its pay period ends (period_to). Nothing was held.');
  if (!(await schema.hasColumn('books_action_step', 'retain_until'))) throw Object.assign(refusal('Pay runs held for approval are not switched on for this database yet. Nothing was held.'), { code: 'BOOKS_ACTION_NOT_SWITCHED_ON', status: 503 });
  return require('./books-engines').addYears(day, 7);
}
/** the real calendar day of a typed period_to as YYYY-MM-DD, or null (the one calendar test: books-period isCalendarDay) */
const realDayOf = (given) => (require('./books-period').isCalendarDay(String(given)) ? String(given) : null);
/** what a prepare adds to its row: { retain_until } for a held pay run, nothing for any other action */
const retainOf = async (kind, body) => (isPersonal(kind, body) ? { retain_until: await retainUntilOf(body) } : {});
/** the action's hash: plain for every kind but a held pay run, whose people are a small guessable space: HMAC under the vault key (deterministic, so the repeat check and the review compare still match; fails closed without the key) */
function hashOf(store, kind, body) {
  const seen = JSON.parse(JSON.stringify({ store: String(store), kind, body }));
  return isPersonal(kind, body) ? vault.keyedActionHash(canon.hash(seen)) : canon.hash(seen);
}
/** close the personal bodies of this store's closed actions, in the caller's transaction: a failure fails the close (names are never left open); a no-op while b936 has not run (nothing personal can exist then) */
async function redactClosed(handle) {
  if (!(await schema.hasColumn('books_action_step', 'retain_until'))) return;
  await handle.query('SELECT public.books_action_redact_closed()');
}
/** the ONE read gate: a held pay run's body goes to the owner seat only; everyone else (preparer, firm, auditor, a response stored for replay) gets the view without it */
function seenBy(view, owner) {
  if (owner === true || !isPersonal(view.kind, view.body)) return view;
  return Object.assign({}, view, { body: null });
}
/** a firm reader without cost sight (`own_only`, books-approval ownOnly) reads what somebody else wrote without its amount, lines and totals, marked cost_hidden; what they wrote themselves is whole */
function figuresCut(view, actor) {
  if (!actor.own_only || (view.prepared && String(view.prepared.identity_id) === String(actor.identity_id))) return view;
  const body = view.body ? { narration: view.body.narration || null, date: view.body.date || null } : null;
  return Object.assign({}, view, { total_minor: null, currency: null, body, cost_hidden: true });
}
/** whoever may not see the figures cannot say they are right: no review and no approval, refused before anything is read or written */
function refuseNoSight(actor) {
  if (!actor.own_only) return;
  const words = "This client's owner approves. The access does not let the firm post it.";
  throw Object.assign(new Error(words), { code: 'ACTION_OWNER_ACCEPTS', status: 403, words });
}
module.exports = { isPersonal, storedBodyOf, retainUntilOf, retainOf, hashOf, redactClosed, seenBy, figuresCut, refuseNoSight };
