'use strict';
/**
 * lib/shelf-need.js — CTR-291: whether pricing a quote's lines reads the tax shelf.
 * OWNS      the one question, asked before the read
 * CALLED BY routes/tax.js (POST /compute)
 * FLOW      lines + seller → a line with no rate or price · or a 0% line of a seller who charges tax (its reason is on the product)
 * OWNER     cb-accounting
 * RISK      money
 * CARD      14-accounting/README
 */
const taxShelf = require('./tax-shelf');
const taxPacks = require('./tax-packs');

/** a seller who charges no tax (tax-shelf.chargesTax, the one reader; null = nobody said, read as not charging) has no 0% reason, so nothing is read for it */
function needsShelf(lines, seller) {
  if (lines.some((item) => item.gst_rate == null || item.listPrice == null)) return true;
  if (!lines.some((item) => Number(item.gst_rate) === 0)) return false;
  return taxShelf.chargesTax({ gstin: seller.Gstin, reg_type: seller.RegType }, taxPacks.packFor(seller.Country)) === true;
}

module.exports = { needsShelf };
