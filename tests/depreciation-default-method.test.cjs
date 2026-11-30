/**
 * tests/depreciation-default-method.test.cjs — G3 parity finding (api PR #1481): GET /depreciation/schedule answered 422 for an AU and an AE shop that held an asset, 200 for IN.
 * Cause: depreciationPlan handed the engine method = shop.depreciation_method (set nowhere), and the engine REFUSES a basis that lists methods when none is given
 * (AU: prime_cost | diminishing_value, AE: slm) — while the register already SHOWED the basis's first method as the default. ONE helper (books-period.methodOf) now serves both.
 * Hand-computed, 5000.00 computers bought on day 1 of the year (a full year):
 *   AU computers life 4 (the pack's own life) prime cost 25%  → 1250.00 AUD = 125000 minor
 *   AE computers life 3, straight line (slm)                  → 5000.00 / 3 = 1666.67 AED = 166667 minor
 *   IN is unchanged (its basis lists no method) and still answers 200.
 * An explicit shop method wins (AU diminishing_value ≠ prime cost); an unknown method is still refused by the engine (422), never a default rate.
 * Two carried totals compared: schedule total_due_minor = the run's posted debit = the register's accumulated (not computed twice).
 * Run: node tests/depreciation-default-method.test.cjs (needs the books engines, as year-depreciation-f3)
 */
// @guard
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const call = (port, method, p, body) => new Promise((done) => {
  const b = JSON.stringify(body || {});
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) } },
    (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) {} done({ status: res.statusCode, body: j }); }); });
  r.end(b);
});
function memoryRegister() {
  const rows = []; let seq = 0;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  return { rows, store: {
    async exists() { return true; },
    async list(h, e) { return clone(rows.filter((r) => r.entity === e)); },
    async get(h, e, id) { const r = rows.find((x) => x.entity === e && x.asset_id === id); return r ? clone(r) : null; },
    async bySourceEntry(h, e, entry, name) { const r = rows.find((x) => x.entity === e && x.source_entry_id === entry && x.name === name); return r ? clone(r) : null; },
    async insert(h, e, a) {
      const r = { entity: e, asset_id: '55555555-5555-4555-8555-' + String(++seq).padStart(12, '0'), name: a.name, asset_class: a.asset_class, cost_minor: a.cost_minor, currency: a.currency,
        put_to_use: a.put_to_use, source_entry_id: a.source_entry_id || null, source_chit_id: null, accumulated_minor: 0, last_dep_fy: null, disposed_on: null, disposal_entry_id: null, proceeds_minor: null, created_by: a.by || null };
      rows.push(r); return clone(r);
    },
    async addDepreciation(h, e, id, minor, fy) { const r = rows.find((x) => x.entity === e && x.asset_id === id); if (r && r.last_dep_fy !== fy) { r.accumulated_minor += minor; r.last_dep_fy = fy; } },
    async markDisposed() { return true; },
  } };
}
const SHOPS = [
  { cc: 'AU', id: '11111111-9999-4111-8111-1111111111a1', gstn: '51824753556', cur: 'AUD', start: 7, fy: '2026-27', bought: '2026-07-01', day: '2027-06-30', want: 125000, flags: { gst_registration: 'regular' }, other: 'diminishing_value' },
  { cc: 'AE', id: '11111111-9999-4111-8111-1111111111a2', gstn: null, cur: 'AED', start: 1, fy: '2026', bought: '2026-01-01', day: '2026-12-31', want: 166667, flags: {}, other: null },
  { cc: 'IN', id: '11111111-9999-4111-8111-1111111111a3', gstn: '33AAAAA0000A1Z5', cur: 'INR', start: 4, fy: '2026-27', bought: '2026-04-01', day: '2027-03-31', want: null, flags: { price_includes_tax: 'no' }, other: null }
];

