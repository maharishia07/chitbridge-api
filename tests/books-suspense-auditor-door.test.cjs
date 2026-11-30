#!/usr/bin/env node
// @guard
// @type: unit
/**
 * books-suspense-auditor-door.test.cjs — GET /api/books/suspense/items driven as an AUDITOR through the real door (suspense lane, 29 Nov 2026).
 * HAND CASES: a firm seat names a member's books (X-Books-For) with a live auditor grant that may see costs → 200, one parked item of 7500 minor, narration kept
 *   (the consent words say "the note (narration) written on each line"); the same seat on a grant that may NOT see costs (a cost-blind shop) → 403 COST_BLIND and no figure in the body;
 *   a grant that is gone → 403 BOOKS_GRANT_NONE; a non-GET is refused; the consent screen's words name the narration.
 * OWNS      the proof that the auditor's allow-list line, the grant look, the router's own gates and the cost-blind cut work TOGETHER on this route (the pieces are tested alone elsewhere).
 * CALLED BY scripts/guards.cjs · CI. No database: the real middleware/books-grant.js, routes/books-suspense.js and lib/cost.js over tests/support/books-harness.cjs; only the grant store's look and the one reader (lib/books-suspense.itemsAsAt) are stand-ins.
 * FLOW      HTTP → grant front (look stub) → synthetic auditor identity (can_see_costs from the grant) → auth → moneyReader → on → cost-blind check → reader → answer
 * CARD      16-finance/README
 *
 *   node tests/books-suspense-auditor-door.test.cjs
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'suspense_door_test_secret_at_least_32_chars';
const path = require('path');
const http = require('http');
const API = path.join(__dirname, '..');
let pass = 0;
let fail = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++;
  else fail++;
  console.log('  ' + (ok ? 'ok  ' : 'FAIL') + ' ' + name + (ok ? '' : '\n        got  ' + JSON.stringify(got).slice(0, 300) + '\n        want ' + JSON.stringify(want).slice(0, 300)));
};

const FIRM = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const seat = { identity_id: FIRM, identity_type: 'actor', parent_entity_id: '11111111-1111-4111-8111-111111111111', access_level: 'commenter', whole_entity: true, can_see_costs: true };
let asMember = false; /* the member's own ledger is switched on once, as the member */
const auth = Object.assign((req, res, next) => { if (!req.acting_for_grant) req.identity = asMember ? { identity_id: MEMBER, identity_type: 'entity' } : Object.assign({}, seat); next(); }, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const H = require('./support/books-harness.cjs');
const X = H.load({ auth });

/* the grant store: only the look is a stand-in (the grant row's answer), the middleware that reads it is the real one */
const storePath = require.resolve(path.join(API, 'lib', 'books-grant.js'));
const real = require(storePath);
let nextLook = null;
require.cache[storePath].exports = Object.assign({}, real, { liveRoleOf: async () => undefined, liveInOtherRole: async () => false, look: async (entity, member, request) => (nextLook && nextLook.allowed && request && request.listed === false ? Object.assign({}, nextLook, { allowed: false, outcome: 'not_listed', status: 403, code: 'GRANT_ROUTE_NOT_LISTED', words: 'This is not part of this access.' }) : nextLook) /* the real gate's one rule: a route off the allow-list is refused whatever the grant (lib/books-grant.js verdictOf) */ });
const granted = (costs) => ({ allowed: true, grant: { grant_id: '44444444-4444-4444-8444-444444444444', grantor_entity: MEMBER, can_see_costs: costs, preset: 'auditor' }, outcome: 'allowed', status: 200 });
const NONE = { allowed: false, grant: null, outcome: 'no_grant', status: 403, code: 'BOOKS_GRANT_NONE', words: 'No access has been given for these books.' };

/* the one reader, read through its own module object by the route: a fixed answer, with the narration a person wrote */
const SUSPENSE = require(path.join(API, 'lib', 'books-suspense.js'));
SUSPENSE.itemsAsAt = async () => ({ items: [{ ref: 'MJ/2026-27/000003', entry_no: 'MJ/2026-27/000003', date: '2026-10-31', side: 'cr', amount_minor: 7500, cleared_minor: 0, open_minor: 7500, net_minor: 7500, state: 'open', line: 'bank:34b19870236dabcae961df89-8', days_open: 29, narration: 'Unknown deposit, ask the owner', accounts: [] }], count: 1, total_minor: 7500, oldest: '2026-10-31', as_at: '2026-11-29', balance_minor: 7500, balanced: true });

(async () => {
  console.log('\n== GET /api/books/suspense/items as an auditor, through the real door ==\n');
  if (!X.src.dir) { t('books engines present for the harness (' + X.src.why + ')', 'absent', 'present'); process.exitCode = 1; return; }
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-suspense.js')));
  const srv = app.listen(0);
  const port = srv.address().port;
  const call = (method, p, headers) => new Promise((done) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/api/books' + p, method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}) }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => { let body = {}; try { body = JSON.parse(raw || '{}'); } catch (_) { body = { raw }; } done({ status: res.statusCode, body, raw }); });
    });
    r.end(method === 'GET' ? undefined : '{}');
  });
  const FOR = { 'x-books-for': MEMBER };
  try {
    asMember = true;
    await new Promise((done) => { const r = http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => { res.resume(); res.on('end', done); }); r.end('{}'); });
    asMember = false;
    nextLook = granted(true);
    const ok = await call('GET', '/suspense/items?as_at=2026-11-29', FOR);
    t('grant that sees costs | 200, the parked list under `parked`, not `items`', [ok.status, Array.isArray(ok.body.parked), 'items' in ok.body], [200, true, false]);
    t('grant that sees costs | the item, its narration, the total', [ok.body.parked && ok.body.parked[0].open_minor, ok.body.parked && ok.body.parked[0].narration, ok.body.total_minor, ok.body.balanced], [7500, 'Unknown deposit, ask the owner', 7500, true]);

    nextLook = granted(false);
    const blind = await call('GET', '/suspense/items?as_at=2026-11-29', FOR);
    t('cost-blind shop | 403 COST_BLIND', [blind.status, blind.body.code], [403, 'COST_BLIND']);
    t('cost-blind shop | no figure and no narration in the body', /7500|Unknown deposit|parked/.test(blind.raw), false);

    nextLook = NONE;
    const none = await call('GET', '/suspense/items', FOR);
    t('no grant | 403 BOOKS_GRANT_NONE (the allow-list line alone opens nothing)', [none.status, none.body.code], [403, 'BOOKS_GRANT_NONE']);

    nextLook = granted(true);
    const write = await call('POST', '/suspense/items', FOR);
    t('auditor | a non-GET on the route is refused, nothing done', write.status >= 400, true);

    /* the consent words name the narration: the auditor is told, in plain words, that each line's note is shown */
    const said = require(path.join(API, 'lib', 'books-grants-contract.js')).consentWords(true, 'auditor').can_read.join(' | ');
    t('consent words | the parked list and the narration are said', [/parked in Suspense/.test(said), /narration/.test(said)], [true, true]);
  } finally {
    srv.close();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
