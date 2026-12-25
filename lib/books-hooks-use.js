/**
 * books-hooks-use.js — the events of a bill whose goods are (partly) for the shop's own use (a part of books-hooks.js, split out to keep its size row)
 * OWNER     cb-accounting (the posting) with cb-operations (the bill's use)
 * RISK      money (every event posts to the ledger)
 * OWNS      useEvents(tools, copy, base, supplier, split, paid, round_off, dueDate, setting, asset) → { event, events }: purchase_bill (resale) · purchase_bill accept:'asset' · expense (use) · payment_made per mode
 * CALLED BY lib/books-hooks.js (useEventsVerdict, through its one-line wrapper that hands in byRateOf, roundMoney and sumOf, so this file never requires its parent)
 * FLOW      a classified bill ──▶ split by use ──▶ one event per kind, each with its own source_ref ──▶ the caller posts what has not posted
 * CARD      16-finance/books-posting
 */
'use strict';

/**
 * ⭐⭐ A BILL WHOSE GOODS ARE (PARTLY) FOR THE SHOP'S OWN USE (the owner, 2026-10-01) — with the posting engine's own events,
 * never a new one (the adopted engines are not edited):
 *   resale lines → purchase_bill  Dr Purchases + input GST · Cr the supplier       (source chit:<id>)
 *   asset lines  → purchase_bill  accept: 'asset' — Dr the class's PPE cost ledger + input GST · Cr the supplier (chit:<id>:asset when the bill has resale too);
 *                                 only once the asset register exists (b280); postChit then adds the register row
 *   use lines    → expense        Dr <class> (default sundry_expense) + input GST · Cr the supplier
 *                                 (source chit:<id> when it is the whole bill, else chit:<id>:use)
 *   paid at the counter → payment_made per mode, against this bill  Dr the supplier · Cr the mode   (chit:<id>:paid:<mode>)
 * So the supplier's account always shows the whole bill and what was paid on it. The round-off rides the purchase, or the
 * expense when there is no purchase. Every event has its own source, so a retry posts only what has not posted.
 * `tools` = { byRateOf, roundMoney, sumOf }: the parent's helpers, handed in (the money arithmetic stays in books-hooks.js, where the money-scan baseline counts it).
 */
function useEvents(tools, copy, base, supplier, split, paid, round_off, dueDate, setting, asset, underRcm) {
  const bill = { id: copy.chit_id, base, supplier, split, round_off, dueDate, underRcm };
  const hasResale = split.resale.length > 0,
    hasAsset = split.asset.length > 0;
  const events = [];
  if (hasResale) events.push(resaleEvent(tools, bill));
  if (hasAsset) events.push(assetEvent(tools, bill, asset, hasResale));
  if (split.use.length) events.push(expenseEvent(tools, bill, setting, hasResale || hasAsset));
  const all = events.concat(paidEvents(bill, paid));
  return { event: all[0], events: all };
}
/** resale lines: the purchase on the supplier's account */
function resaleEvent(tools, bill) {
  return Object.assign({}, bill.base, {
    type: 'purchase_bill',
    party: bill.supplier,
    by_rate: tools.byRateOf({ ItemList: bill.split.resale, _cb: bill.split._cb }, bill.base.currency).rows,
    paid: {},
    round_off: bill.round_off,
    counter: null,
    source_ref: 'chit:' + bill.id,
    against_ref: bill.id,
    due_date: bill.dueDate
  });
}
/* ⭐ AN ASSET LINE (engines v1.14 R2): the purchase rule with accept: 'asset' puts the cost on the class's PPE ledger; the register row
   (lib/books-assets) is made by postChit once THIS entry has posted — `asset_register` is what it needs, never read by the engine */
