/**
 * crm-bills.js — THE PARTY RECORD'S BILL COUNT: bills on account + sales paid at once (CRM-34 follow-up)
 * OWNER     cb-crm
 * RISK      plain
 * OWNS      billsOfParty(h, owner, partyId) → { n, on_account, last }: the ledger side of GET /api/crm/parties/:id `bills`
 * CALLED BY routes/crm.js (the record)
 * FLOW      party_item bills ──┐
 *           customer-groups.salesOfParty (the SAME reader the high_value rank reads) ──┴──▶ n = both · on_account = the first alone · last = the newest bill's day
 * CARD      11-crm-and-marketing/crm-groups
 */
'use strict';
const { trySavepoint } = require('../db');
const { ymd: dayOf } = require('./books-engines');
const { salesOfParty } = require('./customer-groups');

/**
 * the party's bills in the Ledger → { n (bills on account + sales paid at once), on_account (the party_item bills alone), last (the newest bill's day, or null) }.
 * `last` is the newest BILL DATE (doc_date), never the day it was keyed in; a missing table reads as none.
 */
async function billsOfParty(h, owner, partyId) {
  const onAccount = (await trySavepoint(h, () => h.query(`SELECT count(*)::int AS n, max(COALESCE(doc_date, created_at::date)) AS last FROM party_item WHERE entity_id = $1 AND party_id = $2 AND ref_kind = 'bill'`, [owner, partyId]), { rows: [] })).rows[0] || {};
  const paidAtOnce = await trySavepoint(h, () => salesOfParty(h, owner, partyId), { n: 0, last: null });
  const days = [onAccount.last, paidAtOnce.last].filter(Boolean).map((day) => dayOf(day));
  return { n: (Number(onAccount.n) || 0) + paidAtOnce.n, on_account: Number(onAccount.n) || 0, last: days.length ? days.sort().pop() : null };
}
module.exports = { billsOfParty };
