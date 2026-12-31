/**
 * books-asset-sale.js — ACC-620: selling an asset. The tax of the sale, and how the returns read its entry.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      taxOfSale (the tax inside what was fetched, or the question) · saleTaxWord (what the form asks) · narrationOf · answerOf · withSaleTax (the tax of each sold asset in the register) · listed (the register with both) · shapeOf · returnRows · cashLines
 * CALLED BY lib/books-period.js disposeAsset and listAssets · lib/books-period-taxed.js addTaxedRows · lib/books-cash-docs.js cashInputs · lib/books-dep-parts.js
 * FLOW      what was fetched (tax included) ──▶ the engine's own splitter ──▶ asset_disposal (net + output tax) ──▶ a return reads the sale at what it fetched, not the profit, and no purchase taken back
 * CARD      14-accounting/README
 * WHICH ENTRIES are an asset sale is one predicate, lib/books-store-source-tax.js assetSaleSql (the event and its reversal).
 */
'use strict';
const books = require('./books');
const Store = () => require('./books-store'); /* lazy, and the one store the tests stand in for */
const MoneyOps = require('./books-money-ops');

const Taxed = () => require('./books-period-taxed'); /* lazy: books-period-taxed requires this file */
const BillTax = () => require('./books-manual-bill-tax');
/** the ledgers of a sale that a tax return reads nothing from: the cost and the depreciation taken off, and the profit or loss */
const asideRoles = (pack) => new Set((pack.asset_classes || []).flatMap((item) => [item.cost_role, item.acc_role]).concat(['gain_on_disposal', 'loss_on_disposal']));

const refusal = (reason) => Object.assign(new Error(reason), { code: 'BOOKS_BAD_REQUEST', status: 400 });

/** collects: 'yes' | 'no' | 'unknown', and whether the question must be asked (the one answer, tax-facts.taxStandingOn) */
async function standingOf(entity) {
  const answer = await require('./country-setup').registrationOfShop(entity);
  return require('./tax-facts').taxStandingOn({ answer });
}
/** the pack's one output tax role, or null: a pack with several heads (India) is not worked out here yet */
const outputRoleOf = (shop) => Taxed().singleOutputRole(books.packOf(shop));
/** the pack's rates above nothing on the sale's day */
const ratesOn = (x, saleDay) => BillTax().packRatesOf(x, saleDay).filter((rate) => rate > 0);

/** what GET /assets tells the form to ask: { state: 'collects' | 'none' | 'unsaid' | 'unread', rate } — null where the sale's tax is not worked out here */
async function saleTaxWord(entity, shop) {
  let standing;
  try {
    standing = await standingOf(entity);
  } catch (failure) {
    require('./logger').warn('books-asset-sale: registration not read', { why: failure.message });
    return { state: 'unread' };
  }
  if (standing.ask) return { state: 'unsaid' };
  if (standing.collects !== 'yes') return { state: 'none' };
  if (!outputRoleOf(shop)) return null;
  return { state: 'collects', rate: String(Math.max(...ratesOn({ s: shop }), 0)) };
}

/** a sale dated before the day the owner gave as the start of the registration: said, never decided here (FIN-208 slice 2) */
async function beforeRegistration(entity, saleDay, taxWord) {
  const { registrationDayOf } = require('./books-return-registration');
  const from = await require('../db').withEntity(entity, (handle) => registrationDayOf(handle, entity, true)); /* true: only the owner's own registered_on, never the day the shop was made here */
  return from && saleDay < from ? 'This sale is dated before the ' + taxWord + ' registration began (' + from + '). Check it.' : null;
}

/** the tax inside an amount that includes it, by the pack's own splitter → { heads, split } */
async function taxInside(x, gross_minor, rate, saleDay, name) {
  const facts = await BillTax().shopTaxFacts(x);
  const price = require('./books-cashflow').fromMinor(gross_minor, x.cur);
  const bill = Object.assign({ supplier_gstin: facts.my_gstin, supplier_name: 'Shop', price_includes_tax: true, date: saleDay, lines: [{ name, qty: 1, unit_price: price, gst_rate: rate }] }, facts);
  return BillTax().inclusiveSplit(x, bill);
}