function assetEvent(tools, bill, asset, hasResale) {
  return Object.assign({}, bill.base, {
    type: 'purchase_bill',
    accept: 'asset',
    asset_class: asset.class,
    put_to_use: asset.put_to_use,
    party: bill.supplier,
    by_rate: tools.byRateOf({ ItemList: bill.split.asset, _cb: bill.split._cb }, bill.base.currency).rows,
    paid: {},
    round_off: hasResale ? 0 : bill.round_off,
    counter: null,
    source_ref: hasResale ? 'chit:' + bill.id + ':asset' : 'chit:' + bill.id,
    against_ref: bill.id,
    due_date: bill.dueDate,
    asset_register: asset.register
  });
}
/** the input tax of the use lines, summed per head from the rate rows (undefined when no head carries any) */
function inputTaxOf(tools, list, singleHead) {
  const sum = (field) => tools.sumOf(list, field);
  const inputTax = { cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'), cess: sum('cess') };
  if (singleHead && sum(singleHead)) inputTax[singleHead] = sum(singleHead); /* AU GST: the one head (byRateOf) */
  const carried = inputTax.cgst || inputTax.sgst || inputTax.igst || inputTax.cess || (singleHead && inputTax[singleHead]);
  return carried ? inputTax : undefined;
}
/** use lines: the expense */
function expenseEvent(tools, bill, setting, hasBefore) {
  const list = tools.byRateOf({ ItemList: bill.split.use, _cb: bill.split._cb }, bill.base.currency).rows;
  const singleHead = bill.split._cb && bill.split._cb.scheme ? String(bill.split._cb.scheme).toLowerCase() : null;
  const taxable = tools.sumOf(list, 'taxable');
  const useClass = (setting && setting.use_class) || 'sundry_expense',
    useRef = hasBefore ? 'chit:' + bill.id + ':use' : 'chit:' + bill.id;
  /* ⭐ J-F-06: a part for use under REVERSE CHARGE (freight, legal fees) cannot ride an `expense` event (it carries no rcm rows): it is the engine's purchase_bill accepted for use — Dr the expense class + the reverse-charge tax · Cr the supplier, never Purchases of stock-in-trade (posting.purchaseBase_ accept 'use') */
  if (bill.underRcm)
    return Object.assign({}, bill.base, { type: 'purchase_bill', accept: 'use', class: useClass, party: bill.supplier, by_rate: list, paid: {}, round_off: hasBefore ? 0 : bill.round_off, counter: null, source_ref: useRef, against_ref: bill.id, due_date: bill.dueDate });
  return Object.assign({}, bill.base, {
    type: 'expense',
    class: useClass,
    amount: tools.roundMoney(taxable + (hasBefore ? 0 : bill.round_off), bill.base.currency),
    input_tax: inputTaxOf(tools, list, singleHead),
    supplier: bill.supplier,
    counter: null,
    source_ref: useRef,
    against_ref: bill.id,
    due_date: bill.dueDate
  });
}
/** paid at the counter: one payment_made per mode, against this bill */
function paidEvents(bill, paid) {
  return Object.keys(paid || {})
    .filter((mode) => paid[mode])
    .map((mode) =>
      Object.assign({}, bill.base, {
        type: 'payment_made',
        party: bill.supplier,
        mode: mode,
        amount: paid[mode],
        counter: null,
        source_ref: 'chit:' + bill.id + ':paid:' + mode,
        against_ref: bill.id
      })
    );
}

/** a cost in major units from by_rate rows: taxable plus the heads each row carries, through the one asset-cost helper (ACC-593, #2154) */
function costOfRows(rows, currency) {
  return require('./books-cashflow').fromMinor(require('./books-manual-bill-tax').assetCostMinor({ input_credit: false }, { by_rate: rows }, currency), currency);
}

/** a register row's cost, from its own lines: cost_blocked = value + reverse charge nobody may claim; cost_with_tax = the shop claims nothing; cost_with_reverse_tax = and it paid the reverse charge (ACC-614) */
function assetTaxedCosts(tools, split, items, name, currency) {
  const own = { ItemList: split.asset.filter((_, index) => items[index].name === name), _cb: split._cb };
  const by_rate = tools.byRateOf(own, currency).rows, reverse = tools.rcmOf(own, currency) || [];
  const taxOnly = (rows) => rows.map((row) => Object.assign({}, row, { taxable: 0 })); /* its base is already in the line's own value */
  return {
    cost_blocked: costOfRows(by_rate.map((row) => ({ taxable: row.taxable })).concat(taxOnly(reverse.filter((row) => !row.itc))), currency),
    cost_with_tax: costOfRows(by_rate, currency),
    cost_with_reverse_tax: costOfRows(by_rate.concat(taxOnly(reverse)), currency)
  };
}

/** the tax of this purchase event goes into its cost, in place (verdict.event and verdict.events[0] stay the one object); reverse-charge rows are COPIED with no credit, the invoice's own stay as they are */
function withoutCredit(event) {
  event.input_credit = false;
  if (event.rcm) event.rcm = event.rcm.map((row) => Object.assign({}, row, { itc: false }));
  (event.asset_register || []).forEach((row) => row.cost_with_tax !== undefined && (row.cost = event.rcm ? row.cost_with_reverse_tax : row.cost_with_tax)); /* the register takes the figure the ledger takes */
}

/**
 * the invoice's reverse-charge rows on the bill's purchase events → false when no purchase event can carry them. `lines` = { split, pack, rowsOf }: each event of a mixed bill carries its own lines'
 * rows (ACC-614), so an asset's tax is the asset's and own use's is own use's; a pack that books the reverse-charge base on its own ledger (rcmBase) keeps all rows on the first event, as before
 */
function rcmOnEvents(events, rows, lines) {
  if (!rows) return true;
  const bills = events.filter((event) => event.type === 'purchase_bill');
  if (!bills.length) return false;
  if (bills.length === 1 || !lines || (lines.pack && lines.pack.rcmBase)) bills[0].rcm = rows;
  else
    bills.forEach((event) => {
      const own = lines.rowsOf(lines.split[event.accept || 'resale']);
      if (own) event.rcm = own;
    });
  bills.forEach((event) => event.rcm && (event.asset_register || []).forEach((row) => row.cost_blocked !== undefined && (row.cost = row.cost_blocked)));
  return true;
}

/** did the bill in our books claim input tax? true · false · null when no purchase entry of ours booked that bill (the one reader, books-manual-bill-tax.claimedOn) */
async function billClaimed(entity, chitId) {
  const found = await require('../db').withEntity(entity, async (handle) => {
    const store = require('./books-store'), ids = [];
    for (const part of ['', ':use', ':asset']) {
      const entry = await store.entryBySource(handle, entity, 'chit:' + chitId + part);
      if (entry) ids.push(entry.entry_id);
    }
    return ids.length ? { ids, setting: await require('./books').settingOf(handle, entity) } : null; /* the setting names the books' currency the reader adds in */
  });
  return found && require('./books-manual-bill-tax').claimedOn({ entity, s: found.setting, cur: require('./books').curOf(found.setting) }, found.ids);
}

/** a purchase return takes back what THE BILL posted, not what the shop says today (ACC-614) → the events no bill of ours answers for */
async function settleReturns(entity, events) {
  const left = [];
  for (const event of events) {
    const claimed = event.type === 'purchase_return' && event.against_ref ? await billClaimed(entity, event.against_ref) : null;
    if (claimed === null) left.push(event);
    else if (!claimed) withoutCredit(event);
  }
  return left;
}

module.exports = { assetTaxedCosts, withoutCredit, rcmOnEvents, settleReturns, useEvents };
