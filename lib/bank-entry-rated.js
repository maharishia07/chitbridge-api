/* ADOPTED from chitbridge-engines v1.160.0 · bank-entry-rated · sha256 05f6b361d0d05d54b4c186870b0e647bbc7674aa68105cb37d106339aa237c29 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/**
 * src/bank-entry-rated.js — the rated-purchase steps of a bank line's tax, for a pack with several tax heads (FIN-new-1)
 * OWNER cb-finance
 * RISK money
 * OWNS returnTax (a sales return: the refund's legs per head from the ORIGINAL sale's kind and supply, through the same splitter) · outputTax (money IN on a rated pack: the output tax per head, CGST + SGST or IGST by the supply, through the one splitter handed in; waits when the state is not known) · taxKinds (what a person may answer as the tax kind of a purchase line, in the pack's own words) · ratedPack (does this pack take its purchase tax by rate and supplier) · billTax (the books' own bill laid on the event: the heads, the tax, the amount left) · the dated rate menu, the pack's supply kinds and the heads the bill carries.
 * CALLED BY bank-entry.js (taxOf_ → billTax, outputTax, taxKindAsked_ → ratedPack, its export taxKinds) · nothing else reads it.
 * FLOW rate and supplier named → rateKindOf_ (the pack's own dated menu, never a rate it does not list) → emptyBillTax_ → layBill_ (the heads the books' preview split) → { event, tax }.
 * ONE calculation: no tax is worked here. The tax is the books' own answer (ctx.heads); this only lays it on the event, and a bill that does not add up to the bank's figure is not laid.
 * CARD 16-finance/bank-reconciliation-and-bank-rail.
 */
