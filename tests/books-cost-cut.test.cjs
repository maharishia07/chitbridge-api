/**
 * tests/books-cost-cut.test.cjs — the cost cut covers whole rows (ACC-292, RAIL-146o).
 *
 * OWNS      the walk over every books read the router serves: for a signed-in person without can_see_costs, no purchase figure stands anywhere in an answer, as a number or inside a sentence; the keys
 *           stay (null, not missing) and the answer says cost_hidden.
 * CALLED BY scripts/guards.cjs · CI. No database, no network: routes/books.js over tests/support/books-harness.cjs.
 * FLOW      child(reader) → enable · a sale · two purchases (one party on both sides) · cheques → every GET of the router with its switches → JSON → the parent walks
 * CARD      16-finance/collections
 *
 * The bank record and the kept statements are read with or without cost sight and are left out here BY NAME.
 * Run: node tests/books-cost-cut.test.cjs
 */
// @guard
'use strict';
const path = require('path');
let pass = 0,
  fail = 0;
const t = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log('  ' + (ok ? 'ok  ' : 'FAIL') + '  ' + label.padEnd(90) + (ok ? '' : String(JSON.stringify(got)).slice(0, 900) + '   want ' + String(JSON.stringify(want)).slice(0, 100)));
};
/* minor units, chosen so that no other figure can equal them: what the shop bought, paid, and what a total beside the sales would give away */
const BUY = 4242500,
  BOTH_BUY = 3131300,
  BOTH_SELL = 77700,
  SELL = 118000,
  PAID_CHQ = 1111100;
const PURCHASE = [BUY, BOTH_BUY, PAID_CHQ, BUY - PAID_CHQ, BUY + BOTH_BUY, BUY + BOTH_BUY - PAID_CHQ, BOTH_BUY - BOTH_SELL, SELL + BOTH_SELL - BUY - BOTH_BUY, BUY + BOTH_BUY - SELL, BUY - SELL];
const FIGURES = new Set(PURCHASE.map(Math.abs));
const TEXTS = [...FIGURES].flatMap((n) => [String(n), (n / 100).toFixed(2), (n / 100).toLocaleString('en-IN'), (n / 100).toLocaleString('en-AU')]);
const inText = (text) => TEXTS.some((s) => new RegExp('(^|[^0-9.,])' + s.replace(/[.,]/g, '\\$&') + '([^0-9]|$)').test(text));
/** the key paths of a JSON answer that carry a purchase figure */
const carried = (value, at = '') => {
  if (Array.isArray(value)) return value.flatMap((item) => carried(item, at + '[]'));
  if (value && typeof value === 'object') return Object.keys(value).flatMap((key) => carried(value[key], at ? at + '.' + key : key));
  if (typeof value === 'number') return FIGURES.has(Math.abs(value)) || FIGURES.has(Math.round(Math.abs(value) * 100)) ? [at] : [];
  return typeof value === 'string' && inText(value) ? [at] : [];
};
const keyPaths = (value, at = '') =>
  Array.isArray(value) ? value.flatMap((item) => keyPaths(item, at + '[]')) : value && typeof value === 'object' ? Object.keys(value).flatMap((key) => [at + '.' + key].concat(keyPaths(value[key], at + '.' + key))) : [];
/** the key paths that answer null: what stood below them is hidden, not missing */
const nullPaths = (value, at = '') =>
  value === null ? [at] : Array.isArray(value) ? value.flatMap((item) => nullPaths(item, at + '[]')) : value && typeof value === 'object' ? Object.keys(value).flatMap((key) => nullPaths(value[key], at + '.' + key)) : [];
/* read with or without cost sight (the owner of the product, 27 Dec) */
const EXEMPT = ['/bank/log', '/bank/statement-files', '/bank/statement-files/:id/file', '/bank/statements/:file_id/undo'];

