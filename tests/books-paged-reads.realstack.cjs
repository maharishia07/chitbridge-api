'use strict';
/**
 * tests/books-paged-reads.realstack.cjs — `next` and `total` on two books reads, on REAL Postgres through the real routes (14 Dec 2026, additive).
 *
 * owns: the proof of the SQL the offline stand-ins cannot prove: the grants log's microsecond cursor (to_char ... .US), the row comparison (at, log_id) < ($4::timestamptz, $5::bigint)
 *       and the count sub-select (lib/books-grant.js looksPage); and GET /api/books/party/:id/bills `next` (lib/books-party-bills.js nextPageOf) over a real party.
 * FLOW  fresh shops A and B (IN, books on). The looks are ARMED with the superuser connection (a grant row and look rows with chosen moments: the one precondition no route can set, as the
 *       look is written by a grantee's request); every read goes through the routes as the owner.
 *   LG-1  A holds 5 looks under grant g1 (r1 r2 r3 at ONE microsecond, r4 +1 s, r5 +2 s) and 2 under g2; B holds 3 of its own. limit 2 on g1: pages [r5 r4] [r3 r2] [r1] (newest first, ties by log_id DESC,
 *         the cut falls INSIDE the tie), total 5 on every page, next null on the last; r1..r5 each once.
 *   LG-2  exactly limit rows: g2 has 2 looks, limit 2 → 2 rows, next null, total 2.   LG-3  the grant_id filter moves total (g1 5, g2 2, none 7); B's looks are never counted or shown.
 *   LG-4  a cursor the list did not give is 400 CURSOR_INVALID; the answer keeps looks, visits and adds total, next.
 *   PB-1  3 bills of one customer: limit 2 → 2 bills, next 2, total 3; page 2 → 1 bill, next null, total 3; limit 3 (exactly) → next null, total 3.
 * log_id is bigint: migrations/b863_books_access_grant.sql:63. Hand-computed counts are in each case.
 * CARD 04-network/ACC-176-AUDITOR-GRANT
 * Run: API_BASE=http://127.0.0.1:<port> (the harness refuses anything but local or a named SIT box); the CI integration job.
 */
const { Client } = require('pg');
const crypto = require('crypto');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'pgr' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const NOT_REGISTERED = { tax: { registered: false } };
let phoneN = Date.now() % 1e7;
const T0 = '2026-12-01T10:00:00.123456Z';

/** one look row armed with a chosen moment (the superuser connection; the table is insert-only for the api's role) */
const arm = (pg, grantor, grantee, grant, route, at) => pg.query(
  `INSERT INTO books_access_log (at, grant_id, grantor_entity, grantee_entity, route_pattern, status, outcome) VALUES ($1::timestamptz, $2, $3, $4, $5, 200, 'allowed')`, [at, grant, grantor, grantee, route]);
const armGrant = async (pg, grantor, grantee) => (await pg.query(
  `INSERT INTO books_access_grant (grantor_entity, grantee_entity, purpose, granted_by, expires_at) VALUES ($1, $2, 'paged reads', $1, now() + interval '30 days') RETURNING grant_id`, [grantor, grantee])).rows[0].grant_id;
const logOf = (shop, query) => j('/api/books-grants/log' + (query ? '?' + query : ''), { token: shop.token });
const routesOf = (reply) => reply.b.looks.map((row) => row.route_pattern);

async function customer(shop, tag) {
  const r = ok(await j('/api/crm/walk-ins/add', { method: 'POST', token: shop.token, body: { name: 'PGR ' + tag + ' ' + RUN, phone: '6' + String(1e7 + (phoneN++ % 9e6)).slice(-8) } }), 'party').b;
  return r.party_id || (r.party && r.party.party_id) || r.id;
}
async function bill(shop, roles, party, minor) {
  const body = { narration: 'PGR bill', lines: [{ code: roles.debtors, dr_minor: minor, party_id: party }, { code: roles.sales, cr_minor: minor }] };
  return ok(await j('/api/books/entries', { method: 'POST', token: shop.token, body }), 'bill');
}
const billsOf = (shop, party, query) => j('/api/books/party/' + party + '/bills?side=customer&state=all' + (query ? '&' + query : ''), { token: shop.token });

