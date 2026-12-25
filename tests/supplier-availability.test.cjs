#!/usr/bin/env node
/**
// @guard
 * supplier-availability.test.cjs — NET-80 / OPS-55, the reader itself: one row per supplier.
 * UNIT 11/relationships-routes
 * RULES  has · miss · nocat · err; a shop that is closed to us (not showing) is "cannot tell", never "miss"; an unreadable or unavailable read is refused as "err", the cause never leaks (fail closed).
 * CALLED BY scripts/guards.cjs. No database, no network.
 */
'use strict';
const assert = require('assert'), path = require('path');
process.env.DATABASE_URL = '';
const view = require(path.join(__dirname, '..', 'lib', 'catalogue-view'));
const { readerFor } = require(path.join(__dirname, '..', 'lib', 'supplier-availability'));

const supplier = (over) => Object.assign({ supplier_entity_id: 'e1', bridge_id: 'CBAAAA0001', display_name: 'S', currency_code: 'INR', has_catalogue: true }, over);
const items = [{ item_id: '1', item_data: { name: 'Black tea', unit: 'kg', price: 100, sku: 'TEA1' } }];
(async () => {
  let checks = 0;
  const kept = view.buildPublicView;
  const answering = async (answer) => { view.buildPublicView = async () => { if (answer instanceof Error) throw answer; return answer; }; return readerFor('tea', {})(supplier()); };
  try {
    const has = await answering({ available: true, shop: { currency_code: 'INR' }, items });
    assert.deepStrictEqual([has.state, has.hits[0].code, has.total_items, has.more], ['has', 'TEA1', 1, 0]);
    checks += 1;
    assert.strictEqual((await answering({ available: true, items: [] })).state, 'miss');
    checks += 1;
    assert.strictEqual((await answering({ available: false })).state, 'nocat', 'a shop that is not showing: cannot tell, never miss');
    checks += 1;
    /* a made-up read error: the log line it leaves ("relation \"secret\" does not exist") is this case, not a missing table */
    const broken = await answering(new Error('relation "secret" does not exist'));
    assert.ok(broken.state === 'err' && !/secret/.test(JSON.stringify(broken)), 'an unavailable read is err and the cause never leaks');
    checks += 1;
    console.log('supplier-availability.test: ' + checks + ' checks');
  } finally { view.buildPublicView = kept; }
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
