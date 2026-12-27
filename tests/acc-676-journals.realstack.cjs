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
  const rent = byRole('rent') || (chart.find((row) => /^rent\b/i.test(row.name || '')) || {}).code; /* never /rent/ anywhere in a name: it is inside "current" */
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
  const oneB = boxes(bas).find((box) => box.code === '1B') || {};
  expect(oneB.amount_minor === 1000 || oneB.tax_minor === 1000, 'hand 1B 10.00: ' + read);
  return read.slice(0, 200);
}

(async () => {
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    await kase('JN-1', 'a three-line journal with GST paid is accepted and the accrual BAS shows 1B 10.00', () => rentWithGst(pg, 'a', 'accrual'));
    await kase('JN-2', 'the same journal on a cash-basis shop shows 1B 10.00', () => rentWithGst(pg, 'c', 'cash'));
  } finally {
    await pg.end();
    finish();
  }
})();