/** a registered shop's typed answer: the rate, or none with its reason */
function typedRate(x, body, saleDay, taxWord) {
  if (body.tax_rate === undefined || body.tax_rate === null || body.tax_rate === '') throw refusal('Say the ' + taxWord + ' in this sale, or that there is none. Nothing was posted.');
  const rate = Number(body.tax_rate);
  if (rate === 0) {
    const reason = String(body.no_tax_reason || '').trim().slice(0, 200);
    if (!reason) throw refusal('Say why there is no ' + taxWord + ' on this sale. Nothing was posted.');
    return { rate, reason };
  }
  if (!ratesOn(x, saleDay).includes(rate)) throw refusal('That is not a ' + taxWord + ' rate on the list. Nothing was posted.');
  return { rate };
}

/**
 * The tax of a sale → { net_minor, tax_minor, tax?, reason?, note? }. `fetched` is what was fetched, tax included. Nothing fetched (scrapped) asks nothing.
 * Nobody said whether the shop is registered → the registration question, nothing posted.
 */
async function taxOfSale(entity, shop, body, { fetched, saleDay, name }) {
  const none = { net_minor: fetched, tax_minor: 0 };
  if (!fetched) return none;
  const x = { entity, s: shop, cur: books.curOf(shop) };
  const standing = await standingOf(entity);
  if (standing.ask) throw BillTax().registrationQuestion(require('./country-setup'), shop.country);
  if (standing.collects !== 'yes') return none;
  const taxWord = require('./tax-shelf').taxWordOf(shop.country);
  if (!outputRoleOf(shop)) return Object.assign(none, { note: taxWord + ' on this sale is not worked out here yet.' });
  const typed = typedRate(x, body, saleDay, taxWord);
  const note = await beforeRegistration(entity, saleDay, taxWord);
  if (!typed.rate) return Object.assign(none, { reason: taxWord + ': none. ' + typed.reason, note });
  const { heads, split } = await taxInside(x, fetched, typed.rate, saleDay, name);
  const tax_minor = require('./money').toMinor(heads.tax, x.cur);
  return { net_minor: MoneyOps.diffMinor(fetched, tax_minor, x.cur), tax_minor, tax: split, note };
}

/** the disposal event: the engine takes the amount before tax and the tax on the pack's own heads */
function disposalEvent(asset, sale, { date, fetched, source_ref }) {
  const major = (minor) => require('./books-cashflow').fromMinor(minor, asset.currency);
  return { type: 'asset_disposal', asset_class: asset.asset_class, cost: major(asset.cost_minor), accumulated: major(asset.accumulated_minor), proceeds: major(sale.net_minor), tax: sale.tax, date, currency: asset.currency, ref: asset.name, narration: narrationOf(asset.name, fetched, sale), source_ref };
}

/** the entry's words: what was done, to what, and why there is no tax when the shop said none */
const narrationOf = (assetName, fetched, sale) => (fetched ? 'Asset sold: ' : 'Asset scrapped: ') + assetName + (sale.reason ? ' · ' + sale.reason : '');

/** what the sale did, for the reply: the tax in it, the profit (above nothing) or the loss, and the note */
function answerOf(asset, sale) {
  const written = MoneyOps.diffMinor(asset.cost_minor, asset.accumulated_minor, asset.currency);
  const out = { tax_minor: sale.tax_minor, gain_minor: MoneyOps.diffMinor(sale.net_minor, written, asset.currency) };
  return sale.note ? Object.assign(out, { note: sale.note }) : out;
}

/** entry_id → that entry's lines */
function byEntry(lines) {
  const found = new Map();
  lines.forEach((line) => found.set(line.entry_id, (found.get(line.entry_id) || []).concat(line)));
  return found;
}
/** one column of the lines, added by the books' own door */
const columnOf = (lines, key, currency) => {
  const [bucket] = MoneyOps.totalsByCurrency(lines, (line) => Number(line[key]), () => currency).by_currency;
  return bucket ? bucket.minor : 0;
};
/** credit less debit of the lines */
const creditOf = (lines, currency) => MoneyOps.diffMinor(columnOf(lines, 'cr_minor', currency), columnOf(lines, 'dr_minor', currency), currency);

/** the register rows with the tax inside what each sold asset fetched (read from the disposal's own tax lines), as proceeds_tax_minor */
async function withSaleTax(handle, entity, shop, rows) {
  const ids = rows.map((item) => item.disposal_entry_id).filter(Boolean), outputRole = outputRoleOf(shop);
  if (!ids.length || !outputRole) return rows;
  const found = byEntry(await Store().assetSaleLines(handle, entity, { ids }));
  return rows.map((item) => {
    const tax = (found.get(item.disposal_entry_id) || []).filter((line) => line.role === outputRole);
    return tax.length ? Object.assign({}, item, { proceeds_tax_minor: creditOf(tax, item.currency) }) : item;
  });
}

