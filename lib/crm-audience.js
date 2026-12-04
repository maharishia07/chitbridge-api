'use strict';
/**
 * lib/crm-audience.js — the audience of a segment or a group as a list: who is in it, what they owe, how late, when they last came, and whether they may be messaged
 *
 * ID        LIB012
 * OWNER     cb-crm-marketing
 * RISK      personal-data
 * OWNS      audience(owner, key, query, options): the rows the marketing send would read for one segment or group (the SAME members as lib/crm-groups send), searched, sorted and paged through the one list controls
 *           (lib/list-controls, REQ-1133 section 14), or every matching id (?ids=1, at most ID_LIST_MAX)
 * CALLED BY routes/crm.js GET /segments/:key/audience · tests/crm-audience-1204.test.cjs
 * FLOW      crm.list(consent) ──▶ crm-groups members(key) ──▶ one row each (consent code from lib/crm-groups verdictOf, overdue from the ONE flag isOverdue) ──▶ overdue filter ──▶ list-controls apply (q, sort) ──▶ a page, or the ids
 * CARD      06-crm-and-marketing/groups
 *
 * Reads only: nothing is sent and nothing is written. The audience SQL and the verdicts are lib/crm-groups' (laneMarketingIntegrity); the envelope, q, sort and ids are lib/list-controls and lib/page-limit.
 * A cost-blind login or one the books refuse money to gets owes_minor and late_days as null (lib/crm.list hides the figures before this file sees them; this file never adds a second test).
 */
const CG = require('./crm-groups');
const LC = require('./list-controls');
const PL = require('./page-limit');
const phones = require('./party-phone');

const ROUTE = 'GET /api/crm/segments/:key/audience';
const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;
const OVERDUE_FILTERS = ['1', '0', 'all'];

const refused = (message, status, code) => Object.assign(new Error(message), { status, code });

/** the consent code of the party for an offer on WhatsApp, as the send's gate reads it (OK when the gate says may) */
function consentCode(party) {
  const verdict = CG.verdictOf(party, CG.CHANNEL, CG.PURPOSE, new Set([String(party.party_id)])); /* chosen = themselves: the overdue stop is a separate column, never the consent code */
  return verdict.may ? 'OK' : verdict.code;
}

/** one audience row: the keys of the register row of this route (docs/contracts/list-sorts.json) plus the overdue flag and the phone */
function rowOf(party) {
  const dues = party.dues || {};
  return {
    party_id: String(party.party_id),
    name: party.display_name || '',
    phone: phones.phoneOf(party) || '',
    owes_minor: dues.owes_us_minor == null ? null : dues.owes_us_minor,
    late_days: dues.overdue_days == null ? null : dues.overdue_days,
    last_visit: (party.customer && party.customer.last_txn_at) || null,
    consent: consentCode(party),
    overdue: CG.isOverdue(party)
  };
}

/** the overdue filter: '1' only the overdue, '0' only the others, 'all' (the default) everyone; anything else is refused in a sentence */
function overdueFilterOf(query) {
  const asked = query && query.overdue != null ? String(query.overdue) : 'all';
  if (OVERDUE_FILTERS.indexOf(asked) < 0) throw refused('Overdue is 1, 0 or all.', 400, 'BAD_REQUEST');
  return asked;
}

/** { rows, total, page, limit, capped?, cap_note? } for one page, or { ids, total } when ids=1 */
async function audience(owner, key, query, options) {
  const asked = query || {}, opt = options || {};
  const target = CG.keyOf(key);
  if (!target) throw refused('That is not a segment or a group.', 400, 'BAD_KEY');
  const filter = overdueFilterOf(asked);
  LC.sortOf(ROUTE, asked); /* a sort key the register does not list is refused before any read */
  const crm = require('./crm');
  const list = await crm.list(owner, { consent: true, blind: !!opt.blind, no_money: !!opt.no_money });
  CG.mustBeCarried(list.parties, target); /* a group none of THIS shop's customers carries is a 404 (S35), as the send says */
  const members = CG.members(list.parties.filter((item) => item.customer && !crm.isLead(item)), target);
  const rows = members.map(rowOf).filter((row) => filter === 'all' || (filter === '1') === row.overdue);
  const matched = LC.apply(ROUTE, rows, asked);
  if (LC.wantsIds(asked)) return LC.idsOf(ROUTE, matched);
  const paging = PL.firstPageOf(asked, PAGE_DEFAULT, PAGE_MAX);
  return PL.pageOut('rows', matched, paging);
}

module.exports = { ROUTE, PAGE_DEFAULT, PAGE_MAX, rowOf, consentCode, overdueFilterOf, audience };
