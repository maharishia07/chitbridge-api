'use strict';
/**
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * lib/move-in-merge.js — WHEN A SOURCE ACCOUNT MAY BE MERGED ONTO A LEDGER WE ALREADY HAVE, and the line that says so (MOVEIN-ROUNDING-1217; split out of lib/move-in.js, whose size row may not grow).
 * OWNER     cb-connect (with cb-accounting)
 * RISK      money
 * OWNS      apart(ctx, role, facts, target) (THE one question: must their account stay apart from this ledger) · sameKind(ctx, type, target) (their TYPE and our ledger are the same kind of account: the one test a merge onto an existing ledger must pass) · controlTaken(ctx, role, target) (a second receivable / payable account of their chart is its OWN ledger, never the first one again) · mergeNotes(rows, srcWord) (every merge, their code → our ledger, said in the summary)
 * CALLED BY lib/move-in.js (sameLedger_ in the accounts planner; applyAccounts_)
 * MIN fail-closed: a merge that does not fit is refused (kept apart as its own ledger), never forced.
 * FLOW      their account (type, code, name) ──▶ the ledger the NAME or ROLE points at ──▶ sameKind? ──no──▶ added as its own ledger under their type · controlTaken? ──yes──▶ its own ledger in the control's group
 * ⭐ Their Rounding is a LIABILITY in some Xero books, our Rounding is an expense: merged by name, a liability balance lands in the profit and loss (xero1 92.14, xero2 up to 10.92 a quarter, xero3 5.00 into retained earnings).
 *    The kind is the pack's own `nature` (asset · liability · equity · income · expense) of the group their type lands in, against the nature of the ledger: nothing here names a class or a country.
 */
const classChoice = require('./move-in-class');
const CONTROL_ROLES = ['debtors', 'creditors'];
/** the nature (asset · liability · equity · income · expense) of the group their TYPE lands in under this pack, or null when the type has no single home (held for the person's pick, or no group): then the old merge stands */
function typeNature(ctx, type) {
  const choice = classChoice.classChoice(ctx.map, ctx.source, type),
    key = (choice && choice.default) || ctx.map.groupFor(ctx.source, type),
    group = key && ((ctx.index.pack.groups || []).find((item) => item.code === key) || null);
  return group && group.nature ? group.nature : null;
}
/** is their account of this TYPE the same kind of account as the ledger? true when either side is not known (no new refusal without evidence) */
function sameKind(ctx, type, target) {
  const nature = typeNature(ctx, type);
  return !nature || !target.nature || nature === target.nature;
}
/** their second receivable / payable account (another code, or the ledger already taken by an earlier row of this file): its own ledger, so each of their ledgers keeps its own balance */
function controlTaken(ctx, role, facts, target) {
  if (!CONTROL_ROLES.includes(role)) return false;
  const other = facts.code && target.source_code && String(target.source_code).toUpperCase() !== String(facts.code).toUpperCase();
  return !!(other || ctx.claimed.has(target.account_id));
}
/** must their account stay APART from this ledger (its own ledger is added): another kind, their second control account, or a customer's own account called Suspense (ours holds the move-in difference and must be nil to close the year: MOVEIN-BAS-1217 D) */
const apart = (ctx, role, facts, target) => !sameKind(ctx, facts.type, target) || controlTaken(ctx, role, facts, target) || (!role && target.role === 'suspense');
/** one sentence per merge of an accounts file: their code and name → our ledger (the accountant reads what was joined) */
function mergeNotes(rows, srcWord) {
  const merged = rows.filter((item) => item.action === 'merge' && item.data);
  return merged.map((item) => srcWord + (item.data.source_code ? ' ' + item.data.source_code : '') + ' "' + item.what + '" → your ' + item.data.code + ' (merged onto the ledger you already had).');
}
module.exports = { CONTROL_ROLES, apart, sameKind, controlTaken, mergeNotes, typeNature };
