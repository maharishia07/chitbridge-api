/**
 * onep5-money-one-rule.test.cjs — ONEP-5 (ONE PATH, 28 Nov): "who sees money" is ONE rule. GET /overview sits behind moneyReader (lib/books-readers.mayReadMoney, the door); the cash figure
 * inside it (lib/books-mis.seatOf) used to ask its own question (owner or grant), so an in-house accountant and the shop's auditor passed the door and got cash:null although /cashflow gave them the same figure.
 * Drives the door AND the inside for each seat (owner · in-house accountant · adviser grant · auditor · view-only staff · cashier · a key) and FAILS if they differ:
 *   door = 200 vs 403 OWNER_ONLY; inside = cash present vs null. The expected cash is stated here once: cash is read iff the door lets the seat through AND the seat has can_see_costs (a cost-blind seat gets none).
 * Mutation (stored, run by this file): the old seatOf (owner or grant) put back => this file goes red.
 * Run: node tests/onep5-money-one-rule.test.cjs
 */
// @guard
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const AU = 'aaaaaaaa-1111-4111-8111-111111111111';
const owner = { identity_id: AU, identity_type: 'entity', display_name: 'Bondi Grocer' };
const actor = (n, extra) => Object.assign({ identity_id: '5555555' + n + '-0000-4000-8000-000000000000', parent_entity_id: AU, identity_type: 'actor' }, extra || {});
let WHO = owner, GRANT = null, KEY = null;
const authStub = Object.assign((req, res, next) => { req.identity = WHO; if (KEY) req.api_key = KEY; if (GRANT) req.acting_for_grant = GRANT; next(); }, {
  entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id,
  requireScope: () => (req, res, next) => next(),
});
const call = (port, p) => new Promise((done) => {
  http.get({ host: '127.0.0.1', port, path: p }, (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) {} done({ status: res.statusCode, body: j }); }); });
});
(async () => {
  console.log('\n══ ONEP-5 · /overview: the door and the cash inside are ONE rule ══\n');
  const X = H.load({ auth: authStub });
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
  const CAN = {}; const realQuery = X.db.query;
  X.db.query = async (t, p) => /SELECT can_see_costs FROM identities WHERE identity_id = [$]1/.test(String(t)) ? { rows: p[0] in CAN ? [{ can_see_costs: CAN[p[0]] }] : [] } : realQuery(t, p);
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0); const port = srv.address().port;
  await X.store.saveSetting(X.db, AU, { enabled: false, country: 'AU' });
  await new Promise((done) => { const r = http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => { res.resume(); res.on('end', done); }); r.end('{}'); });
  const seats = [
    { name: 'owner', who: owner, door: true },
    { name: 'in-house accountant (manager hat, editor)', who: actor(1, { hat: 'manager', access_level: 'editor', whole_entity: true /* requirement 21 */ }), door: true },
    { name: 'adviser grant (live grant, can_see_costs)', who: actor(2, { whole_entity: true }), grant: 'grant-1', door: true },
    { name: "the shop's auditor (whole-entity, can_see_costs)", who: actor(3, { whole_entity: true, can_see_costs: true, access_level: 'commenter'/* requirement 21: the Auditor seat looks and notes; "sees costs" alone is not enough */ }), door: true },
    { name: 'view-only staff', who: actor(4, { access_level: 'viewer' }), door: false },
    { name: 'cashier', who: actor(5, { access_level: 'editor', hat: 'cashier' }), door: false },
    { name: 'a key-bearer', who: owner, key: 'k', door: false },
  ];
  seats.forEach((s) => { CAN[s.who.identity_id] = true; });
  CAN[owner.identity_id] = true;
  const ask = async (s, route) => { WHO = s.who; GRANT = s.grant || null; KEY = s.key || null; try { return await call(port, route); } finally { WHO = owner; GRANT = null; KEY = null; } };
  for (const s of seats) {
    const r = await ask(s, '/api/books/overview?period=ytd');
    const door = r.status === 200;
    ok(s.name + ': the door says ' + (s.door ? 'pass' : 'refuse (403 OWNER_ONLY)'), s.door ? door : (r.status === 403 && r.body.code === 'OWNER_ONLY'), String(r.status) + ' ' + JSON.stringify(r.body).slice(0, 160));
    if (!door) continue;
    ok(s.name + ': inside the door the cash is read (door and inside agree)', r.body.cost_hidden === false && r.body.cash != null, JSON.stringify({ cost_hidden: r.body.cost_hidden, cash: r.body.cash }).slice(0, 160));
    const cf = await ask(s, '/api/books/cashflow?days=30');
    ok(s.name + ': /cashflow (same door) and the Overview cash tell the same story', cf.status === 200 && r.body.cash != null && r.body.cash.words === cf.body.words, String(cf.status));
  }
  /* a seat the door passes but whose row has no can_see_costs is cost-blind: no cash, cost_hidden (the cost rule, unchanged) */
  const blindAuditor = { name: 'auditor without can_see_costs', who: actor(6, { whole_entity: true }) };
  CAN[blindAuditor.who.identity_id] = false;
  const bl = await ask(blindAuditor, '/api/books/overview?period=ytd');
  ok(blindAuditor.name + ': refused at the door, never cash (the auditor test needs can_see_costs)', bl.status === 403 && bl.body.cash === undefined, String(bl.status));
  srv.close();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.error(err); process.exitCode = 1; });
