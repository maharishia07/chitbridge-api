#!/usr/bin/env node
// @guard
// @type: unit
/**
 * paged-order-ties-1224.test.cjs — a list read page by page gives every row once, although the database hands tied rows over in another order on each request (24 Dec 2026).
 *
 * OWNS      the behavioural proof for the six lists paged by default (REQ-1133 H2): definitions, actors, combo templates, shop stock, an enquiry thread and the network store.
 *           HAND CASE: five rows with the SAME name and time, two to a page, the rows turned round for page 2. With the id as the last sort key the pages hold 5 different rows.
 *           MIN fail-closed: the same read with the id taken out of the statement's sort MUST lose a row, so a stand-in that hides the fault cannot pass.
 *           The network store also gets its shops from the roster in another order on page 2: its own sort by shop id holds them.
 *           NOTHING ASKED: sixty rows and no ?page= or ?limit= answer one page of 50 with the true total of 60, never every row.
 * CALLED BY scripts/guards.cjs · CI. No database, no network.
 * FLOW      the real route files over tests/lib/problem-world.cjs → GET ?page=n&limit=2 → the stand-in turns the rows, then sorts them the way the route's own statement asks → every id once
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const path = require('path');
const { harness, OWNER, SHOP, PARTY } = require('./lib/problem-world.cjs');

const HERE = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';

const PAGE_SIZE = 2;
const SAME_TIME = '2026-12-24T00:00:00.000Z';
const idOf = (number) => 'aaaaaaaa-0000-4000-8000-' + String(number).padStart(12, '0');
const FIVE = [1, 2, 3, 4, 5].map(idOf);
const answerOf = (rows) => ({ rows, rowCount: rows.length });

/* what the stand-in does on this request: `turned` hands the rows over the other way round, `dropId` forgets the id sort key (the mutant) */
const hand = { turned: false, dropId: false };

/** the sort keys a statement names after its last ORDER BY: [{ column, down }] (a CASE over one tied value sorts nothing, so it is left out) */
function sortKeysOf(sql) {
  const at = sql.lastIndexOf('ORDER BY');
  if (at < 0) return [];
  const text = sql.slice(at + 'ORDER BY'.length).replace(/\bLIMIT\b[\s\S]*$/, '').replace(/CASE[\s\S]*?\bEND\b/g, '');
  return text.split(',').map((part) => part.trim()).filter(Boolean).map((part) => ({ column: part.split(/\s+/)[0].replace(/^\w+\./, ''), down: /\bDESC\b/.test(part) }));
}
/** the rows as a database may hand them over: in any order where the statement's own sort leaves a tie */
function handedOver(sql, rows, idColumn) {
  const keys = sortKeysOf(sql).filter((key) => !(hand.dropId && key.column === idColumn));
  const arrived = hand.turned ? rows.slice().reverse() : rows.slice();
  return answerOf(arrived.sort((left, right) => {
    for (const key of keys) {
      const [one, other] = [String(left[key.column]), String(right[key.column])];
      if (one !== other) return (one < other ? -1 : 1) * (key.down ? -1 : 1);
    }
    return 0;
  }));
}

/* the network: a brand with three items and two stores with two each; every item was made at the same time */
const STORES = [idOf(901), idOf(902)];
const SHOP_ITEMS = { [SHOP]: [1, 2, 3], [STORES[0]]: [4, 5], [STORES[1]]: [6, 7] };
const shopRow = (identity_id) => ({ identity_id, bridge_id: 'B' + identity_id.slice(-3), user_id: 'shop', display_name: 'Shop', currency_code: 'INR', business_status: 'open' });
const itemRow = (number) => ({ item_id: idOf(number), created_at: SAME_TIME, item_data: { name: 'Rice', category: 'Food', price: 10 } });

