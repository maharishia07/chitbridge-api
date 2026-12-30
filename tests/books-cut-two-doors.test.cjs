#!/usr/bin/env node
// @type: unit
// @guard
/**
 * books-cut-two-doors.test.cjs - the cost cut on two answers: the actions queue (GET /api/books-actions, GET /:id) and the change history of GET /api/books/terms.
 *
 * HAND      one purchase action of 42,425.00 and one counter sale action of 1,180.00 in the queue; one supplier limit event and one customer limit event in a party's history.
 * CALLED BY scripts/guards.cjs · CI. No database, no network: the gates are the real routes/books-actions.js, the reader of the queue is a recorder.
 * CARD      16-finance/collections
 * Run: node tests/books-cut-two-doors.test.cjs
 */
'use strict';
const path = require('path');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const HERE = path.join(__dirname, '..');
const { harness, SHOP, OWNER, STAFF } = require('./lib/problem-world.cjs');

const MOUNT = '/api/books-actions';
const ACTION_ID = '66666666-6666-4666-8666-666666666666';
const ACCOUNTANT = Object.assign({}, STAFF, { hat: 'manager', access_level: 'editor', whole_entity: true, can_see_costs: false, display_name: 'Shop accountant' });
const BUY = 4242500, SELL = 118000;
const action = (kind, body, total) => ({ action_id: ACTION_ID, kind, state: 'waiting_accept', body, total_minor: total, currency: 'INR', prepared: { name: 'A', reason: null }, reviewed: null, closed: null });
const bought = () => action('event', { event: 'purchase_bill', amount_minor: BUY }, BUY);
const sold = () => action('event', { event: 'sale_bill', amount_minor: SELL }, SELL);
const lab = harness({ here: HERE, mounts: [MOUNT], routeFiles: { [MOUNT]: 'routes/books-actions.js' }, legacyFile: path.join(HERE, 'docs', 'contracts', 'api-legacy.json'), inherited: () => false, notFrozen: () => true });
const { check, world } = lab;

/** the history of a party's terms: the supplier's limit loses both its figures, the customer's stays */
function history() {
  const view = require(path.join(HERE, 'lib', 'dues-view.js'));
  const events = [{ field: 'supplier.credit_limit_minor', old: '100000', new: '4242500' }, { field: 'customer.credit_limit_minor', old: '50000', new: '80000' }, { field: 'supplier.credit_days', old: '10', new: '30' }];
  const answer = { default: {}, party: null, events };
  const wanted = [[null, null], ['50000', '80000'], ['10', '30']];
  const figures = (out) => out.events.map((event) => [event.old, event.new]);
  const asked = view.termsCutFor('customer', 'p', events);
  check('a supplier\'s limit history is cut also when the party is asked as a customer', asked === 'terms_history' && JSON.stringify(figures(view.blindBooks(asked, answer))) === JSON.stringify(wanted), asked);
  check('the supplier side cuts the history with the terms', view.termsCutFor('supplier', 'p', events) === 'terms' && JSON.stringify(figures(view.blindBooks('terms', answer))) === JSON.stringify(wanted), view.blindBooks('terms', answer).events);
  check('a history with no supplier figure asks for no cut', view.termsCutFor('customer', 'p', [events[1]]) === '', view.termsCutFor('customer', 'p', [events[1]]));
}

const stand = (file, exports) => { const at = require.resolve(path.join(HERE, file)); require.cache[at] = { id: at, filename: at, loaded: true, exports }; };
const FIRM = Object.assign({}, STAFF, { acting_preset: 'adviser', access_level: 'editor', whole_entity: true, display_name: 'Firm person' });
const NARROW = Object.assign({}, FIRM, { can_see_costs: false }), SIGHTED = Object.assign({}, FIRM, { can_see_costs: true });

