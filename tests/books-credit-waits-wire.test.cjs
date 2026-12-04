// @guard
/**
 * books-credit-waits-wire.test.cjs — AU: a tax credit waits for the tax invoice, seen ON THE WIRE (GET /api/books/returns). Real Express over the in-memory ledger, the AU pack.
 * HAND (AUD, Jul-Sep 2026 = Q1): purchase W1 A$165.00 incl GST (taxable 150.00, GST 15.00) on 10 Aug, no tax invoice → 1B 0.00 and `credit_waiting` = 1 purchase, 15.00 (the GST is read from the posted entry, never worked out here).
 *   Purchase S1 A$82.50 incl GST (taxable 75.00, GST 7.50) on 12 Aug needs no invoice → counts in 1B: 7.50. Carried totals compared: 1B (7.50) + waiting (15.00) = the GST on both purchases (22.50).
 * Mutation: with the re-tag switched off (the pack's creditWaits removed) the same purchase is back in 1B (15.00 + 7.50) and `credit_waiting` is absent, so the test fails when the fix is undone.
 * Skips (says so) when the engines the harness reads have no AU creditWaits member (before engines 1.0.5 is adopted).
 * Run: node tests/books-credit-waits-wire.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * OWNER cb-accounting · CALLS routes/books GET /returns · lib/books-credit-waits
 */
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));

const AU = 'aaaaaaaa-1111-4111-8111-111111111111', SUPP = '33333333-3333-4333-8333-333333333333';
const WHO = { identity_id: AU, identity_type: 'entity', display_name: 'Bondi Grocer' };
const authStub = Object.assign((req, res, next) => { req.identity = WHO; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const call = (port, method, p, body) => new Promise((done) => {
  const payload = JSON.stringify(body || {});
  const request = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
    (res) => { let raw = ''; res.on('data', (chunk) => { raw += chunk; }); res.on('end', () => { let parsed = {}; try { parsed = JSON.parse(raw || '{}'); } catch (_) { parsed = {}; } done({ status: res.statusCode, body: parsed }); }); });
  request.end(payload);
});

(async () => {
  console.log('\n══ CREDIT WAITS — the BAS page: 1B leaves a purchase with no tax invoice, credit_waiting carries it ══\n');
  const X = H.load({ auth: authStub });
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
  if (!(X.B.packOf({ country: 'AU' }).returns || {}).creditWaits) { console.log('   SKIP: the engines this harness reads have no AU returns.creditWaits (before engines 1.0.5 is adopted)'); return; }
  const IDS = { [AU]: { identity_id: AU, gstn: null, display_name: 'Bondi Grocer', country: 'AU', policy_flags: {} } };
  const baseQuery = X.dbStub.query;
  X.dbStub.query = async (text, params) => (/FROM identities WHERE identity_id = ANY/.test(String(text)) ? { rows: params[0].map((id) => IDS[id]).filter(Boolean) } : baseQuery(text, params));
  for (const name of ['tax-copy', 'bill-use']) delete require.cache[require.resolve(path.join(H.API, 'lib', name))];
  require.cache[require.resolve(path.join(H.API, 'lib', 'storage-object'))] = { exports: { available: async () => false } };
  const hooks = require(path.join(H.API, 'lib', 'books-hooks'));
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const server = app.listen(0), port = server.address().port;
  const ask = (method, p, body) => call(port, method, '/api/books' + p, body);
  const realDay = hooks.dayOf; hooks.dayOf = (stamp, zone) => (stamp instanceof Date && Math.abs(stamp.getTime() - Date.now()) < 5000 ? '2026-10-20' : realDay(stamp, zone));
  await X.store.saveSetting(X.db, AU, { enabled: false, country: 'AU' });
  const enabled = await ask('POST', '/enable', {});
  ok('AU: the ledger is on', enabled.status === 200 && enabled.body.ok, JSON.stringify(enabled.body));
  X.T.parties.push({ owner: AU, party_id: SUPP, party_no: 'P-00001', name: 'Metcash', supplier: true, credit_days: 30 });
  const post = (date, taxable, tax, ref) => X.B.postEntry(X.db, AU, { type: 'purchase_bill', ref, date, currency: 'AUD', party: SUPP, by_rate: [{ rate: 10, taxable, gst: tax }], paid: {}, round_off: 0, source_ref: 'pur:' + ref });
  await post('2026-08-10', 150, 15, 'W1');
  await post('2026-08-12', 75, 7.5, 'S1');
  const r = await ask('GET', '/returns?period=2026-Q1');
  const box1B = (r.body.boxes || []).find((box) => box.code === '1B') || {};
  const waiting = r.body.credit_waiting || {};
  eq('hand: 1B counts only the purchase that needs no invoice, A$82.50 incl GST: 7.50', box1B.amount_minor, 750);
  eq('credit_waiting on the wire: 1 purchase, 15.00 AUD, the original period named', [waiting.count, waiting.tax_minor, waiting.currency, (waiting.items || []).map((item) => item.tax_minor)], [1, 1500, 'AUD', [1500]]);
  ok('unsupported_input is omitted while a purchase waits (the credit is not claimed): ' + typeof r.body.unsupported_input, r.body.unsupported_input === undefined);
  ok('two carried totals tie: 1B + waiting = the GST on both purchases (22.50)', box1B.amount_minor + waiting.tax_minor === 2250);
  /* the other direction: the same shop read under pack 1.0.4 (a restamp-free shop): the whole 22.50 is in 1B, credit_waiting is absent and the old claim-with-no-invoice reading is back */
  await X.store.saveSetting(X.db, AU, { enabled: true, country: 'AU', fy_start_month: 7, functional_currency: 'AUD', pack_version: '1.0.4' }); hooks.forget(AU);
  const older = await ask('GET', '/returns?period=2026-Q1');
  const olderBox = (older.body.boxes || []).find((box) => box.code === '1B') || {};
  ok('pack 1.0.4: 1B is 22.50 again, credit_waiting is absent and unsupported_input is back: the test bites both ways', olderBox.amount_minor === 2250 && older.body.credit_waiting === undefined && !!older.body.unsupported_input, JSON.stringify([olderBox.amount_minor, older.body.credit_waiting, !!older.body.unsupported_input]));
  server.close();
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.error(err); process.exitCode = 1; });
