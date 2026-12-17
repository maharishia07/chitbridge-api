'use strict';
/**
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * lib/move-in-unnamed.js — WHERE AN OPENING CUSTOMERS / SUPPLIERS BALANCE WITH NO NAMED PARTY LIVES (MOVEIN-OPENING-CTRL-1217; split out of lib/move-in.js, whose size row may not grow).
 * OWNER     cb-accounting (with cb-connect)
 * RISK      money
 * OWNS      tbRow(chart, role, balance, currency) (the trial balance's Customers / Suppliers control line → an `add` row on the "owed, not named" ledger of that side; a new ledger when the shop has none) · ensureLedgers(handle, entity, adds, ctx) (makes that ledger once, through books.addAccount) · transferRows(handle, entity, planned, ctx) (the counter lines that move a named bill out of it) · previewDifference(minor, rows) (the dry run's Suspense with the not-yet-made ledger counted)
 * CALLED BY lib/move-in.js (trial_balance planner · applyOpening_ · previewSuspense)
 * MIN fail-closed: nothing here guesses a ledger — no control in the chart, no unnamed ledger made and nothing moved (the old path: the line waits in Suspense).
 * FLOW      TB control line ──▶ Cr/Dr on the side's unnamed ledger (books-unnamed-owed's own ledger, made here when absent) ──▶ later named bills: Cr control with party + Dr unnamed, so control + unnamed stay the books' figure and nothing is counted twice
 * ⭐ Suspense is the move-in difference and must be nil to close the year. The control ledger takes a line only with a party (the books refuse one without), so the party-less balance is the unnamed ledger's.
 *    ONE reader of the standing stays books-unnamed-owed (+ books-dues.unnamedNets); this file only writes the opening into it.
 */
const moneyOps = require('./books-money-ops');
const Owed = require('./books-unnamed-owed');
const NAME_OF = { creditors: 'Trade Payables', debtors: 'Trade Receivables' };
/** the "owed, not named" ledger of a side in the chart rows, or null */
const ledgerOf = (chartRows, role) => Owed.unnamedLedgersOf(chartRows)[role][0] || null;
/** the TB's control line → { data } of an `add` row: the ledger it opens on (code null + unnamed_new when it is still to be made), or null when the chart has no such control */
function tbRow(chartRows, role, balance) {
  const control = chartRows.find((item) => item.role === role && !item.is_group);
  if (!control || control.parent_id == null || !balance) return null;
  const found = ledgerOf(chartRows, role);
  return { code: found ? found.code : null, name: found ? found.name : NAME_OF[role], unnamed_side: role, unnamed_new: !found, dr_minor: balance > 0 ? balance : 0, cr_minor: balance < 0 ? -balance : 0 };
}
/** make the side's ledger once (an add row says unnamed_new), under the control's own group, and write its code into the row; a refusal stops the file in the books' words */
async function ensureLedgers(handle, entity, adds, ctx) {
  for (const item of adds.filter((x) => x.data && x.data.unnamed_new)) {
    const role = item.data.unnamed_side,
      chart = ctx.world.chart,
      have = ledgerOf(chart, role);
    if (have) { item.data.code = have.code; continue; }
    const control = chart.find((x) => x.role === role && !x.is_group);
    const made = await require('./books').addAccount(handle, entity, { name: NAME_OF[role], parent_id: control.parent_id, by: ctx.by || null }, { chart, setting: ctx.setting });
    item.data.code = made.code;
  }
}
/** the dry run leaves the not-yet-made ledger's lines out; its Suspense is the engine's figure (+ credit) with those lines counted back in */
function previewDifference(differenceMinor, rows, currency) {
  const left = rows.filter((x) => x.data && x.data.unnamed_new);
  return left.reduce((sum, x) => moneyOps.addMinor(sum, moneyOps.diffMinor(x.data.dr_minor, x.data.cr_minor, currency), currency), differenceMinor);
}
/** a named bills file onto a side that has an unnamed balance: Dr (payable) / Cr (receivable) on the unnamed ledger for what the bills name, never more than it holds → the opening rows to add ([] when none) */
async function transferRows(handle, entity, planned, ctx) {
  const role = planned.side === 'payable' ? 'creditors' : 'debtors',
    ledger = ledgerOf(ctx.world.chart || [], role);
  if (!ledger) return [];
  const standing = (await require('./books-dues').unnamedNets(handle, entity, ctx.world.chart, ctx.currency))[role],
    owed = role === 'creditors' ? -standing : standing,
    named = planned.rows.filter((x) => x.action === 'add').reduce((sum, x) => moneyOps.addMinor(sum, role === 'creditors' ? moneyOps.diffMinor(x.data.cr_minor, x.data.dr_minor, ctx.currency) : moneyOps.diffMinor(x.data.dr_minor, x.data.cr_minor, ctx.currency), ctx.currency), 0),
    move = Math.min(owed, named);
  if (!(move > 0)) return [];
  return [{ code: ledger.code, dr_minor: role === 'creditors' ? move : 0, cr_minor: role === 'creditors' ? 0 : move }];
}
/** the proof's view of OUR trial balance: their Accounts Payable / Receivable is ONE line, ours is the control (named parties) + the not-named ledger; folded into the control's code unless their file has a line of its own on the not-named ledger */
function foldOurRows(ourRows, theirRows, chartRows, currency) {
  let rows = ourRows.slice();
  for (const role of ['creditors', 'debtors']) {
    const ledger = ledgerOf(chartRows, role),
      control = chartRows.find((item) => item.role === role && !item.is_group),
      mine = ledger && rows.find((item) => String(item.code) === String(ledger.code));
    if (!ledger || !control || !mine || theirRows.some((item) => String(item.code) === String(ledger.code))) continue;
    const held = rows.find((item) => String(item.code) === String(control.code)) || { code: String(control.code), debit_minor: 0, credit_minor: 0 },
      net = moneyOps.addMinor(moneyOps.diffMinor(held.debit_minor || 0, held.credit_minor || 0, currency), moneyOps.diffMinor(mine.debit_minor || 0, mine.credit_minor || 0, currency), currency);
    rows = rows.filter((item) => item !== mine && item !== held).concat([Object.assign({}, held, { debit_minor: net > 0 ? net : 0, credit_minor: net < 0 ? -net : 0 })]);
  }
  return rows;
}
module.exports = { foldOurRows, tbRow, ensureLedgers, previewDifference, transferRows, ledgerOf, NAME_OF };
