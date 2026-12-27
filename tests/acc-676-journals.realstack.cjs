'use strict';
/**
 * tests/acc-676-journals.realstack.cjs — ACC-676/677 on REAL Postgres: manual journals.
 * JN-1 accrual, JN-2 cash (the accountant's question, 27 Dec): rent 110.00 with GST 10.00 typed as three lines (rent 100.00 Dr, GST paid 10.00 Dr, bank 110.00 Cr) on a registered AU shop.
 *      HAND: accepted on both. 1B 10.00 on accrual (the GST paid ledger moved) and on cash (the money left the bank). Each case prints what 1B and G11 read, whatever they are.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/acc-676-journals.realstack.cjs   (a named SIT box)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'jn' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const shopOf = (basis) => ({ country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis, period: 'quarterly' } });

/** every value under a key of that name, anywhere in the answer */
const valuesOf = (node, key, found = []) => {
  if (Array.isArray(node)) node.forEach((one) => valuesOf(one, key, found));
  else if (node && typeof node === 'object') Object.entries(node).forEach(([name, value]) => (name === key ? found.push(value) : valuesOf(value, key, found)));
  return found;
};
const said = (value) => JSON.stringify(value).slice(0, 600);

async function rentWithGst(pg, tag, basis) {
  const shop = await freshShop(RUN + tag, 'Journal shop ' + tag, shopOf(basis));
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const chart = (await pg.query('SELECT code, role, name FROM ledger_account WHERE entity_id = $1', [shop.entity])).rows;
  const byRole = (role) => (chart.find((row) => row.role === role) || {}).code;
  const rent = byRole('rent') || (chart.find((row) => /^rent\b/i.test(row.name || '')) || {}).code; /* never /rent/ anywhere in a name: it took "Rent received", an income ledger */
  console.log('JN LEDGERS ' + JSON.stringify([rent, byRole('gst_paid'), byRole('bank')].map((code) => chart.find((row) => row.code === code) || null)));
  expect(rent && byRole('gst_paid') && byRole('bank'), 'ledgers: ' + said({ rent, gst: byRole('gst_paid'), bank: byRole('bank') }));
  const lines = [{ code: rent, dr_minor: 10000 }, { code: byRole('gst_paid'), dr_minor: 1000 }, { code: byRole('bank'), cr_minor: 11000 }];
  const posted = await j('/api/books/entries', { method: 'POST', token: shop.token, body: { narration: 'Rent with GST', date: '2026-12-10', lines, client_ref: RUN + tag } });
  expect(posted.status < 300, 'the journal: ' + said([posted.status, posted.b]));
  const bas = ok(await j('/api/books/returns?frequency=quarterly&on=2026-12-10', { token: shop.token }), 'the BAS').b;
  const full = ok(await j('/api/books/returns?frequency=quarterly&on=2026-12-10&simpler=0', { token: shop.token }), 'the BAS, full labels').b;
  const boxes = (answer) => [].concat(...valuesOf(answer, 'boxes')).filter((box) => box && ['G1', 'G11', '1A', '1B'].includes(box.code)).map((box) => ({ code: box.code, amount_minor: box.amount_minor, tax_minor: box.tax_minor }));
  const read = JSON.stringify({ basis, status: posted.status, simpler: boxes(bas), full: boxes(full), needs: bas.needs });
  console.log('JN READ ' + read);
  const whole = await reading(pg, shop, 'typed journal, rent 100.00 + GST 10.00, ' + basis);
  const oldPick = (await pg.query('SELECT code, role, name FROM ledger_account WHERE entity_id = $1', [shop.entity])).rows.find((row) => row.role === 'rent' || /rent/i.test(row.name || ''));
  console.log('JN OLDPICK ' + JSON.stringify(oldPick) + ' G11 ' + whole.G11);
  const oneB = boxes(bas).find((box) => box.code === '1B') || {};
  expect(oneB.amount_minor === 1000 || oneB.tax_minor === 1000, 'hand 1B 10.00: ' + read);
  return read.slice(0, 200);
}

/** what a period's BAS boxes read, and the ledgers that moved in the shop (code, name, role, net debit in minor units) */
async function reading(pg, shop, label) {
  const full = ok(await j('/api/books/returns?frequency=quarterly&on=2026-12-10&simpler=0', { token: shop.token }), 'the BAS').b;
  const boxes = [].concat(...valuesOf(full, 'boxes')).filter((box) => box && ['G1', 'G11', '1A', '1B'].includes(box.code));
  const moved = (await pg.query('SELECT a.code, a.name, a.role, sum(l.dr_minor - l.cr_minor)::int AS net_debit FROM journal_line l JOIN journal_entry e ON e.entry_id = l.entry_id JOIN ledger_account a ON a.account_id = l.account_id WHERE e.entity_id = $1 GROUP BY a.code, a.name, a.role ORDER BY a.code', [shop.entity])).rows;
  const read = { label, boxes: boxes.map((box) => [box.code, box.amount_minor]), g11_counts: (boxes.find((box) => box.code === 'G11') || {}).roles, moved };
  console.log('JN READ ' + JSON.stringify(read));
  return Object.fromEntries(read.boxes);
}

