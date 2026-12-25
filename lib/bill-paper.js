// @stage tested
// CALLED BY routes/chits.js   [sendPaper — the step after sendIssued]
// @stage-note CTRY-76: the server's ONE read of the shop's pack for the buyer line of a counter bill at send — held (not a tax invoice) or a refused buyer tax id. Never a recompute.
'use strict';
/**
 * bill-paper.js — WHAT PAPER A COUNTER BILL IS, read ONCE at send (CTRY-76 · Round 1 E2 · the owner Q1 30 Oct: HELD, refuse only a bad buyer tax id).
 *
 * OWNS      the server's read of the shop's country pack for the BUYER line of a tax invoice: `held` when the pack asks for the buyer
 *           (reg-au taxInvoice: from A$1,000 the buyer's identity or ABN, GST Act s.29-70(1)(c)(ii); reg-in r.46(f)) and nobody is named;
 *           `refusal` when the buyer's tax id fails THE one check — lib/profile taxIdRefusal, the same call shop setup (country-setup.js)
 *           and the profile save (entities.js) run. One ABN check for the shop and for the bill.
 * CALLED BY routes/chits.js sendPaper (after sendIssued, OUTSIDE its fail-open try: a refusal here must reach the counter)
 * FLOW      business_json { invoice (frozen) · customer } + the shop's country ──▶ country.packFor (null, never India) ──▶ tax-lines.heads
 *           ──▶ pack.taxInvoice(total minor, facts) ──▶ buyer named? tax id ok? ──▶ { held: { reason, why, cite } | null, refusal: { code, why, field } | null }
 * CARD      15-tax-and-country-packs/invoice-front-door
 *
 * ⚠️ NO ARITHMETIC: the figures are the frozen invoice's own (ValDtls through tax-lines.heads); the total is only moved into minor units for the
 * pack's threshold (books-cashflow toMinor, the api's one). The pack decides and words everything (buyer_why, cite); no country is named here.
 * ⭐ The engines' invoice.build (v1.73.0) is THE front door of a bill's paper and makes this same decision (ruleOf_ · buyerOf_ · decision_);
 * the api adopts it with the money pin move (PLAN-AU-PILOT PR-A1). Until then this is the server's one reader, written to the front door's
 * reading of the pack so the swap is one call. Name on the chit: the counter's own `business_json.not_invoice` ('shop_details' |
 * 'buyer_identity', till.html finish) — no second name for the paper's kind.
 * ⚠️ The buyer is NAMED when a name (not the counter's 'Walk-in' placeholder) or a tax id is on the bill — the till's buyerNamed, the engine's
 * 'identity' need. A pack whose rule lists more (reg-in buyer_needs name · address · State) is read the same way here, as the till reads it today;
 * the full list is the front door's reading and arrives with it (said in the PR, not a silent change for India).
 */
const COUNTRY = require('./country');
const taxLines = require('./tax-lines');
const { heads } = taxLines;
const WALK_IN = 'Walk-in'; /* the counter's placeholder for nobody (till.html chitOf; lib/tax-lines walkIn reads the same word) */
const REASON_BUYER = 'buyer_identity'; /* the counter's own value of business_json.not_invoice when the buyer is missing */
const REASON_HSN = 'hsn'; /* R6-02: a registered buyer's tax invoice with a line that has no HSN/SAC code (reg-in r.46(g)) */
const REASON_RATE = 'rate_off_menu'; /* R6-03: a line's rate is not on the pack's dated rate menu for the bill's day */
const CODE_OF = Object.freeze({ [REASON_BUYER]: 'INVOICE_HELD_BUYER', [REASON_HSN]: 'INVOICE_HELD_HSN', [REASON_RATE]: 'INVOICE_HELD_RATE' }); /* a reason's register code: the client branches on the code, never the words */
const CODE_TAX_ID = 'BUYER_TAX_ID_BAD';
const FIELD_TAX_ID = 'business_json.customer.gstin'; /* the slot the chit already has for the buyer's ABN / TRN / GSTIN (CX1) */
const NONE = Object.freeze({ held: null, refusal: null, rule: null }); /* no rule asked, so no `missing` key */
/**
 * WHAT A TAX INVOICE NEEDS ON IT where the pack says it only in sentences (`must`, never searched for words): one line per pack, with that pack's own citation, read by missingOf and by
 * nothing that holds or retitles a counter bill. A pack that brings `seller_needs` / `buyer_needs` as data is read instead (India's buyer_needs already is). Seller name and tax number are asked of every pack.
 */
