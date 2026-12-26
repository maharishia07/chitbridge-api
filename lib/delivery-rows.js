/* lib/delivery-rows.js — what a delivery row sent by a caller must say before anything is written
   OWNER     cb-orders
   OWNS      the rules of one delivery row (checkRow) · the quantity ceiling of a delivery (refuseOverCeiling) · the given rows as a checked list (givenRows)
   FLOW      rows as sent -> each checked, the ceiling asked -> the list, or a 400 in words
   CARD      02-tasks-orders-and-workflow/open-orders-queue
   RISK      plain
   CALLED BY lib/deliverline.js record
*/
'use strict';
const { overOf, refusalFor } = require('./chit-ceiling');

/** RAIL-191: a quantity past numeric(18,3) is a 400 here, never the 22003 of the write (the one ceiling of send and amend, lib/chit-ceiling) */
function refuseOverCeiling(list) {
  const over = overOf({ lines: list });
  if (over) throw refusalFor({ field: over.field, line: over.line }, null);
}

/** a 400 with a sentence a person can act on */
function refuse(message) {
  const error = new Error(message);
  error.status = 400;
  throw error;
}

/** a number that is there and is not nothing */
const counts = (value) => Number.isFinite(Number(value)) && Number(value) !== 0;

/**
 * an 'add' accrues beside the line: it may carry no quantity when it carries money instead (a call-out fee is a real event with no thing attached), and it says what it was for.
 * Each kind must say SOMETHING; neither may say nothing.
 */
function checkAdded(row) {
  if (!counts(row.quantity) && !counts(row.amount)) refuse('an added event needs a quantity or an amount — otherwise it records nothing');
  if (!String(row.particulars || '').trim()) refuse('an added event must say what it was for');
}

/** one row's rules: a line to hang on; a delivery of nothing is not a claim about goods, so it needs a non-zero quantity */
function checkRow(row) {
  if (!row.line_id) refuse('Each delivery needs a line_id');
  const kind = String(row.kind || '')
    .trim()
    .toLowerCase();
  if (kind === 'add') return checkAdded(row);
  if (!counts(row.quantity)) refuse('quantity must be a non-zero number — a negative value corrects an earlier delivery');
}

/** the rows as given, each checked (400 in words) */
function givenRows(rows) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter(Boolean);
  if (!list.length) {
    const e = new Error('Nothing to record');
    e.status = 400;
    throw e;
  }
  list.forEach(checkRow);
  refuseOverCeiling(list);
  return list;
}

module.exports = { givenRows, checkRow };
