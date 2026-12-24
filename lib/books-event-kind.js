'use strict';
/**
 * lib/books-event-kind.js — THE ONE READER of the kind an events body names (FW24-W01, 24 Dec 2026).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      innerOf(payload) (the `event` object of a body, or null) · kindOf(payload, inner) (the kind, by every spelling the events door takes) · kindOfBody(input) (both, for a caller that holds only the body) ·
 *           flatBody(input, kind) (the same body in the one stored spelling: fields flat, `kind` named, no `event` key).
 * CALLED BY lib/books-manual.js eventOf (the writer and the preview) · lib/books-action-personal.js isPersonal and storedBodyOf (is this a pay run: the approval gate, the held body's privacy rules)
 * FLOW      request body ──▶ kindOfBody ──▶ the writer builds BUILD[kind] · the approval gate asks isPersonal: ONE reading, so the gate and the writer can never name two kinds for one body
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * WHY: the gate read `body.kind` while the writer also took `event: 'pay_run'` and `event: { kind | type }`, so a pay run spelled the other way posted past the owner's approval. A new spelling is added HERE or nowhere.
 */

/** the inner event of a body: `event` when it is an object, else null (a string `event` is the kind itself) */
const innerOf = (payload) => (payload && payload.event && typeof payload.event === 'object' ? payload.event : null);

/** the entry kind a body names: the inner event's kind or type, else a string event, else its kind; '' when it names none */
const kindOf = (payload, inner) => String((inner && (inner.kind || inner.type)) || (typeof payload.event === 'string' ? payload.event : '') || payload.kind || '').trim();

/** the kind of a whole body, however it is spelled; '' for a body that is not an object or names none */
function kindOfBody(input) {
  const payload = input && typeof input === 'object' ? input : {};
  return kindOf(payload, innerOf(payload));
}

/** the body in the one stored spelling: the inner event's fields over the outer ones (the writer's own merge), `kind` named, no `event` key */
function flatBody(input, kind) {
  const flat = Object.assign({}, input, innerOf(input), { kind });
  delete flat.event;
  return flat;
}

module.exports = { innerOf, kindOf, kindOfBody, flatBody };
