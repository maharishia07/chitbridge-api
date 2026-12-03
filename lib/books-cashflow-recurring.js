/**
 * lib/books-cashflow-recurring.js — the entries that come round, as cash on their due days (split out of lib/books-cashflow.js, no behaviour change).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      recurringLines(recurring, firstDay, lastDay) · recurringOf(template, currency) · dueDays · cashWay
 * CALLED BY lib/books-cashflow.js
 * FLOW      books-recurring templates -> recurringOf rows -> recurringLines items inside the window
 * CARD      16-finance/cash-position
 */
'use strict';
const periods = require('./books-period');
const { dayNumber, dayOf } = require('./books-cashflow-days');

/* the "＋ Entry" kinds whose cash moves on the day, and which way — an expense on credit (a supplier named) becomes a payable and is counted when it is a bill */
const RECURRING_WAY = { expense: 'out', drawings: 'out', staff_advance: 'out', other_income: 'in', capital: 'in' };
/**
 * ⭐ recurringLines(recurring, t0, tEnd) → the series items of the entries that come round (R75: rent ₹25,000 on the 1st was not in the 30-day view).
 * recurring: read()'s [{ recurring_id, name, direction: in|out, amount_minor, next_on, frequency, anchor_day, end_on }] — every due day from next_on to the
 * horizon, stepped by books-recurring.nextAfter (the ONE "next one"); a next_on already past (the sweep has not run) is expected today, as a cheque dated
 * before today is. kind recurring_in | recurring_out; ref 'rec:<id>'; no party. Nothing is read or posted here.
 */
function recurringLines(recurring, firstDay, lastDay) {
  const lines = [];
  (recurring || []).forEach((template) => {
    if (!(Number(template.amount_minor) > 0) || ['in', 'out'].indexOf(template.direction) < 0) return;
    dueDays(template, lastDay).forEach((on) =>
      lines.push({
        kind: 'recurring_' + template.direction,
        ref: 'rec:' + template.recurring_id,
        party_id: null,
        name: template.name,
        amount_minor: Number(template.amount_minor),
        date: dayOf(Math.max(dayNumber(on), firstDay)),
        due_date: on,
        promised: false,
        overdue: false,
        cheque_no: null
      })
    );
  });
  return lines;
}
/** a template's due days from next_on to lastDay — books-recurring.nextAfter is the ONE "next one"; end_on stops it; never more than 400 */
function dueDays(template, lastDay) {
  const next = require('./books-recurring').nextAfter;
  const stop = template.end_on ? Math.min(lastDay, dayNumber(template.end_on)) : lastDay;
  const days = [];
  for (let on = template.next_on; dayNumber(on) !== null && dayNumber(on) <= stop && days.length < 400; on = next(on, template.frequency, template.anchor_day)) days.push(on);
  return days;
}
/** which way a template's cash moves on its day, or null: an expense on credit (a supplier named) or with a bill's tax heads is not cash that day */
function cashWay(event) {
  const kind = String(event.kind || event.type || '');
  if (kind === 'expense' && (event.supplier || event.party_id || event.bill)) return null;
  return RECURRING_WAY[kind] || null;
}
/**
 * a template → recurringLines' row, or null when its amount is not its cash (cashWay) or it is not due. The amount is read by the builder's own
 * reader (books-period.amountOf: `amount_minor` or `amount` in the currency's units) — never re-derived.
 */
function recurringOf(template, currency) {
  const event = (template && template.event) || {},
    direction = cashWay(event);
  if (!direction || !template.active || !template.next_on) return null;
  const amount_minor = periods.amountOf(event, 'amount', currency, { optional: true });
  if (!(amount_minor > 0)) return null;
  return { recurring_id: template.recurring_id, name: template.name, direction, amount_minor, next_on: template.next_on, frequency: template.frequency, anchor_day: template.anchor_day, end_on: template.end_on || null };
}

module.exports = { recurringLines, recurringOf };
