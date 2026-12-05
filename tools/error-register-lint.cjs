'use strict';
/*
 * OWNS      the two register lints of the ERROR ROUND (Athi 5 Dec 2026, docs SPEC-ERROR-ROUND.md): whyLint (the shopkeeper sentence) and fixLint (the `fix` field), and the one reading of a `fix` cell of docs/ERROR-CODES.md.
 * CALLED BY tools/error-codes.cjs --check (circle codes are forced, other codes are ratcheted) · lib/problem.js (fixOfCell, the body's `fix`).
 * ONE DEFINITION: the rules are the ones toolset/coverage/error-capture.cjs (docs repo) names whyLint / fixLint; that file should require THIS module (CB_ERR_API_DIR/tools/error-register-lint.cjs) instead of its copy.
 *   fixLint is stricter than the docs copy in two places only: an action id must be one of the seven, and `who` must be one of owner | partner | firm | admin.
 * CELL      the `fix` column of docs/ERROR-CODES.md: `-` (none written) | `action:<id>[:<who>] ~ <label>` | `link:<site path> ~ <label>` | `none ~ <label>`.
 */
const FIX_ACTIONS = ['ask-owner', 'open-blocker', 'fix-field', 'refresh', 'retry', 'retry-after', 'signin'];
const FIX_WHO = ['owner', 'partner', 'firm', 'admin'];
const FIX_KINDS = ['action', 'link', 'none'];
const NO_FIX = '-';
const JARGON = /(^|[^A-Za-z])(HTTP|JSON|payload|endpoint|null|undefined|uuid|stack|exception|SQL|header|token)([^A-Za-z]|$)|(^|[^0-9])[45][0-9][0-9]([^0-9]|$)|[A-Z]{3,}_[A-Z_]{2,}/;

/** the sentence is there, 4 to 30 words, ends like a sentence, is not a generic line, uses shop words (no code names or tech words). '' when ok, else the reason. */
function whyLint(row) {
  const text = String(row.shopkeeper || '').trim();
  const words = text ? text.split(/ +/).length : 0;
  if (!text) return 'missing';
  if (words < 4) return 'too short';
  if (words > 30) return 'too long';
  if (!/[.?!]$/.test(text)) return 'not a sentence';
  if (/^(something went wrong|please try again|request failed|not allowed|error|forbidden|bad request)/i.test(text)) return 'generic';
  if (text === row.title || text === row.hint) return 'repeats title or hint';
  if (JARGON.test(text)) return 'tech word';
  return '';
}

/** fix = { action:<id> | link:<site path> | none:true, label:<1-8 words>, who? }; exactly one of the three kinds. '' when ok, else the reason. */
function fixLint(fix) {
  if (!fix || typeof fix !== 'object') return 'missing';
  const kinds = FIX_KINDS.filter((kind) => fix[kind]);
  if (kinds.length !== 1) return 'need exactly one of action, link, none';
  const label = String(fix.label || '').trim();
  const words = label ? label.split(/ +/).length : 0;
  if (!words || words > 8) return 'label must be 1 to 8 words';
  if (fix.link && !/^[/#][^\s]*$/.test(fix.link)) return 'link must be a site path';
  if (fix.action && !FIX_ACTIONS.includes(fix.action)) return 'action must be one of ' + FIX_ACTIONS.join(', ');
  if (fix.none && fix.none !== true) return 'none must be true';
  if (fix.who !== undefined && (!fix.action || !FIX_WHO.includes(fix.who))) return 'who is owner, partner, firm or admin, and only on an action';
  if (fix.action === 'ask-owner' && !fix.who) return 'ask-owner names who';
  return '';
}

/** fixOfCell(text) → the fix object of a table cell, null for `-`, or { bad: sentence } for a cell that does not read */
function fixOfCell(text) {
  const cell = String(text === undefined ? NO_FIX : text).trim();
  if (cell === NO_FIX || cell === '') return null;
  const at = cell.indexOf(' ~ ');
  if (at < 0) return { bad: 'a fix cell reads `kind ~ label`' };
  const head = cell.slice(0, at);
  const label = cell.slice(at + 3).trim();
  if (head === 'none') return { none: true, label };
  if (head.startsWith('link:')) return { link: head.slice(5), label };
  if (head.startsWith('action:')) {
    const [id, who] = head.slice(7).split(':');
    return who ? { action: id, who, label } : { action: id, label };
  }
  return { bad: 'a fix cell starts with action:, link: or none' };
}

module.exports = { whyLint, fixLint, fixOfCell, FIX_ACTIONS, FIX_WHO, FIX_KINDS, NO_FIX };
