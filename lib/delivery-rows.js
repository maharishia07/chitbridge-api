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

/** a refusal thrown as data (status, body: the old shape error · message · why): routes/chits.js faultOf answers it as that body, with the registered code of its status */
const refusal = (status, body) => Object.assign(new Error(body.message), { status, refused: true, body });

/**
 * RAIL-193 · refuseWithdrawnCopy(db, entity_id, chit_id) — a 409 when ANY copy of this chit I hold is rejected or cancelled (my received copy rejected; my sent copy withdrawn).
 * The verdict is lib/rail-actions deliveryOn (the rail's own words, why = wrong_step); this only reads the status rows on the delivery's own transaction, before any write.
 */
async function refuseWithdrawnCopy(db, entity_id, chit_id) {
  await require('./delivery-closed').refuseWithdrawn(db, entity_id, chit_id, refusal); /* mine, and (BA-F-05) the other parties' copies */
}

/** a quantity as the database keeps it: three decimals (numeric(18,3)), so 0.1 + 0.2 reads 0.3 */
const round3 = (value) => Math.round(Number(value) * 1000) / 1000;
/** one row's rules (400 with a sentence): a line to hang on, a non-zero quantity for a delivery, quantity-or-money plus a reason for an add */
function checkRow(row) {
  const refuse = (message) => {
    const error = new Error(message);
    error.status = 400;
    throw error;
  };
  if (!row.line_id) refuse('Each delivery needs a line_id');
  const isAdd =
    String(row.kind || '')
      .trim()
      .toLowerCase() === 'add';
  const quantity = Number(row.quantity);
  /* ⚠️ THE DELIVER RULE IS UNCHANGED AND STAYS STRICT — a delivery of nothing is not a claim about goods. Only
     the new 'add' kind may carry a zero quantity, and only when it carries money instead: a call-out fee is a
     real event with no thing attached. Each kind must say SOMETHING; neither may say nothing. */
  if (!isAdd) {
    if (!Number.isFinite(quantity) || quantity === 0) refuse('quantity must be a non-zero number — a negative value corrects an earlier delivery');
    return;
  }
  const amount = Number(row.amount);
  if (!(Number.isFinite(quantity) && quantity !== 0) && !(Number.isFinite(amount) && amount !== 0))
    refuse('an added event needs a quantity or an amount — otherwise it records nothing');
  if (!String(row.particulars || '').trim()) refuse('an added event must say what it was for');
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
