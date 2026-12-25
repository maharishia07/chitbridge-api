#!/usr/bin/env node
// @guard
// @type: unit
/**
 * ctr286-offer-kind-save.test.cjs — CTR-286: an offer of a kind the engine does not know is refused at save, in the one error shape (24 Dec 2026).
 *
 * OWNS      the refusal of an unknown or missing offer kind (lib/definition-check.js) through the real POST /api/definitions, and that every kind the engine does know still saves.
 *           BREAK CASE: { offer, sub_kind: 'bundle' } saved LIVE, rode the till's snapshot, and the counter skipped it without a word.
 *           An old draft of such a kind, saved before the refusal existed, cannot be MADE live either, also when the save sends only the status; it can still be renamed or retired.
 *           The list of good kinds is the ENGINE'S (CBOffers.kinds), so a kind added there needs a sound rule in SOUND below, or this test fails.
 * CALLED BY scripts/guards.cjs · CI. No database, no network.
 * FLOW      the real route over tests/lib/problem-world.cjs → POST → status, code and sentence → what was written
 * CARD      06-catalogue-pim/definitions-shelf
 */
'use strict';
const path = require('path');
const { harness, OWNER, SHOP } = require('./lib/problem-world.cjs');

const HERE = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';

const DOOR = '/api/definitions';
const NEW_ID = '33333333-3333-4333-8333-333333333333';
/* one sound rule for every kind the engine knows */
const SOUND = {
  percent_off: { percent: 10 },
  amount_off: { amount: 5 },
  tier_price: { tiers: [{ qty: 10, price: 90 }] },
  threshold: { min_amount: 500, amount: 50 },
  bundle_price: { bundle_price: 100, bundle_items: ['a', 'b'] },
  buy_x_get_y: { buy: 2, get: 1 },
  mix_and_match: { buy: 2, get: 1 },
  shipping: { min_amount: 500, free: true },
  price_range: { percent: 5, min_price: 10, max_price: 100 }
};
/* 'constructor' and 'toString' are names every object carries: a lookup by key would let them in */
const UNKNOWN = ['bundle', 'PERCENT_OFF', 'constructor', 'toString', 'x'.repeat(500)];