/** review, approve and return by a firm person: one who does not get the entry's body neither attests it nor is handed it back */
async function attesting(port, actions) {
  let held = bought();
  const done = [];
  actions.getAction = async () => held;
  actions.reviewAction = async () => (done.push('review'), held);
  actions.returnAction = async () => (done.push('return'), held);
  require(path.join(HERE, 'lib', 'books-journal-approve.js')).approveByFirm = async () => (done.push('approve'), held);
  const post = (who, door, more) => {
    Object.assign(world, { realAuth: false, asKey: false, db: 'ok', who, sqlRows: null });
    return lab.send(port, 'POST', MOUNT + '/' + ACTION_ID + '/' + door, Object.assign({ store_id: SHOP, body_hash: 'a'.repeat(64) }, more), null, { 'idempotency-key': 'k-' + door });
  };
  for (const door of ['review', 'approve']) {
    const no = await post(NARROW, door, door === 'approve' ? { total_minor: BUY, currency: 'INR' } : {});
    check(door + ' is refused where the entry is hidden from the reader, and nothing runs', no.status === 403 && no.text.indexOf(String(BUY)) < 0 && done.length === 0, no.text);
  }
  const back = await post(NARROW, 'return', { reason: 'please look again' });
  check('the answer to a return carries no hidden figure', back.status === 200 && back.text.indexOf(String(BUY)) < 0 && done.join() === 'return', back.text);
  const yes = await post(SIGHTED, 'review', {});
  check('a reader with cost sight reviews as before', yes.status === 200 && done.join() === 'return,review', yes.text);
  held = sold();
  const sale = await post(NARROW, 'review', {});
  check('a sale, which the reader sees, is reviewed as before', sale.status === 200 && done.join() === 'return,review,review', sale.text);
}

(async () => {
  lab.installStubs();
  stand('middleware/books-grant.js', (req, res, next) => {
    if (world.who && world.who.acting_preset) Object.assign(req, { acting_for_grant: '12121212-1212-4121-8121-121212121212', acting_firm_name: 'Test firm', realIdentity: { identity_id: STAFF.identity_id, identity_type: 'actor', parent_entity_id: SHOP } });
    next();
  });
  stand('middleware/idempotency.js', { requireKey: () => (req, res, next) => next() });
  require(path.join(HERE, 'lib', 'cost.js')).isCostBlind = async (req) => req.identity.can_see_costs === false;
  const actions = require(path.join(HERE, 'lib', 'books-action.js'));
  actions.listActions = async () => ({ actions: [bought(), sold()], total: 2, page: 1, limit: 100, totals: [{ currency: 'INR', total_minor: BUY + SELL }] });
  require(path.join(HERE, 'lib', 'country-setup.js')).gate = async () => undefined;
  require(path.join(HERE, 'lib', 'books.js')).settingOf = async () => ({ entity_id: SHOP, enabled: true, walkin_grain: 'day', fy_start_month: 4, functional_currency: 'INR', country: 'IN', pack_version: '1', timezone: 'Asia/Kolkata' });
  const router = require(path.join(HERE, 'routes', 'books-actions.js'));
  const server = lab.appOf([{ mount: MOUNT, router }]).listen(0);
  const port = server.address().port;
  const read = (who) => {
    Object.assign(world, { realAuth: false, asKey: false, db: 'ok', who, sqlRows: null });
    return lab.send(port, 'GET', MOUNT + '?limit=100&page=1');
  };
  let reply = await read(OWNER);
  check('the owner reads the queue whole', reply.status === 200 && reply.json.actions[0].total_minor === BUY && reply.json.totals[0].total_minor === BUY + SELL, reply.text);
  reply = await read(ACCOUNTANT);
  const rows = (reply.json && reply.json.actions) || [];
  check('without cost sight no purchase figure stands anywhere in the queue', reply.status === 200 && reply.text.indexOf(String(BUY)) < 0 && reply.text.indexOf(String(BUY + SELL)) < 0, reply.text);
  check('the purchase row stays, with nothing in it and the word that it is hidden', rows.length === 2 && rows[0].total_minor === null && rows[0].body === null && rows[0].cost_hidden === true, rows[0]);
  check('a sale stands as it was', rows[1] && rows[1].total_minor === SELL && rows[1].body.amount_minor === SELL, rows[1]);
  const view = require(path.join(HERE, 'lib', 'dues-view.js'));
  const one = view.blindBooks('action', Object.assign(bought(), { steps: [{ step: 'prepared' }] }));
  check('one action read alone is cut the same way', one.total_minor === null && one.body === null && one.steps.length === 1, one);
  await attesting(port, actions);
  server.close();
  history();
  console.log('\n  ' + lab.count.passed + ' checks, ' + lab.count.failed + ' failed');
  process.exitCode = lab.count.failed ? 1 : 0;
})().catch((failure) => {
  console.log('  FAIL  the test itself failed: ' + (failure && failure.stack ? failure.stack.split('\n').slice(0, 4).join(' | ') : failure));
  process.exitCode = 1;
});