/* ── EVERY books read of the contract has one answer for a person without cost sight. A new GET with none here fails the case. ── */
/* refused before anything is looked up: the report holds costs */
const STOPPED = ['/pl', '/trial-balance', '/bs', '/compare/:id', '/compare/:id/csv', '/returns', '/gst/lodged', '/year/:fy/status', '/packs/:id', '/packs/:id/file', '/evidence/:id', '/opening', '/opening/years', '/bank/answers', '/bank/rules', '/bank/transfers', '/suspense/items'];
/* answered, with every cost figure cut (the walk below proves it) */
const CUT = ['/daybook', '/dues', '/dues/ids', '/ledger/:account', '/party/:id/statement', '/party/:id/bills', '/attention', '/overview', '/cashflow', '/periods', '/bank/rail', '/cheques', '/todo', '/payments/:id/advice', '/terms', '/health'];
/* holds no cost, and why */
const NO_COST = {
  '/accounts': 'the chart: names and codes, no balance',
  '/packs': 'the packs built: ids, days and checksums',
  '/events': 'the list of entry kinds a form offers',
  '/compare': 'the snapshots: names, days and line counts',
  '/period-end': 'the open steps of each month, no amounts',
  '/loans': 'money borrowed, not what was bought',
  '/fx-rates': 'exchange rates'
};
/* the owner's own doors: this person is refused by the role */
const OWNERS = ['/status', '/backfill', '/move-in/imports', '/recurring', '/risk', '/assets', '/assets/:id/missed-years', '/depreciation/schedule', '/fx-revalue'];
const ANY_ID = '12345678-1234-4234-8234-123456789012';
/* a door that asks for its days gets them: without, it answers 422 before the seat is asked about costs */
const DAYS = { '/bank/transfers': '?from=2026-04-01&to=2026-10-30' };
const filled = (route) => route.replace(':fy', '2026').replace(':account', 'creditors').replace(/:[a-z_]+/g, ANY_ID) + (DAYS[route] || '');

