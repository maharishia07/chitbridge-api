'use strict';
/**
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * lib/move-in-unnamed.js — WHERE AN OPENING CUSTOMERS / SUPPLIERS BALANCE WITH NO NAMED PARTY LIVES (MOVEIN-OPENING-CTRL-1217; split out of lib/move-in.js, whose size row may not grow).
 * OWNER     cb-accounting (with cb-connect)
 * RISK      money
 * OWNS      tbRow(chart, role, balance, currency) (the trial balance's Customers / Suppliers control line → an `add` row on the "owed, not named" ledger of that side; a new ledger when the shop has none) · ensureLedgers(handle, entity, adds, ctx) (makes that ledger once, through books.addAccount) · transferOf(handle, entity, planned, ctx) (the open list clears the holding ledgers; the difference note) · previewDifference(minor, rows) (the dry run's Suspense with the not-yet-made ledger counted)
 * CALLED BY lib/move-in.js (trial_balance planner · applyOpening_ · previewSuspense)
 * MIN fail-closed: nothing here guesses a ledger — no control in the chart, no unnamed ledger made and nothing moved (the old path: the line waits in Suspense).
 * FLOW      TB control line ──▶ Cr/Dr on the side's unnamed ledger (books-unnamed-owed's own ledger, made here when absent) ──▶ later named bills: Cr control with party + Dr unnamed, so control + unnamed stay the books' figure and nothing is counted twice
 * ⭐ Suspense is the move-in difference and must be nil to close the year. The control ledger takes a line only with a party (the books refuse one without), so the party-less balance is the unnamed ledger's.
 *    ONE reader of the standing stays books-unnamed-owed (+ books-dues.unnamedNets); this file only writes the opening into it.
 */