const PARTICULARS = Object.freeze({
  AE: { cite: 'ER Art. 59(1)(b),(c),(d); 59(2)(b)', number: (rule) => rule.kind === 'full' /* (d): a sequential or unique number, asked of a full Tax Invoice */, seller: () => ['address'], buyer: (rule) => (rule.kind === 'full' && rule.buyer_trn ? ['name', 'address', 'tax_id'] : []) },
  AU: { cite: 'GST Act s.29-70(1)(c)', seller: () => [], buyer: (rule) => (rule.buyer_identity ? ['identity'] : []) },
  NZ: { cite: 'IR375 p.9-10', seller: () => [], buyer: (rule) => (rule.buyer_identity ? ['name', 'contact'] : []), tax_id: (rule) => rule.band !== 'to_200' }
});
/** where each particular sits on the frozen invoice's party (engine shape); `identity` = a name or a tax id, `contact` = any one way to reach them */
const SLOTS = Object.freeze({ name: ['LglNm', 'TrdNm'], address: ['Addr1'], tax_id: ['Gstin'], state: ['State', 'Pos'], identity: ['LglNm', 'Gstin'], contact: ['Addr1', 'Ph', 'Em', 'TrdNm'] });
const carries = (party, what) => SLOTS[what].some((key) => !!text(party && party[key]) && text(party[key]) !== WALK_IN);

/** what the rule asks of each side: the pack's own data first, else the table's line */
function needsOf(table, rule) {
  const sellerTaxId = table.tax_id && !table.tax_id(rule) ? [] : ['tax_id'];
  const tableBuyer = table.buyer ? table.buyer(rule) : [];
  return {
    seller: rule.seller_needs || ['name', ...sellerTaxId, ...(table.seller ? table.seller(rule) : [])],
    buyer: Array.isArray(rule.buyer_needs) ? rule.buyer_needs : tableBuyer
  };
}
/** the number, where the rule asks one of this kind of invoice and it has none */
function unnumberedOf(table, rule, invoice) {
  return table.number && table.number(rule) && !text(invoice.DocDtls && invoice.DocDtls.No) ? [{ who: 'seller', what: 'number' }] : [];
}
/** what the pack's rule asks and the invoice does not carry → [{ who: 'seller'|'buyer', what }] (the engine's invoice.build names the buyer's list `missing` too); [] when the rule asks no tax invoice */
function missingOf(country, rule, invoice) {
  if (!rule) return [];
  const table = PARTICULARS[String(country || '').toUpperCase()] || {};
  const needs = needsOf(table, rule);
  const lacking = (who, party) => needs[who].filter((what) => SLOTS[what] && !carries(party, what)).map((what) => ({ who, what: what === 'identity' ? 'name' : what }));
  return lacking('seller', invoice.SellerDtls).concat(unnumberedOf(table, rule, invoice), lacking('buyer', invoice.BuyerDtls));
}

const text = (value) => String(value == null ? '' : value).trim();
/** a major-unit figure in the currency's minor units — the api's one (lib/books-cashflow toMinor), found at call time: that module reaches the db */
const toMinor = (amount, currency) => require('./books-cashflow').toMinor(amount, currency);

/** the bill's buyer is NAMED: a typed name that is not the placeholder, or their tax id (what reg-au's buyer_identity asks for) */
function buyerNamed(customer) {
  const named = customer && typeof customer === 'object' ? customer : {};
  const name = text(named.name);
  return !!text(named.gstin) || (!!name && name !== WALK_IN);
}

