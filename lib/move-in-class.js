// @stage tested
// @stage-note [BOOKS · MOVE IN] the class an ambiguous Xero / QuickBooks account type lands under is the pack's default, shown as a switch.
'use strict';
/**
 * lib/move-in-class.js — THE CLASS CHOICE OF A MOVE-IN ACCOUNT (MOVEIN-DEPRECIATN-1, 15 Dec 2026).
 * OWNS      reading the pack's class choices (map.choicesFor) · the person's `group` answer, accepted only from the options offered · the contra-asset name hold · the switch the preview row carries
 * CALLED BY lib/move-in.js (the accounts planner)
 * FLOW      type ──▶ pack choices ──▶ (answer from the offered options | default | held for a pick) ──▶ the row carries { group, label, chosen }
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-accounting
 * RISK      money
 * ⭐ NOTHING HERE NAMES A CLASS: the pack decides the options and the default; an answer outside them is refused in words, never guessed.
 */
/** a ledger named like a contra-asset (accumulated depreciation, provision for depreciation) that arrives under a Depreciation type: it reduces a fixed asset, it is NOT an expense — held for the person's pick (MOVEIN-DEPRECIATN-1) */
const CONTRA_NAME = /accumulated|provision|\bacc\.? ?dep/i;
/** the class choice the pack offers for a source type ({ default, options:[{ group, label }] }), or null: an older pack has no choicesFor */
function classChoice(map, source, type) {
  return typeof map.choicesFor === 'function' ? map.choicesFor(source, type) : null;
}
/** the person's `group` answer for this row: one of the OFFERED classes or the row is refused in words; null when there is no answer */
function groupPick(row, choice, facts, deps) {
  const answer = row.answer;
  if (!answer || answer.action !== 'group') return null;
  if (answer.ref !== (facts.code || facts.name)) throw deps.badRequest('Line ' + row.line + ' is ' + (facts.code || facts.name) + ', not ' + answer.ref + ' — the file changed. Nothing was imported.');
  const option = choice && choice.options.find((item) => item.group === answer.value);
  if (!option) throw deps.badRequest('Line ' + row.line + ': "' + answer.value + '" is not one of the classes offered for ' + facts.what + '. Nothing was imported.');
  answer.used = true;
  return option.group;
}
/** does this row wait for the person's pick? no default for its type, or a contra-asset name under a type whose default is an expense */
function needsPick(choice, picked, name) {
  if (!choice || picked) return false;
  return choice.default == null || (choice.default === 'operating_expenses' && CONTRA_NAME.test(name));
}
/** the options as the row carries them, the class in force marked, so the preview paints ONE switch: [{ group, label, chosen }] */
function choiceRows(choice, key) {
  return choice ? choice.options.map((item) => ({ group: item.group, label: item.label, chosen: item.group === key })) : null;
}
/** the held row of an account whose class is the person's to pick: the choices and, for a contra-asset name, the likely side marked */
function holdForClass(deps, line, what, srcWord, type, choice, name, ref) {
  const contra = CONTRA_NAME.test(name) && choice.default === 'operating_expenses';
  const likely = contra ? 'non_current_assets' : null;
  const sentence = choice.unknown ? srcWord + ' type "' + type + '" is not one we know — pick the group it belongs under, or leave it and the account is not moved in.' : contra ? '"' + name + '" looks like accumulated depreciation, which reduces a fixed asset — pick its class (' + choice.options.map((item) => item.label).join(' or ') + ').' : srcWord + ' type "' + type + '" does not say which class it is — pick it (' + choice.options.map((item) => item.label).join(' or ') + ').';
  return deps.hold_(line, what, 'group', sentence, { choices: choiceRows(choice, likely), likely, ref: ref || name });
}
/** groups no unknown type may be sent to by a pick: the system parking group and overdraft (a pick there moves a control or the opening sign) */
const NEVER_PICKABLE = ['suspense', 'bank_overdraft'];
/**
 * the choice for a type NO map knows (MOVEIN-TYPE-NAMES-1: an unknown type asks, never skips, never guesses): the chart's own plain groups, default null so nothing lands unasked.
 * A group that holds a role ledger (debtors, creditors, GST, retained earnings ...) is a control home and is NOT offered: a plain ledger there would be summed into it. Ordered by nature, then name.
 */
function unknownTypeChoice(chart) {
  const control = new Set(Array.from(chart.byRole.values()).map((ledger) => String(ledger.parent_id)));
  const order = ['asset', 'liability', 'equity', 'income', 'expense'];
  const groups = (chart.pack.groups || []).filter((g) => {
    const row = chart.groupRows.get(g.code);
    return row && !control.has(String(row.account_id)) && !NEVER_PICKABLE.includes(g.code) && order.includes(g.nature);
  });
  groups.sort((a, b) => order.indexOf(a.nature) - order.indexOf(b.nature) || String(a.name).localeCompare(String(b.name)));
  return { default: null, unknown: true, options: groups.map((g) => ({ group: g.code, label: g.name })) };
}
/** the choice a source type carries: the pack's own, else (a non-blank type no map knows) the chart's plain groups to ASK from, else null (a blank type stays a skip) */
function choiceFor(map, source, type, chart) {
  const known = classChoice(map, source, type);
  if (known) return known;
  return String(type || '').trim() && !map.groupFor(source, type) ? unknownTypeChoice(chart) : null;
}
module.exports = { choiceFor, unknownTypeChoice, CONTRA_NAME, classChoice, groupPick, needsPick, choiceRows, holdForClass };
