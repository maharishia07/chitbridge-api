'use strict';
/**
 * tests/acc-656-claim-rows.realstack.cjs - ACC-656/667 on REAL Postgres: a period closed again whose first close wrote no claim row (or a version 1 row) never claims the same input tax twice.
 * HAND (AUD minor units): an AU quarterly shop, books from 1 Sep 2026. Jul-Sep has GST collected 1,320.00 and a purchase of GST 50.00 on 12 Sep. The quarter is closed the OLD way (everything in it claimed,
 * no claim row), September is opened as an amendment and the quarter is closed again. "later" = 1B of Oct-Dec plus 1B of Jan-Mar (a credit confirmed in January is claimed in Jan-Mar).
 * Each case holds its own hand figure. Run: DATABASE_URL=<cb_app url on localhost or db> node tests/acc-656-claim-rows.realstack.cjs
 * CARD 14-accounting/README
 */
const path = require('path');
const H = require('./lib/honeycomb-shop.cjs').honeycomb('acr', 13);
const { API } = require('./lib/in-realstack-shop.cjs');

const lib = (name) => require(path.join(API, 'lib', name));
const Books = lib('books');
const ledgerAccounts = async (M) => {
  const got = await H.get(M, '/accounts');
  return got.accounts || got.rows || got;
};

/** run `body` as a close written before the tax-invoice rule: it claims everything in the ledger and writes no claim row */
async function asOldClose(body) {
  const evidence = lib('books-evidence'), waits = lib('books-credit-waits'), read = evidence.claimingRead, record = waits.recordClose;
  evidence.claimingRead = () => ({ events: [], refLike: null });
  waits.recordClose = async () => {};
  try {
    return await body();
  } finally {
    evidence.claimingRead = read;
    waits.recordClose = record;
  }
}

