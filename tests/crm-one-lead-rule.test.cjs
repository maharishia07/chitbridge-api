// @guard
/**
 * CB CRM — ONE lead / customer decision (boundary walk 2026-12-04, BW-01/02; Athi 4 Dec: a mismatch is two methods, the fix is one helper every reader calls).
 * Offline source guard. The lead test lives in lib/crm.js (hasTraded · isLead · isCustomer); a NEW inline test of `txn_count` against 0 or of a lead's
 * stage against 'customer' anywhere else in lib/ or routes/ is a second method and fails here. Today's sanctioned sites are listed with their reason;
 * remove one by pointing it at the helper, never add one.
 * CARD      04-crm/crm-party-list
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
const INLINE = /txn_count\)?\s*(===|=|>)\s*0\b|\.stage\s*(!==|===)\s*'customer'/;
const SANCTIONED = {
  'lib/crm.js': 1, /* isLead: the lead stage word itself, read beside hasTraded */
  'lib/crm-calls.js': 1 /* the call desk's lead list SQL (cl.txn_count = 0): the same rule as hasTraded in SQL; the stage guard and the lead read in this file call crm.hasTraded */
};
const found = {};
for (const dir of ['lib', 'routes']) for (const file of fs.readdirSync(path.join(API, dir)).filter((name) => name.endsWith('.js'))) {
  const hits = fs.readFileSync(path.join(API, dir, file), 'utf8').split('\n').filter((line) => INLINE.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)).length;
  if (hits) found[dir + '/' + file] = hits;
}
const extra = Object.keys(found).filter((key) => (found[key] || 0) > (SANCTIONED[key] || 0));
assert.deepStrictEqual(extra, [], 'a second lead/customer test outside crm.hasTraded / isLead / isCustomer: ' + extra.map((key) => key + ' (' + found[key] + ')').join(', '));
/* the ONE writer: txn_count is moved only by crm.traded (lib/crm.js); a statement that sets it anywhere else is a second counter */
const WRITER = /SET\s+txn_count\s*=/i;
const writers = [];
for (const dir of ['lib', 'routes']) for (const file of fs.readdirSync(path.join(API, dir)).filter((name) => name.endsWith('.js'))) {
  if (WRITER.test(fs.readFileSync(path.join(API, dir, file), 'utf8'))) writers.push(dir + '/' + file);
}
assert.deepStrictEqual(writers, ['lib/crm.js'], 'a second writer of customer_list.txn_count: ' + writers.join(', '));
const crm = require(path.join(API, 'lib', 'crm'));
assert.ok(crm.hasTraded(1) && crm.hasTraded('3') && !crm.hasTraded(0) && !crm.hasTraded(null), 'hasTraded: a counted bill, nothing else');
assert.ok(/crm\.hasTraded\(c\.rows\[0\]\.txn_count\)/.test(fs.readFileSync(path.join(API, 'routes', 'crm.js'), 'utf8')), 'the stage route asks the helper');
console.log('  ok  one lead/customer rule: 4 checks');
