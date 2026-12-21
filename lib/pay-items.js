'use strict';
/**
 * lib/pay-items.js — the pay items a shop pays with: the pack's default list, then what the shop changed (PPL-51, M2).
 * OWNER     cb-people
 * RISK      money
 * OWNS      DEFAULTS (the five kinds, each with the ledger ROLE it books to) · merge(rows) → the shop's list · overrideOf(body) → { enabled?, label? } checked
 * CALLED BY routes/people.js GET /pay-items and PUT /pay-items/:key · lib/pay-details.js (store)
 * FLOW      DEFAULTS ──▶ + the shop's pay_item rows (enabled, label only) ──▶ the list. A read never writes.
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * Nothing is calculated here. A deduction books to wages_payable, never to the PAYG withholding role (cb-accounting: a deduction is not tax withheld).
 */
const DEFAULTS = [
  { item_key: 'ordinary', kind: 'ordinary', label: 'Ordinary pay', ledger_role: 'wages' },
  { item_key: 'overtime', kind: 'overtime', label: 'Overtime', ledger_role: 'wages' },
  { item_key: 'allowance', kind: 'allowance', label: 'Allowance', ledger_role: 'wages' },
  { item_key: 'deduction', kind: 'deduction', label: 'Deduction', ledger_role: 'wages_payable' },
  { item_key: 'super', kind: 'super', label: 'Super', ledger_role: 'super_payable' }
];

/** the default row of a key, or undefined (an unknown key is the caller's 404) */
const defaultOf = (key) => DEFAULTS.find((row) => row.item_key === key);

/** the shop's list: every default, with the shop's own enabled and label where it changed them → [{ item_key, kind, label, ledger_role, enabled }] */
function merge(rows) {
  const own = new Map((rows || []).map((row) => [row.item_key, row]));
  return DEFAULTS.map((base) => {
    const row = own.get(base.item_key);
    return { ...base, label: row ? row.label : base.label, enabled: row ? row.enabled !== false : true };
  });
}

/** a PUT body → { enabled?, label? } or { refuse: sentence }: only those two keys, a label of 1 to 60 letters, digits and common marks */
function overrideOf(body) {
  const keys = Object.keys(body || {});
  if (!keys.length || keys.some((key) => key !== 'enabled' && key !== 'label')) return { refuse: 'Send enabled (yes or no) and/or a label. Nothing else can be changed on a pay item.' };
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return { refuse: 'Enabled is yes or no.' };
  if (body.label !== undefined && !(typeof body.label === 'string' && /^[\p{L}\p{N} .,'&()/-]{1,60}$/u.test(body.label.trim()))) return { refuse: 'A label is 1 to 60 letters, digits or common marks.' };
  return { enabled: body.enabled, label: body.label === undefined ? undefined : body.label.trim() };
}

module.exports = { DEFAULTS, defaultOf, merge, overrideOf };
