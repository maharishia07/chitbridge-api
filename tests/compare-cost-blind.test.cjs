#!/usr/bin/env node
// @guard
// @type: unit
/**
 * compare-cost-blind.test.cjs — ONEP-4 / F1 (2 Dec 2026, ISO 27001 A.8.3): a compare snapshot carries our TB / P&L / BS figures (cost of sales, margins),
 * so GET /compare/:id and GET /compare/:id/csv refuse a reader WITHOUT can_see_costs (403 COST_BLIND, the same words as /books/pl), JSON and CSV alike,
 * through the one test the reports use (costBlindStops -> lib/cost.isCostBlind). Owner, a seat with can_see_costs, and a grant carrying it are not refused.
 * Hand expectations: blind seat -> 403 COST_BLIND with the reports' sentence and no figure on the wire; seeing seat -> not 403 COST_BLIND (a fake id answers 404/other).
 * Run: node tests/compare-cost-blind.test.cjs
 * CARD      14-accounting/parallel-run
 */
'use strict';
const path = require('path'), http = require('http'), fs = require('fs');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', SNAP = '99999999-9999-4999-8999-999999999999';
const SAY = 'Your access does not include costs and margins, so this report is hidden.';
const OWNER = { identity_id: SHOP, identity_type: 'entity', display_name: 'Test Shop' };
const actor = (extra) => Object.assign({ identity_id: '22222222-2222-4222-8222-222222222222', identity_type: 'actor', parent_entity_id: SHOP, access_level: 'editor', hat: 'manager', whole_entity: true, display_name: 'Manager' }, extra);
let WHO = OWNER;
const authStub = Object.assign((req, res, next) => { req.identity = WHO; req.acting_for_grant = WHO.acting_for_grant; /* the grant front sets this request flag from the identity */ next(); }, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const get = (port, p) => new Promise((done) => { http.request({ host: '127.0.0.1', port, path: p, method: 'GET' }, (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) {} done({ status: res.statusCode, body: j, raw }); }); }).end(); });
const DOORS = ['/compare/' + SNAP, '/compare/' + SNAP + '/csv'];
(async () => {
  console.log('\n══ ONEP-4 · the compare (JSON and CSV) is cost-gated like the reports ══');
  if (!H.enginesSrc().dir) { console.log('\n   SKIP: ' + H.enginesSrc().why + '\n'); process.exitCode = 1; return; }
  H.load({ auth: authStub });
  const express = require('express');
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0), port = srv.address().port, q = (p) => get(port, '/api/books' + p);
  await new Promise((r) => http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST' }, (s) => { s.resume(); s.on('end', r); }).end());
  const refused = async (label, who) => {
    WHO = who;
    for (const d of DOORS) { const r = await q(d); ok(label + ' · ' + d.replace(SNAP, ':id') + ' -> 403 COST_BLIND in the reports\' words, no figure on the wire', r.status === 403 && r.body.code === 'COST_BLIND' && r.body.message === SAY && !/_minor/.test(r.raw), JSON.stringify([r.status, r.body.code])); }
  };
  const allowed = async (label, who) => {
    WHO = who;
    for (const d of DOORS) { const r = await q(d); ok(label + ' · ' + d.replace(SNAP, ':id') + ' not refused as cost-blind', r.body.code !== 'COST_BLIND' && r.status !== 403, JSON.stringify([r.status, r.body.code])); }
  };
  await refused('manager+editor without can_see_costs', actor({ can_see_costs: false }));
  await refused('adviser grant, can_see_costs false', actor({ acting_for_grant: 'g1', acting_preset: 'adviser', can_see_costs: false }));
  await allowed('owner', OWNER);
  await allowed('manager with can_see_costs', actor({ can_see_costs: true }));
  await allowed('auditor grant carrying costs', actor({ access_level: 'commenter', acting_for_grant: 'g2', acting_preset: 'auditor', can_see_costs: true }));
  const R = fs.readFileSync(path.join(H.API, 'routes', 'books.js'), 'utf8');
  for (const door of ["router.get('/compare/:id',", "router.get('/compare/:id/csv',"]) {
    const at = R.indexOf(door), body = R.slice(at, R.indexOf('\n});', at));
    ok('GUARD · ' + door + ' asks costBlindStops BEFORE it reads the compare', at > 0 && /costBlindStops\(req, res, ctx\(req\), REPORT_COST_BLIND_SAY\)/.test(body) && body.indexOf('costBlindStops') < body.indexOf('compareRead('));
  }
  srv.close();
  console.log('\n' + (fail ? '  FAILED ' + fail : '  passed ' + pass) + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})();