/** the frozen invoice of a counter bill, or null when the bill carries none worth reading (no ValDtls, no total) */
function frozenInvoiceOf(businessJson) {
  const invoice = businessJson && businessJson.invoice;
  if (!invoice || typeof invoice !== 'object' || !invoice.ValDtls) return null;
  return Number.isFinite(Number(invoice.ValDtls.TotInvVal)) ? invoice : null;
}

/** the pack's taxInvoice answer for this frozen invoice — the front door's call shape (engines invoice.js ruleOf_), or null when the pack has no rule */
function ruleOf(pack, invoice, currency, buyerTaxId) {
  if (!pack || typeof pack.taxInvoice !== 'function') return null;
  const figures = heads(invoice);
  const items = Array.isArray(invoice.ItemList) ? invoice.ItemList : [];
  const rated = (item) => Number(item.GstRt) > 0;
  return pack.taxInvoice(toMinor(figures.total, currency), {
    buyer_registered: !!buyerTaxId,
    taxable_minor: toMinor(figures.taxable, currency),
    taxable_lines: items.filter(rated).length,
    exempt_lines: items.filter((item) => !rated(item)).length,
    reverse_charge: !!(invoice.TranDtls && invoice.TranDtls.RegRev === 'Y')
  });
}

/** does the pack's answer want the buyer on this paper — its own list, a tax id (r.46(e) / AE buyer_trn) or an identity (AU: name or ABN) */
function buyerWanted(rule) {
  if (!rule) return false;
  if (Array.isArray(rule.buyer_needs) && rule.buyer_needs.length) return true;
  return !!(rule.buyer_identity || rule.buyer_tax_id || rule.buyer_trn);
}

/** the buyer's tax id on the bill, checked by the pack's own rule through THE one check (profile.taxIdRefusal) — a refusal, or null when it checks out */
function taxIdRefusalOf(country, buyerTaxId) {
  const refused = require('./profile').taxIdRefusal(country, buyerTaxId);
  return refused ? { code: CODE_TAX_ID, why: refused.why, field: FIELD_TAX_ID } : null;
}

/**
 * paperOf({ country, business_json, currency }) → { held, refusal, rule, missing }
 *   missing  [{ who, what }] the pack's particulars this invoice lacks (missingOf); told to the person, it holds nothing and changes no counter bill's title
 *   held     { reason: 'buyer_identity', why (the pack's buyer_why), cite } — the pack wants the buyer on this tax invoice and nobody is named;
 *            the sale stands, the paper is "Bill — not a tax invoice" until the buyer is named (s.29-70(2): 28 days after a request)
 *   refusal  { code: 'BUYER_TAX_ID_BAD', why, field } — the buyer's tax id on the bill fails the pack's own check (reg-au ABN mod-89, reg-in GSTIN)
 *   rule     the pack's answer, for a caller that wants to say more; null when nothing applied
 * Nothing when: not a counter bill with its frozen invoice · no pack for the country (the shop could not exist) · the pack has no taxInvoice rule ·
 * the invoice carries no tax (a GST-free sale, an export, an unregistered shop: not a tax invoice, nothing to hold or check).
 */
function paperOf(input) {
  const businessJson = (input && input.business_json) || {};
  const invoice = frozenInvoiceOf(businessJson);
  const pack = invoice ? rulePackOf(input.country) : null;
  if (!pack || !(heads(invoice).tax > 0)) return NONE;
  const customer = customerOf(businessJson);
  const buyerTaxId = text(customer.gstin);
  const refusal = buyerTaxId ? taxIdRefusalOf(input.country, buyerTaxId) : null;
  if (refusal) return { held: null, refusal, rule: null, missing: [] };
  const rule = ruleOf(pack, invoice, input.currency, buyerTaxId);
  const billDay = taxLines.billDayOf(businessJson, businessJson.purpose, null, { country: input.country });
  return { held: heldOf(rule, customer) || hsnHeldOf(rule, invoice) || rateHeldOf(pack, invoice, billDay), refusal: null, rule, missing: missingOf(input.country, rule, invoice) };
}

