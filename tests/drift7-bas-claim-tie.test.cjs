/**
 * drift7-bas-claim-tie.test.cjs — DRIFT 7 (walk R4 P2-5, 28 Nov 2026): the BAS 1B sentence, the entries behind "See them" and the box tie. Real Express over the in-memory ledger, the AU pack.
 * HAND (the walk's numbers, AUD, Q1 = Jul-Sep 2026): purchase E1 GST 15.00 and purchase P1 GST 60.00, neither with a tax invoice file · a purchase return of GST 30.00 in the quarter → 1B = 15 + 60 - 30 = 45.00.
 * The claim says: 75.00 claimed on 2 purchases (what "See them" adds up to), 30.00 given back, 45.00 the box's part. Two carried totals compared: gross_minor - returned_minor = tax_minor = the 1B box amount. A mutation (returns dropped) breaks the tie.
 * BANKSIA Q1 / BAS finding 3 (AU R5, 28 Nov): the at-risk credit is gross less ONLY the returns linked to those purchases (party_item.against_ref), never the box: flagged 60.00 + 15.00 with a 30.00 return against ANOTHER purchase = 75.00 at risk, to pay if unclaimed filed + 75.00 (246.50 + 75.00 = 321.50). Cases by day window below.
 * Run: node tests/drift7-bas-claim-tie.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * OWNER cb-accounting · CALLS lib/books-evidence.unsupportedIn · GET /api/books/returns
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
  const b = JSON.stringify(body || {});
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) } },
    (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) {} done({ status: res.statusCode, body: j }); }); });
  r.end(b);
});


(async () => {
  console.log('\n══ DRIFT 7 — BAS 1B: the sentence, the entries behind "See them" and the box tie ══\n');
  const X = H.load({ auth: authStub });
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
  const IDS = { [AU]: { identity_id: AU, gstn: null, display_name: 'Bondi Grocer', country: 'AU', policy_flags: {} } };
  const q0 = X.dbStub.query;
  X.dbStub.query = async (t, p) => /FROM identities WHERE identity_id = ANY/.test(String(t)) ? { rows: p[0].map((id) => IDS[id]).filter(Boolean) } : q0(t, p);
  for (const m of ['tax-copy', 'bill-use']) delete require.cache[require.resolve(path.join(H.API, 'lib', m))];
  require.cache[require.resolve(path.join(H.API, 'lib', 'storage-object'))] = { exports: { available: async () => false } };
  const K = require(path.join(H.API, 'lib', 'books-hooks'));
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0); const port = srv.address().port;
  const q = (m, p, b) => call(port, m, '/api/books' + p, b);
  const realDay = K.dayOf; K.dayOf = (ts, c) => (ts instanceof Date && Math.abs(ts.getTime() - Date.now()) < 5000 ? '2026-10-20' : realDay(ts, c));
  await X.store.saveSetting(X.db, AU, { enabled: false, country: 'AU' });
  const en = await q('POST', '/enable', {});
  await X.store.saveSetting(X.db, AU, { enabled: true, country: 'AU', fy_start_month: 7, functional_currency: 'AUD', pack_version: '1.0.4' }); K.forget(AU); /* the claim-with-no-invoice reading a shop on pack 1.0.4 keeps; pack 1.0.5 waits (tests/books-credit-waits-wire) */
  ok('AU: the ledger is on', en.status === 200 && en.body.ok, JSON.stringify(en.body));
  X.T.parties.push({ owner: AU, party_id: SUPP, party_no: 'P-00001', name: 'Metcash', supplier: true, credit_days: 30 });
  const post = (type, date, taxable, tax, ref, more) => X.B.postEntry(X.db, AU, Object.assign({ type, ref, date, currency: 'AUD', party: SUPP, by_rate: [{ rate: 10, taxable, gst: tax }], paid: {}, round_off: 0, source_ref: 'pur:' + ref }, more || {}));
  await post('purchase_bill', '2026-08-10', 150, 15, 'E1');
  await post('purchase_bill', '2026-09-06', 600, 60, 'P1');
  await post('purchase_return', '2026-09-20', 300, 30, 'DN1', { against_ref: 'pur:P1' });
  const r = await q('GET', '/returns?period=2026-Q1');
  const u = r.body.unsupported_input || {}, box1B = (r.body.boxes || []).find((b) => b.code === '1B') || {};
  eq('hand: 1B = 15.00 + 60.00 - 30.00 = 45.00', box1B.amount_minor, 4500);
  eq("the claim: 2 purchases, 75.00 claimed (what See them adds up to), 30.00 returned, 45.00 the box's part", [u.count, u.gross_minor, u.returned_minor, u.tax_minor], [2, 7500, 3000, 4500]);
  ok('two carried totals tie: gross - returned = the claim = box 1B', u.gross_minor - u.returned_minor === u.tax_minor && u.tax_minor === box1B.amount_minor);
  /* mutation: the returns are not read -> the sentence's 45.00 can no longer be explained by its entries (75.00): the tie breaks */
  const Ev = require(path.join(H.API, 'lib', 'books-evidence')), real = Ev.unsupportedIn;
  Ev.unsupportedIn = async (...a) => Object.assign(await real(...a), { returned_minor: 0 });
  const bad = (await q('GET', '/returns?period=2026-Q1')).body.unsupported_input || {};
  Ev.unsupportedIn = real;
  ok('mutation (returns dropped) is caught by the tie', !(bad.gross_minor - bad.returned_minor === bad.tax_minor), JSON.stringify(bad));
  /* ── BAS finding 3: windows, one case each (refs unique; a purchase of 55.00 gross is under the A$82.50 line, so it carries no flag) ── */
  const pack = X.B.packOf({ country: 'AU' }), ask = (from, to) => require(path.join(H.API, 'lib', 'books-evidence')).unsupportedIn(X.db, AU, { pack, cur: 'AUD' }, from, to);
  const shape = (c) => [c.count, c.gross_minor, c.returned_minor, c.tax_minor];
  await post('purchase_bill', '2026-07-01', 600, 60, 'F1'); await post('purchase_bill', '2026-07-01', 150, 15, 'F2'); await post('purchase_bill', '2026-07-01', 50, 5, 'SM1');
  await post('purchase_return', '2026-07-02', 30, 3, 'DS1', { against_ref: 'pur:SM1' });
  eq('Q1 case: a return against ANOTHER purchase leaves 75.00 at risk (not clamped to a box)', shape(await ask('2026-07-01', '2026-07-02')), [2, 7500, 0, 7500]);
  await post('purchase_bill', '2026-07-04', 600, 60, 'G1'); await post('purchase_return', '2026-07-05', 200, 20, 'DG1', { against_ref: 'pur:G1' });
  eq('a return AGAINST a flagged purchase reduces it by exactly its input tax: 60.00 - 20.00', shape(await ask('2026-07-04', '2026-07-05')), [1, 6000, 2000, 4000]);
  await post('purchase_bill', '2026-07-07', 600, 60, 'H1'); await post('purchase_return', '2026-07-08', 200, 20, 'DH1');
  eq('an unlinked return reduces nothing', shape(await ask('2026-07-07', '2026-07-08')), [1, 6000, 0, 6000]);
  await post('purchase_bill', '2026-07-10', 600, 60, 'J1'); await post('purchase_return', '2026-07-11', 800, 80, 'DJ1', { against_ref: 'pur:J1' });
  eq('unpaid3 ruling PM/area-queue/books-tax.md:91: a return larger than the purchase (800.00 on 600.00) is linked up to what the bill owes and its excess is supplier credit: the whole purchase is returned, so the claim at risk is 60.00 - 60.00 = 0; the per-purchase cap in returnedAgainst never lets one go below 0', shape(await ask('2026-07-10', '2026-07-11')), [1, 6000, 6000, 0]);
  await post('purchase_bill', '2026-07-13', 600, 60, 'K1'); await post('purchase_return', '2026-07-14', 200, 20, 'DK1', { against_ref: 'pur:K1' });
  const kEntry = X.T.entries.filter((e) => e.event_type === 'purchase_return').pop();
  await X.B.reverseEntry(X.db, AU, kEntry.entry_id, { owner: true, date: '2026-07-15', reason: 'wrong supplier' });
  eq('a reversed return is ignored (and so is its reversal)', shape(await ask('2026-07-13', '2026-07-15')), [1, 6000, 0, 6000]);
  await post('purchase_bill', '2026-07-17', 600, 60, 'L1'); await post('purchase_return', '2026-07-19', 200, 20, 'DL1', { against_ref: 'pur:L1' });
  eq('a return after the window is not read (the box reads the same window)', shape(await ask('2026-07-17', '2026-07-18')), [1, 6000, 0, 6000]);
  /* BIZRUN AU R6 row 102 (Banksia): the debit note is raised through the REAL door (POST /events debit_note, books-debit-check resolves the bill's own ref), against the flagged purchase itself: 60.00 flagged, 30.00 GST noted back -> at risk 30.00 */
  await post('purchase_bill', '2026-07-21', 600, 60, 'PV1', { source_ref: 'ev:expense:PV1' });
  const dn = await q('POST', '/events', { kind: 'debit_note', supplier: SUPP, supplier_gstin: '51824753556', my_gstin: '53004085616', against_ref: 'PV1', reason: 'other', date: '2026-07-22', client_ref: 'dn-pv1', lines: [{ name: 'Goods returned', qty: 1, unit_price: 300, gst_rate: 10 }] });
  ok('the real door posts the debit note', dn.status === 200 || dn.status === 201, JSON.stringify(dn.body).slice(0, 300));
  eq('the debit note against the flagged purchase itself takes its 30.00 off: 60.00 claimed, 30.00 back, 30.00 at risk', shape(await ask('2026-07-21', '2026-07-22')), [1, 6000, 3000, 3000]);
  /* AU R8 (R5 #3): the list behind See them adds up to the banner. The returns netted are LISTED (returned_items, naming the return and the bill it returns); gross - listed returns = tax_minor, the figure the banner words. */
  const listed = await ask('2026-07-21', '2026-07-22');
  eq('the return netted is listed once, naming the return and the purchase: 30.00', listed.returned_items.map((it) => [it.tax_minor, !!it.entry_no, !!it.against_no]), [[3000, true, true]]);
  ok('GUARD: gross - the listed returns = tax_minor (the list total equals the banner)', listed.gross_minor - listed.returned_items.reduce((sum, it) => sum + it.tax_minor, 0) === listed.tax_minor);
  const w0 = await ask('2026-07-07', '2026-07-08');
  eq('an unlinked return lists nothing', [w0.returned_items.length, w0.tax_minor === w0.gross_minor], [0, true]);
  const real2 = Ev.unsupportedIn; Ev.unsupportedIn = async (...a2) => Object.assign(await real2(...a2), { returned_items: [] });
  const dropped = await Ev.unsupportedIn(X.db, AU, { pack, cur: 'AUD' }, '2026-07-21', '2026-07-22'); Ev.unsupportedIn = real2;
  ok('mutation (returns not listed) breaks the list = banner guard', !(dropped.gross_minor - dropped.returned_items.reduce((sum, it) => sum + it.tax_minor, 0) === dropped.tax_minor));
  /* two returns on ONE purchase (laneBT 30 Nov): HAND, AUD, purchase M1 GST 60.00 flagged, two returns of GST 40.00 each against it -> returned = min(60.00, 80.00) = 60.00, rows 40.00 + 20.00 (each takes what is still unallocated), tax = 0; before the fix the rows were 40.00 + 40.00 = 80.00 and gross - list = -20.00 */
  const listSum = (c) => c.returned_items.reduce((sum, it) => sum + it.tax_minor, 0);
  await post('purchase_bill', '2026-08-01', 600, 60, 'M1'); await post('purchase_return', '2026-08-02', 400, 40, 'DM1', { against_ref: 'pur:M1' }); await post('purchase_return', '2026-08-03', 400, 40, 'DM2', { against_ref: 'pur:M1' });
  const two = await ask('2026-08-01', '2026-08-03');
  eq('two returns on one purchase: 60.00 claimed, 60.00 returned, nothing at risk', shape(two), [1, 6000, 6000, 0]);
  eq('the rows are 40.00 then 20.00 (the remaining), not 40.00 twice', two.returned_items.map((it) => it.tax_minor), [4000, 2000]);
  ok('GUARD: the list adds to returned_minor and gross - list = tax_minor (two returns)', listSum(two) === two.returned_minor && two.gross_minor - listSum(two) === two.tax_minor);
  await post('purchase_bill', '2026-08-05', 600, 60, 'N1'); await post('purchase_return', '2026-08-06', 600, 60, 'DQ1', { against_ref: 'pur:N1' });
  const exact = await ask('2026-08-05', '2026-08-06');
  eq('a return of exactly the claim: one row of 60.00', [shape(exact), exact.returned_items.map((it) => it.tax_minor)], [[1, 6000, 6000, 0], [6000]]);
  await post('purchase_bill', '2026-08-08', 600, 60, 'O1'); for (const n of ['DO1', 'DO2', 'DO3']) await post('purchase_return', '2026-08-09', 400, 40, n, { against_ref: 'pur:O1' });
  const three = await ask('2026-08-08', '2026-08-09');
  eq('three returns of 40.00 on a 60.00 claim: the bill is used up after two, so the third is held on account (not linked, no row): rows 40.00, 20.00 and the list still adds to 60.00', three.returned_items.map((it) => it.tax_minor), [4000, 2000]);
  for (const [name, c] of [['G1', await ask('2026-07-04', '2026-07-05')], ['J1', await ask('2026-07-10', '2026-07-11')], ['PV1', listed], ['three', three]]) ok('GUARD: list adds to returned_minor (' + name + ')', listSum(c) === c.returned_minor);
  /* mutation: the old per-row cap (each row min(return, the whole figure)) breaks the list = returned guard */
  const real3 = Ev.unsupportedIn; Ev.unsupportedIn = async (...a3) => { const c = await real3(...a3); return Object.assign(c, { returned_items: c.returned_items.map((it) => Object.assign({}, it, { tax_minor: Math.min(4000, c.returned_minor) })) }); };
  const oldCap = await Ev.unsupportedIn(X.db, AU, { pack, cur: 'AUD' }, '2026-08-01', '2026-08-03'); Ev.unsupportedIn = real3;
  ok('mutation (per-row cap at the total) breaks the list = returned guard', listSum(oldCap) !== oldCap.returned_minor);
  srv.close();
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
