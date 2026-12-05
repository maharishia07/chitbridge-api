// @guard
/* tests/list-controls-guard-1204.test.cjs: a list route keeps no sort or search of its own: reading `query.sort` or `query.q` belongs to lib/list-controls (REQ-1133 section 14, the api half of the guard).
 * CARD      28-platform-and-operations/page-limit
 * HAND CASES: the files that read query.sort or query.q today are listed below; a NEW file that does fails, a listed file that no longer reads either fails (the list only shrinks); lib/list-controls.js and lib/page-limit.js are the one reader;
 * every route in docs/contracts/list-sorts.json names its id field and at least one search field and one sort key. Reads the source: no DB, no network. */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
/** files that spell their own sort or search today (ratchet: only ever shrinks; move a route onto lib/list-controls and delete its row) */
const OWN = ['lib/books-party-bills.js', 'lib/cost-view.js', 'lib/practice-rollup-read.js', 'routes/books.js', 'routes/catalogue.js', 'routes/chits-trace.js', 'routes/chits.js', 'routes/entities.js', 'routes/network-design.js', 'routes/products.js', 'routes/relationships.js'];
const ONE_READER = new Set(['lib/list-controls.js', 'lib/page-limit.js']);
const READS = /\bquery\.(?:sort|q)\b/;
const filesIn = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesIn(dir + '/' + entry.name) : /\.js$/.test(entry.name) ? [dir + '/' + entry.name] : []));
const codeOf = (text) => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
const readers = ['lib', 'routes', 'middleware'].filter((dir) => fs.existsSync(path.join(ROOT, dir))).flatMap(filesIn).filter((file) => !ONE_READER.has(file) && READS.test(codeOf(fs.readFileSync(path.join(ROOT, file), 'utf8')))).sort();
let fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok  ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n      ' + e.message); } };
t('no NEW file reads query.sort or query.q: use lib/list-controls', () => assert.deepStrictEqual(readers.filter((file) => !OWN.includes(file)), []));
t('a listed file that no longer reads either is removed from the list (the list only shrinks)', () => assert.deepStrictEqual(OWN.filter((file) => !readers.includes(file)), []));
t('the guard bites: a made-up route file that reads query.sort is caught by the same test', () => {
  assert.ok(READS.test(codeOf('const key = req.query.sort;')) && !READS.test(codeOf('// req.query.sort in a comment\nconst x = 1;')));
});
t('every register row names its id, a search field and a sort key', () => {
  const rows = require('../lib/list-controls').REGISTER;
  for (const key of Object.keys(rows)) assert.ok(rows[key].id && rows[key].search.length && Object.keys(rows[key].sorts).length, key);
});
console.log(fail ? fail + ' failed' : 'all ok');
process.exitCode = fail ? 1 : 0;
