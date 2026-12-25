'use strict';
/**
 * CARD      14-accounting/move-in
 * lib/move-in-names.js — the NAMES a source account goes by when it IS one of the pack's role ledgers, the wear-and-tear guard on suggestions, and the parallel run's two readings of their file (ACC-507, ACC-236) (split out of lib/move-in.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      NAME_ROLES (their account name → our role) · roleOfName(name) (THE one reader: plural and "&" tolerant) · ledgerOfAccount(chart, code, name) (their code, else name, else role: the journal reader and the trial-balance proof) · wearOnlyWith(name, candidates) (a depreciation name is only offered depreciation ledgers, any other name none)
 * CALLED BY lib/move-in.js (the accounts planner, the journal lines, the suggestion) · lib/move-in-ledger.js accountOf · lib/parallel-run.js ledgerForName_ (through move-in's exports)
 * FLOW      their account name ──▶ roleOfName ──▶ a role the pack may hold (a pack without it finds no ledger and the name path goes on) ──▶ the merge row the person reads
 * Trade Payables / Trade Receivables are NOT here: a control ledger needs its contacts (move-in-ledger partyOf holds a line with none): decided with cb-connect and cb-finance.
 */
const lower = (value) => String(value == null ? '' : value).toLowerCase();
const NAME_ROLES = {
  'accounts receivable': 'debtors',
  'trade debtors': 'debtors',
  'accounts receivable (a/r)': 'debtors',
  'accounts payable': 'creditors',
  'trade creditors': 'creditors',
  'accounts payable (a/p)': 'creditors',
  'gst': 'gst_collected',
  'gst payable': 'gst_collected',
  'gst liabilities payable': 'gst_collected' /* QuickBooks AU's one GST control account (real export, 15 Dec 2026) */,
  'payg withholding payable': 'payg_withholding_payable' /* 16 Dec 2026, real QuickBooks books: kept apart as "PAYG Withholdings Payable" */,
  'wages and salaries': 'wages' /* 17 Dec 2026, real Xero / QuickBooks AU books: their payroll expense is the pack's wages ledger, so BAS W1 reads it by role */,
  'salaries and wages': 'wages',
  'wages': 'wages',
  'salaries': 'salary',
  'payg withholding': 'payg_withholding_payable',
  'bank fees and charges': 'bank_charges' /* a bare "Bank Fees" stays the person's choice (acc-231: the pack has two fee ledgers); these two long names are the plain account-fee ledger */,
  'bank charges and fees': 'bank_charges'
};
/** a name as the table keys it: lower case, "&" as "and", other punctuation dropped, spaces single (the bracketed "(a/r)" kept) */
const nameKey = (name) => lower(name).replace(/&/g, ' and ').replace(/[^a-z0-9()/\s]+/g, ' ').replace(/\s+/g, ' ').trim();
const singularKey = (key) => key.split(' ').map((word) => word.replace(/s$/, '')).join(' ');
const SINGULAR_KEYS = Object.fromEntries(Object.keys(NAME_ROLES).map((key) => [singularKey(key), NAME_ROLES[key]]));
/** the role a source account's NAME says it is, or null: singular / plural and "&" tolerant */
function roleOfName(name) {
  const key = nameKey(name);
  return NAME_ROLES[key] || SINGULAR_KEYS[singularKey(key)] || null;
}
/** the ledger a source account is: THEIR code (kept on the ledger by the chart import), else the NAME, else the role ledger the name says it is, else null — the one lookup of the journal reader and the trial-balance proof */
function ledgerOfAccount(chart, code, account) {
  const role = roleOfName(account);
  return (code && chart.bySource.get(String(code).trim().toUpperCase())) || (chart.byTheirName && chart.byTheirName.get(lower(account))) || chart.byName.get(lower(account)) || (role ? chart.byRole.get(role) : null) || null;
}
/** the NAMES of a payables / receivables account that is NOT the control itself (the control merges by NAME_ROLES / type): kept as its own ledger in the control's group, its lines that name a contact go to the control with that party (Athi 16 Dec: "we name the supplier and consumer in sequence number so we can match it") */
const PARTY_SIDE_NAMES = { 'trade payables': 'creditors', 'sundry creditors': 'creditors', 'supplier payables': 'creditors', 'trade receivables': 'debtors', 'sundry debtors': 'debtors', 'customer receivables': 'debtors' };
const SIDE_SINGULAR = Object.fromEntries(Object.keys(PARTY_SIDE_NAMES).map((key) => [singularKey(key), PARTY_SIDE_NAMES[key]]));
/** 'creditors' | 'debtors' | null: the control side a source account's name says it holds (plural tolerant) */
const partySideOf = (name) => SIDE_SINGULAR[singularKey(nameKey(name))] || null;
/** 'creditors' | 'debtors' | null: the side a control account's own NAME says (Accounts Receivable, Trade Creditors …): a SECOND such account of their chart is its own ledger in the control's group (MOVEIN-ROUNDING-1217) */
const controlSideOf = (name) => (['debtors', 'creditors'].includes(roleOfName(name)) ? roleOfName(name) : null);
/** the pack group KEY of the control ledger a payables / receivables name belongs under (the group the role ledger sits in), or null: the chart planner puts the account there instead of asking for a class */
function tradeGroupKey(index, name) {
  const side = partySideOf(name) || controlSideOf(name),
    control = side && index.byRole.get(side);
  if (!control || control.parent_id == null) return null;
  const found = Array.from(index.groupRows.entries()).find((entry) => String(entry[1].account_id) === String(control.parent_id));
  return found ? found[0] : null;
}
/** a journal line on such a ledger that NAMES a contact the shop has lands on the control ledger (the books want its party); otherwise it stays on the ledger — never held for a missing name */
function controlFor(chart, ledger, contact, partyNames) {
  const side = !ledger.role && partySideOf(ledger.name),
    control = side && chart.byRole.get(side);
  if (!control || String(control.parent_id) !== String(ledger.parent_id)) return ledger;
  const names = partyNames[side];
  return names && contact && names.has(lower(contact)) ? control : ledger;
}
/** is this ledger the "owed, supplier / customer not named" ledger of a side (role-less, named so, in the control's group) */
const isUnnamedOf = (chart, ledger, side) => !ledger.role && !ledger.is_group && partySideOf(ledger.name) === side && !!chart.byRole.get(side) && String(chart.byRole.get(side).parent_id) === String(ledger.parent_id);
/** the ledger's code, plus the control's when it is the "not named" ledger: their Trade Payables is the two together (named lines went to the control with their party) */
function codesOf(index, ledger) {
  const side = partySideOf(ledger.name);
  return side && isUnnamedOf(index, ledger, side) ? [String(ledger.code), String(index.byRole.get(side).code)] : [String(ledger.code)];
}
const WEAR_WORDS = /deprec|amortis|amortiz|accumulated/i; /* a wear-and-tear ledger: depreciation, amortisation, accumulated … */
/** the candidates a name may be suggested onto: never across the concept — "Depreciation - Motor Vehicles" is not "Motor vehicle expenses" (walk 16 Dec row 22), nor an expense "Depreciation" */
const wearOnlyWith = (name, candidates) => candidates.filter((item) => WEAR_WORDS.test(item.name) === WEAR_WORDS.test(name));
/** a column headed by its period ("Oct 2026", "31 October 2026"), the way a P&L or balance sheet export names its amount */
const PERIOD_HEADER = /^(\d{1,2}\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s-]+\d{2,4}$/i;
/** a cell's words: trimmed, one space between */
const clean = (value) => String(value == null ? '' : value).trim().replace(/\s+/g, ' ');

