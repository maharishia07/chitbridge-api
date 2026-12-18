'use strict';
/**
 * CARD 08-crm/followups
 * crm-followup-input.js — the pure steps of lib/crm-followups.js, split out so that file stays under its size row and each function stays small (READ-GUARD; moved byte for byte where it was a block).
 * OWNER     cb-crm
 * RISK      plain
 * OWNS      refusal (the one error the follow-up store throws) · trimText · interactionFields (a typed interaction, checked) · tallyByAssignee (the sweep's per-person count) · staleRefusal (the Undo's stale answer) · ringsAgain (a patch that puts the bell back)
 * CALLED BY lib/crm-followups.js (re-exports refusal as bad) · tests/crm-followup-input.test.cjs
 * FLOW      a typed body ──▶ interactionFields(body, kinds) → { kind, direction, body, at } | a refusal with its words · the sweep's due rows ──▶ tallyByAssignee(rows, lateOf) → Map(person → { today, late, ids })
 */

/** the error a follow-up writer throws: its words, an http status (400 unless given) and an optional code the route answers on */
function refusal(msg, status, code) {
  const e = new Error(msg);
  e.status = status || 400;
  if (code) e.code = code;
  return e;
}
/** one line of text: blanks folded, trimmed, cut at maxLen */
const trimText = (value, maxLen) =>
  String(value == null ? '' : value)
    .trim()
    .replace(/[ \t]+/g, ' ')
    .slice(0, maxLen);

/** the direction of an interaction: a note has none; a call, visit or message is in or out */
function directionOf(input, kind) {
  if (kind === 'note') return null;
  const asked = input.direction == null || input.direction === '' ? null : String(input.direction).toLowerCase();
  if (asked !== 'in' && asked !== 'out') throw refusal('Direction is in or out.');
  return asked;
}
/** when it happened: now, or the time typed (never unreadable, never more than a day ahead) */
function happenedAt(input) {
  if (!input.at) return require('./shop-clock').now();
  const time = Date.parse(input.at);
  if (!isFinite(time)) throw refusal('When did it happen?');
  if (time > require('./shop-clock').nowMs() + 86400000) throw refusal('That is in the future.');
  return new Date(time);
}
/** interactionFields(input, kinds) → { kind, direction, body, at } of a typed interaction, or a refusal in words */
function interactionFields(input, kinds) {
  const typed = input || {};
  const kind = String(typed.kind || '').toLowerCase();
  if (kinds.indexOf(kind) < 0) throw refusal('Kind is call, visit, message or note.');
  const direction = directionOf(typed, kind);
  const body = trimText(typed.body, 2000);
  if (!body) throw refusal('Write one line about it.');
  return { kind, direction, body, at: happenedAt(typed) };
}

/** the sweep's due rows counted per person (the Unassigned bucket is the key ''): Map(who → { today, late, ids[] }); lateOf(row) says whether a row is late */
function tallyByAssignee(rows, lateOf) {
  const lookup = new Map();
  for (const row of rows) {
    const key = String(row.assignee_user_id || ''),
      entry = lookup.get(key) || { today: 0, late: 0, ids: [] };
    if (lateOf(row)) entry.late++;
    else entry.today++;
    entry.ids.push(row.followup_id);
    lookup.set(key, entry);
  }
  return lookup;
}
/** the 409 an Undo answers when someone moved some of its follow-ups since the hand-over */
function staleRefusal(count) {
  return refusal('Someone has moved ' + (count === 1 ? 'a follow-up' : count + ' follow-ups') + ' since the hand-over, so nothing was put back. Look at the list again.', 409, 'STALE_FOLLOWUP');
}
/** a patch that puts the follow-up back on the bell: a snooze (a new day), or a reopen */
const ringsAgain = (snoozed, body) => snoozed || ('done' in body && !body.done);

module.exports = { refusal, trimText, interactionFields, tallyByAssignee, staleRefusal, ringsAgain };
