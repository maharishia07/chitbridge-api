'use strict';
/**
 * CARD 28-platform-and-operations/policy
 * policy-pack-default.js — what a policy flag is for a shop that never set it: the country pack's own answer (ACC-514, 14 Dec 2026), split out of lib/policy.js so that file does not grow (rule: split, don't raise).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      defaultOf (a flag's default for a shop's country: the flag's own `def`, a yes/no the pack states, or the pack's starting tax RATE) · basisPointsOfRate · rateOfBasisPoints (the ONE pair that turns a rate in percent into the basis points the flag stores, and back)
 * CALLED BY lib/policy.js packDefaultOf (flagOf and read: every invoice path and the settings screen) · lib/default-tax-rate.js ownerRateOf (the flag back to a percent)
 * FLOW      FLAGS[key] + the shop's country ──▶ regulation.packFor(country).tax ──▶ the flag's default (a rate in basis points, 'yes' / 'no', or `def`)
 * ⚠️ The number lives in the pack, never here; no country is named. An unknown country or an unreadable pack answers the flag's own default (null: nobody said), logged.
 */
const logger = require('./logger');

/** one basis point, in percent: a rate is carried as whole basis points (0.25% = 25) so 0.25 and 1.5 survive the number flag's truncation */
const BASIS_POINT = 0.01;

/** a rate in percent (the pack's figure: 0.25, 1.5, 18) as whole basis points; Math.round absorbs the float noise (0.07 → 7) */
const basisPointsOfRate = (rate) => Math.round(rate / BASIS_POINT);

/** whole basis points back to the rate in percent (1800 → 18, 25 → 0.25); twelve significant digits drop the float tail (57 → 0.57, not 0.5700000000000001) */
const rateOfBasisPoints = (basisPoints) => Number((basisPoints * BASIS_POINT).toPrecision(12));

/**
 * the pack's starting RATE for a flag that has `packRate` (default_tax_rate_bp): `tax.default_rate` (a pack with several rates: IN 18), else its one `tax.standard_rate` (AU 10, AE 5, NZ 15), in basis points;
 * `fallback` (null: nobody said) when the pack names neither or cannot be read. The rule is the same in every country; the number lives in the pack, never here.
 */
function packRateDefaultOf(country, fallback) {
  try {
    const pack = require('./regulation').packFor(String(country).trim().toUpperCase());
    const packTax = pack && pack.tax ? pack.tax : {};
    const rate = typeof packTax.default_rate === 'number' ? packTax.default_rate : typeof packTax.standard_rate === 'number' ? packTax.standard_rate : null;
    return rate === null ? fallback : basisPointsOfRate(rate);
  } catch (e) {
    logger.fellBack('policy packRateDefaultOf: the pack could not be read — the flag’s own default stands', e);
    return fallback;
  }
}

/** a flag's default for a shop in `country`: a tax RATE flag takes the pack's rate; a flag with a `packKey` takes the pack's yes/no (true → 'yes', false → 'no'); any other, or no country, its own `def` */
function defaultOf(flag, country) {
  if (flag.packRate && country) return packRateDefaultOf(country, flag.def);
  if (!flag.packKey || !country) return flag.def;
  let said = null;
  try {
    const pack = require('./regulation').packFor(String(country).trim().toUpperCase());
    said = pack && pack.tax ? pack.tax[flag.packKey] : null;
  } catch (e) {
    logger.fellBack('policy packDefaultOf: the pack could not be read — the flag’s own default stands', e);
  }
  return said === true ? 'yes' : said === false ? 'no' : flag.def;
}

module.exports = { defaultOf, basisPointsOfRate, rateOfBasisPoints };