(async () => {
  console.log('\n== depreciation: the method the shop has not set is the basis\'s first, not a refusal ==\n');
  for (const S of SHOPS) {
    const authStub = Object.assign((req, res, next) => { req.identity = { identity_id: S.id, identity_type: 'entity', display_name: S.cc + ' shop' }; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
    const X = H.load({ auth: authStub });
    if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
    X.T.identities.push({ identity_id: S.id, gstn: S.gstn, display_name: S.cc + ' shop', country: S.cc, policy_flags: S.flags });
    const Assets = require(path.join(H.API, 'lib', 'books-assets')), reg = memoryRegister(); Assets.use(reg.store);
    const K = require(path.join(H.API, 'lib', 'books-hooks'));
    const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
    const srv = app.listen(0); const port = srv.address().port;
    const q = (m, p, b) => call(port, m, '/api/books' + p, b);
    const DAY = S.day, realDay = K.dayOf;
    K.dayOf = (ts, c) => (ts instanceof Date && Math.abs(ts.getTime() - Date.now()) < 5000 ? DAY : realDay(ts, c));
    await X.store.saveSetting(X.db, S.id, { enabled: true, walkin_grain: 'bill', country: S.cc, functional_currency: S.cur, fy_start_month: S.start });
    const on = await X.B.enable(X.db, S.id, { by: S.id, today: S.bought });
    ok(S.cc + ': the ledger is on, on the shop own country', on && on.ok !== false, JSON.stringify(on));
    const buy = await q('POST', '/assets', { name: 'Counter PC', class: 'computers', cost: 5000, date: S.bought, how: 'bank' });
    ok(S.cc + ': 5000.00 computers bought and registered', buy.status === 200 && reg.rows.length === 1 && reg.rows[0].cost_minor === 500000, JSON.stringify(buy.body));

    const path1 = '/depreciation/schedule?fy=' + S.fy + '&through=' + DAY;
    const sch = await q('GET', path1);
    ok(S.cc + ': the schedule answers 200 with the shop\'s method unset (was 422 for AU and AE)', sch.status === 200 && sch.body.ok === true, JSON.stringify(sch.body));
    if (S.want != null) ok(S.cc + ': the year\'s charge is hand-computed ' + S.want + ' minor', sch.body.total_due_minor === S.want, JSON.stringify([sch.body.total_due_minor, S.want]));
    else ok(S.cc + ': IN still answers (its basis lists no method)', sch.body.total_due_minor > 0, JSON.stringify(sch.body.total_due_minor));
    if (S.cc !== 'IN') ok(S.cc + ': the answer says the method was assumed, and which', sch.body.method_assumed === true && sch.body.method === (S.cc === 'AU' ? 'prime_cost' : 'slm'), JSON.stringify([sch.body.method, sch.body.method_assumed]));
    else ok('IN: no method, nothing assumed', sch.body.method === null && sch.body.method_assumed === false, JSON.stringify([sch.body.method, sch.body.method_assumed]));
    const run = await q('POST', '/depreciation/run', { fy: S.fy, through: DAY });
    const posted = X.T.lines.filter((l) => l.entity_id === S.id && l.entry_id === run.body.entry_id).reduce((s, l) => s + Number(l.dr_minor), 0);
    ok(S.cc + ': the run posts the schedule total (schedule = entry debit = register)', run.status === 200 && posted === sch.body.total_due_minor && reg.rows[0].accumulated_minor === posted, JSON.stringify([run.status, run.body.why || run.body.message, posted, sch.body.total_due_minor, reg.rows[0].accumulated_minor]));
    if (S.other) {
      reg.rows[0].accumulated_minor = 0; reg.rows[0].last_dep_fy = null;
      X.T.setting.get(S.id).depreciation_method = S.other; /* the in-memory store keeps no such column: set on the row */
      const dv = await q('GET', path1);
      ok(S.cc + ': an explicit method (' + S.other + ') wins over the default and is not assumed', dv.status === 200 && dv.body.method === S.other && dv.body.method_assumed === false && dv.body.ok === true && dv.body.total_due_minor !== S.want, JSON.stringify([dv.status, dv.body.total_due_minor]));
      for (const v of ['banana', 'Prime_Cost', ' prime_cost ', 'slm']) {
        X.T.setting.get(S.id).depreciation_method = v;
        const bad = await q('GET', path1);
        ok(S.cc + ': typed "' + v + '" is refused (422): exact code only, no trim, no case-fold', bad.status === 422, JSON.stringify([bad.status, bad.body.message]));
      }
      X.T.setting.get(S.id).depreciation_method = '';
      const blank = await q('GET', path1);
      ok(S.cc + ': an empty method is not chosen: the default and assumed', blank.status === 200 && blank.body.method_assumed === true, JSON.stringify([blank.status, blank.body.method]));
      X.T.setting.get(S.id).depreciation_method = 'banana'; /* the in-memory store keeps no such column: set on the row */
      const bad = await q('GET', path1);
      ok(S.cc + ': an unknown method is still refused by the engine (422), never a default rate', bad.status === 422, JSON.stringify([bad.status, bad.body.message]));
    }
    K.dayOf = realDay;
    srv.close();
  }
  console.log('\n' + (fail ? '  ✗ ' + fail + ' failed' : '  ✓ ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
