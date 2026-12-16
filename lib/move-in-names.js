'use strict';
/**
 * CARD      14-accounting/move-in
 * lib/move-in-names.js — the NAMES a source account goes by when it IS one of the pack's role ledgers, and the wear-and-tear guard on suggestions (split out of lib/move-in.js, whose size row may not grow).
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
  'bank charges': 'bank_charges',
  'bank fees': 'bank_charges',
  'bank fees and charges': 'bank_charges',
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
  return (code && chart.bySource.get(String(code).trim().toUpperCase())) || chart.byName.get(lower(account)) || (role ? chart.byRole.get(role) : null) || null;
}
const WEAR_WORDS = /deprec|amortis|amortiz|accumulated/i; /* a wear-and-tear ledger: depreciation, amortisation, accumulated … */
/** the candidates a name may be suggested onto: never across the concept — "Depreciation - Motor Vehicles" is not "Motor vehicle expenses" (walk 16 Dec row 22), nor an expense "Depreciation" */
const wearOnlyWith = (name, candidates) => candidates.filter((item) => WEAR_WORDS.test(item.name) === WEAR_WORDS.test(name));
module.exports = { NAME_ROLES, roleOfName, ledgerOfAccount, wearOnlyWith };