/** the control: the same rent with the same GST through the ordinary Pay expense form */
async function rentByExpenseForm(pg) {
  const shop = await freshShop(RUN + 'e', 'Journal shop e', shopOf('accrual'));
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const posted = await j('/api/books/events', { method: 'POST', token: shop.token, body: { event: 'expense', client_ref: RUN + 'e', class: 'rent', amount_minor: 11000, date: '2026-12-10', paid_from: 'bank', tax_rate: 10, supplier_gstin: '12345679016' } });
  expect(posted.status < 300, 'the expense: ' + said([posted.status, posted.b]));
  console.log('JN ENTRY ' + JSON.stringify({ answered: [posted.status, posted.b], entries: (await pg.query('SELECT entry_no, event_type, posting_date::text AS posting_date, narration, total_minor::int AS total FROM journal_entry WHERE entity_id = $1', [shop.entity])).rows }));
  const whole = ok(await j('/api/books/returns?frequency=quarterly&on=2026-12-10&simpler=0', { token: shop.token }), 'the BAS').b;
  console.log('JN PERIODS ' + JSON.stringify({ asked: whole.asked, needs: whole.needs, notes: whole.notes, periods: (whole.periods || []).map((row) => [row.period, row.start, row.end, row.state]), boxSets: valuesOf(whole, 'boxes').map((set) => set.map((box) => [box.code, box.amount_minor])) }).slice(0, 1500));
  return creditWaitsThenClaims(pg, shop, whole);
}

/** what the BAS says waits for a tax invoice: { count, tax_minor, items } */
const waitingOf = (answer) => valuesOf(answer, 'credit_waiting')[0] || { count: 0, tax_minor: 0, items: [] };
const basOf = async (shop) => ok(await j('/api/books/returns?frequency=quarterly&on=2026-12-10&simpler=0', { token: shop.token }), 'the BAS').b;

/**
 * over 82.50 with no tax invoice held, the purchase waits (the AU pack's creditWaits).
 * HAND: 1 the BAS names it waiting, tax 10.00, and G11 and 1B read 0.00. 2 the invoice confirmed: G11 110.00, 1B 10.00, nothing waiting. 3 then 55.00 (GST 5.00) with no invoice counts at once: G11 165.00, 1B 15.00, that is 55.00 and 5.00 more.
 */
async function creditWaitsThenClaims(pg, shop, before) {
  const first = await reading(pg, shop, '1 expense form, rent 110.00, no tax invoice held');
  const waiting = waitingOf(before);
  console.log('JN WAITING ' + JSON.stringify(before.credit_waiting === undefined ? { credit_waiting: 'not in the answer', found: waiting } : waiting));
  const entry = (await pg.query('SELECT entry_id FROM journal_entry WHERE entity_id = $1', [shop.entity])).rows[0].entry_id;
  expect(waiting.count === 1 && waiting.tax_minor === 1000 && (waiting.items || []).some((item) => String(item.entry_id) === String(entry)), '1: waiting, tax 10.00, this entry: ' + said(waiting));
  expect(first.G11 === 0 && first['1B'] === 0, '1: G11 and 1B leave it out: ' + said(first));
  const confirmed = await j('/api/books/tax-invoice/confirm', { method: 'POST', token: shop.token, body: { entry_ids: [entry] } });
  console.log('JN CONFIRM ' + JSON.stringify([confirmed.status, confirmed.b]));
  const second = await reading(pg, shop, '2 the tax invoice confirmed');
  const after = waitingOf(await basOf(shop));
  expect(second.G11 === 11000 && second['1B'] === 1000 && after.count === 0, '2: G11 110.00, 1B 10.00, nothing waiting: ' + said({ second, after }));
  const small = await j('/api/books/events', { method: 'POST', token: shop.token, body: { event: 'expense', client_ref: RUN + 'e2', class: 'rent', amount_minor: 5500, date: '2026-12-11', paid_from: 'bank', tax_rate: 10, supplier_gstin: '12345679016' } });
  expect(small.status < 300, 'the small expense: ' + said([small.status, small.b]));
  const third = await reading(pg, shop, '3 plus 55.00 with no tax invoice');
  const still = waitingOf(await basOf(shop));
  expect(third.G11 - second.G11 === 5500 && third['1B'] - second['1B'] === 500 && still.count === 0, '3: 55.00 and 5.00 count at once: ' + said({ second, third, still }));
}

/** the sales side: sales 200.00 Cr, GST collected 20.00 Cr, bank 220.00 Dr */
async function saleByJournal(pg) {
  const shop = await freshShop(RUN + 's', 'Journal shop s', shopOf('accrual'));
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const chart = (await pg.query('SELECT code, role FROM ledger_account WHERE entity_id = $1', [shop.entity])).rows;
  const byRole = (role) => (chart.find((row) => row.role === role) || {}).code;
  const lines = [{ code: byRole('sales'), cr_minor: 20000 }, { code: byRole('gst_collected'), cr_minor: 2000 }, { code: byRole('bank'), dr_minor: 22000 }];
  const posted = await j('/api/books/entries', { method: 'POST', token: shop.token, body: { narration: 'Sale with GST', date: '2026-12-10', lines, client_ref: RUN + 's' } });
  expect(posted.status < 300, 'the journal: ' + said([posted.status, posted.b]));
  const read = await reading(pg, shop, 'typed journal, sale 200.00 + GST 20.00');
  expect(read.G1 === 22000 && read['1A'] === 2000, 'G1 220.00 and 1A 20.00: ' + said(read));
}

(async () => {
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    await kase('JN-1', 'a three-line journal with GST paid is accepted and the accrual BAS shows 1B 10.00', () => rentWithGst(pg, 'a', 'accrual'));
    await kase('JN-2', 'the same journal on a cash-basis shop shows 1B 10.00', () => rentWithGst(pg, 'c', 'cash'));
    await kase('JN-3', 'the control: the rent through Pay expense waits for its tax invoice, then claims; 55.00 counts at once',() => rentByExpenseForm(pg));
    await kase('JN-4', 'a typed sale with GST shows G1 220.00 and 1A 20.00', () => saleByJournal(pg));
  } finally {
    await pg.end();
    finish();
  }
})();
