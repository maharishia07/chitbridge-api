'use strict';
/*
 * error-register-lint.cjs — the sentence lint and the next-step lint of the error register
 * OWNER     cb-api
 * OWNS      the two register lints of the ERROR ROUND (the owner 5 Dec 2026, docs SPEC-ERROR-ROUND.md): whyLint (the shopkeeper sentence) and fixLint (the `fix` field), and the one reading of a `fix` cell of docs/ERROR-CODES.md.
 * CALLED BY tools/error-codes.cjs --check (circle codes are forced, other codes are ratcheted) · tests/error-register-lint.test.cjs.
 * FLOW      a table cell ──▶ fixOfCell ──▶ {action|link|none, label, who} ──▶ fixLint says '' or why not; a row ──▶ whyLint says '' or why not.
 * CARD      28-platform-and-operations/api-standard
 * ONE DEFINITION: the rules are the ones toolset/coverage/error-capture.cjs (docs repo) names whyLint / fixLint; that file should require THIS module (CB_ERR_API_DIR/tools/error-register-lint.cjs) instead of its copy.
 *   fixLint is stricter than the docs copy in two places only: an action id must be one of the seven, and `who` must be one of owner | partner | firm | admin.
 * CELL      the `fix` column of docs/ERROR-CODES.md: `-` (none written) | `action:<id>[:<who>] ~ <label>` | `link:<site path> ~ <label>` | `none ~ <label>` | `none` (nothing to do, the card shows nothing).
 */
const FIX_ACTIONS = ['ask-owner', 'open-blocker', 'fix-field', 'refresh', 'retry', 'retry-after', 'signin'];
const FIX_WHO = ['owner', 'partner', 'firm', 'admin'];
const FIX_KINDS = ['action', 'link', 'none'];
const NO_FIX = '-';
/** the stand-in labels the first draft used when it knew no better; a circle code names its own next step instead */
const PLACEHOLDER_LABELS = ['Fix what the message names', 'Open the item that blocks'];
const GENERIC_START = /^(something went wrong|please try again|request failed|not allowed|error|forbidden|bad request)/i;
const JARGON = /(^|[^A-Za-z])(HTTP|JSON|payload|endpoint|null|undefined|uuid|stack|exception|SQL|header|token)([^A-Za-z]|$)|(^|[^0-9])[45][0-9][0-9]([^0-9]|$)|[A-Z]{3,}_[A-Z_]{2,}/;

const wordCount = (text) => (text ? text.split(/ +/).length : 0);

/** the sentence is there, 4 to 30 words, ends like a sentence, is not a generic line, uses shop words (no code names or tech words). '' when ok, else the reason. */
function whyLint(row) {
  const text = String(row.shopkeeper || '').trim();
  const words = wordCount(text);
  if (!text) return 'missing';
  if (words < 4) return 'too short';
  if (words > 30) return 'too long';
  if (!/[.?!]$/.test(text)) return 'not a sentence';
  if (GENERIC_START.test(text)) return 'generic';
  if (text === row.title || text === row.hint) return 'repeats title or hint';
  if (JARGON.test(text)) return 'tech word';
  return '';
}

/** the label of a next step: 1 to 8 words; only a deliberate `none` may have none (nothing to do, the card shows nothing). '' when it reads */
function labelProblem(step) {
  const words = wordCount(String(step.label || '').trim());
  const silentNone = step.none && !words;
  return silentNone || (words && words <= 8) ? '' : 'label must be 1 to 8 words';
}

/** the label, the link and the id of a next step: '' when they read, else the reason */
function partsProblem(step) {
  const labelBad = labelProblem(step);
  if (labelBad) return labelBad;
  if (step.link && !/^[/#]\S*$/.test(step.link)) return 'link must be a site path';
  if (step.action && !FIX_ACTIONS.includes(step.action)) return 'action must be one of ' + FIX_ACTIONS.join(', ');
  if (step.none && step.none !== true) return 'none must be true';
  return '';
}

/** the seat a next step names: '' when it reads, else the reason */
function seatProblem(step) {
  if (step.who !== undefined && (!step.action || !FIX_WHO.includes(step.who))) return 'who is owner, partner, firm or admin, and only on an action';
  if (step.action === 'ask-owner' && !step.who) return 'ask-owner names who';
  return '';
}

/** step = { action:<id> | link:<site path> | none:true, label:<1-8 words>, who? }; exactly one of the three kinds. '' when ok, else the reason. */
function fixLint(step) {
  if (!step || typeof step !== 'object') return 'missing';
  if (FIX_KINDS.filter((kind) => step[kind]).length !== 1) return 'need exactly one of action, link, none';
  return partsProblem(step) || seatProblem(step);
}

/** fixOfCell(text) → the fix object of a table cell, null for `-`, or { bad: sentence } for a cell that does not read */
function fixOfCell(text) {
  const cell = String(text === undefined ? NO_FIX : text).trim();
  if (cell === NO_FIX || cell === '') return null;
  if (cell === 'none') return { none: true, label: '' };
  const at = cell.indexOf(' ~ ');
  if (at < 0) return { bad: 'a fix cell reads `kind ~ label`' };
  const head = cell.slice(0, at);
  const label = cell.slice(at + 3).trim();
  if (head === 'none') return { none: true, label };
  if (head.startsWith('link:')) return { link: head.slice(5), label };
  if (!head.startsWith('action:')) return { bad: 'a fix cell starts with action:, link: or none' };
  const [action, seat] = head.slice(7).split(':');
  return seat ? { action, who: seat, label } : { action, label };
}

module.exports = { PLACEHOLDER_LABELS, whyLint, fixLint, fixOfCell, FIX_ACTIONS, FIX_WHO, FIX_KINDS, NO_FIX };