async function main() {
  const lab = harness({ here: HERE, mounts: [DOOR], routeFiles: { [DOOR]: 'routes/definitions.js' } });
  lab.installStubs();
  const { CBOffers } = require(path.join(HERE, 'lib', 'offers-engine'));
  const server = lab.appOf([{ mount: DOOR, router: require(path.join(HERE, 'routes', 'definitions.js')) }]).listen(0);
  const port = server.address().port;
  let written = 0;
  const shelf = (sql, params) => {
    if (!/^\s*INSERT INTO definition/.test(sql)) return null;
    written++;
    return { rows: [{ definition_id: NEW_ID, entity_id: SHOP, kind: params[1], sub_kind: params[2], name: params[3], status: params[6] }], rowCount: 1 };
  };
  /** saves one offer: { status, code, said, written } */
  async function save(body) {
    Object.assign(lab.world, { who: OWNER, db: 'ok', sqlRows: shelf });
    written = 0;
    const answer = await lab.send(port, 'POST', DOOR, Object.assign({ kind: 'offer', name: 'Offer' }, body));
    const given = answer.json || {};
    return { status: answer.status, type: answer.type, code: given.code, said: String(given.detail || given.message || ''), written };
  }
  const refused = (got) => got.status === 422 && got.code === 'DEFINITION_INCOMPLETE' && /problem\+json/.test(got.type) && got.written === 0;

  for (const kind of UNKNOWN) {
    const got = await save({ sub_kind: kind, status: 'live', confirmed: true, rules: { percent: 10 } });
    lab.check('kind "' + kind.slice(0, 20) + '" is refused and nothing is written', refused(got) && /not a kind of offer/.test(got.said), got);
    lab.check('kind "' + kind.slice(0, 20) + '": the sentence is short', got.said.length < 200, got.said.length);
  }
  const draft = await save({ sub_kind: 'bundle', status: 'draft', rules: { percent: 10 } });
  lab.check('a draft of an unknown kind is refused too', refused(draft), draft);
  for (const none of [undefined, null, '', '  ']) {
    const got = await save({ sub_kind: none, rules: { percent: 10 } });
    lab.check('an offer with no kind (' + JSON.stringify(none) + ') is refused', refused(got) && /kind of offer/.test(got.said), got);
  }

  lab.check('SOUND names every kind the engine knows', CBOffers.kinds.slice().sort().join() === Object.keys(SOUND).sort().join(), CBOffers.kinds);
  for (const kind of CBOffers.kinds) {
    const got = await save({ sub_kind: kind, rules: SOUND[kind] });
    lab.check('kind ' + kind + ' saves as before', got.status === 201 && got.written === 2, got);
  }
  const noPercent = await save({ sub_kind: 'percent_off', rules: {} });
  lab.check('a known kind without its value keeps its own sentence', refused(noPercent) && /Percent off is needed/.test(noPercent.said), noPercent);
  const pricing = await save({ kind: 'pricing', sub_kind: 'carton', rules: {} });
  lab.check('only offers are asked: a price rule of any kind still saves', pricing.status === 201 && pricing.written === 2, pricing);

  /* a shelf row saved before the refusal existed; the edit is asked for with the given body */
  async function edit(shelfRow, body) {
    const row = Object.assign({ definition_id: NEW_ID, entity_id: SHOP, kind: 'offer', name: 'Old', status: 'draft', current_version: 1 }, shelfRow);
    written = 0;
    const rowsOf = (sql) => {
      if (/^\s*SELECT \* FROM definition WHERE/.test(sql)) return { rows: [row], rowCount: 1 };
      if (/^\s*SELECT rules FROM definition_version/.test(sql)) return { rows: [{ rules: { percent: 10 } }], rowCount: 1 };
      if (/d\.status = 'live'/.test(sql)) return { rows: [], rowCount: 0 };
      if (!/^\s*UPDATE definition/.test(sql)) return null;
      written++;
      return { rows: [Object.assign({}, row, { status: body.status || row.status })], rowCount: 1 };
    };
    Object.assign(lab.world, { who: OWNER, db: 'ok', sqlRows: rowsOf });
    const answer = await lab.send(port, 'PUT', DOOR + '/' + NEW_ID, body);
    const given = answer.json || {};
    return { status: answer.status, type: answer.type, code: given.code, said: String(given.detail || given.message || ''), written };
  }
  for (const status of ['draft', 'paused']) {
    const got = await edit({ sub_kind: 'bundle', status }, { status: 'live', confirmed: true });
    lab.check('a ' + status + ' offer of an unknown kind cannot be made live by its status alone', refused(got) && /not a kind of offer/.test(got.said), got);
  }
  const noKind = await edit({ sub_kind: null }, { status: 'live', confirmed: true });
  lab.check('nor can an offer with no kind', refused(noKind), noKind);
  const good = await edit({ sub_kind: 'percent_off' }, { status: 'live', confirmed: true });
  lab.check('a draft of a known kind goes live as before', good.status === 200 && good.written === 1, good);
  for (const body of [{ status: 'retired' }, { status: 'paused' }, { name: 'Renamed' }]) {
    const got = await edit({ sub_kind: 'bundle', status: 'live' }, body);
    lab.check('an old live offer of an unknown kind still takes ' + JSON.stringify(body), got.status === 200 && got.written === 1, got);
  }

  server.close();
  console.log('\n  ' + (lab.count.passed + lab.count.failed) + ' checks, ' + lab.count.failed + ' failed');
  process.exitCode = lab.count.failed || !lab.count.passed ? 1 : 0;
}

main().catch((failure) => {
  console.log('ctr286-offer-kind-save crashed:', failure);
  process.exitCode = 1;
});