/** the shop's pack when it states a taxInvoice rule; null for no pack (never India) or a pack without the rule */
function rulePackOf(country) {
  const pack = COUNTRY.packFor(country);
  return pack && typeof pack.taxInvoice === 'function' ? pack : null;
}

/** the buyer the counter wrote on the bill (business_json.customer), an empty record when none */
function customerOf(businessJson) {
  return businessJson.customer && typeof businessJson.customer === 'object' ? businessJson.customer : {};
}

/** held when the pack wants the buyer on this paper and nobody is named — the pack's own sentence (buyer_why, when the adopted release states one;
 *  reg-au carries it from v1.73.0, reg-in from v1.73.0) and its cite; null otherwise. The sentence a PERSON reads is the register's
 *  (docs/ERROR-CODES.md INVOICE_HELD_BUYER), so no words are typed here when a pack has none yet. */
function heldOf(rule, customer) {
  if (!buyerWanted(rule) || buyerNamed(customer)) return null;
  return { reason: REASON_BUYER, code: CODE_OF[REASON_BUYER], why: rule.buyer_why || null, cite: rule.cite || null };
}

/** the lines of a frozen invoice that carry a rate: a reverse-charge line (RcmCd) and an unrated one are the engine's own business */
const ratedItemsOf = (invoice) => (Array.isArray(invoice.ItemList) ? invoice.ItemList : []).filter((item) => item && !item.RcmCd && !item._unrated && item.GstRt !== undefined && item.GstRt !== null);

/**
 * ⭐ R6-02 (Fable country review): held when the pack's tax-invoice rule asks the HSN of every line (`rule.hsn_needed`: India, a REGISTERED recipient, CGST Rules r.46(g)) and a line has none.
 * Presence only: the api holds no turnover, so the digit count (Notification 78/2020-CT) is never assumed here (the engines' invoice.build checks it when the shop's turnover is handed in).
 * A rule that does not say `hsn_needed` (every pack before the engines adopt, every other country) holds nothing.
 */
function hsnHeldOf(rule, invoice) {
  if (!rule || !rule.hsn_needed) return null;
  const lacking = ratedItemsOf(invoice).filter((item) => !text(item.HsnCd).replace(/\D/g, ''));
  if (!lacking.length) return null;
  const names = lacking.map((item) => text(item.PrdDesc) || 'line ' + item.SlNo).join(', ');
  return { reason: REASON_HSN, code: CODE_OF[REASON_HSN], why: names + ': ' + (rule.hsn_why || 'a line has no product or service code the pack asks for'), cite: rule.cite || null };
}

/**
 * ⭐ R6-03 (Fable country review): held when a line's rate is not on the pack's dated rate menu for the bill's own day — the engines' ONE reader (tax-packs.rateOnMenu), asked here at
 * issue. NEVER re-rated: which live rate applies is the merchant's. A pack with no dated menu (AU, AE), a bill with no day, and a rate with no menu row of that day ask nothing.
 */
function rateHeldOf(pack, invoice, billDay) {
  const menu = pack && pack.tax && Array.isArray(pack.tax.rate_menu) ? pack.tax : null;
  if (!menu || !billDay) return null;
  const offMenu = ratedItemsOf(invoice)
    .map((item) => ({ item, ask: require('./tax-packs').rateOnMenu(menu, item.GstRt, billDay) }))
    .filter((row) => row.ask.row_from && !row.ask.on_menu);
  if (!offMenu.length) return null;
  return { reason: REASON_RATE, code: CODE_OF[REASON_RATE], why: offMenu.map((row) => (text(row.item.PrdDesc) || 'line ' + row.item.SlNo) + ': ' + row.ask.why).join(' '), cite: offMenu[0].ask.row_from };
}

module.exports = { paperOf, missingOf, PARTICULARS, buyerNamed, hsnHeldOf, rateHeldOf, REASON_BUYER, REASON_HSN, REASON_RATE, CODE_OF };