const sale = (M, date, cents) => H.entry(M, date, 'sale-' + date + '-' + cents, [[M.acct.cheque, cents, 0], [M.acct.gst, 0, cents]]);
let serial = 0;
/** a supplier on the shop's own list (payments and debit notes are taken for a listed party only) */
async function supplierOf(M, tag) {
  const supplier = await H.business(tag);
  await H.withEntity(M.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id) VALUES ($1, $2)', [M.id, supplier.id]));
  return supplier;
}
/** a supplier's bill on credit; gst in whole dollars. door: through the bill door, which also opens the item that a payment or a debit note is set against */
async function bill(M, date, gst, door) {
  const tag = 'B' + ++serial + '-' + H.RUN;
  if (door) {
    const got = await H.event(M, { kind: 'supplier_bill', supplier: M.supplier.id, class: 'repairs', doc_no: tag, date, price_includes_tax: true, supplier_gstin: '12345679016', lines: [{ name: 'Repairs', qty: 1, unit_price: gst * 11, gst_rate: 10 }], client_ref: 'bill-' + tag });
    const id = got.entry_id || (got.posted || {}).entry_id;
    const item = await H.withEntity(M.id, (h) => h.query("SELECT ref FROM party_item WHERE entity_id = $1 AND party_id = $2 AND ref_kind = 'bill' AND ref = against_ref ORDER BY ref", [M.id, M.supplier.id]));
    if (!id || !item.rows.length) throw new Error('bill not opened: ' + JSON.stringify(got).slice(0, 300));
    return { id, ref: item.rows[item.rows.length - 1].ref };
  }
  const made = await Books.postEntry(null, M.id, { type: 'purchase_bill', ref: tag, date, currency: 'AUD', party: M.supplier.id, source_chit_id: '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(serial).padStart(4, '0'), by_rate: [{ rate: 10, taxable: gst * 10, gst }], paid: {}, round_off: 0, source_ref: 'chit:' + tag });
  if (!made || made.refused || made.error || !made.entry_id) throw new Error('bill not posted: ' + JSON.stringify(made));
  return { id: made.entry_id, ref: tag };
}
const held = (M, entry) => H.post(M, 'invoice held', '/tax-invoice/confirm', { entry_ids: [entry.id] });

/** a fresh shop with the sale and the 50.00 purchase in September */
async function shop(tag, { invoice = true, basis, door } = {}) {
  const M = await H.shopOf(tag, basis);
  M.supplier = await supplierOf(M, tag + 'sup');
  await sale(M, '2026-09-05', 132000);
  M.bill = await bill(M, '2026-09-12', 50, door);
  if (invoice) await held(M, M.bill);
  M.q1 = await periodOn(M, '2026-09-15');
  return M;
}
async function periodOn(M, day) {
  const table = await H.get(M, '/returns?frequency=quarterly&on=' + day + '&simpler=0');
  return (table.periods || []).find((q) => q.start <= day && day <= q.end).period;
}
const close = (M, period) => H.post(M, 'close ' + period, '/gst/close', { period, frequency: 'quarterly' });
const openSeptember = (M) => H.post(M, 'open September', '/periods/2026-27/3/unlock', { reason: 'a late paper came', amend_tax: true });
async function read(M, day) {
  const bas = await H.get(M, '/returns?frequency=quarterly&on=' + day + '&simpler=0');
  const boxed = (code) => {
    const box = (bas.boxes || []).find((x) => x.code === code) || {};
    return Number(box.tax_minor || box.amount_minor || 0);
  };
  const wait = bas.credit_waiting || {};
  return { oneA: boxed('1A'), oneB: boxed('1B'), count: wait.count || 0, tax: wait.tax_minor || 0 };
}
const later = async (M) => (await read(M, '2026-11-15')).oneB + (await read(M, '2027-02-15')).oneB;
/** a quarter with later papers: Oct-Dec's own figure, then Oct-Dec closed and Jan-Mar read (while Oct-Dec is open, Jan-Mar shows its unclaimed tax too, so the two are not added).
 *  net = input tax less what is handed back (1B less 1A), for the cases with no sale after September */
const octThenJan = async (M, net) => {
  const figure = (q) => q.oneB - (net ? q.oneA : 0);
  const oct = figure(await read(M, '2026-11-15'));
  await close(M, await periodOn(M, '2026-11-15'));
  return [oct, figure(await read(M, '2027-02-15'))];
};
const claimedIds = async (M) => {
  const rows = await H.withEntity(M.id, (h) => h.query("SELECT new FROM books_change_log WHERE entity_id = $1 AND table_name = 'tax_close' AND field = 'credit_claimed' AND row_id = $2 ORDER BY at DESC, id DESC LIMIT 1", [M.id, 'gstclose:BAS:' + M.q1]));
  return rows.rows.length ? JSON.parse(rows.rows[0].new).ids.map(String).sort() : null;
};
/** closed the old way, September opened, closed again */
async function twice(M) {
  await asOldClose(() => close(M, M.q1));
  await openSeptember(M);
  await close(M, M.q1);
}
/** one case: a step that cannot go on is this case's own red, the others still run */
async function one(name, body) {
  try {
    await body(name);
  } catch (error) {
    H.ok(name, false, { stopped: String(error.message || error).slice(0, 500) });
  }
}

H.run(async () => {
  await one('1 invoice held: 50.00 in Jul-Sep, nothing of it later', async (name) => {
    const M = await shop('a');
    await twice(M);
    H.is(name, [(await read(M, '2026-09-15')).oneB, await later(M)], [5000, 0]);
  });
  await one('2 no invoice: nothing held back, nothing waits, nothing later', async (name) => {
    const M = await shop('b', { invoice: false });
    await twice(M);
    const q1 = await read(M, '2026-09-15');
    H.is(name, [q1.oneB, q1.count, await later(M)], [5000, 0, 0]);
  });
  await one('3 a credit note of 20.00 in November is handed back once: 100.00 - 20.00 later', async (name) => {
    const M = await shop('c', { door: true });
    await twice(M);
    await held(M, await bill(M, '2026-11-03', 100));
    await H.event(M, { kind: 'debit_note', date: '2026-11-10', supplier: M.supplier.id, supplier_gstin: '12345679016', against_ref: M.bill.ref, reason: 'rate', client_ref: 'dn-' + H.RUN, lines: [{ name: 'Price agreed lower', qty: 1, unit_price: 200, gst_rate: 10 }] });
    H.is(name, await octThenJan(M, true), [8000, 0]);
  });
  await one('4 the September purchase reversed later: 50.00 handed back once, 100.00 - 50.00 later', async (name) => {
    const M = await shop('d');
    await twice(M);
    await held(M, await bill(M, '2026-11-03', 100));
    await H.post(M, 'reverse', '/entries/' + M.bill.id + '/reverse', { reason: 'entered by mistake', client_ref: 'rv-' + H.RUN });
    H.is(name, await octThenJan(M, true), [5000, 0]);
  });
  for (const [tag, invoice] of [['e', true], ['f', false]]) {
    await one('5 cash basis, ' + (invoice ? 'with' : 'without') + ' invoice: 20.00 paid in September then 30.00 in November', async (name) => {
      const M = await H.shopOf(tag, 'cash');
      M.supplier = await supplierOf(M, tag + 'sup');
      await sale(M, '2026-09-05', 132000);
      M.bill = await bill(M, '2026-09-12', 50, true);
      if (invoice) await held(M, M.bill);
      M.q1 = await periodOn(M, '2026-09-15');
      const pay = (minor, day) => H.post(M, 'pay ' + minor, '/payments', { party_id: M.supplier.id, direction: 'out', amount_minor: minor, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: day, client_ref: H.RUN + tag + minor, acknowledge: true });
      await pay(22000, '2026-09-20');
      await twice(M);
      await pay(33000, '2026-11-20');
      H.is(name, [(await read(M, '2026-09-15')).oneB, await octThenJan(M)], [2000, [3000, 0]]);
    });
  }
  await one('6 the invoice confirmed between the two closes changes nothing', async (name) => {
    const M = await shop('g', { invoice: false });
    await asOldClose(() => close(M, M.q1));
    await held(M, M.bill);
    await openSeptember(M);
    await close(M, M.q1);
    H.is(name, [(await read(M, '2026-09-15')).oneB, await later(M)], [5000, 0]);
  });
  await one('7 a third close lists the same ids', async (name) => {
    const M = await shop('h');
    await twice(M);
    const second = await claimedIds(M);
    await openSeptember(M);
    await close(M, M.q1);
    H.is(name, [await claimedIds(M), await later(M)], [second, 0]);
  });
  await one('8 a late purchase of 40.00 without invoice waits and is not claimed', async (name) => {
    const M = await shop('i');
    await asOldClose(() => close(M, M.q1));
    await openSeptember(M);
    await bill(M, '2026-09-20', 40);
    await close(M, M.q1);
    const q1 = await read(M, '2026-09-15');
    H.is(name, [q1.oneB, q1.count, q1.tax, (await claimedIds(M) || []).length, await later(M)], [5000, 1, 4000, 1, 0]);
  });
  await one('9 a version 1 row, then a clearing journal typed into September: it waits; the earlier 50.00 stays claimed', async (name) => {
    const M = await shop('j');
    await close(M, M.q1);
    await H.withEntity(M.id, async (h) => {
      const wrote = (await h.query("SELECT row_id, new FROM books_change_log WHERE entity_id = $1 AND table_name = 'tax_close' AND field = 'credit_claimed' ORDER BY at DESC, id DESC LIMIT 1", [M.id])).rows[0];
      await lib('books-store').logChange(h, M.id, { by: M.id, table_name: 'tax_close', row_id: wrote.row_id, field: 'credit_claimed', old: 'open', new: JSON.stringify(Object.assign(JSON.parse(wrote.new), { v: 1 })) });
    });
    await openSeptember(M);
    const gstPaid = (await ledgerAccounts(M)).find((a) => !a.is_group && a.role === 'gst_paid').code;
    const item = await H.event(M, { kind: 'contra', date: '2026-09-18', from: M.acct.card, to: M.acct.suspense, amount_minor: 33000, narration: 'parked', client_ref: H.ref(1) });
    await H.event(M, { kind: 'journal', date: '2026-09-22', narration: 'said what it is', lines: [{ code: M.acct.power, dr_minor: 30000 }, { code: gstPaid, dr_minor: 3000 }, { code: M.acct.suspense, cr_minor: 33000 }], clears_suspense: item.entry_no, client_ref: 'clear-' + H.RUN });
    await close(M, M.q1);
    const q1 = await read(M, '2026-09-15');
    H.is(name, [q1.oneB, q1.count, q1.tax, await later(M)], [5000, 1, 3000, 0]);
  });
  await one('10 a September bill of 40.00 typed before Oct-Dec closed (its set-off used it), September closed again after: Jan-Mar claims none of it', async (name) => {
    const M = await shop('k');
    await asOldClose(() => close(M, M.q1));
    await openSeptember(M);
    await bill(M, '2026-09-20', 40);
    await sale(M, '2026-11-05', 10000);
    const q2 = await periodOn(M, '2026-11-15');
    await asOldClose(() => close(M, q2));
    await close(M, M.q1);
    H.is(name, [(await claimedIds(M) || []).length, (await read(M, '2027-02-15')).oneB], [2, 0]);
  });
  const written = async (M) => (await H.withEntity(M.id, (h) => h.query("SELECT (SELECT count(*)::int FROM journal_entry WHERE entity_id = $1) AS entries, (SELECT count(*)::int FROM books_change_log WHERE entity_id = $1 AND table_name = 'tax_close') AS rows, (SELECT count(*)::int FROM journal_entry WHERE entity_id = $1 AND starts_with(source_ref, 'gstclose:')) AS closes", [M.id]))).rows[0];
  await one('11 a forced second claim (another period already lists the purchase): the close is refused in words and writes nothing', async (name) => {
    const M = await shop('l');
    await close(M, M.q1);
    await H.withEntity(M.id, (h) => lib('books-store').logChange(h, M.id, { by: M.id, table_name: 'tax_close', row_id: 'gstclose:BAS:forced', field: 'credit_claimed', old: 'open', new: JSON.stringify({ v: 2, period: 'BAS:forced', n: 1, ids: [M.bill.id] }) }));
    await openSeptember(M);
    await sale(M, '2026-09-25', 10000);
    const before = await written(M);
    const refused = await H.call(M.own, 'POST', '/api/books/gst/close', { period: M.q1, frequency: 'quarterly' });
    const after = await written(M);
    H.is(name, [refused.status >= 400, /claim it twice/.test(JSON.stringify(refused.body)), after.entries, after.rows], [true, true, before.entries, before.rows]);
  });
  await one('12 two closes at the same moment, first and again: one set-off, one claim row each time', async (name) => {
    const M = await shop('m');
    const both = () => Promise.all([0, 1].map(() => H.call(M.own, 'POST', '/api/books/gst/close', { period: M.q1, frequency: 'quarterly' })));
    const first = await both(), once = await written(M);
    await openSeptember(M);
    const again = await both(), twiceOver = await written(M);
    H.is(name, [first.map((r) => r.status), once.closes, once.rows, again.map((r) => r.status), twiceOver.closes, (await claimedIds(M)).length], [[200, 200], 1, 1, [200, 200], 1, 1]);
  });
});