/**
 * How a return reads ONE asset sale entry (or its reversal): `aside` = the lines it reads nothing from (cost, depreciation, profit or loss) ·
 * `sale` = one line in their place, the amount the sale was for before tax: what was received (bank, cash, the buyer) less the tax, both as posted.
 */
function shapeOf(pack, lines, code) {
  const roles = asideRoles(pack), outputRole = Taxed().singleOutputRole(pack);
  const aside = lines.filter((line) => roles.has(line.role)), kept = lines.filter((line) => !roles.has(line.role));
  const net = MoneyOps.diffMinor(0, creditOf(kept, pack.currency), pack.currency); /* what was received (debit) less the tax (credit) */
  const sale = { code, dr_minor: net < 0 ? MoneyOps.diffMinor(0, net, pack.currency) : 0, cr_minor: net > 0 ? net : 0 };
  return { aside, kept, sale, taxed: kept.some((line) => line.role === outputRole) };
}
/** the ledger a sale line is read under: the chart's gain on disposal */
const saleCodeOf = (ctx) => String((ctx.chart.find((item) => item.role === 'gain_on_disposal') || {}).code || '');

/**
 * The period's movement rows of a one-tax pack, corrected for its asset sales: the cost, depreciation and profit or loss lines are taken back off (a sale is not a purchase given back, so G10 and G11
 * do not move), and a taxed sale is counted at what it was for. A role the pack counts only on taxed purchases (returns.taxedOnly) was never counted for a sale, so it is left alone.
 */
async function returnRows(handle, entity, ctx, start, end, rows) {
  const outputRole = Taxed().singleOutputRole(ctx.pack);
  if (!outputRole) return;
  const lines = await Store().assetSaleLines(handle, entity, { from: start, to: end });
  if (!lines.length) return;
  const onlyTaxed = new Set(((ctx.pack.returns && ctx.pack.returns.taxedOnly) || []).flatMap((spec) => spec.roles));
  const code = saleCodeOf(ctx), role = Taxed().taxedOtherRoleOf(outputRole);
  byEntry(lines).forEach((entry) => {
    const shape = shapeOf(ctx.pack, entry, code);
    shape.aside.filter((line) => !onlyTaxed.has(line.role)).forEach((line) => rows.push({ code: String(line.code), role: line.role, name: 'Asset sale: not a sale or a purchase here', dr_minor: Number(line.cr_minor), cr_minor: Number(line.dr_minor) }));
    if (shape.taxed) rows.push(Object.assign({ role, name: 'Asset sale, at what it was sold for' }, shape.sale));
  });
}

/** the cash documents' lines with each asset sale in the same shape, so a buyer's payment brings in the sale in proportion, never the profit */
async function cashLines(handle, entity, ctx, lines) {
  if (!Taxed().singleOutputRole(ctx.pack) || !lines.length) return lines;
  const sold = byEntry(await Store().assetSaleLines(handle, entity, { ids: Array.from(new Set(lines.map((line) => line.entry_id))) }));
  if (!sold.size) return lines;
  const code = saleCodeOf(ctx), roleByCode = new Map(ctx.chart.map((item) => [String(item.code), item.role]));
  const shaped = [];
  byEntry(lines.filter((line) => sold.has(line.entry_id))).forEach((entry, entry_id) => {
    const shape = shapeOf(ctx.pack, entry.map((line) => Object.assign({}, line, { role: roleByCode.get(String(line.code)) })), code);
    shaped.push(...shape.kept, Object.assign({ entry_id }, shape.sale));
  });
  return lines.filter((line) => !sold.has(line.entry_id)).concat(shaped);
}

/** the asset register as the page reads it: the server's word on the tax of a sale (read before the register's handle opens), and each sold asset with the tax inside what it fetched */
async function listed(list, entity, shop, asOf) {
  const sale_tax = await saleTaxWord(entity, shop);
  const register = await list(entity, shop, asOf, (handle, rows) => withSaleTax(handle, entity, shop, rows));
  return Object.assign({ sale_tax }, register);
}
module.exports = { saleTaxWord, taxOfSale, disposalEvent, answerOf, withSaleTax, listed, shapeOf, returnRows, cashLines };
