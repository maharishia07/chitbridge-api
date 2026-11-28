#!/usr/bin/env node
/**
 * money-verdict.test.cjs — ONEP-5a (28 Nov): "who reads the shop's money" is answered ONCE (lib/seat-abilities.moneyVerdict); the books' gate, the Overview and GET /me read it.
 *
 * OWNS      the per-seat truth table (16 seat kinds x money / cash / blind) against tests/fixtures/money-verdict-before.json, captured from develop BEFORE the change (gate = books-readers.mayReadMoney,
 *           cash + blind = books-mis.seatOf, me_money = the old seat-abilities.seatOf): gate, cash and blind are byte-equal; GET /me money now equals the gate (the cells it differed on are listed here)
 *           · the MONEY_POLICY cells (ATHI-DECIDES) hold today's server values · a stale cache is refused · a throwing read fails closed on /me · a grep guard: no second function decides who reads money
 * CALLED BY scripts/guards-list-1.cjs
 * FLOW      seats → moneyVerdict → compared with the fixture
 * CARD      17-people-employees-hr-and-payroll/people-list-with-may-why
 *
 *   node tests/money-verdict.test.cjs
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const fs = require('fs'), path = require('path');
const sa = require('../lib/seat-abilities');
const before = require('./fixtures/money-verdict-before.json');
let failed = 0, passed = 0;
const check = (ok, text) => { if (ok) passed++; else { failed++; console.log('  FAIL ' + text); } };
const act = (o) => ({ identity: Object.assign({ identity_type: 'actor', parent_entity_id: 'shop', identity_id: 'i' }, o) });
const seats = {
  owner: { identity: { identity_type: 'entity', identity_id: 'shop' } },
  key_owner: { api_key: 'k', identity: { identity_type: 'entity', identity_id: 'shop' } },
  accountant_in_house: act({ hat: 'manager', access_level: 'editor', whole_entity: true, can_see_costs: true }),
  manager_no_costs: act({ hat: 'manager', access_level: 'editor', whole_entity: true, can_see_costs: false }),
  editor_whole_costs: act({ hat: 'act', access_level: 'editor', whole_entity: true, can_see_costs: true }),
  editor_whole_nocosts: act({ hat: 'act', access_level: 'editor', whole_entity: true, can_see_costs: false }),
  editor_branch_costs: act({ hat: 'act', access_level: 'editor', whole_entity: false, can_see_costs: true }),
  reviewer_auditor: act({ hat: 'audit', access_level: 'commenter', whole_entity: true, can_see_costs: true }),
  reports_seat: act({ hat: 'audit', access_level: 'commenter', whole_entity: true, can_see_costs: false }),
  commenter_branch: act({ hat: 'audit', access_level: 'commenter', whole_entity: false, can_see_costs: true }),
  viewer_whole_costs: act({ hat: 'view_only', access_level: 'viewer', whole_entity: true, can_see_costs: true }),
  viewer_whole_nocosts: act({ hat: 'view_only', access_level: 'viewer', whole_entity: true, can_see_costs: false }),
  manager_viewer: act({ hat: 'manager', access_level: 'viewer', whole_entity: true, can_see_costs: true }),
  cashier: act({ hat: 'cashier', access_level: 'editor', whole_entity: false, can_see_costs: false }),
  grant_auditor_costs: { acting_for_grant: 'g', identity: { identity_type: 'entity', identity_id: 'shop', parent_entity_id: 'firm', acting_for_grant: 'g', access_level: 'commenter', whole_entity: true, can_see_costs: true } },
  grant_adviser: { acting_for_grant: 'g', identity: { identity_type: 'actor', identity_id: 'a', parent_entity_id: 'firm', access_level: 'editor', whole_entity: true, can_see_costs: false } }
};
const fresh = (name) => JSON.parse(JSON.stringify(seats[name]));
(async () => {
  const names = Object.keys(seats);
  check(names.length === Object.keys(before).length && names.every((n) => before[n]), 'the table covers every captured seat (' + names.length + ')');
  for (const name of names) {
    const was = before[name], req = fresh(name), v = await sa.moneyVerdict(req, 'shop'), me = sa.seatOf(req, v).money;
    check(v.money === was.gate, name + ': money (the gate) = ' + was.gate);
    check(v.cash === was.cash, name + ': cash = ' + was.cash);
    check(v.blind === was.blind, name + ': blind = ' + was.blind);
    check(me === was.gate, name + ': GET /me money = the gate (was ' + was.me_money + ')');
  }
  /* the ATHI-DECIDES cells hold today's server values; flipping one is the one-line change */
  check(sa.MONEY_POLICY.cash_in_house_accountant === false && sa.MONEY_POLICY.cash_shops_auditor === false && sa.MONEY_POLICY.money_viewer_with_costs === true, "MONEY_POLICY holds today's server values");
  sa.MONEY_POLICY.cash_in_house_accountant = true;
  check((await sa.moneyVerdict(fresh('accountant_in_house'), 'shop')).cash === true, 'flipping cash_in_house_accountant changes that cell');
  check((await sa.moneyVerdict(fresh('reviewer_auditor'), 'shop')).cash === false, '... and not the auditor');
  sa.MONEY_POLICY.cash_in_house_accountant = false;
  sa.MONEY_POLICY.cash_shops_auditor = true;
  check((await sa.moneyVerdict(fresh('reviewer_auditor'), 'shop')).cash === true, 'flipping cash_shops_auditor changes the auditor');
  sa.MONEY_POLICY.cash_shops_auditor = false;
  sa.MONEY_POLICY.money_viewer_with_costs = false;
  check((await sa.moneyVerdict(fresh('viewer_whole_costs'), 'shop')).money === false, 'flipping money_viewer_with_costs closes the viewer');
  sa.MONEY_POLICY.money_viewer_with_costs = true;
  /* the cache never outlives the identity or the grant it was computed for (middleware/books-grant swaps both mid-request) */
  const req = fresh('editor_whole_nocosts');
  check((await sa.moneyVerdict(req, 'shop')).money === false, 'cache: before the grant stamp, no money');
  req.acting_for_grant = 'g';
  check((await sa.moneyVerdict(req, 'shop')).money === true, 'cache: a later grant stamp is seen');
  req.identity = fresh('cashier').identity;
  delete req.acting_for_grant;
  check((await sa.moneyVerdict(req, 'shop')).money === false, 'cache: a swapped identity is seen');
  /* a read that throws: the gate path keeps the throw, GET /me answers closed */
  const cost = require('../lib/cost'), realCanRead = cost.canRead;
  cost.canRead = async () => { throw new Error('db down'); };
  let threw = false;
  try { await sa.moneyVerdict(fresh('reviewer_auditor'), 'shop'); } catch (e) { threw = true; }
  check(threw, 'the gate path keeps the throw (refusalOf answers)');
  const closed = await sa.moneyVerdictOrClosed(fresh('reviewer_auditor'), 'shop');
  check(closed.money === false && closed.cash === false && closed.blind === true, 'GET /me: a throwing read answers the closed verdict');
  cost.canRead = realCanRead;
  /* grep guard: one decider */
  const root = path.join(__dirname, '..');
  const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  check(!/seatOf/.test(src('lib/books-mis.js').split('module.exports')[1] || ''), 'books-mis exports no seatOf (the second seatOf is gone)');
  check(!/function seatOf/.test(src('lib/books-mis.js')), 'books-mis defines no seatOf');
  check((src('lib/seat-abilities.js').match(/function seatOf/g) || []).length === 1, 'seat-abilities defines one seatOf');
  const readers = src('lib/books-readers.js').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  check(!/isInHouseAccountant|auditorMay|seatKindOf|isCostBlind|canRead/.test(readers), 'books-readers decides nothing: it reads the verdict');
  const ALLOWED = ['lib/seat-abilities.js', 'lib/owner.js', 'lib/books-approval.js', 'lib/pay-out-gate.js', 'routes/books.js']; /* the last three decide WRITES (posting, paying out, the bank), not who reads money */
  const walk = (dir) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.js')).map((f) => dir + '/' + f);
  const deciders = [].concat(walk('lib'), walk('routes'), walk('middleware')).filter((f) => !ALLOWED.includes(f)).filter((f) => { const t = src(f); return /isInHouseAccountant\(/.test(t) && /isOwner\(/.test(t); });
  check(deciders.length === 0, 'no second function decides who reads money (isOwner + isInHouseAccountant outside seat-abilities): ' + deciders.join(','));
  console.log('\n  ' + (passed + failed) + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.log(err); process.exit(1); });
