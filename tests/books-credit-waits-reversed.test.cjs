// @guard
/**
 * books-credit-waits-reversed.test.cjs — AU: A CLOSED QUARTER KEEPS ITS 1B WHEN ONE OF ITS PURCHASES IS REVERSED LATER (living demo finding 3, basclose-1224). Real Express over the in-memory ledger, the AU pack.
 * The demo cafe's Jul-Sep 2026 (Q1), by HAND (AUD, every amount incl. GST, GST = 1/11):
 *   rent      3 x 2,200.00 (2 Jul · 2 Aug · 2 Sep)  GST 200.00 each = 600.00   no tax invoice held: the credit WAITS (the pack's creditWaits)
 *   beans     3 x 1,100.00 (5 Jul · 5 Aug · 5 Sep)  GST 100.00 each = 300.00   tax invoice held
 *   design    1 x   880.00 (15 Sep)                 GST  80.00                 tax invoice held
 *   the ledger's input tax 980.00 · waiting 600.00 · 1B = 980.00 - 600.00 = 380.00
 * Then Q1 is closed and July's rent is reversed with no day given: the books date the reversal on the first open day (1 Oct, Q2).
 *   Q1 after: 1B 380.00 (unchanged; before the fix 580.00: the reversed rent left the standing and Q1 read its 200.00 back in) · the bridge line 600.00 (unchanged) · what waits now: 2 rents, 400.00
 *   Q2 after: 1B 0.00 (the rent was in no return, so its reversal hands nothing back; before the fix -200.00) · the bridge line -200.00 (the ledger gave back 200.00 the return never held)
 *   The other case: August's beans (CLAIMED in Q1) reversed after the close: Q1 stays 380.00 and Q2 carries the correction, 1B -100.00.
 * Carried totals compared, never computed twice: each answer's own books_net + its bridge lines = its own net (reconciliation), and Q1's answer before = Q1's answer after, figure by figure.
 * Run on a box or in CI (BOOKS_ENGINES_SRC=<chitbridge-engines/src>).
 * OWNER cb-accounting · CALLS routes/books GET /returns · POST /gst/close · POST /entries/:id/reverse · lib/books-credit-waits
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
const WHO = { identity_id: AU, identity_type: 'entity', display_name: 'Demo Cafe' };
const authStub = Object.assign((req, res, next) => { req.identity = WHO; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const call = (port, method, p, body) => new Promise((done) => {
  const payload = JSON.stringify(body || {});
  const request = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
    (res) => { let raw = ''; res.on('data', (chunk) => { raw += chunk; }); res.on('end', () => { let parsed = {}; try { parsed = JSON.parse(raw || '{}'); } catch (_) { parsed = { raw }; } done({ status: res.statusCode, body: parsed }); }); });
  request.end(payload);
});
/** the figures of one BAS answer this test compares: 1B, the net, the bridge's waiting line and the bridge's two nets */
const figuresOf = (body) => {
  const box = (body.boxes || []).find((item) => item.code === '1B') || {}, bridge = body.reconciliation || {};
  const line = (bridge.lines || []).find((item) => item.code === 'credit_waiting') || {};
  return { b1: box.amount_minor, net: body.net_minor, bridge_waiting: line.amount_minor, books_net: bridge.books_net_minor, bas_net: bridge.bas_net_minor };
};

