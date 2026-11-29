'use strict';
/**
 * tests/drift-r8-chit-line-one-read.test.cjs - DRIFT R8 (29 Nov 2026), chit_line: the lines and their deliveries are read by ONE column list and ONE select.
 * Drift found: routes/chits.js GET /:chit_id answered line_delivery from two inline copies of deliverline.PROGRESS_SQL that left out l.price (and l.chit_id): the one-shot CTE and the private-bill fallback gave price null,
 * the fallback transaction (deliverline.progress alone) gave the AMENDED price. Hand case: a line ordered 10 @ 100, amended to 8 @ 120, 3 delivered: every path must say price 120, ordered 8, delivered 3.
 * Break check: restore either inline SELECT in routes/chits.js and checks 3-5 fail; restore the inline column list and check 1 fails.   Run: node tests/drift-r8-chit-line-one-read.test.cjs
 */
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = '';
const assert = require('assert'), fs = require('fs'), path = require('path');
const amend = require('../lib/amend'), deliverline = require('../lib/deliverline');
const chits = require('../tools/chits-files.cjs').read(path.join(__dirname, '..')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(--|\/\/).*$/gm, '');
let n = 0; const ok = (what, cond) => { assert.ok(cond, what); n++; console.log('   ok   ' + what); };
ok('1 the column list lives in amend.LINE_COLUMNS and the route interpolates it', /asked_as/.test(amend.LINE_COLUMNS) && chits.includes('${amend.LINE_COLUMNS}') && !/SELECT line_id, seq, particulars, quantity/.test(chits));
ok('2 amend.readLines selects LINE_COLUMNS', /\$\{LINE_COLUMNS\}/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'amend.js'), 'utf8')));
ok('3 the route has no inline lines-with-deliveries join', !/chit_line_delivery d/.test(chits));
ok('4 the one-shot CTE takes deliverline.PROGRESS_SQL', chits.includes("deliverline.PROGRESS_SQL('l.chit_id = $2')"));
ok('5 the private-bill fallback takes PROGRESS_SQL and keeps its own-claims term', chits.includes("deliverline.PROGRESS_SQL('l.chit_id = $2 AND (d.delivery_id IS NULL OR d.recorded_by_entity_id = $1)')"));
ok('6 PROGRESS_SQL selects the amended price', /l\.price AS ordered_price/.test(deliverline.PROGRESS_SQL('l.chit_id = $2')));
(async () => {
  const rows = [{ chit_id: 'c', line_id: 'L1', particulars: 'Rice', ordered_unit: 'kg', ordered: '8', ordered_price: '120', removed: false, delivery_id: 'd1', dq: '3', du: 'kg', recorded_by_entity_id: 'E', delivered_at: '2026-11-29' }];
  const prog = await deliverline.progress('E', 'c', null, rows);
  const e = prog.get ? prog.get('L1') : prog.L1 || (Array.isArray(prog) ? Object.fromEntries(prog).L1 : null);
  ok('7 hand case: ordered 8, delivered 3, price 120', e && e.ordered === 8 && e.delivered === 3 && e.price === 120);
  console.log('  ' + n + ' checks, 0 failed');
})().catch((err) => { console.error(err); process.exit(1); });