async function asReader(reader) {
  const http = require('http');
  const H = require('./support/books-harness.cjs');
  const SHOP = '11111111-1111-4111-8111-111111111111',
    RAVI = '77777777-7777-4777-8777-777777777777',
    ANAND = '88888888-8888-4888-8888-888888888888',
    MILL = '99999999-9999-4999-8999-999999999999';
  const who = { current: { identity_id: SHOP, identity_type: 'entity' } };
  const auth = Object.assign((req, res, next) => ((req.identity = who.current), next()), { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id, requireScope: () => (req, res, next) => next() });
  const X = H.load({ auth });
  if (!X.src.dir) return { absent: X.src.why };
  X.T.parties.push({ owner: SHOP, party_id: RAVI, party_no: 'P-00007', name: 'Ravi', customer: true, credit_days: 15 });
  X.T.parties.push({ owner: SHOP, party_id: ANAND, party_no: 'P-00003', name: 'Anand Mills', supplier: true, credit_days: 30 });
  X.T.parties.push({ owner: SHOP, party_id: MILL, party_no: 'P-00009', name: 'Sri Mill', customer: true, supplier: true, credit_days: 30 });
  const realQuery = X.db.query;
  X.db.query = async (text, v) => (/SELECT can_see_costs FROM identities/.test(String(text)) ? { rows: [{ can_see_costs: false }] } : realQuery(text, v));
  const express = require('express'),
    app = express();
  app.use(express.json());
  const router = require(path.join(H.API, 'routes', 'books'));
  const others = ['books-suspense', 'books-opening', 'books-bank-transfers'].map((name) => require(path.join(H.API, 'routes', name)));
  app.use('/api/books', router);
  others.forEach((other) => app.use('/api/books', other));
  const srv = app.listen(0),
    port = srv.address().port;
  const q = (method, p, body) =>
    new Promise((done) => {
      const raw = body ? JSON.stringify(body) : '';
      const r = http.request({ host: '127.0.0.1', port, path: '/api/books' + p, method, headers: { 'Idempotency-Key': 'k' + Math.random().toString(36).slice(2), 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } }, (res) => {
        let got = '';
        res.on('data', (c) => (got += c));
        res.on('end', () => done({ status: res.statusCode, body: (() => { try { return JSON.parse(got || '{}'); } catch (_) { return { text: got }; } })() }));
      });
      r.end(raw);
    });
  require(path.join(H.API, 'lib', 'shop-clock')).set('2026-10-30T06:00:00Z');
  const bill = (type, date, party, ref, minor) => X.B.postEntry(X.db, SHOP, { type, date, currency: 'INR', party, source_chit_id: 'c0000000-0000-4000-8000-0000000000' + ref, source_ref: 'chit:' + ref, by_rate: [{ rate: 0, taxable: minor / 100, cgst: 0, sgst: 0, igst: 0 }], paid: {}, round_off: 0 });
  const answers = {};
  try {
    await q('POST', '/enable', {});
    await bill('sale_bill', '2026-10-09', RAVI, '01', SELL);
    await bill('sale_bill', '2026-10-09', MILL, '02', BOTH_SELL);
    await bill('purchase_bill', '2026-08-01', ANAND, '03', BUY);
    await bill('purchase_bill', '2026-08-02', MILL, '04', BOTH_BUY);
    await q('POST', '/payments', { party_id: ANAND, direction: 'out', currency: 'INR', mode: 'cheque', cheque_no: '000123', cheque_date: '2026-10-29', amount_minor: PAID_CHQ, received_at: '2026-10-29', client_ref: 'n-out', allocate: 'oldest_first', acknowledge: ['excess'] });
    if (reader !== 'owner') who.current = { identity_id: '55555555-5555-4555-8555-555555555555', identity_type: 'actor', parent_entity_id: SHOP, access_level: 'editor', hat: 'manager', whole_entity: true, can_see_costs: false, display_name: 'Ramesh' };
    const span = 'from=2026-04-01&to=2026-10-30';
    const more = (base, list) => list.map((extra) => base + extra);
    const dues = ['', '?side=supplier', '?side=customer', '?finance=1', '?finance=1&side=supplier', '?finance=1&side=customer', '?list=1', '?list=1&side=supplier', '?finance=1&list=1&side=supplier', '?finance=1&pattern=1&side=supplier', '?finance=1&pattern=1&side=customer', '?finance=1&by_day=1&side=customer', '?late=any', '?side=supplier&late=any', '?finance=1&side=supplier&limit=1', '?side=supplier&limit=1', '?control=1', '?finance=1&control=1&side=supplier'];
    const variants = {
      '/dues': more('/dues', dues),
      '/dues/ids': more('/dues/ids', dues),
      '/daybook': more('/daybook?' + span, ['', '&limit=1', '&limit=2&page=2', '&waiting=1']),
      '/ledger/:account': ['creditors', 'debtors', 'stock', 'purchases', 'bank', 'cash'].flatMap((account) => ['/ledger/' + account + '?' + span, '/ledger/' + account + '?' + span + '&limit=1']),
      '/party/:id/statement': [ANAND, MILL, RAVI].map((id) => '/party/' + id + '/statement?' + span),
      '/party/:id/bills': [ANAND, MILL].flatMap((id) => ['/party/' + id + '/bills?side=supplier', '/party/' + id + '/bills?side=supplier&all=1']),
      '/pl': ['/pl?' + span, '/pl?' + span + '&compare=prior', '/pl?' + span + '&columns=month'],
      '/bs': ['/bs?asOf=2026-10-30'],
      '/overview': ['/overview?period=ytd', '/overview?period=mtd'],
      '/cashflow': ['/cashflow?days=30'],
      '/bank/rail': ['/bank/rail?from=2026-10-01&to=2026-10-30'],
      '/attention': ['/attention', '/attention?kind=none&' + span],
      '/cheques': ['/cheques?all=1'],
      '/year/:fy/status': ['/year/2026/status'],
      '/returns': ['/returns?' + span, '/returns?form=gstr3b&period=2026-08'],
      '/evidence/:id': []
    };
    /* the ids the day book gives the OWNER, so that evidence and advice are opened too */
    const gets = [router, ...others].flatMap((one) => one.stack).filter((layer) => layer.route && layer.route.methods.get).map((layer) => layer.route.path);
    const held = who.current;
    who.current = { identity_id: SHOP, identity_type: 'entity' };
    const book = await q('GET', '/daybook?' + span);
    who.current = held;
    const entries = (book.body.entries || []).map((entry) => entry.entry_id);
    variants['/evidence/:id'] = entries.map((id) => '/evidence/' + id);
    for (const route of gets) {
      if (EXEMPT.includes(route)) continue;
      const paths = variants[route] || (route.indexOf(':') < 0 ? [route, route + '?' + span] : []);
      for (const p of paths) answers[p.replace(/c0000000-[0-9a-f-]+|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => (id === ANAND ? 'ANAND' : id === MILL ? 'MILL' : id === RAVI ? 'RAVI' : 'E' + entries.indexOf(id)))] = await q('GET', p);
    }
    const card = require(path.join(H.API, 'lib', 'home-facts-finance'));
    const helpers = { withEntity: (e, f) => f(X.db), notProvisioned: () => false, notStarted: (why) => ({ state: 'not_started', why }), plural: (n, w) => n + ' ' + w, toNumber: Number, neverUsed: () => 'ready' };
    answers['home:accounts'] = { status: 200, body: JSON.parse(JSON.stringify(await card.financeCard({ entity: SHOP, req: { identity: who.current, headers: {}, query: {} } }, helpers))) };
    answers.$gets = gets;
    if (reader === 'acct') {
      answers.$doors = {};
      for (const route of STOPPED.concat(OWNERS)) answers.$doors[route] = await q('GET', filled(route));
      answers.$doors['POST /packs'] = await q('POST', '/packs', { kind: 'year', fiscal_year: '2026-27' });
    }
  } finally {
    srv.close();
  }
  return answers;
}