/** what every public door asks first: which shop is this handle, and is it open */
function shopFacts(sql, params) {
  if (/cb_entity/.test(sql) && /'joined'/.test(sql)) return answerOf((hand.turned ? STORES.slice().reverse() : STORES).map((id) => ({ id, via: 'joined', state: 'active' })));
  if (/LOWER\(user_id\) = LOWER\(\$1\)/.test(sql)) return answerOf([shopRow(SHOP)]);
  if (/FROM identities WHERE identity_id = ANY/.test(sql)) return answerOf(params[0].map(shopRow));
  if (/user_id = \$1 OR bridge_id = \$1/.test(sql)) return answerOf([{ identity_id: SHOP }]);
  if (/SELECT catalogue_visibility/.test(sql)) return answerOf([{ catalogue_visibility: 'public', plan: null, params_override: {}, bridge_id: 'B1', business_status: 'open' }]);
  if (/storefront_access, policy_flags/.test(sql)) return answerOf([{ storefront_access: 'browse', policy_flags: {} }]);
  if (/FROM entity_schemas/.test(sql)) return answerOf([{ schema_id: 's1', schema_name: 'Products' }]);
  return null;
}

/* route · its address · the key its rows are under · the id of a row · how many rows · the statement that reads them · the tied rows */
const LISTS = [
  {
    route: 'GET /api/definitions', url: '/api/definitions?kind=category&', key: 'definitions', id: 'definition_id', rows: 5, reads: /FROM definition d/,
    tied: () => FIVE.map((definition_id) => ({ definition_id, entity_id: SHOP, kind: 'category', name: 'Food', status: 'live', rules: {} }))
  },
  {
    route: 'GET /api/actors', url: '/api/actors?', key: 'actors', id: 'identity_id', rows: 5, reads: /connector_config[\s\S]*FROM identities/,
    tied: () => FIVE.map((identity_id) => ({ identity_id, bridge_id: 'B1', display_name: 'Asha', actor_key: 'k', actor_type: 'human', hat: 'act', break_status: 'active', max_tasks: 0, current_task_count: 0, pin_state: 'set' }))
  },
  {
    route: 'GET /api/combo-templates', url: '/api/combo-templates?', key: 'templates', id: 'id', rows: 5, reads: /FROM combo_templates/,
    tied: () => FIVE.map((id) => ({ id, name: 'Combo', definition: [], price: null, product_item_id: null, created_at: SAME_TIME, updated_at: SAME_TIME }))
  },
  {
    route: 'GET /api/integrations/stock/:handle', url: '/api/integrations/stock/shop?', key: 'stock', id: 'item_id', rows: 5, reads: /item_data->'avail' AS avail FROM catalogue_items/,
    tied: () => FIVE.map((item_id) => ({ item_id, avail: { qty: 1, source: 'connector', as_of: SAME_TIME } }))
  },
  {
    route: 'GET /api/catalogue/enquiry/:item_id', url: '/api/catalogue/enquiry/' + PARTY + '?', key: 'messages', id: 'message_id', rows: 5, reads: /FROM chit_messages/,
    tied: () => FIVE.map((message_id) => ({ message_id, message_text: 'Is this in stock?', created_at: SAME_TIME }))
  },
  {
    route: 'GET /api/catalogue/network-store/:networkId', url: '/api/catalogue/network-store/shop?', key: 'products', id: 'product_id', sortId: 'item_id', rows: 7,
    reads: /SELECT item_id, item_data, created_at FROM catalogue_items/, tied: (params) => (SHOP_ITEMS[params[0]] || []).map(itemRow)
  }
];