(async () => {
  console.log('\n══ paged reads · grants log + party bills · ' + RUN + ' ══\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const A = await freshShop(RUN + 'a', 'Paged A', NOT_REGISTERED), B = await freshShop(RUN + 'b', 'Paged B', NOT_REGISTERED);
    const G1 = crypto.randomUUID(), G2 = crypto.randomUUID(), GB = crypto.randomUUID();
    const g1 = await armGrant(pg, A.entity, G1), g2 = await armGrant(pg, A.entity, G2), gb = await armGrant(pg, B.entity, GB);
    for (const route of ['r1', 'r2', 'r3']) await arm(pg, A.entity, G1, g1, route, T0); /* three looks at the SAME microsecond: log_id alone orders them */
    await arm(pg, A.entity, G1, g1, 'r4', '2026-12-01T10:00:01.123456Z');
    await arm(pg, A.entity, G1, g1, 'r5', '2026-12-01T10:00:02.123456Z');
    await arm(pg, A.entity, G2, g2, 'q1', '2026-12-02T10:00:00.000001Z');
    await arm(pg, A.entity, G2, g2, 'q2', '2026-12-02T10:00:00.000002Z');
    for (const route of ['b1', 'b2', 'b3']) await arm(pg, B.entity, GB, gb, route, T0);

    await kase('LG-1', 'g1 holds 5 looks, 3 at one microsecond: limit 2 → [r5 r4] [r3 r2] [r1], total 5 each page, next null at the end', async () => {
      const seen = []; let after = null;
      for (let hop = 0; hop < 6; hop++) {
        const r = ok(await logOf(A, 'limit=2&grant_id=' + g1 + (after ? '&after=' + encodeURIComponent(after) : '')), 'log page ' + hop);
        seen.push({ routes: routesOf(r), total: r.b.total, next: r.b.next });
        after = r.b.next;
        if (!after) break;
      }
      expect(JSON.stringify(seen.map((s) => s.routes)) === JSON.stringify([['r5', 'r4'], ['r3', 'r2'], ['r1']]), 'pages were ' + JSON.stringify(seen.map((s) => s.routes)) + ' (expected [r5 r4] [r3 r2] [r1]: newest first, ties by log_id DESC)');
      expect(seen.every((s) => s.total === 5), 'total on every page is 5: ' + JSON.stringify(seen.map((s) => s.total)));
      expect(seen[0].next && seen[1].next && seen[2].next === null, 'next is a cursor on the first two pages and null on the last: ' + JSON.stringify(seen.map((s) => s.next)));
    });

    await kase('LG-2', 'exactly limit rows: g2 holds 2 looks, limit 2 → 2 rows, next null, total 2', async () => {
      const r = ok(await logOf(A, 'limit=2&grant_id=' + g2), 'log g2');
      expect(r.b.looks.length === 2 && r.b.next === null && r.b.total === 2, JSON.stringify([r.b.looks.length, r.b.next, r.b.total]));
    });

    await kase('LG-3', 'the grant_id filter moves total (g1 5, g2 2, none 7); B\'s looks are never counted or shown', async () => {
      const t = async (query) => ok(await logOf(A, query), 'log ' + query).b;
      expect((await t('limit=200&grant_id=' + g1)).total === 5 && (await t('limit=200&grant_id=' + g2)).total === 2, 'filtered totals');
      const all = await t('limit=200');
      expect(all.total === 7 && all.looks.length === 7 && all.next === null, 'unfiltered: total ' + all.total + ' rows ' + all.looks.length + ' next ' + all.next + ' (expected 7, 7, null)');
      expect(all.looks.every((row) => !/^b/.test(row.route_pattern)), 'none of B\'s looks (b1 b2 b3) is shown to A');
      const other = ok(await logOf(B, 'limit=200'), 'log B').b;
      expect(other.total === 3 && other.looks.length === 3, 'B sees its own 3 only: ' + other.total + '/' + other.looks.length);
      const crossed = ok(await logOf(B, 'limit=200&grant_id=' + g1), 'log B asking for A\'s grant').b;
      expect(crossed.total === 0 && crossed.looks.length === 0, 'B naming A\'s grant sees nothing and counts nothing: ' + crossed.total);
    });

    await kase('LG-4', 'a cursor the list did not give is 400 CURSOR_INVALID; the answer keeps looks, visits and adds total, next', async () => {
      const bad = await logOf(A, 'after=nonsense');
      expect(bad.status === 400 && bad.b.code === 'CURSOR_INVALID', 'got ' + bad.status + ' ' + JSON.stringify(bad.b).slice(0, 200));
      const good = ok(await logOf(A, 'limit=1'), 'log').b;
      expect(JSON.stringify(Object.keys(good)) === JSON.stringify(['looks', 'visits', 'total', 'next']), 'keys: ' + Object.keys(good).join(','));
    });

    ok(await j('/api/books/enable', { method: 'POST', token: A.token }), 'books on');
    const chart = ok(await j('/api/books/accounts', { token: A.token }), 'accounts').b.accounts;
    const roles = { debtors: String(chart.find((a) => a.role === 'debtors').code), sales: String(chart.find((a) => a.role === 'sales').code) };

    await kase('PB-1', '3 bills of one customer: limit 2 → next 2, total 3; page 2 → 1 bill, next null; limit 3 → next null; total 3 throughout', async () => {
      const p = await customer(A, 'one');
      for (const minor of [10000, 20000, 30000]) await bill(A, roles, p, minor);
      const whole = ok(await billsOf(A, p, 'limit=200'), 'bills whole').b;
      expect(whole.total === 3 && whole.bills.length === 3 && whole.next === null, 'the 3 entries are 3 bills: total ' + whole.total + ', rows ' + whole.bills.length + ', next ' + whole.next);
      const first = ok(await billsOf(A, p, 'limit=2'), 'bills p1').b;
      expect(first.bills.length === 2 && first.next === 2 && first.total === 3 && first.page === 1 && first.limit === 2, JSON.stringify([first.bills.length, first.next, first.total, first.page, first.limit]));
      const second = ok(await billsOf(A, p, 'limit=2&page=' + first.next), 'bills p2').b;
      expect(second.bills.length === 1 && second.next === null && second.total === 3, JSON.stringify([second.bills.length, second.next, second.total]));
      const refs = first.bills.concat(second.bills).map((row) => row.ref);
      expect(new Set(refs).size === 3 && JSON.stringify(refs) === JSON.stringify(whole.bills.map((row) => row.ref)), 'the two pages are the three bills once each, in the whole list\'s order: ' + refs.join(','));
      const exact = ok(await billsOf(A, p, 'limit=3'), 'bills exact').b;
      expect(exact.bills.length === 3 && exact.next === null && exact.total === 3, JSON.stringify([exact.bills.length, exact.next, exact.total]));
    });
  } finally {
    await pg.end();
  }
  finish('books-paged-reads');
})().catch((e) => {
  console.error('FATAL', e.stack || e);
  process.exit(1);
});
