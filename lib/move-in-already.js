'use strict';
/**
 * lib/move-in-already.js — NO SILENT LOSS when open bills of one side and date are already moved in.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      sayAlreadyIn(db, entity, plan, request): the open list posts once (its replay key is the side and the date), so a file holding OTHER bills would post nothing. Preview and import
 *           read this one answer: every row is held, with the entry's number and the count of the other bills. The same file (or a part of it) is left as it is: the replay answers it.
 * CALLED BY lib/books-movein.moveInPlan (the preview and the import)
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
const { clientRef } = require('./books-input');

/** one bill as the posting keeps it: who, which document, how much (the sign is the side's), and the due day when the file gives one */
const billKey = (party, ref, minor) => party + '|' + String(ref).toUpperCase() + '|' + Math.abs(Number(minor));

/** the live moved-in entry of this side and date, or null: the same key the import posts under (a reversed one is passed over) */
async function postedOpenList(db, entity, side, request) {
  const moveIn = require('./move-in');
  const ref = await moveIn.freeOpeningRef(db, entity, request.client_ref || 'movein:' + (side || 'receivable') + ':' + request.as_at);
  return require('./books-store').entryBySource(db, entity, 'opening:' + clientRef(ref));
}

/** the file's rows that the entry does not hold */
async function notIn(db, entity, entryId, adds) {
  const found = await db.query('SELECT party_id, ref, amount_minor, due_date::text AS due_date FROM party_item WHERE entity_id = $1 AND entry_id = $2 AND ref = against_ref', [entity, entryId]);
  const held = new Map(found.rows.map((row) => [billKey(row.party_id, row.ref, row.amount_minor), row.due_date]));
  return adds.filter(({ data }) => {
    const key = billKey(data.party_id, data.bill_ref, data.dr_minor || data.cr_minor);
    return !held.has(key) || (!!data.due_date && held.get(key) !== String(data.due_date));
  });
}

/** the sentence both doors show */
function words(asAt, entryNo, count) {
  const one = count === 1;
  return 'Open bills of ' + require('./books-lock-note').dayWords(asAt) + ' are already in (' + entryNo + '). This file has ' + count + ' other bill' + (one ? '' : 's') + '. ' + (one ? 'It was' : 'They were') + ' not added. ' +
    'To add ' + (one ? 'it' : 'them') + ', reverse ' + entryNo + ' in the Day book while none of its bills is paid, then move in one file that holds all the bills.';
}

async function sayAlreadyIn(db, entity, plan, request) {
  const adds = plan.rows.filter((row) => row.action === 'add');
  if (plan.kind !== 'open_bills' || plan.refusal || !adds.length) return;
  const posted = await postedOpenList(db, entity, plan.side, request);
  if (!posted) return;
  const others = await notIn(db, entity, posted.entry_id, adds);
  if (!others.length) return; /* the same file, or a part of it: the replay answers it */
  adds.forEach((row) => {
    Object.assign(row, { action: 'hold', code: 'bill_key', why: (others.includes(row) ? 'Not added: the open bills of this date are already in as ' : 'Already in, as ') + posted.entry_no + '.' });
    delete row.data;
  });
  plan.counts.add = 0;
  plan.counts.hold += adds.length;
  plan.notes = plan.notes.concat(words(request.as_at, posted.entry_no, others.length));
}

module.exports = { sayAlreadyIn };
