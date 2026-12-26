'use strict';
// CALLED BY lib/compliance-register, lib/readiness, lib/kyb (and through kyb.daysUntil, lib/entity-header)
// @stage-note [COMPLIANCE] days left on a paper
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/days-left.js - THE one count of days left until a paper's last valid day, and what that makes the paper. A leaf module.
 * OWNS      RENEW_SOON_DAYS · daysLeft(until, today) · paperState(until, today)
 * FLOW      a valid_until (date or text) + today's day (the shop's, where the caller knows the shop) ──▶ whole calendar days ──▶ no_end | expired | renew_soon | valid
 * OWNER     cb-compliance
 * RISK      a wrong day calls a lapsed licence valid
 */
const { daysBetween } = require('./books-cashflow-days');
const Engines = require('./books-engines');

/** a paper is to be renewed soon from this many days before its last valid day (that day itself is still valid) */
const RENEW_SOON_DAYS = 60;

/** whole calendar days from `today` (YYYY-MM-DD) to `until`; null when no end date was given; below zero once it has passed */
const daysLeft = (until, today) => (until ? daysBetween(today, Engines.ymd(until)) : null);

/** → { days_left, paper: 'no_end' | 'expired' | 'renew_soon' | 'valid' } */
function paperState(until, today) {
  const days = daysLeft(until, today);
  if (days === null) return { days_left: null, paper: 'no_end' };
  if (days < 0) return { days_left: days, paper: 'expired' };
  return { days_left: days, paper: days <= RENEW_SOON_DAYS ? 'renew_soon' : 'valid' };
}

module.exports = { RENEW_SOON_DAYS, daysLeft, paperState };