/** ACC-236: a P&L or balance sheet with no column called Amount and exactly ONE unread column headed by a period: that column is offered as the amount, for the person to confirm. Two or more: they pick */
function periodAmount(part, guessed) {
  if ((part !== 'pl' && part !== 'bs') || guessed.missing.indexOf('amount') < 0) return guessed;
  const periods = guessed.guess.filter((item) => !item.field && PERIOD_HEADER.test(clean(item.incoming)));
  if (periods.length !== 1) return guessed;
  return Object.assign({}, guessed, {
    guess: guessed.guess.map((item) => (item === periods[0] ? { incoming: item.incoming, field: 'amount', how: 'period', confidence: 0.7, why: 'headed by a period: read as the amount' } : item)),
    missing: guessed.missing.filter((key) => key !== 'amount'),
    ready: false
  });
}

/** ACC-507: the reader takes a trailing "(…)" as their code, so "Sales (standard-rated)" (the name of our own ledger) arrives as name + code; the two put back together, when that is exactly a ledger of ours, is the match */
function wholeNameLedger(theirRow, index) {
  if (!theirRow.code || index.bySource.get(clean(theirRow.code).toUpperCase())) return null; /* a code of theirs we know wins */
  const found = index.byName.get(clean(theirRow.name + ' (' + theirRow.code + ')').toLowerCase());
  return found && !found.is_group ? found : null;
}

module.exports = { NAME_ROLES, roleOfName, partySideOf, controlSideOf, tradeGroupKey, controlFor, isUnnamedOf, codesOf, ledgerOfAccount, wearOnlyWith, periodAmount, wholeNameLedger };
