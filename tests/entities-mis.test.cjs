// @guard
/**
 * tests/entities-mis.test.cjs — the small parts of the platform report (lib/entities-mis.js) as units.
 *
 * OWNS      the unit checks of the pure parts: the population code is refused when it is not a plain word (it is spliced into SQL), the ownership, sort and standing pieces, the kinds list, and the
 *           door: no root configured is refused 404 and a shop that is not the root is refused 403, so the report fails closed. The whole answer is tests/entities-mis-golden.test.cjs.
 * CALLED BY scripts/guards.cjs (via its @guard mark) · CI. No database, no network.
 * FLOW      each part called with a plain value → compared with the answer it has always given
 * CARD      28-platform-and-operations/entities-routes
 */
'use strict';
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const ROOT = '99999999-9999-4999-8999-999999999999';
let checks = 0;
const yes = (what, fn) => { fn(); checks++; console.log('  ok  ' + what); };

process.env.PLATFORM_ROOT_ENTITY = ROOT;
const mis = require('../lib/entities-mis');

yes('a population code that is not a plain lower-case word is refused (it is spliced into the SQL)', () => {
  assert.strictEqual(mis.escLit('live'), "'live'");
  for (const bad of ["x'; drop", 'Live', '1abc', 'a', '', 'has space']) assert.throws(() => mis.escLit(bad), /bad population code/);
});
yes('ownership: internal and external narrow, anything else is no filter', () => {
  assert.ok(/= 'internal'/.test(mis.ownershipSql('internal')));
  assert.ok(/<> 'internal'/.test(mis.ownershipSql('external')));
  assert.strictEqual(mis.ownershipSql(''), '');
  assert.strictEqual(mis.ownershipSql('anything'), '');
});
yes('sorts: standing is offered only when the ladder exists', () => {
  assert.ok(!('standing' in mis.sortsOf(false)));
  assert.strictEqual(mis.sortsOf(true).standing, 'st.standing');
  assert.strictEqual(mis.sortsOf(false).joined, 'i.created_at');
});
yes('standing pieces keep the parameter list shape without the ladder (a no-op, never a predicate that matches nothing)', () => {
  const none = mis.standingPieces(false);
  assert.strictEqual(none.ST_JOIN, '');
  assert.strictEqual(none.ST_COL, 'NULL::text');
  assert.strictEqual(none.stWhere(10), 'AND ($10 IS NOT NULL)');
  assert.ok(/st\.standing LIKE \$9/.test(mis.standingPieces(true).stWhere(9)));
});
yes('kinds: star is every kind (null), a list is split and trimmed', () => {
  assert.strictEqual(mis.kindsAsked({}), null);
  assert.strictEqual(mis.kindsAsked({ kind: ' * ' }), null);
  assert.deepStrictEqual(mis.kindsAsked({ kind: 'customer, network,' }), ['customer', 'network']);
});
yes('the list binds eleven parameters and the count nine, in their placeholder order', () => {
  const ctx = { q: 'shop' };
  assert.strictEqual(mis.listParams(ctx, { limit: '50', offset: '5', vertical: 'retail' }).length, 11);
  assert.strictEqual(mis.matchedParams(ctx, {}).length, 9);
  assert.strictEqual(mis.listParams(ctx, { limit: '50', offset: '5' })[1], 50);
  assert.strictEqual(mis.listParams(ctx, { limit: '99999' })[1], 500);
});
yes('the door fails closed: no root configured is refused 404, another shop is refused 403, the root passes', () => {
  assert.strictEqual(mis.gateRefusal(ROOT), null);
  assert.strictEqual(mis.gateRefusal('11111111-1111-4111-8111-111111111111').status, 403);
  const platformroot = require('../lib/platformroot');
  const configured = platformroot.configured;
  platformroot.configured = () => false;
  try { assert.strictEqual(mis.gateRefusal(ROOT).status, 404); } finally { platformroot.configured = configured; }
});
yes('the headline sums every kind and the active customers, the breakdowns keep their order', () => {
  const kinds = { rows: [{ k: 'customer', n: 5, active_30d: 3 }, { k: 'network', n: 2, active_30d: 1 }] };
  assert.deepStrictEqual(mis.headlineOf(kinds), { identities: 7, customers: 5, active_30d: 3 });
  const empty = { rows: [] };
  const found = { kinds, verticals: empty, plans: empty, visibilityRows: empty, evis: empty, suppliesRows: empty, tree: empty, classes: empty, joins: empty };
  assert.deepStrictEqual(Object.keys(mis.breakdownsOf(found)), ['by_kind', 'by_vertical', 'by_plan', 'by_visibility', 'by_entity_visibility', 'by_supplies', 'by_position', 'by_class', 'joined_by_month']);
});

yes('the statements (lib/entities-mis-sql.js): the list falls back to the inline supplier count, and each statement keeps its placeholders', () => {
  const sql = require('../lib/entities-mis-sql');
  const ctx = { CLASS_SQL: 'X', ST_COL: 'NULL::text', ST_JOIN: '', stWhere: (place) => 'AND ($' + place + ' IS NOT NULL)', TEST_WHERE: '', OWN_WHERE: '', SORTS: { joined: 'i.created_at' }, sortKey: 'joined', dir: 'DESC' };
  assert.ok(/ops\.f_entity_counts\(\) WHERE metric = 'suppliers'/.test(sql.listSql(ctx, true)));
  assert.ok(!/ops\.f_entity_counts/.test(sql.listSql(ctx, false)) && /FROM supplier_list s/.test(sql.listSql(ctx, false)));
  assert.ok(/ORDER BY i\.created_at DESC NULLS LAST, i\.identity_id/.test(sql.listSql(ctx, true)) && /LIMIT \$2 OFFSET \$11/.test(sql.listSql(ctx, true)));
  assert.ok(!/LIMIT/.test(sql.matchedSql(ctx).replace(/\/\*[\s\S]*?\*\//g, '')));
});

console.log('\n' + checks + ' checks');
