/**
 * books-return-notes.js — the words and pickers a tax return answer carries, split out of books-period.js (whose size row may not grow)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      openedPeriod · entriesReader (which period the page opens on) · settledNoteOf(movements) (the one sentence about the period's own set-off and tax payment entries left out of the boxes) · notesOf(answer, movements, formId, groundWords?) (the basis line for a BAS, the engine's notes, that sentence, then the cash-basis ground words: CTRY-149, books-cash-ground.noteWords) · withPickers(out, returnsDef) (VAT201: the pack's own tables for the pickers) · noReturnRefusal(pack) (the refusal for a pack with no return of its own) · namedPeriod(periods, asked) (the period NAMED in the ask, null when none, the 422 RETURN_PERIOD_UNKNOWN refusal when the table does not list it)
 * CALLED BY lib/books-period.js taxReturn (the return read) and choosePeriod (the period the read answers)
 * FLOW      the engine's answer + the movements' leftOut count ──▶ notesOf ──▶ the answer's notes; the pack's returns definition ──▶ withPickers ──▶ the answer's pickers
 * CARD      14-accounting/README
 * Nothing is worked out here: words and the pack's own tables, carried as they are.
 */
'use strict';
/** the one sentence the return carries when the period's own set-off / tax payment entries were left out of its boxes (W2-BOOKS) */
const settledNoteOf = (movements) =>
  movements.leftOut
    ? [
        "The period's own set-off and tax payment entries (" +
          movements.leftOut +
          ') are left out of the boxes: they settle the tax, they are not sales or purchases.'
      ]
    : [];
/** P1-7 CTRY-87: what the BAS is READ on, said first among its notes: GST is accounted for in the period of the invoice or the payment, whichever comes first (ATO non-cash basis); a cash-basis BAS (GST Act s.29-5) is not built, and a per-shop basis waits for the accountant */
/** the return's notes: the basis line for a BAS, then the engine's, then the one about the entries left out */
const notesOf = (answer, movements, formId, groundWords) => (formId === 'BAS' ? [require('./books-return-tax-basis').sentenceOf(answer.tax_basis)] : []).concat(answer.notes || [], movements.asks || [], settledNoteOf(movements), groundWords || []);
/** the pack's own period choices as the picker's rows (value, label, frequency, stagger), the pack's data carried as it is (W-51) */
const choicesOf = (returnsDef) => (returnsDef.periodChoices || []).map((c) => ({ value: String(c.value), label: c.label, frequency: c.frequency, stagger: c.stagger == null ? null : String(c.stagger) }));
/** VAT201 carries the pack's own tables for the pickers: the seven Emirates, the four FTA staggers; any other form whose pack names period choices carries them as period_choices, so the page asks what the pack offers (W-51: by the form, never a country name) */
function withPickers(out, returnsDef) {
  if (returnsDef.id === 'VAT201') {
    out.emirates = returnsDef.emirates || [];
    out.staggers = returnsDef.staggers || {};
  } else if (Array.isArray(returnsDef.periodChoices) && returnsDef.periodChoices.length) out.period_choices = choicesOf(returnsDef);
  return out;
}
/** the refusal for a pack with no return of its own: India reads its returns from the rail, any other pack has none yet */
function noReturnRefusal(pack) {
  const e = require('./books-period').refuse(
    pack.id === 'IN'
      ? "India's GSTR-1 and GSTR-3B are read from the frozen invoices on the rail (GET /api/tax/gstr), not from the ledgers."
      : 'No return is built for the ' + pack.id + ' pack yet.',
    'RETURN_FROM_RAIL'
  );
  e.pack = pack.id;
  return e;
}
/** booksfix2-1224 (GET /returns?period=2026-12&frequency=quarterly answered 2026-Q1 with no word): the period NAMED in the ask → that period of the table · null when none was named · a refusal (422 RETURN_PERIOD_UNKNOWN, the code the page already reads) when the table does not list it: never another period in its place. The id is said back only in the shape a period id has. */
function namedPeriod(periods, asked) {
  const want = String(asked == null ? '' : asked).trim(), found = want ? periods.find((item) => item.period === want) : null;
  if (!want || found) return found || null;
  throw require('./books-period').refuse((/^[A-Za-z0-9/-]{1,24}$/.test(want) ? want : 'That period') + " is not one of this business's return periods, so no return was read for it. Pick a period from the list.", 'RETURN_PERIOD_UNKNOWN');
}
/** of these periods: the first that has entries, and every one with none */
async function sortByEntries(open, hasEntries) {
  let first = null;
  const empty = [];
  for (const item of open) {
    if (!(await hasEntries(item))) empty.push(item);
    else first = first || item;
  }
  return { first, empty };
}
const endedOpen = (periods) => periods.filter((item) => item.ended && !item.closed && !item.before_books && item.state !== undefined);
const namedEmpty = (empty) => (empty.length ? { period: empty[0].period, label: empty.map((item) => item.label).join(', '), count: empty.length } : null);
/** the period the page opens on. Nothing named: the first ended, still-open one that HAS entries, else the running one; every ended, open one with none stays named (late_empty) */
async function openedPeriod(periods, query, onDay, shopDay, hasEntries) {
  const period = require('./books-period').choosePeriod(periods, query, onDay, shopDay);
  const running = !(query && query.period) && !onDay && periods.find((item) => item.start <= shopDay && shopDay <= item.end);
  if (!running || !period || !period.ended) return { period, lateEmpty: null };
  const open = endedOpen(periods), { first, empty } = await sortByEntries(open.length ? open : [period], hasEntries);
  return { period: first || running, lateEmpty: namedEmpty(empty) };
}
/** has a period any entry at all */
const entriesReader = (handle, entity, ctx) => async (item) => !!(await require('./books-period').movementsBetween(handle, entity, ctx, item.start, item.end)).rows.length;
module.exports = { openedPeriod, entriesReader, settledNoteOf, notesOf, withPickers, noReturnRefusal, namedPeriod };
