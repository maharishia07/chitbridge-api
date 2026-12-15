/**
 * lib/books-reason.js — THE ONE WAY A REASON IS KEPT AND READ BACK (ACC-210, stage 2): trimmed, cut at ONE length, joined to its words with " — ", split again at the FIRST " — " only.
 * OWNER     cb-accounting
 * RISK      money (what the books keep of why a closed period was opened again)
 * OWNS      MAX_REASON · tooLongWords · keep(raw, refuse, code) · joinWords(head, reason) · splitWords(text) · closeWords(base, reopenedFor) · reopenReasonOf(event) · reversalWhy(narration)
 * CALLED BY lib/books-year-reopen.js · lib/books.js (setPeriod · closeYear; reversalWhy re-exported) · lib/books-year-past.js (judge) · lib/books-month-advice.js (lockTrailOf) · lib/bank-rec-reopen.js (the same 500)
 * FLOW      a typed reason ──▶ keep ──▶ { text, cut } ──▶ joinWords into the change-log `new` / the month's reason ──▶ splitWords reads it back whole (a reason that itself holds " — " survives)
 * CARD      14-accounting/README
 * No migration: the words stay where they are today (books_change_log.new, fiscal_period.reason). The column (design docs/critique/L1-ACC-210.md, step 2) waits for the owner's yes.
 */
'use strict';

const SEPARATOR = ' — ';
/** the one length of a reason (the bank sign-off door already refused above it) */
const MAX_REASON = 500;
/** what a year's NEW close row says before the reopen's reason (a reason is last, so a reason holding this text still reads whole) */
const REOPENED_FOR = '; reopened for: ';

/** the refusal's words, both numbers in them: a person's reason is never cut (counted as JavaScript counts a string, the same as the page's counter) */
const tooLongWords = (length) => 'The reason is ' + length + ' characters, ' + MAX_REASON + ' fit: shorten it.';

/**
 * keep(raw, refuse, code) → { text, length }: trimmed (blank or only spaces = no reason, text null), NEVER cut. Over MAX_REASON characters after the trim (JavaScript .length: exactly 500 fits, 501 does not)
 * it throws refuse(tooLongWords, code) — the door's own refuser and the code it uses for a blank reason — before the caller writes anything.
 */
function keep(raw, refuse, code) {
  const text = String(raw == null ? '' : raw).trim();
  if (text.length > MAX_REASON) throw (refuse || ((words, why) => Object.assign(new Error(words), { code: why })))(tooLongWords(text.length), code);
  return { text: text || null, length: text.length };
}

/** head, or head + " — " + reason: the one form the change log and the month's reason use */
const joinWords = (head, reason) => (reason ? head + SEPARATOR + reason : head);

/** the words back as { head, reason }: split at the FIRST " — " only, so a reason that holds " — " comes back whole; no separator = no reason */
function splitWords(text) {
  const words = String(text == null ? '' : text);
  const at = words.indexOf(SEPARATOR);
  return at < 0 ? { head: words, reason: null } : { head: words.slice(0, at), reason: words.slice(at + SEPARATOR.length) };
}

/** a year's close row: the base words, and — when the year was reopened since its last close — the reopen's reason (D8: the reopen comment is the reason on the new close version) */
const closeWords = (base, reopenedFor) => (reopenedFor ? base + REOPENED_FOR + reopenedFor : base);

/** the reason of a year_reopened change-log event (its `new` is "open — <reason>"), or null for any other event or none */
const reopenReasonOf = (event) => (event && event.field === 'year_reopened' ? splitWords(event.new).reason : null);

/** the reason a reversal was made, read back from the narration writeReversal composed ('Reversal of <no> — <reason>') — one writer, one reader; any other text answers itself */
function reversalWhy(narration) {
  const text = String(narration || ''),
    said = splitWords(text);
  return text.startsWith('Reversal of ') && said.reason !== null && said.head.length > 0 ? said.reason : text || null;
}

module.exports = { tooLongWords, MAX_REASON, REOPENED_FOR, keep, joinWords, splitWords, closeWords, reopenReasonOf, reversalWhy };