const DEFAULT_PAGE = 50;
const SIXTY = 60;
/** sixty rows like the list's own first row, each with its own id (the network store: all in the brand's shop) */
function sixtyOf(list, params) {
  const [first] = list.tied(params);
  if (!first || (list.sortId && params[0] !== SHOP)) return [];
  return Array.from({ length: SIXTY }, (_, index) => ({ ...first, [list.sortId || list.id]: idOf(index + 1) }));
}
/** the answer when the caller names no page and no limit */
async function readUnasked(lab, port, list) {
  hand.turned = false;
  const got = await lab.send(port, 'GET', list.url.replace(/[?&]$/, ''));
  const body = got.json || {};
  return { status: got.status, rows: (body[list.key] || []).length, total: body.total, page: body.page, limit: body.limit };
}

/** every page of one list, the rows turned round on every second request: { ids, statuses, different } */
async function readByPage(lab, port, list) {
  const ids = [];
  const statuses = [];
  for (let page = 1; page <= Math.ceil(list.rows / PAGE_SIZE); page++) {
    hand.turned = page % 2 === 0;
    const got = await lab.send(port, 'GET', list.url + 'page=' + page + '&limit=' + PAGE_SIZE);
    statuses.push(got.status);
    ((got.json && got.json[list.key]) || []).forEach((row) => ids.push(row[list.id]));
  }
  return { ids, statuses, different: new Set(ids).size };
}

async function main() {
  const mounts = { '/api/definitions': 'routes/definitions.js', '/api/actors': 'routes/actors.js', '/api/combo-templates': 'routes/combo-templates.js', '/api/integrations': 'routes/integrations.js', '/api/catalogue': 'routes/catalogue.js' };
  const lab = harness({ here: HERE, mounts: Object.keys(mounts), routeFiles: mounts });
  lab.installStubs();
  /* the shop's switches and the plan's cap are not what this test is about: nothing hidden, no stock ledger */
  require(path.join(HERE, 'lib', 'policy')).get = async () => ({ qty_zero_hides: 'off', stream_owner: {} });
  require(path.join(HERE, 'lib', 'schema')).hasTable = async () => false;
  require(path.join(HERE, 'lib', 'visibility-cap')).capOf = () => ({ max: 'public' });
  const server = lab.appOf(Object.keys(mounts).map((mount) => ({ mount, router: require(path.join(HERE, mounts[mount])) }))).listen(0);
  const port = server.address().port;

  for (const list of LISTS) {
    const model = (sql, params) => (list.reads.test(sql) ? handedOver(sql, list.tied(params), list.sortId || list.id) : shopFacts(sql, params));
    Object.assign(lab.world, { who: OWNER, db: 'ok', sqlRows: model });
    hand.dropId = false;
    const whole = await readByPage(lab, port, list);
    lab.check(list.route + ': every page answers 200', whole.statuses.every((status) => status === 200), whole.statuses);
    lab.check(list.route + ': ' + list.rows + ' tied rows, read ' + PAGE_SIZE + ' at a time, each come once', whole.ids.length === list.rows && whole.different === list.rows, whole.ids);
    hand.dropId = true;
    const mutant = await readByPage(lab, port, list);
    lab.check(list.route + ': the mutant sort without the id loses a row', mutant.ids.length === list.rows && mutant.different < list.rows, mutant.ids);
    hand.dropId = false;
    lab.world.sqlRows = (sql, params) => (list.reads.test(sql) ? handedOver(sql, sixtyOf(list, params), list.sortId || list.id) : shopFacts(sql, params));
    const unasked = await readUnasked(lab, port, list);
    lab.check(list.route + ': nothing asked = one page of 50 of the 60 rows', unasked.status === 200 && unasked.rows === DEFAULT_PAGE && unasked.total === SIXTY && unasked.page === 1 && unasked.limit === DEFAULT_PAGE, unasked);
  }
  server.close();
  console.log('\n  ' + (lab.count.passed + lab.count.failed) + ' checks, ' + lab.count.failed + ' failed');
  process.exitCode = lab.count.failed || lab.count.passed !== LISTS.length * 4 ? 1 : 0;
}

main().catch((failure) => {
  console.log('paged-order-ties-1224 crashed:', failure);
  process.exitCode = 1;
});
