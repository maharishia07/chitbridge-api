// CARD 03-disputes-service-and-register/disputes-per-party-confidential
/*
 * lib/dispute-queue.js — THE ROWS GET /chits/disputes/queue ANSWERS (moved from routes/chits.js, FW24-D06)
 * OWNER     cb-rail
 * OWNS      queueRows(req, entity_id, finished, read) — each dispute's named columns plus what it is about: { bill_no, bill_total, currency_code }
 * CALLED BY routes/chits.js (GET /disputes/queue)
 * FLOW      DSP step 1 · raise: the list the raised dispute shows in; `read` carries _bill, my own copy of the chit's business_json and summary_json
 * RISK      money (an amount on a list: a cost-blind seat gets none)
 * RULE      the number by lib/bill-no, the total by lib/counter-bill pickOf (nothing is worked out here); a cost-blind seat gets no total (lib/cost isCostBlind)
 */
'use strict';
const cost = require('./cost');
const ownBill = require('./counter-bill');
const { billNoRawOf } = require('./bill-no');

/** what a dispute is about, read off my own copy of the chit */
function disputeBill(copy, blind) {
  const summary = (copy && copy.summary_json) || {};
  return {
    bill_no: billNoRawOf(copy && copy.business_json) || null,
    bill_total: !copy || blind ? null : ownBill.pickOf(copy).total,
    currency_code: (summary.money && summary.money.currency_code) || null
  };
}

async function queueRows(req, entity_id, finished, read) {
  const blind = read.length ? await cost.isCostBlind(req, entity_id) : true;
  const named = new Map(read.map((item) => [item.dispute_id, disputeBill(item._bill, blind)]));
  /* S34: a dispute is chit_disputes' columns (cd.*, in table order: migrations/000_baseline_2026-10-21.sql and after) less evidence_snapshot and roster,
     the three subselects, then what finishDisputes adds. Named here, so a column added to the table later is not answered until it is named. */
  // prettier-ignore
  return finished.map((x) => ({ dispute_id: x.dispute_id, chit_id: x.chit_id, raised_by_entity_id: x.raised_by_entity_id, raised_by_display_name: x.raised_by_display_name, category: x.category, reason: x.reason, status: x.status, resolution_note: x.resolution_note, resolved_by_entity_id: x.resolved_by_entity_id, resolved_at: x.resolved_at, created_at: x.created_at, target_entity_id: x.target_entity_id, target_display_name: x.target_display_name, scope: x.scope, mode: x.mode, answerable: x.answerable, parity_state: x.parity_state, via: x.via, entity_id: x.entity_id, role: x.role, auto_subject: x.auto_subject, purpose: x.purpose, sender_display_name: x.sender_display_name, has_evidence: x.has_evidence, participants: x.participants, others: x.others, mine: x.mine, actions: x.actions, ...named.get(x.dispute_id) }));
}

module.exports = { queueRows };
