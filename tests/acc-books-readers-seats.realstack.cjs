'use strict';
/**
 * tests/acc-books-readers-seats.realstack.cjs — requirement 21 on REAL Postgres: who reads the books' money and the bank record.
 * HAND: the owner, the shop's Bookkeeper and the shop's Auditor read all of it. Regional manager, Reports / MIS, View-only, Counter staff and a
 * whole-business viewer who sees costs are refused in words (403), and their menu is told the same (GET /api/entities/me seat.money false).
 * Each seat is made by the owner (POST /api/actors) and signs in with its own first code.
 * Run: API_BASE=http://127.0.0.1:<port> node tests/acc-books-readers-seats.realstack.cjs   (a named SIT box)
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'br' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 300);
/* [tag, name, access_level, whole_entity, can_see_costs, hat, reads] */
const SEATS = [
  ['b', 'Bookkeeper', 'editor', true, true, 'manager', true],
  ['a', 'Auditor', 'commenter', true, true, 'audit', true],
  ['g', 'Regional manager', 'editor', true, true, 'act', false],
  ['r', 'Reports / MIS', 'commenter', true, false, 'mis', false],
  ['v', 'View-only', 'viewer', false, false, 'act', false],
  ['c', 'Counter staff', 'editor', false, false, 'act', false],
  ['w', 'viewer of the whole business who sees costs', 'viewer', true, true, 'act', false]
];

(async () => {
  console.log('\n══ who reads the books money and the bank record · real Postgres · ' + RUN + ' ══\n');
  try {
    const shop = await freshShop(RUN, 'Readers Shop', { tax: { registered: false } });
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    const accounts = ok(await j('/api/books/accounts', { token: shop.token }), 'accounts').b;
    const bank = ((accounts.accounts || accounts.rows || accounts).find((x) => x.role === 'bank') || {}).code;
    expect(!!bank, 'a bank ledger');
    const kept = await j('/api/books/bank/statement-files', { method: 'POST', token: shop.token, body: { account: bank, name: 'hand.csv', text: 'Date,Description,Amount\n01/12/2026,Fee,-10.00\n', period_from: '2026-12-01', period_to: '2026-12-02' } });
    expect(kept.status === 201, 'kept ' + said(kept));
    const id = kept.b.id || (kept.b.file || {}).id;
    const BANK = ['/bank/log?account=' + bank, '/bank/statement-files?accounts=' + bank, '/bank/statement-files/' + id + '/file', '/bank/answers?account=' + bank, '/bank/rules', '/bank/rail?account=' + bank];
    const BOOKS = ['/trial-balance', '/pl', '/bs', '/daybook'];
    const seats = [['owner', shop.token, true]];
    for (const [tag, name, level, whole, costs, hat, reads] of SEATS) {
      const person = ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: 'Readers ' + tag, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: level, whole_entity: whole, can_see_costs: costs, hat } }), 'add ' + name).b;
      const token = ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'sign-in ' + name).b.token;
      seats.push([name, token, reads]);
    }
    let n = 0;
    for (const [name, token, reads] of seats) {
      await kase('RD-' + ++n, name + (reads ? ' reads the books and the bank record' : ' is refused the books money and the bank record'), async () => {
        const wrong = [];
        for (const route of BANK.concat(BOOKS)) {
          const got = await j('/api/books' + route, { token });
          const right = reads ? got.status !== 401 && got.status !== 403 : got.status === 403 && /may|cannot|only/i.test(JSON.stringify(got.b));
          if (!right) wrong.push(route.split('?')[0].replace(String(id), ':id') + ' ' + got.status);
        }
        const me = ok(await j('/api/entities/me', { token }), 'me').b;
        const seat = me.seat || (me.entity || {}).seat || {};
        if (seat.money !== reads) wrong.push('menu seat.money ' + seat.money);
        expect(!wrong.length, wrong.join(' · '));
        return reads ? 'reads' : 'refused';
      });
    }
  } catch (e) {
    console.log('  FATAL  ' + e.message);
    process.exitCode = 1;
  }
  finish();
})();