(function (root) {
  'use strict';
  /** the tax-packs engine, from node or from the page's global (a hard need of this engine, declared in engines.json) */
  function taxPacks_() {
    var scope = typeof globalThis !== 'undefined' ? globalThis : root;
    if (scope.CBTaxPacks && typeof scope.CBTaxPacks === 'object' && Object.keys(scope.CBTaxPacks).length) return scope.CBTaxPacks;
    return typeof require === 'function' ? require('./tax-packs') : null;
  }
  /** the tax engine, from the page's global or from node (a hard need, declared in engines.json): a page has no require, so a node-only load would leave every taxed income line waiting for its state */
  function taxEngine_() {
    var scope = typeof globalThis !== 'undefined' ? globalThis : root;
    if (scope.CBTax && typeof scope.CBTax === 'object' && Object.keys(scope.CBTax).length) return scope.CBTax;
    return typeof require === 'function' ? require('./tax') : null;
  }
  /** the pack's dated rate menu on a day (read by tax-packs), or null when the pack has none */
  function datedMenu_(tax, day) {
    if (!Array.isArray(tax.rate_menu) || !tax.rate_menu.length) return null;
    var packs = taxPacks_();
    return packs && packs.menuAsOf ? packs.menuAsOf(tax, day) : null;
  }
  /** the rates a pack with several tax heads names on the line's day (its dated rate menu, read by tax-packs); [] when it has none */
  function menuRates_(pack, day) {
    var tax = pack && pack.tax;
    if (!tax) return [];
    var menu = datedMenu_(tax, day),
      rates = menu && Array.isArray(menu.rates) ? menu.rates : tax.rates || [];
    return rates.filter(function (rate) { return typeof rate === 'number'; });
  }
  /** the supply kinds a pack names ({} when it names none) */
  function supplyKindsOf_(pack) {
    return (pack && pack.tax && pack.tax.supplyKinds) || {};
  }
  /** a kind a pack names, as the line carries it: its id, rate and whether its tax is claimable */
  function namedKind_(id, kind) {
    return { id: id, rate: Number(kind.rate) || 0, credit: !!kind.credit };
  }
  /** FIN-new-1: a pack with SEVERAL tax heads (India) names no kind for a taxed purchase, the person names the RATE as 'gst_<rate>' from the pack's own dated menu; its zero kinds (nil, exempt, non_gst) are the pack's supplyKinds. → { id, rate, credit } | null (never a rate the pack does not list) */
  function rateKindOf_(pack, name, day) {
    var kinds = supplyKindsOf_(pack),
      hit = /^gst_(\d+(?:\.\d+)?)$/.exec(String(name)),
      rate = hit ? Number(hit[1]) : 0;
    if (kinds[name]) return namedKind_(name, kinds[name]);
    if (!(rate > 0) || menuRates_(pack, day).indexOf(rate) < 0) return null;
    return { id: name, rate: rate, credit: true };
  }
  /** whether a pack takes its purchase tax by the rate and the supplier (several tax heads), not by a kind of one head */
  function ratedPack_(pack) {
    return !!pack && Array.isArray(pack.taxHeads) && pack.taxHeads.length > 1 && !!(pack.tax && pack.tax.supplyKinds);
  }
  /**
   * taxKinds(pack, day) → [{ id, name, rate }]: what a person may answer as the tax kind of a purchase line, in the pack's own words. One head: its supply kinds. Several heads: its zero kinds, then one 'gst_<rate>' per rate of its dated menu above nothing.
   */
  function taxKinds(pack, day) {
    var kinds = supplyKindsOf_(pack),
      out = Object.keys(kinds).map(function (id) { return { id: id, name: kinds[id].name, rate: Number(kinds[id].rate) || 0 }; });
    if (!ratedPack_(pack)) return out;
    var scheme = pack.tax.scheme || ''; /* the pack's own name of its tax (India: GST), never typed here */
    return out.concat(menuRates_(pack, day).filter(function (rate) { return rate > 0; }).map(function (rate) { return { id: 'gst_' + rate, name: scheme + ' ' + rate + '%', rate: rate }; }));
  }
  /** the tax a rated purchase line carries before anything is asked: the rate, its claimability, and every answer still empty */
  function emptyBillTax_(kind, ctx) {
    return { kind: kind.id, rate: kind.rate, tax_minor: 0, credit: kind.credit, direction: 'input', basis: ctx.basis || null, invoice: null, invoice_answer: null, door: null, supplier_answer: null, supplier_gstin: null, heads: null, gross_minor: ctx.minor };
  }
  /** the bill's tax in minor units: CGST + SGST + IGST + cess, each as the books' preview split it */
  function headsTotalMinor_(bill, scale) {
    return Math.round(((Number(bill.cgst) || 0) + (Number(bill.sgst) || 0) + (Number(bill.igst) || 0) + (Number(bill.cess) || 0)) * scale);
  }
  /** the heads the books' bill carries (cgst, sgst, igst, cess, only the ones above zero) at the line's rate */
  function headsOf_(bill, rate) {
    var head = { rate: rate };
    ['cgst', 'sgst', 'igst', 'cess'].forEach(function (name) { if (Number(bill[name]) > 0) head[name] = Number(bill[name]); });
    return head;
  }
  /** the books' bill laid on the event: the tax and the heads, the amount left after the tax; nothing is laid when the bill does not add up to the bank's figure */
  function layBill_(posted, taxRow, ctx) {
    var bill = ctx.heads,
      scale = Math.pow(10, ctx.decimals);
    if (!bill) return { event: posted, tax: taxRow };
    var head = headsOf_(bill, taxRow.rate);
    taxRow.tax_minor = headsTotalMinor_(bill, scale);
    if (Math.round(Number(bill.taxable) * scale) + taxRow.tax_minor !== ctx.minor) return { event: posted, tax: Object.assign(taxRow, { heads_off: true, tax_minor: 0 }) }; /* the books' bill does not add up to the bank's figure: nothing is laid, the line says so */
    taxRow.heads = head;
    posted.amount = (ctx.minor - taxRow.tax_minor) / scale;
    posted.input_tax = head;
    return { event: posted, tax: taxRow };
  }
  /**
   * FIN-new-1: a purchase line of a RATED pack (India). The tax is the BOOKS' own answer, never worked here: the person names the rate and the supplier's tax number (or "no number, no credit"), the books' preview splits it by the two
   * states (CGST + SGST or IGST) and hands the heads back as ctx.heads ({ taxable, cgst, sgst, igst, cess, total }, the bill the preview built); this only lays them on the event. No number: asked (door 'bill', supplier_answer null).
   */
  function billTaxOf_(event, ctx, kindName) {
    var kind = rateKindOf_(ctx.pack, kindName, event.date);
    if (!kind) return { event: event, tax: null };
    var posted = Object.assign({}, event),
      taxRow = emptyBillTax_(kind, ctx);
    delete posted.tax_kind;
    if (!(kind.rate > 0)) return { event: posted, tax: taxRow };
    taxRow.door = 'bill';
    var said = ctx.supplier || null;
    if (said && said.none) return { event: posted, tax: Object.assign(taxRow, { credit: false, supplier_answer: 'none' }) };
    if (!said || !said.gstin) return { event: posted, tax: taxRow };
    Object.assign(taxRow, { supplier_answer: 'gstin', supplier_gstin: said.gstin });
    return layBill_(posted, taxRow, ctx);
  }
  /** the tax a rated INCOME line carries: the purchase row turned to the output direction, its door 'supply' (the state decides CGST + SGST or IGST) */
  function emptyOutputTax_(kind, ctx) {
    return Object.assign(emptyBillTax_(kind, ctx), { credit: false, direction: 'output', door: 'supply', supply: null, place_of_supply: null });
  }
  /** the supply of a money-in line, decided ONCE by tax.supplyType over the shop's state and the place of supply the caller settled (the caller fills a missing customer state with the shop's and tags it assumed: this engine parses no tax number); a plain ctx.supply still stands when no place is handed in → { supply, place } */
  function supplyOf_(ctx) {
    var place = ctx.place_of_supply && ctx.place_of_supply.state ? ctx.place_of_supply : null,
      engine = place ? taxEngine_() : null;
    if (!place || !engine) return { supply: ctx.supply, place: null };
    return { supply: engine.supplyType(ctx.shop_state, place.state), place: { state: String(place.state), source: place.source || 'given', assumed: place.assumed === true } };
  }
  /**
   * money IN on a rated pack (India): the line's output tax per head, through the ONE splitter handed in (bank-entry splitOf_). The supply (ctx.supply 'intra' | 'inter', decided by the caller from the shop's state and the place of supply) picks CGST + SGST or IGST;
   * any other answer lays NO tax and the line waits (billNeed 'place_of_supply'), never a taxed income line posted untaxed. A shop that may not collect (ctx.input_credit === false) is all income, no tax.
   */
  function outputTaxOf_(event, ctx, kindName, split) {
    var kind = rateKindOf_(ctx.pack, kindName, event.date);
    if (!kind) return { event: event, tax: null };
    var posted = Object.assign({}, event),
      taxRow = emptyOutputTax_(kind, ctx);
    delete posted.tax_kind;
    if (!(kind.rate > 0) || ctx.input_credit === false) return { event: posted, tax: Object.assign(taxRow, { door: null }) };
    var where = supplyOf_(ctx);
    if (where.supply !== 'intra' && where.supply !== 'inter') return { event: posted, tax: taxRow };
    ctx = Object.assign({}, ctx, { supply: where.supply });
    taxRow.place_of_supply = where.place;
    var scale = Math.pow(10, ctx.decimals),
      parts = split(ctx.minor / scale, kind.rate, ctx.currency, ctx.supply);
    if (!parts || !parts.heads) return { event: event, tax: null };
    var head = headsOf_({ cgst: parts.heads.cgst, sgst: parts.heads.sgst, igst: parts.heads.igst }, kind.rate);
    taxRow.tax_minor = Math.round(parts.tax * scale);
    taxRow.supply = ctx.supply;
    taxRow.heads = head;
    posted.amount = (ctx.minor - taxRow.tax_minor) / scale; /* amount + tax is exactly the bank's figure */
    posted.output_tax = head;
    return { event: posted, tax: taxRow };
  }
  /**
   * a SALES RETURN on a rated pack (India): the legs of the refund per head, from the kind of the ORIGINAL sale (ctx.sale_kind: gst_<rate> or a zero kind), through the ONE splitter handed in, the same one outputTax uses.
   * ctx.supply ('intra' | 'inter') is the original sale's own; any other answer lays no heads and the tax record waits (door 'supply', billNeed 'place_of_supply'). A zero kind, or a shop that collects no tax (ctx.collects === false), is all sales return, no tax legs.
   * returns { by_rate: [row], tax } or null (a kind the pack does not list, or a splitter that is not there): never a default kind.
   */
  function returnTaxOf_(ctx, split) {
    var kind = ctx.sale_kind ? rateKindOf_(ctx.pack, ctx.sale_kind, ctx.rate_day || ctx.date) : null;
    if (!kind) return null;
    var scale = Math.pow(10, ctx.decimals),
      taxRow = emptyOutputTax_(kind, ctx);
    if (ctx.collects === false) return { by_rate: [{ taxable: ctx.minor / scale }], tax: null };
    if (!(kind.rate > 0)) return { by_rate: [{ rate: 0, taxable: ctx.minor / scale }], tax: Object.assign(taxRow, { door: null }) };
    if (ctx.supply !== 'intra' && ctx.supply !== 'inter') return { by_rate: [{ rate: kind.rate, taxable: ctx.minor / scale }], tax: taxRow };
    var parts = split(ctx.minor / scale, kind.rate, ctx.currency, ctx.supply);
    if (!parts || !parts.heads) return null;
    taxRow.tax_minor = Math.round(parts.tax * scale);
    taxRow.supply = ctx.supply;
    taxRow.heads = headsOf_({ cgst: parts.heads.cgst, sgst: parts.heads.sgst, igst: parts.heads.igst }, kind.rate);
    return { by_rate: [Object.assign({ taxable: (ctx.minor - taxRow.tax_minor) / scale }, taxRow.heads)], tax: taxRow };
  }
  /**
   * FIN-175 slice 1: money IN from a named customer with no open invoice, taken as a SALE on a rated pack. The legs are returnTaxOf_'s (ONE rule, per head through the one splitter); the only difference is the door: no kind named by the owner = the line WAITS (door 'sale_kind', billNeed 'sale_tax_kind'), never a default rate and never silently untaxed.
   */
  function saleTaxOf_(ctx, split) {
    var scale = Math.pow(10, ctx.decimals);
    if (ctx.registration_unknown) return { by_rate: [{ taxable: ctx.minor / scale }], tax: { kind: null, rate: null, tax_minor: 0, credit: false, direction: 'output', door: 'registration', basis: ctx.basis || null, invoice: null, invoice_answer: null } }; /* critic 19 Dec: an unconfirmed registration lays no tax and WAITS, never taken as collecting */
    if (!ctx.sale_kind) return { by_rate: [{ taxable: ctx.minor / scale }], tax: { kind: null, rate: null, tax_minor: 0, credit: false, direction: 'output', door: 'sale_kind', basis: ctx.basis || null, invoice: null, invoice_answer: null } };
    var where = supplyOf_(ctx),
      legs = returnTaxOf_(Object.assign({}, ctx, { supply: where.supply }), split);
    if (legs && legs.tax && where.place) legs.tax.place_of_supply = where.place;
    return legs;
  }
  /** what a rated line still waits for, asked before anything else: a sale's place of supply; a purchase's supplier number (or 'no number, no credit'), then the tax split by the books; undefined when it waits for none */
  function billNeedOf_(tax) {
    if (tax.door === 'registration') return 'registration';
    if (tax.door === 'sale_kind') return 'sale_tax_kind'; /* a sale's tax kind, asked of the owner before the pack's default stands (bank-entry-takings) */
    if (tax.door === 'supply') return tax.supply ? undefined : 'place_of_supply';
    if (tax.door !== 'bill') return undefined;
    if (!tax.supplier_answer) return 'supplier_gstin';
    return tax.supplier_answer === 'gstin' && !tax.heads ? 'tax_heads' : undefined;
  }

  var EXPORTS = { taxKinds: taxKinds, ratedPack: ratedPack_, billTax: billTaxOf_, outputTax: outputTaxOf_, returnTax: returnTaxOf_, saleTax: saleTaxOf_, billNeed: billNeedOf_ };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBBankEntryRated. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBBankEntryRated = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
