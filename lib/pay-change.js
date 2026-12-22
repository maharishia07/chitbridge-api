'use strict';
/**
 * lib/pay-change.js — what a save of a person's pay details changed, as rows for the history (people; b962; Fair Work Regulations 2009 reg 3.44: a record is corrected, never silently altered). Pure.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      changesOf(before, after, bankChanged) → [{ field, old_value, new_value }] in a fixed order
 * CALLED BY lib/pay-facts-store.js
 * FLOW      the stored fields before ──▶ the fields after the merge ──▶ one row per field that differs (pack keys as pack.<key>) ──▶ written insert-only by the caller
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ THE BANK IS NEVER A VALUE: a bank change is the field name "bank" with no old and no new value. No TFN exists to record. Values are pay data: the table sits behind the same seat gate and RLS as employee_pay.
 * ⭐ logAccess (a log line: who touched which field NAMES) stays; this holds the VALUES. Never write the same fact in both.
 */
const SIMPLE = ['pay_basis', 'rate_minor', 'rate_currency', 'frequency', 'start_date', 'end_date', 'fund_name', 'fund_ref', 'hours_basis', 'engagement', 'ordinary_week_minutes', 'fund_chosen_on'];

/** a value as the text the history keeps (null stays null; a boolean or number is its plain text) */
const textOf = (value) => (value === undefined || value === null ? null : String(value));

/** one pair of values → a row when they differ */
const rowOf = (field, before, after) => (textOf(before) === textOf(after) ? [] : [{ field, old_value: textOf(before), new_value: textOf(after) }]);

/** the pack facts' rows: every key in either side, compared as text */
function packRows(before, after) {
  const one = before || {}, two = after || {};
  return [...new Set(Object.keys(one).concat(Object.keys(two)))].sort().flatMap((key) => rowOf('pack.' + key, one[key], two[key]));
}

/** before and after (the same field names the save carries) and whether a bank was sent → the rows of what changed */
function changesOf(before, after, bankChanged) {
  const rows = SIMPLE.flatMap((field) => rowOf(field, before[field], after[field]));
  return rows.concat(packRows(before.pack, after.pack), bankChanged ? [{ field: 'bank', old_value: null, new_value: null }] : []);
}

module.exports = { changesOf, SIMPLE };
