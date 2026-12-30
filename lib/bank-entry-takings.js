/* ADOPTED from chitbridge-engines v1.182.0 · bank-entry-takings · sha256 0f8a1d98152cd2fb3f4dcf6a3d6e55884bf6298178d59ab329f80edae37accfa — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/**
 * src/bank-entry-takings.js — A BANK FIGURE TAKEN AS SALES: card takings paid in (W-56) and a named customer's sale paid by bank (B2)
 * OWNER cb-finance
 * RISK money and tax
 * OWNS listed · ownMoneyIn (money in that is a sale with no invoice, or the owner's own) · takingsOf (the ONE rule: a bank figure as a sale at the rate of the kind the owner NAMED (ctx.sale_kind, a zero kind allowed), else the pack's one taxable rate shown as a proposal that waits when ctx.ask_kind; tax-inclusive) · cardSales (the walk-in sales entry for a card settlement with no takings to clear) · customerSale (the sale_bill entry for money in from a named, existing customer with no open invoice) · salesReturn (the return entry for a refund paid out to a customer, the legs of the ORIGINAL sale's kind)
 * CALLED BY bank-entry.js (cardSales, customerSale, handing in its own tax splitter) · bank-recon.js reaches them through bank-entry.
 * FLOW ctx { pack, currency, minor (the line, tax included), decimals, date, basis, collects, party? } → takingsOf → { by_rate: [row], tax } → the existing posting event (walkin_day, sale_bill) the caller composes through posting.post.
 * ONE calculation: no rate is written here and no tax is divided here. The rate is the pack's `taxable` supply kind and the sum is the tax engine's splitLineTax, handed in by bank-entry (split) so the one splitter stays one.
 * CARD 16-finance/bank-reconciliation-and-bank-rail.
 */