const moneyOps = require('./books-money-ops');
const Owed = require('./books-unnamed-owed');
const { moneyWords } = require('./money-words');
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
  return moneyOps.addMinor(differenceMinor, moneyOps.sumMinor(left, currency, (x) => moneyOps.diffMinor(x.data.dr_minor, x.data.cr_minor, currency)), currency);
}
/** a minor figure without its sign, through the books' money door */
const magnitude = (x, currency) => (x < 0 ? moneyOps.diffMinor(0, x, currency) : x);
/** the counter lines that clear the holding ledgers by what the list names (debit + figures): the whole holding when the list covers it (each ledger to nil), else only same-sign ledgers up to the list → [{ code, dr_minor, cr_minor }] */
function clearLines(held, listNet, currency) {
  const side = moneyOps.signMinor(listNet),
    absolute = (x) => magnitude(x, currency),
    whole = moneyOps.diffMinor(absolute(listNet), absolute(moneyOps.sumMinor(held, currency, (x) => x.net)), currency) >= 0;
  let left = absolute(listNet);
  const out = [];
  for (const item of held.filter((x) => x.net && (whole || moneyOps.signMinor(x.net) === side))) {
    const take = whole || absolute(item.net) <= left ? absolute(item.net) : left;
    if (!whole) left = moneyOps.diffMinor(left, take, currency);
    out.push({ code: item.ledger.code, dr_minor: item.net < 0 ? take : 0, cr_minor: item.net > 0 ? take : 0 });
  }
  return out;
}
/** the sentence when the trial balance's figure for a side and the open list's differ: both figures, the difference, where the rest is (Athi 18 Dec, items 6-7) */
function differenceNote(role, figures, currency) {
  const word = (x) => (x < 0 ? 'Credit ' : 'Debit ') + moneyWords(x < 0 ? moneyOps.diffMinor(0, x, currency) : x, currency),
    who = role === 'debtors' ? ['Customers', 'open invoices'] : ['Suppliers', 'open bills'];
  return who[0] + ': your trial balance held ' + word(figures.held) + ' and the ' + who[1] + ' total ' + word(figures.list) + ' - a difference of ' + word(moneyOps.diffMinor(figures.list, figures.held, currency)) + '. The ' + who[1] + ' are the ' + who[0].toLowerCase() + ' balances; ' + figures.rest;
}
/** where what the list does not cover is, in words: the books' own difference in Suspense (the list is larger), or left on the named ledgers (the list covers less, or has the other sign) */
function restWords(held, rows, figures, currency) {
  const clearedOf = (item) => moneyOps.sumMinor(rows.filter((r) => String(r.code) === String(item.ledger.code)), currency, (r) => moneyOps.addMinor(r.dr_minor, r.cr_minor, currency)),
    stays = held.filter((x) => x.net && clearedOf(x) !== magnitude(x.net, currency)).map((x) => x.ledger.name),
    over = figures.covers && !stays.length && moneyOps.diffMinor(magnitude(figures.listNet, currency), magnitude(figures.heldNet, currency), currency) > 0;
  if (over) return 'the part the trial balance did not hold is the books\' own difference, shown in Suspense.';
  if (figures.covers) return 'what the list does not cover stays on ' + stays.join(', ') + ' until you check it; nothing of it goes to Suspense.';
  return 'the trial balance\'s figure stays on ' + stays.join(', ') + ' and the list is posted as it is; Suspense holds the difference until you check which is right.';
}
/** an open list (named bills) onto a side whose opening trial balance already holds it (ACC-new-1): the LIST posts the customers / suppliers, the holding ledgers are cleared by what it names (same sign, never more than they hold; the rest STAYS on them, never in Suspense) → { rows, notes } */
async function transferOf(handle, entity, planned, ctx) {
  const role = planned.side === 'payable' ? 'creditors' : 'debtors',
    holding = Owed.holdingLedgersOf(ctx.world.chart || [])[role],
    none = { rows: [], notes: [] };
  if (!holding.length) return none;
  const held = await require('./books-dues').ledgerNets(handle, entity, holding),
    heldNet = moneyOps.sumMinor(held, ctx.currency, (x) => x.net),
    listNet = moneyOps.sumMinor(planned.rows.filter((x) => x.action === 'add'), ctx.currency, (x) => moneyOps.diffMinor(x.data.dr_minor, x.data.cr_minor, ctx.currency));
  if (!heldNet) return held.some((x) => x.net) && listNet ? { rows: [], notes: [differenceNote(role, { held: 0, list: listNet, rest: 'the lines on ' + held.filter((x) => x.net).map((x) => x.ledger.name).join(', ') + ' net to nothing and stay as they are; Suspense holds the difference until you check which is right.' }, ctx.currency)] } : none;
  const covers = moneyOps.signMinor(listNet) === moneyOps.signMinor(heldNet),
    rows = covers ? clearLines(held, listNet, ctx.currency) : [];
  if (moneyOps.isZeroMinor(moneyOps.diffMinor(listNet, heldNet, ctx.currency))) return { rows, notes: [] };
  const rest = restWords(held, rows, { covers, listNet, heldNet }, ctx.currency);
  return { rows, notes: [differenceNote(role, { held: heldNet, list: listNet, rest }, ctx.currency)] };
}
/** the words an open-list opening entry's narration carries before the date, for a side ('receivable' | 'payable'): written by move-in.js openingEntry_, read by listWorld (one phrase) */
const openListWords = (side) => '(open ' + (side === 'payable' ? 'bills' : 'invoices') + ' as at ';
/** what the trial balance's door must know: which sides' open lists are already moved in (a live opening entry whose narration says open invoices / open bills: move-in.js openingEntry_), and the control's net there (debit +) → { listMoved, listNet } */
async function listWorld(handle, entity) {
  const Store = require('./books-store'),
    Opening = require('./books-opening'),
    chart = (await Store.accounts(handle, entity)) || [],
    said = [];
  for (const date of await Store.openingDays(handle, entity)) (await Opening.savedOpening(handle, entity, date)).entries.forEach((entry) => said.push(String(entry.narration || '')));
  const out = { listMoved: {}, listNet: {} };
  for (const [side, words] of [['debtors', openListWords('receivable')], ['creditors', openListWords('payable')]]) {
    const control = chart.find((x) => x.role === side && !x.is_group);
    out.listMoved[side] = !!control && said.some((text) => text.includes(words));
    if (out.listMoved[side]) out.listNet[side] = (await require('./books-dues').ledgerNets(handle, entity, [control]))[0].net;
  }
  return out;
}
/** the planner's check state: which open lists are already in, and the running TB figure per side that is only checked */
const checkScope = (world) => ({ listMoved: (world || {}).listMoved, listNet: (world || {}).listNet, checks: { debtors: 0, creditors: 0 } });
/** the open list's door: clear the side's holding ledgers by what the list names (rows added to the opening entry) → the notes ([] for any other file) */
async function clearHolding(handle, entity, planned, ctx, opening) {
  if (planned.kind !== 'open_bills') return [];
  const cleared = await transferOf(handle, entity, planned, ctx);
  opening.rows = opening.rows.concat(cleared.rows);
  return cleared.notes;
}
/** a Customers / Suppliers control line has no party in a trial balance: it opens on the side's "owed, not named" ledger (MOVEIN-OPENING-CTRL-1217: Suspense stays nil); only a chart with no such control skips it, the file's balance carried into `control` (changed in place) */
function controlRow(entry, what, role, control, currency, chart) {
  const balance = moneyOps.diffMinor(entry.dr, entry.cr, currency),
    data = tbRow(chart || [], role, balance);
  if (data) return skipRow(entry.line, what, 'add', (balance >= 0 ? 'Debit ' : 'Credit ') + moneyWords(Math.abs(balance), currency) + ' on ' + data.name + ' (' + (role === 'debtors' ? 'customers' : 'suppliers') + ' not named; named bills move out of it).', data);
  control[role + '_minor'] = moneyOps.addMinor(control[role + '_minor'], balance, currency);
  return skipRow(entry.line, what, 'skip', (role === 'debtors' ? 'Customers' : 'Suppliers') + ' balance ' + moneyWords(Math.abs(balance), currency) + ' arrives bill-wise from the open ' + (role === 'debtors' ? 'invoices' : 'bills') + ' file — Suspense holds it until then.');
}
/** a dry-run row (the move-in planners' shape) */
const skipRow = (line, what, action, why, data) => ({ line, what: what || '', action, why, data: data || null });
/** the side ('debtors' | 'creditors') a trial balance ledger holds when that side's open list is ALREADY moved in (the list posts them, so the line is a check only: ACC-new-1), else null */
function checkSideOf(chartRows, ledger, listMoved) {
  const holding = Owed.holdingLedgersOf(chartRows);
  return ['debtors', 'creditors'].find((side) => listMoved && listMoved[side] && (ledger.role === side || holding[side].some((x) => String(x.account_id) === String(ledger.account_id)))) || null;
}
/** the dry-run row of a trial balance line that is only CHECKED because its side's open list is already moved in (its figure added to `checks`), or null when the line posts as usual */
function checkRow(chartRows, entry, what, account, scope) {
  const side = account && !account.is_group && (entry.dr || entry.cr) ? checkSideOf(chartRows, account, scope.listMoved) : null;
  if (!side) return null;
  scope.checks[side] = moneyOps.addMinor(scope.checks[side], moneyOps.diffMinor(entry.dr, entry.cr, scope.currency), scope.currency);
  const words = side === 'debtors' ? ['Customers', 'invoices'] : ['Suppliers', 'bills'];
  return { line: entry.line, what: what || '', action: 'skip', why: words[0] + ': the open ' + words[1] + ' are already moved in and post the balances; this line is a check, not posted.', data: null };
}
/** the words for the trial balance's lines that were only checked: one sentence per side whose figure differs from what the open list holds (the control's net, debit +) */
function checkNotes(scope, currency) {
  const listNet = scope.listNet || {};
  return ['debtors', 'creditors'].filter((side) => scope.checks[side] && scope.checks[side] !== listNet[side]).map((side) =>
    differenceNote(side, { held: scope.checks[side], list: listNet[side] || 0, rest: 'the trial balance lines were checked, not posted, so Suspense holds the difference until you check which is right.' }, currency));
}
/** the proof folds a side's SIBLING receivable / payable ledger into the control, on both sides (their 610 + 611 and our control + sibling are one customers line): same code map for theirs and ours → { theirs, ours } */
function foldSiblings(theirRows, ourRows, chartRows, currency) {
  const sibling = Owed.siblingLedgersOf(chartRows),
    into = new Map();
  for (const role of ['creditors', 'debtors']) {
    const control = Owed.controlOf(chartRows, role);
    if (control) sibling[role].forEach((ledger) => into.set(String(ledger.code), String(control.code)));
  }
  const codeOf = (code) => (code === null ? null : into.get(String(code)) || code),
    nets = new Map();
  ourRows.forEach((item) => nets.set(codeOf(item.code), moneyOps.addMinor(nets.get(codeOf(item.code)) || 0, moneyOps.diffMinor(item.debit_minor || 0, item.credit_minor || 0, currency), currency)));
  const joined = theirRows.filter((item) => into.has(String(item.code)));
  return {
    notes: joined.map((item) => 'Their ' + (item.their_name || item.code) + ' is compared with our ' + into.get(String(item.code)) + ' as one line (a sibling of the control ledger).'),
    theirs: theirRows.map((item) => (into.has(String(item.code)) ? Object.assign({}, item, { code: codeOf(item.code) }) : item)),
    ours: Array.from(nets, ([code, net]) => ({ code, debit_minor: net > 0 ? net : 0, credit_minor: net < 0 ? moneyOps.diffMinor(0, net, currency) : 0 }))
  };
}
/** the proof's two sides ready to compare: the not-named ledger folded into the control (ours), then every sibling folded into the control on both sides → { theirs, ours, notes } (the notes say which of their lines were compared as one) */
const foldProof = (theirs, ourRows, chartRows, currency) => foldSiblings(theirs, foldOurRows(ourRows, theirs, chartRows, currency), chartRows, currency);
/** the proof's view of OUR trial balance: their Accounts Payable / Receivable is ONE line, ours is the control (named parties) + the not-named ledger; folded into the control's code unless their file has a line of its own on the not-named ledger */
function foldOurRows(ourRows, theirRows, chartRows, currency) {
  let rows = ourRows.slice();
  for (const role of ['creditors', 'debtors']) {
    const ledger = ledgerOf(chartRows, role),
      control = chartRows.find((item) => item.role === role && !item.is_group),
      mine = ledger && rows.find((item) => String(item.code) === String(ledger.code));
    if (!ledger || !control || !mine || theirRows.some((item) => String(item.code) === String(ledger.code))) continue;
    const held = rows.find((item) => String(item.code) === String(control.code)) || { code: String(control.code), debit_minor: 0, credit_minor: 0 },
      together = moneyOps.sumMinor([held, mine], currency, (item) => moneyOps.diffMinor(item.debit_minor || 0, item.credit_minor || 0, currency));
    rows = rows.filter((item) => item !== mine && item !== held).concat([Object.assign({}, held, { debit_minor: together > 0 ? together : 0, credit_minor: together < 0 ? -together : 0 })]);
  }
  return rows;
}
module.exports = { foldProof, foldSiblings, openListWords, controlRow, checkScope, clearHolding, foldOurRows, tbRow, ensureLedgers, previewDifference, transferOf, checkSideOf, checkRow, checkNotes, listWorld, ledgerOf, NAME_OF };
