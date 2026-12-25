// OWNS      what a counterparty may see about an entity and how well it is known: factsOf(row), GST_STATES
/**
 * public-facts.js — WHAT A COUNTERPARTY MAY SEE ABOUT AN ENTITY, WITH HOW WELL IT IS KNOWN.
 *
 * Athi, 2026-09-05 (from Chola's Suppliers screen): "trade-ready verified information should display on the left-hand side —
 * or given information?" Both, each labelled: the facts the profile map holds about a business (GSTIN · state · registration
 * type) with their RUNG — declared (they typed it) · copied (their own books, via the connector) · checked (our arithmetic:
 * the check digit, the state code) · verified (a registry) — and where and when it came from.
 *
 * ⚠️ NEVER THE VAULT. Only the identities row (gstn · country · policy_flags.profile_provenance · gst_registration) is read,
 * and only fields a counterparty already sees on an invoice. Phone, email, PAN and bank rows stay private.
 
 * CALLED BY routes/relationships.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 * FLOW      identities row ──▶ factsOf(row) ──▶ { gstin, state, reg_type, rung, source, as_of } ──▶ routes/relationships.js shows a counterparty only these public facts (never phone, e-mail, PAN, bank)
 * CARD      21-compliance-attestation-and-trade/know-your-business
 */
'use strict';
const log = require('./logger');
const { stateOfGstin } = require('./buyer-state'); /* the ONE reader of a GSTIN's state */
const GST_STATES = {
  '01': 'Jammu & Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra & Nagar Haveli and Daman & Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory'
};
const RANK = { declared: 1, copied: 2, checked: 3, verified: 4 };

/** an object column as it is, or an empty one */
const asObject = (value) => (value && typeof value === 'object' ? value : {});

/** upper case, or null for nothing */
const upperOrNull = (value) => (value ? String(value).toUpperCase() : null);

/** what a public lookup of this GSTIN adds: the rung our own check of it earns, or null */
function assessedRung(gstin, rung) {
  const assessed = require('./profile-map').assess({ gstin: { value: gstin, rung } });
  return (assessed.fields && assessed.fields.gstin && assessed.fields.gstin.rung) || null;
}

/** the GSTIN's rung: the recorded one, raised when the check digit we can test ourselves says more */
function gstinRung(gstin, recorded) {
  const rung = (recorded && recorded.rung) || (gstin ? 'declared' : null);
  if (!(gstin && rung && RANK[rung] < RANK.checked)) return rung;
  try {
    const found = assessedRung(gstin, rung);
    if (found && RANK[found] > RANK[rung]) return found;
  } catch (e) {
    log.fellBack('public-facts factsOf: the helper failed — carried on without it', e);
  }
  return rung;
}

/** where the recorded GSTIN came from and when */
const provenanceOf = (recorded) => ({ source: (recorded && recorded.source) || null, as_of: (recorded && recorded.as_of) || null });

/** factsOf(identityRow) → { gstin, gstin_rung, state, state_code, reg_type, country, source, as_of, rung } or null when nothing is known */
function factsOf(row) {
  if (!row) return null;
  const flags = asObject(row.policy_flags);
  const gstin = row.gstn ? String(row.gstn).trim().toUpperCase() : null;
  const recorded = asObject(flags.profile_provenance).gstin || null;
  /* the check we can make ourselves, so a typed GSTIN with a right check digit still says "checked" here */
  const gstin_rung = gstinRung(gstin, recorded);
  const state_code = stateOfGstin(gstin);
  const out = {
    gstin,
    gstin_rung,
    state: state_code ? GST_STATES[state_code] || null : null,
    state_code,
    reg_type: flags.gst_registration ? String(flags.gst_registration) : null,
    country: upperOrNull(row.country),
    ...provenanceOf(recorded),
    /* the lowest rung among what is shown — the honest single word for the card */
    rung: gstin_rung || null
  };
  return out.gstin || out.country ? out : null;
}
module.exports = { factsOf, GST_STATES };