function walk() {
  const { spawnSync } = require('child_process');
  const run = (reader) => {
    const r = spawnSync(process.execPath, [__filename, reader], { encoding: 'utf8', cwd: path.join(__dirname, '..'), maxBuffer: 32 * 1024 * 1024 });
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('ANSWERS '));
    if (!line) console.log((r.stdout || '').slice(-2000) + (r.stderr || '').slice(-2000));
    console.log('FAIL-DEBUG ' + reader + ' ' + ((r.stdout || '') + (r.stderr || '')).split('\n').filter((l) => !l.startsWith('ANSWERS ') && /transfers|TypeError|is not a function|Cannot /.test(l)).slice(0, 6).join(' || ').slice(0, 1400));
    return line ? JSON.parse(line.slice(8)) : null;
  };
  const owner = run('owner'),
    mine = run('acct');
  if (!owner || !mine || owner.absent) return t('books engines present for the harness', 'absent', 'present');
  delete owner.$gets;
  delete mine.$gets;
  const doors = mine.$doors;
  delete mine.$doors;
  const contract = require('../lib/books-contract').ROUTES;
  const listed = STOPPED.concat(CUT, Object.keys(NO_COST), OWNERS, EXEMPT);
  const inContract = Object.keys(contract).filter((key) => key.startsWith('GET ')).map((key) => key.slice(4));
  t('every books read of the contract has an answer here, once', [inContract.filter((route) => !listed.includes(route)), listed.filter((route, at) => listed.indexOf(route) !== at)], [[], []]);
  t('a report holding costs is refused whole, before anything is looked up', STOPPED.concat('POST /packs').filter((route) => !(doors[route].status === 403 && doors[route].body.code === 'COST_BLIND')).map((route) => route + ' ' + doors[route].status + ' ' + (doors[route].body.code || '')), []);
  t('the owner\'s own doors stay refused', OWNERS.filter((route) => doors[route].status !== 403).map((route) => route + ' ' + doors[route].status), []);
  const served = Object.keys(owner).filter((p) => owner[p].status === 200);
  console.log('  note  not served by the in-memory books (not covered here): ' + JSON.stringify(Object.keys(owner).filter((p) => owner[p].status !== 200).map((p) => p + ' ' + owner[p].status)));
  t('positive control: the owner reads purchase figures on the day book, dues, payables and the supplier ledger', ['/daybook?from=2026-04-01&to=2026-10-30', '/dues?side=supplier', '/dues?finance=1&side=supplier', '/ledger/creditors?from=2026-04-01&to=2026-10-30', 'home:accounts'].map((p) => !!owner[p] && carried(owner[p].body).length > 0), [true, true, true, true, true]);
  t('Home says the shop\'s owing is hidden, not zero', [mine['home:accounts'].body.figures.to_pay_minor, mine['home:accounts'].body.figures.cost_hidden], [null, true]);
  /* two answers the in-memory books do not build */
  const view = require('../lib/dues-view');
  const page = view.blindDuesAnswer({ parties: [], payables: { total_minor: BUY }, aged_totals: { supplier: { d30_minor: BUY }, customer: { d30_minor: SELL } } });
  t('a dues page with no purchase row still cuts its payables and supplier total', [carried(page), page.cost_hidden, page.aged_totals.customer.d30_minor], [[], true, SELL]);
  const wait = view.blindBooks('waiting', { waiting: [{ id: 1, reason: 'short by ' + (BUY / 100).toFixed(2), short: { theirs_minor: BUY } }, { id: 2, reason: 'no supplier yet', short: null }] });
  t('a waiting row that says an amount loses it, another keeps its reason', [carried(wait), wait.waiting[1].reason, wait.cost_hidden], [[], 'no supplier yet', true]);
  const leaks = {};
  Object.keys(mine).forEach((p) => {
    const found = [...new Set(carried(mine[p].body))];
    if (found.length) leaks[p] = found;
  });
  Object.keys(leaks).forEach((p) => console.log('  note  ' + p + '  ' + leaks[p].join(' ')));
  t('no read carries a purchase figure for the person without cost sight', Object.keys(leaks), []);
  const lost = {};
  const unsaid = [];
  served.forEach((p) => {
    const theirs = mine[p];
    if (!theirs || theirs.status !== 200 || !carried(owner[p].body).length) return;
    const have = new Set(keyPaths(theirs.body)),
      nulls = nullPaths(theirs.body);
    /* not the cut's doing and as before it: Home's overview and the payables' pay list have their own shorter form for this reader, and only the owner is offered the first month to lock */
    if (p.indexOf('/overview') === 0 || p === 'home:accounts') return; /* the card leaves a line out when there is nothing to say */
    const gone = [...new Set(keyPaths(owner[p].body))].filter((key) => !/^\.(pay_list|periods\[\]\.lock\.first)/.test(key) && !have.has(key) &&!nulls.some((at) => key.startsWith(at + '.') || key.startsWith(at + '[]')));
    if (gone.length) {
      lost[p] = gone.slice(0, 6);
      console.log('  note  lost  ' + p + '  ' + gone.join(' '));
    }
    if (p.indexOf('/bank/rail') !== 0 && !JSON.stringify(theirs.body).includes('"cost_hidden":true')) unsaid.push(p); /* the rail leg leaves the supplier documents out of its list, as before */
  });
  t('the answer keeps its shape: every key the owner gets is there', lost, {});
  t('an answer with something cut says cost_hidden', unsaid, []);
}

(async () => {
  if (process.argv[2]) {
    process.stdout.write('ANSWERS ' + JSON.stringify(await asReader(process.argv[2])) + '\n', () => process.exit(0));
    return;
  }
  walk();
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
