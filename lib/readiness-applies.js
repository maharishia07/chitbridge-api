'use strict';
/*
 * lib/readiness-applies.js - which papers apply to THIS shop: the standard's own applicability at the shop's home country and sector (readiness.standardApplies, the trade lanes' rule).
 * OWNS      appliesTest(entity_id, held, named) → (paper) → boolean · papersFor(entity_id) → the shop's readiness, each paper that neither applies nor is on record marked `other`
 * CALLED BY lib/kyb (yourself) · lib/books-risk-route (the Compliance list)
 * FLOW      profile sectors (else the shop's trade) + stated country ──▶ each standard's applicability ──▶ a paper on record, or with no standard row, always applies
 * OWNER     cb-compliance
 * RISK      a paper wrongly left out of the count reads as "nothing to do": any doubt, or a failed read, applies
 * CARD      23-compliance-trade-and-attestation/trade-readiness
 */
const log = require('./logger');
const readiness = require('./readiness');

/** the shop's home country, its sectors' categories and the active standards: what an applicability is held against */
async function factsOf(entity_id) {
  const govresolve = require('./govresolve'); /* VERT-13: THE resolver of the shop's trade */
  const kept = await require('./profile').getProfile(entity_id); /* no catch: a failed read rejects, and appliesTest then takes every paper to apply */
  const declared = (kept && kept.sectors) || [];
  const sectors = govresolve.sectorsOrTrade(declared, declared.length ? null : await govresolve.verticalOf(entity_id));
  const home = await readiness.originOf(entity_id); /* TRADE-SRV1 G2: the stated country; unknown → only the standards that apply anywhere */
  let categories = [];
  for (const sector of sectors.slice(0, 3)) categories = categories.concat(await readiness.verticalCategories(sector));
  const standards = {};
  for (const one of await readiness.activeStandards()) standards[one.standard_key] = one;
  return { home, categories, standards };
}

/** whether a standard says anything about who it is for: one with no condition is for anybody, and so proves nothing about this shop */
const hasCondition = (standard) => Object.values(standard.applicability || {}).some((value) => (Array.isArray(value) ? value.some((one) => one !== 'any') : Boolean(value)));

/** held(paper) says what the shop has on record; `named` asks for a condition that fits, not only none that rules it out; a failed read answers "applies" for every paper */
async function appliesTest(entity_id, held, named) {
  let facts = null;
  try {
    facts = await factsOf(entity_id);
  } catch (err) {
    log.fellBack('readiness applies: failed — every paper is taken to apply', err);
  }
  const applies = (paper) => {
    if (held(paper)) return true;
    const standard = facts && facts.standards[paper.standard];
    if (!standard) return true;
    return (!named || hasCondition(standard)) && readiness.standardApplies(standard, facts.home, facts.home, facts.categories);
  };
  applies.home = facts ? facts.home : null; /* handed back so that a caller does not read the country again */
  return applies;
}

/** the Compliance list's papers count three ways: any record the shop has given (it holds it, or said it applies), else a condition of the standard that fits this shop */
async function papersFor(entity_id) {
  const read = await readiness.resolveReadiness(entity_id, { earlier: true });
  const applies = await appliesTest(entity_id, (paper) => paper.status !== 'pending', true);
  return Object.assign({}, read, { clearances: (read.clearances || []).map((paper) => (applies(paper) ? paper : Object.assign({}, paper, { other: true }))) });
}

module.exports = { appliesTest, papersFor };
