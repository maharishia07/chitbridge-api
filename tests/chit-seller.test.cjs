#!/usr/bin/env node
// @type: unit
/**
 * chit-seller.test.cjs: what a note reads of its seller (lib/chit-seller.js). No database: a stand-in query.
 * RULE      one read gives country and zone; none stated stays none, never assumed; a read that is down answers none, and so does an unreadable currency.
 * RUN       node tests/chit-seller.test.cjs
 * CARD      14-accounting/README
 * UNIT      lib/chit-seller.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..');
const say = console.log.bind(console);
console.log = console.warn = console.error = () => {};
const stub = (rel, exports) => { const p = require.resolve(path.join(ROOT, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
let row = null, down = false;
const reads = [];
stub('db', { query: async (sql, params) => { reads.push(params); if (down) throw new Error('down'); return { rows: row ? [row] : [] }; } });
stub('lib/bound-read', { boundRead: (query, id, sql, params) => query(sql, params) });
stub('lib/logger', { fellBack: () => {}, warn: () => {}, info: () => {}, error: () => {} });
stub('lib/regional', { currencyFor: async () => { if (down) throw new Error('down'); return 'AUD'; } });
const seller = require('../lib/chit-seller');

let bad = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); say((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(got))); if (!ok) bad++; };

(async () => {
  row = { country: 'AU', gstn: null, timezone: 'Australia/Sydney' };
  eq('country and zone of the seller, in one read of its own row', [await seller.sellerOf('e1'), reads], [{ country: 'AU', timezone: 'Australia/Sydney' }, [['e1']]]);
  eq('countryOf is that country', await seller.countryOf('e1'), 'AU');
  eq('the money is the seller’s own', await seller.sellerCurrency('e1'), 'AUD');
  row = { country: null, gstn: null, timezone: null };
  eq('no country and no zone stated: none, never assumed', await seller.sellerOf('e1'), { country: null, timezone: null });
  row = null;
  eq('no such business: none', await seller.sellerOf('e2'), { country: null, timezone: null });
  down = true;
  eq('the read is down: none, not an error', [await seller.sellerOf('e1'), await seller.sellerCurrency('e1')], [{ country: null, timezone: null }, null]);
  say(bad ? bad + ' failed' : 'all passed');
  process.exitCode = bad ? 1 : 0;
})();
