'use strict';
/**
 * tests/crossing/lib/provision.cjs — make a topology shop exist on its installation, through the app's own doors (register, sign in, profile, products). Adds only; never removes.
 * OWNS      register-if-absent · country / currency / time zone at sign-up · visibility, "selling abroad" and the price list a scenario needs · filling shop.bridge_id from the installation
 * CALLED BY lib/ctx.cjs (ctx.shop) for a shop whose topology row says "make": true
 * FLOW      sign in; refused → POST /api/entities/register (@test.chitbridge) → sign in → GET /entities/me → only what differs is written
 */
const crypto = require('crypto');
const client = require('./client.cjs');
const topology = require('./topology.cjs');

const emailOf = (row) => row.user_id + '@test.chitbridge';
const must = (res, what) => {
  if (res.status >= 300 && res.status !== 409) throw new Error('provision ' + what + ': HTTP ' + res.status + ' ' + JSON.stringify(res.body).slice(0, 240));
  return res;
};

async function register(topo, row) {
  topology.assertSignInHost(topo.base(row.installation), topo.hosts); // the hard guard, before the first request
  const context = { country: row.country, currency_code: row.currency, timezone: row.timezone };
  return client.rawCall(topo.base(row.installation), 'POST', '/api/entities/register', null, { email: emailOf(row), user_id: row.user_id, display_name: row.name, context });
}

/** the price list: add the rows the shop does not have yet, by name */
async function products(shop, row) {
  const got = must(await shop.get('/api/products?limit=100'), 'list products');
  const have = JSON.stringify(got.body);
  for (const p of row.products || []) {
    if (have.includes('"' + p.name + '"')) continue;
    const item_data = { name: p.name, unit: p.unit || 'piece', price: p.price, currency: row.currency, gst_rate: p.gst_rate };
    must(await shop.call('POST', '/api/products', { item_data }, { 'Idempotency-Key': crypto.randomUUID() }), 'add ' + p.name);
  }
}

/** → the signed-in client of a shop that now exists and is set up as the topology says */
async function ensure(topo, row, secret) {
  let shop;
  try {
    shop = await client.signIn(topo, row, secret);
  } catch (first) {
    const made = await register(topo, row);
    if (made.status >= 300) throw new Error('provision register ' + row.user_id + ': HTTP ' + made.status + ' ' + JSON.stringify(made.body).slice(0, 240) + ' (sign-in said: ' + first.message + ')');
    shop = await client.signIn(topo, row, secret);
  }
  const me = must(await shop.get('/api/entities/me'), 'me').body.entity || {};
  if (row.public && me.catalogue_visibility !== 'public') must(await shop.call('PATCH', '/api/entities/profile', { catalogue_visibility: 'public' }), 'visibility');
  if (row.exporter) must(await shop.put('/api/governance/profile', { trade_mode: 'export' }), 'selling abroad');
  await products(shop, row);
  shop.bridge_id = me.bridge_id;
  shop.entity_id = me.identity_id || me.entity_id || null;
  topo.shops[row.key].bridge_id = me.bridge_id; // the address a partner types: <bridge id>@<domain>
  return shop;
}

module.exports = { ensure, register, emailOf };