(async () => {
  console.log('\n══ CREDIT WAITS — a closed quarter keeps its 1B when one of its purchases is reversed later ══\n');
  const X = H.load({ auth: authStub });
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
  if (!(X.B.packOf({ country: 'AU' }).returns || {}).creditWaits) { console.log('   SKIP: the engines this harness reads have no AU returns.creditWaits (before engines 1.0.5 is adopted)'); return; }
  const IDS = { [AU]: { identity_id: AU, gstn: null, display_name: 'Demo Cafe', country: 'AU', policy_flags: {} } };
  const baseQuery = X.dbStub.query;
  X.dbStub.query = async (text, params) => (/FROM identities WHERE identity_id = ANY/.test(String(text)) ? { rows: params[0].map((id) => IDS[id]).filter(Boolean) } : baseQuery(text, params));
  for (const name of ['tax-copy', 'bill-use']) delete require.cache[require.resolve(path.join(H.API, 'lib', name))];
  require.cache[require.resolve(path.join(H.API, 'lib', 'storage-object'))] = { exports: { available: async () => false } };
  /* the tax invoices held: the beans and the design (the ids are filled as they post); the rents hold none */
  const held = new Set();
  require(path.join(H.API, 'lib', 'review-mark')).heldAmong = async (db, adopter, ids, more) => {
    const mine = (ids || []).map(String).filter((id) => held.has(id));
    mine.forEach((id) => more && more.sinceInto && more.sinceInto.set(id, '2026-07-01T00:00:00Z'));
    return new Set(mine);
  };
  const hooks = require(path.join(H.API, 'lib', 'books-hooks'));
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const server = app.listen(0), port = server.address().port;
  const ask = (method, p, body) => call(port, method, '/api/books' + p, body);
  const realDay = hooks.dayOf; hooks.dayOf = (stamp, zone) => (stamp instanceof Date && Math.abs(stamp.getTime() - Date.now()) < 5000 ? '2026-10-20' : realDay(stamp, zone));
  await X.store.saveSetting(X.db, AU, { enabled: false, country: 'AU' });
  const enabled = await ask('POST', '/enable', {});
  ok('AU: the ledger is on', enabled.status === 200 && enabled.body.ok, JSON.stringify(enabled.body));
  X.T.parties.push({ owner: AU, party_id: SUPP, party_no: 'P-00001', name: 'Suppliers', supplier: true, credit_days: 30 });
  const post = async (date, taxable, tax, ref, invoiceHeld) => {
    const posted = await X.B.postEntry(X.db, AU, { type: 'purchase_bill', ref, date, currency: 'AUD', party: SUPP, by_rate: [{ rate: 10, taxable, gst: tax }], paid: {}, round_off: 0, source_ref: 'pur:' + ref });
    if (invoiceHeld) held.add(String(posted.entry_id));
    return posted;
  };
  const rent = [];
  for (const month of ['07', '08', '09']) {
    rent.push(await post('2026-' + month + '-02', 2000, 200, 'RENT-' + month, false));
    await post('2026-' + month + '-05', 1000, 100, 'BEANS-' + month, true);
  }
  await post('2026-09-15', 800, 80, 'DESIGN-09', true);
  const beansAug = X.T.entries.find((entry) => entry.entity_id === AU && entry.source_ref === 'pur:BEANS-08');
  const q1 = () => ask('GET', '/returns?period=2026-Q1&frequency=quarterly'), q2 = () => ask('GET', '/returns?period=2026-Q2&frequency=quarterly');

  const open = await q1();
  eq('hand, before the close: 1B 380.00 = the ledger 980.00 less the three rents that wait (600.00)', [figuresOf(open.body).b1, (open.body.credit_waiting || {}).count, (open.body.credit_waiting || {}).tax_minor], [38000, 3, 60000]);
  const closed = await ask('POST', '/gst/close', { fy: '2026-27', period: '2026-Q1', frequency: 'quarterly' });
  ok('Q1 closes', closed.status === 200 && closed.body.ok, JSON.stringify(closed.body).slice(0, 300));
  const before = await q1(), beforeQ2 = await q2();
  eq('Q1 at close: 1B 380.00, the bridge carries the 600.00 that waits', [figuresOf(before.body).b1, figuresOf(before.body).bridge_waiting, before.body.period && before.body.period.closed], [38000, 60000, true]);

  /* July's rent (never claimed) is reversed after the close, no day given */
  const back = await ask('POST', '/entries/' + rent[0].entry_id + '/reverse', { reason: 'Entered twice by mistake' });
  ok('the reversal posts in the open quarter, not in the closed one (posted ' + back.body.posting_date + ')', back.status === 200 && back.body.moved === true && back.body.posting_date >= '2026-10-01', JSON.stringify(back.body).slice(0, 300));
  const after = await q1(), afterQ2 = await q2();
  eq('Q1 after the late reversal: 1B, net, the bridge line and both nets are what they were at the close (carried figures compared)', figuresOf(after.body), figuresOf(before.body));
  eq('Q1 after: 1B is still the hand figure 380.00', figuresOf(after.body).b1, 38000);
  eq('what waits NOW is the two rents left: 400.00', [(after.body.credit_waiting || {}).count, (after.body.credit_waiting || {}).tax_minor], [2, 40000]);
  eq('Q2: the reversal of a credit no return claimed hands nothing back: 1B stays what it was (0.00)', [figuresOf(afterQ2.body).b1, figuresOf(beforeQ2.body).b1], [0, 0]);
  eq('Q2: the ledger gave back 200.00 the return never held, and the bridge says so (-200.00)', figuresOf(afterQ2.body).bridge_waiting, -20000);
  for (const [name, answer] of [['Q1 after', after.body], ['Q2 after', afterQ2.body]]) {
    const bridge = answer.reconciliation || {}, lines = (bridge.lines || []).reduce((sum, line) => sum + line.amount_minor, 0);
    ok(name + ': the bridge ties: books net ' + bridge.books_net_minor + ' + lines ' + lines + ' = the return net ' + bridge.bas_net_minor, bridge.books_net_minor + lines === bridge.bas_net_minor && bridge.bas_net_minor === answer.net_minor, JSON.stringify(bridge).slice(0, 400));
  }

  /* August's beans (claimed in Q1) are reversed after the close: Q1 stays, the open quarter carries the correction */
  const beansBack = await ask('POST', '/entries/' + beansAug.entry_id + '/reverse', { reason: 'Supplier billed twice' });
  ok('the claimed purchase is reversed into the open quarter', beansBack.status === 200 && beansBack.body.moved === true, JSON.stringify(beansBack.body).slice(0, 300));
  const last = await q1(), lastQ2 = await q2();
  eq('Q1 after a CLAIMED purchase is reversed: every compared figure is still the close figure', figuresOf(last.body), figuresOf(before.body));
  eq('Q2 carries the correction of the claimed credit: 1B -100.00', figuresOf(lastQ2.body).b1, -10000);
  server.close();
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.error(err); process.exitCode = 1; });