(function (root) {
  'use strict';
  /** a pack with exactly ONE tax head and supply kinds (AU, NZ, AE, JP) */
  function oneHeadPack_(pack) {
    return !!pack && typeof pack.supplyKindOf === 'function' && Array.isArray(pack.taxHeads) && pack.taxHeads.length === 1;
  }
  /** ctx.ask_kind: the sheet asks the kind before the pack's default is taken as said (opt-in until every caller sends sale_kind): the tax record's door says what it waits for */
  function askDoor_(chosen, ctx) {
    return !chosen.told && ctx.ask_kind ? 'sale_kind' : null;
  }
  /** the kind a sale is taken at: the one the owner NAMED (ctx.sale_kind; a zero kind is an answer: GST-free, exempt), else the pack's own default kind (taxable AU, NZ; standard AE, JP) shown as a proposal only; null when neither can be taken */
  function saleKindOf_(pack, ctx) {
    var told = ctx.sale_kind ? pack.supplyKindOf({ supply_kind: ctx.sale_kind }) : null,
      kind = told || (ctx.strict_kind ? null : pack.supplyKindOf({})); /* strict_kind: a return never falls back to the pack's default */
    return kind && (told || kind.rate > 0) ? { kind: kind, told: !!told } : null;
  }
  /** a sale the owner named a zero-rated kind for: the whole figure is sales, a tax record of rate 0 (no tax is given a sale that never charged it) */
  function zeroTakings_(kind, ctx) {
    return { by_rate: [{ rate: 0, taxable: ctx.minor / Math.pow(10, ctx.decimals) }], tax: { kind: kind.id, rate: 0, tax_minor: 0, credit: false, direction: 'output', basis: ctx.basis || null, invoice: null, invoice_answer: null } };
  }
  /**
   * takingsOf(ctx, split) → { by_rate: [row], tax } | null: a bank figure taken as a sale at the pack's ONE taxable rate, tax-inclusive through `split(gross, rate, currency)` (bank-entry's splitOf_); null when the pack has no single taxable head or no rate.
   * A shop that collects no tax (ctx.collects === false) is all sales: tax null.
   */
  function takingsOf(ctx, split) {
    var pack = ctx && ctx.pack;
    if (!oneHeadPack_(pack)) return null;
    var chosen = saleKindOf_(pack, ctx);
    if (!chosen) return null;
    var kind = chosen.kind,
      scale = Math.pow(10, ctx.decimals);
    if (ctx.collects === false) return { by_rate: [{ taxable: ctx.minor / scale }], tax: null };
    if (!(kind.rate > 0)) return zeroTakings_(kind, ctx);
    var parts = split(ctx.minor / scale, kind.rate, ctx.currency);
    if (!parts) return null;
    var taxMinor = Math.round(parts.tax * scale),
      row = { rate: kind.rate, taxable: (ctx.minor - taxMinor) / scale };
    row[pack.taxHeads[0]] = parts.tax;
    return { by_rate: [row], tax: { kind: kind.id, rate: kind.rate, tax_minor: taxMinor, credit: false, direction: 'output', basis: ctx.basis || null, invoice: null, invoice_answer: null, door: askDoor_(chosen, ctx) } };
  }
  /**
   * cardSales(ctx, split) → { event, tax } | null: W-56 (walk 3 Dec). A card / EFTPOS settlement paid into the bank when the books hold NO card takings to clear is the takings themselves: a walk-in sales entry (Dr bank the whole figure, Cr sales, Cr output tax), never Dr bank / Cr clearing.
   * null when the pack cannot say it: the caller keeps the clearing proposal.
   */
  function cardSales(ctx, split) {
    var takings = takingsOf(ctx, split);
    if (!takings) return null;
    return { event: { type: 'walkin_day', date: ctx.date, currency: ctx.currency, modes: { bank: ctx.minor / Math.pow(10, ctx.decimals) }, by_rate: takings.by_rate }, tax: takings.tax };
  }
  /**
   * customerSale(ctx, split, ratedSale) → { event, tax } | null: B2. Money in from a NAMED, EXISTING customer with no open invoice is a new sale paid by bank: the existing sale_bill event (Dr bank the whole figure, Cr sales, Cr output tax; the customer is on the entry and nets to nil). null when the pack cannot say it or no party is named.
   */
  function customerSale(ctx, split, ratedSale) {
    var takings = ctx.rated ? (ratedSale ? ratedSale(ctx, split) : null) : takingsOf(ctx, split); /* a pack with several tax heads (India) lays the sale per head: the rated engine, the same splitter */
    if (!takings || !ctx.party) return null;
    return { event: { type: 'sale_bill', party: ctx.party, date: ctx.date, currency: ctx.currency, by_rate: takings.by_rate, paid: { bank: ctx.minor / Math.pow(10, ctx.decimals) } }, tax: takings.tax };
  }
  /**
   * salesReturn(ctx, split, ratedReturn) → { event, tax } | null: FIN-new-2 (Athi 4 Dec 2026: a refund paid to a customer from a bank line is a SALES RETURN), 13 Dec 2026: of a NAMED sale. Money OUT to a customer is the existing `return` event with the bank as the refund (Dr sales returns · Dr output tax per head · Cr bank), so sales and the output tax both fall.
   * The tax kind is the ORIGINAL sale's (ctx.sale_kind), never the pack's default and never asked: a pack with several tax heads (India) is laid per head by `ratedReturn` (bank-entry-rated.returnTax, handed in by bank-entry), a one-head pack by takingsOf with the kind held strict.
   * null when no party or no sale kind is given, the kind is not the pack's, or the pack cannot say it (a rated pack with no rated engine: never one head).
   */
  function salesReturn(ctx, split, ratedReturn) {
    if (!ctx.party || !ctx.sale_kind) return null;
    var takings = ctx.rated ? (ratedReturn ? ratedReturn(ctx, split) : null) : takingsOf(Object.assign({}, ctx, { strict_kind: true }), split);
    if (!takings) return null;
    return { event: { type: 'return', party: ctx.party, date: ctx.date, currency: ctx.currency, by_rate: takings.by_rate, refund: { bank: ctx.minor / Math.pow(10, ctx.decimals) } }, tax: takings.tax };
  }
  /**
   * moneyInItems(pack) (inside listed) → the two answers of bank-entry.whatIsThis for money that is the shop's own: a sale with no invoice (the api's kind bank_sale) and the owner's money put in (kind capital).
   * Which of them a country offers is the pack's own bank.money_in; a pack without it offers nothing.
   */
  function moneyInItems(pack) {
    var offers = (pack && pack.bank && pack.bank.money_in) || [];
    var ledger = function (role) {
      return (pack.ledgers || []).filter(function (one) { return one.role === role; }).map(function (one) { return { role: one.role, code: one.code, name: one.name }; });
    };
    return [
      { id: 'sale', words: 'Sales', side: 'in', event: 'walkin_day', ask: null, accounts: ledger('sales'), fixed: 'sales', own: true },
      { id: 'owner_capital', words: "Owner's money put in", side: 'in', event: 'manual', ask: null, accounts: ledger('capital'), fixed: 'capital', own: true }
    ].filter(function (one) { return offers.indexOf(one.id) >= 0; });
  }
  /** the closed list with the two money-in answers after the income ones, less what the api refuses this person (handed in by the caller: the engine never decides a right) */
  function listed(items, pack, refused, notOffered) {
    return items.slice(0, 2).concat(moneyInItems(pack), items.slice(2)).filter(function (item) {
      var shut = (refused || []).indexOf(item.id) >= 0;
      if (shut) notOffered.push({ id: item.id, words: item.words, why: 'not offered to this person' });
      return !shut;
    });
  }
  /** a sale with no tax on it: the whole figure is sales; `kind` names the pack's zero kind the person picked (its own sales ledger), absent when the shop charged none */
  function untaxedSale_(ctx, gross, kind) {
    var row = { rate: 0, taxable: gross };
    if (kind) row.kind = kind;
    return { by_rate: [row], tax: kind ? { kind: kind, rate: 0, tax_minor: 0, credit: false, direction: 'output', basis: ctx.basis || null, invoice: null, invoice_answer: null } : null };
  }
  /** a shop that collects no tax, or money of a day before its registration began */
  function chargesNone_(ctx) {
    return ctx.collects === false || (!!ctx.registered_on && String(ctx.date) < String(ctx.registered_on));
  }
  /** whether the pack keeps a sales ledger for the zero kind named */
  function salesLedgerOf_(ctx) {
    return (ctx.pack.ledgers || []).some(function (one) { return one.role === 'sales_' + ctx.sale_kind; });
  }
  /** the sale's rows at the tax kind the person named, never an assumed one; a zero kind only where the pack keeps a sales ledger for it */
  function namedSale_(ctx, gross, split) {
    if (chargesNone_(ctx)) return untaxedSale_(ctx, gross, null);
    if (!ctx.sale_kind) return { why: "say the tax kind for this line, from the pack's own list; it is never assumed" };
    var takings = takingsOf(Object.assign({}, ctx, { collects: true, strict_kind: true, ask_kind: false }), split);
    var zero = !!takings && !(takings.tax.rate > 0);
    if (!takings || (zero && !salesLedgerOf_(ctx))) return { why: 'that tax kind is not one a sale can be taken at here' };
    return zero ? untaxedSale_(ctx, gross, ctx.sale_kind) : takings;
  }
  /**
   * ownMoneyIn(kind, ctx, split) → { event, tax } | { why }: the existing walkin_day event (a sale) or the owner's manual Receipt entry (Dr bank / Cr capital, no tax). ctx as takingsOf, plus registered_on: a day before it is a sale with no tax.
   */
  function ownMoneyIn(kind, ctx, split) {
    var gross = ctx.minor / Math.pow(10, ctx.decimals);
    if (kind === 'owner_capital') return { event: { type: 'manual', owner: true, capital: true, voucher_type: 'Receipt', date: ctx.date, currency: ctx.currency, lines: [{ account: 'bank', dr: gross, cr: 0 }, { account: 'capital', dr: 0, cr: gross }] }, tax: null };
    var sale = namedSale_(ctx, gross, split);
    if (sale.why) return sale;
    return { event: { type: 'walkin_day', date: ctx.date, currency: ctx.currency, modes: { bank: gross }, by_rate: sale.by_rate }, tax: sale.tax };
  }
  var EXPORTS = { takingsOf: takingsOf, cardSales: cardSales, customerSale: customerSale, salesReturn: salesReturn, listed: listed, ownMoneyIn: ownMoneyIn };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBBankEntryTakings. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBBankEntryTakings = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
