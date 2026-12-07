'use strict';
/**
 * lib/books-action-personal.js — the personal body of a held pay run (PPL-68, people): names and pay inside books_action_step.body.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      isPersonal(kind, body) (a held pay run: the POSITIVE test body.kind === 'pay_run') · retainOf(kind, body) / retainUntilOf(body) (period_to + 7 years, or a refusal) · hashOf(store, kind, body) (keyed, so a guessed paste cannot be checked offline) ·
 *           redactClosed(handle) (the closing step's own transaction) · seenBy(view, owner) (the ONE read gate: only the owner seat sees the body)
 * CALLED BY lib/books-action.js (prepare, addStep, viewOf, withdrawEnded)
 * FLOW      prepare ──▶ retain_until stored on the prepared row ──▶ the closing step ──▶ public.books_action_redact_closed() (migration b936) ──▶ body = the stub (totals and references only)
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * Needs b936 (retain_until + the functions); before it runs a held pay run is refused in words (schema.hasColumn), never a 500, and nothing personal is stored.
 */
const schema = require('./schema');
const canon = require('./canon');
const vault = require('./vaultcrypto');

const isPersonal = (kind, body) => kind === 'event' && !!body && body.kind === 'pay_run';
const refusal = (words) => Object.assign(new Error(words), { code: 'ACTION_BODY_INVALID', status: 422, words });

/** the day the body's people may go: period_to + 7 years (as pay_run_line), as YYYY-MM-DD; 29 Feb into a common year is 28 Feb (books-pack addYears' rule). A body with no real period_to is refused (never a default) and so is a database without b936 */
async function retainUntilOf(body) {
  const day = realDayOf(body.period_to);
  if (!day) throw refusal('A pay run needs the day its pay period ends (period_to). Nothing was held.');
  if (!(await schema.hasColumn('books_action_step', 'retain_until'))) throw Object.assign(refusal('Pay runs held for approval are not switched on for this shop's database yet. Nothing was held.'), { code: 'BOOKS_ACTION_NOT_SWITCHED_ON', status: 503 });
  const later = String(Number(day.slice(0, 4)) + 7) + day.slice(4);
  return later.endsWith('-02-29') ? later.slice(0, 8) + '28' : later;
}
/** the real calendar day of a typed period_to as YYYY-MM-DD, or null (the one calendar test: books-period dateGiven; its refusal is turned into null here) */
function realDayOf(given) {
  if (!/^d{4}-d{2}-d{2}$/.test(String(given))) return null;
  try {
    return require('./books-period').dateGiven(given, 'period_to', null);
  } catch (notADay) {
    return null; /* not a real day: the caller refuses in words */
  }
}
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
module.exports = { isPersonal, retainUntilOf, retainOf, hashOf, redactClosed, seenBy };
