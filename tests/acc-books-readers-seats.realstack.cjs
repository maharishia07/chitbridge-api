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
  ['w', 'viewer of the whole business who sees costs', 'viewer', true, true, 'act', false],
  ['m', 'manager of one part, not the whole business', 'editor', false, false, 'manager', false],
  ['n', 'manager of the whole business without sight of costs', 'editor', true, false, 'manager', 'posts']
];
/* a manager of the whole business posts, so reads what posting needs; the cost stop on the figures pages stays as before */
const COST_STOPPED = ['/trial-balance', '/pl', '/bs', '/bank/answers', '/bank/rules']; /* the accountant reads the bank record and its statements with or without sight of costs; the figures pages and the two lists by cost ledger stay closed */

(async () => {
  console.log('\n══ who reads the books money and the bank record · real Postgres · ' + RUN + ' ══\n');
  try {
    const shop = await freshShop(RUN, 'Readers Shop', { tax: { registered: false } });
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    const accounts = ok(await j('/api/books/accounts', { token: shop.token }), 'accounts').b;
    /* requirement 21: "a manager of one part" is that only where the business has parts; with no branch under it the whole-business flag carries nothing (lib/owner wholeBusiness) */
    const owned = new (require('pg').Pool)({ connectionString: process.env.TRUTH_DB, max: 1 });
    const place = (bridge, name, at) => owned.query("INSERT INTO cb_entity (bridge_id, name, mode, owner_scope, path, claimed) VALUES ($1, $2, 'b2b', 'entity', $3::ltree, true)", [bridge, name, at]);
    await place(shop.bridge, shop.name, 'r' + RUN);
    await place('BR' + RUN, 'A Branch', 'r' + RUN + '.a');
    await owned.end();
    const bank = ((accounts.accounts || accounts.rows || accounts).find((x) => x.role === 'bank') || {}).code;
    expect(!!bank, 'a bank ledger');
    const text = 'Date,Description,Amount\n01/12/2026,Fee,-10.00\n';
    const kept = await j('/api/books/bank/statement-files', { method: 'POST', token: shop.token, body: { account: bank, name: 'hand.csv', text, sha256: require('crypto').createHash('sha256').update(text, 'utf8').digest('hex'), currency: 'INR', period_from: '2026-12-01', period_to: '2026-12-02' } });
    expect(kept.status === 201, 'kept ' + said(kept));
    const id = kept.b.id || (kept.b.file || {}).id;
    const BANK = ['/bank/log?account=' + bank, '/bank/statement-files?accounts=' + bank, '/bank/statement-files/' + id + '/file', '/bank/answers?account=' + bank, '/bank/rules', '/bank/rail?account=' + bank];
    const BOOKS = ['/trial-balance', '/pl', '/bs', '/daybook'];
    const seats = [['owner', shop.token, true]];
    for (const [tag, name, level, whole, costs, hat, reads] of SEATS) {
      const person = ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: 'Readers ' + tag, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: level, whole_entity: whole, can_see_costs: costs, hat } }), 'add ' + name).b;
      const token = ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'sign-in ' + name).b.token;
      seats.push([name, token, reads, costs]);
    }
    let n = 0;
    for (const [name, token, reads, costs = true] of seats) {
      await kase('RD-' + ++n, name + (reads ? ' reads the books and the bank record' : ' is refused the books money and the bank record'), async () => {
        const wrong = [];
        for (const route of BANK.concat(BOOKS)) {
          const got = await j('/api/books' + route, { token });
          const stopped = reads === 'posts' && COST_STOPPED.some((head) => route.startsWith(head));
          const right = reads && !stopped ? got.status !== 401 && got.status !== 403 : got.status === 403 && /may|cannot|only|cost/i.test(JSON.stringify(got.b));
          if (!right) wrong.push(route.split('?')[0].replace(String(id), ':id') + ' ' + got.status);
        }
        const me = ok(await j('/api/entities/me', { token }), 'me').b;
        const seat = me.seat || (me.entity || {}).seat || {};
        if (seat.money !== !!reads) wrong.push('menu seat.money ' + seat.money);
        /* the other doors: the Home bank card, the tax ledger, the To do and what the shop owes its suppliers */
        const card = await j('/api/facts/bank', { token });
        const said21 = JSON.stringify(card.b);
        if (!reads && !/may read these figures|cost/i.test(said21)) wrong.push('home bank card ' + said21.slice(0, 80));
        const tax = await j('/api/tax/ledger?month=2026-11', { token });
        if (reads ? tax.status === 403 : tax.status !== 403) wrong.push('tax ledger ' + tax.status);
        const todo = await j('/api/books/todo', { token });
        const rows = Array.isArray(todo.b) ? todo.b : (todo.b || {}).rows || [];
        if (!reads && /_minor|bank_unexplained|receipts_unlinked|advices_to_send|gst_due/.test(JSON.stringify(rows))) wrong.push('to do carries money ' + JSON.stringify(rows).slice(0, 100));
        const suppliers = await j('/api/relationships/suppliers', { token });
        /* the supplier list is not the books: as before requirement 21 it hides what the shop owes from a person without sight of costs, and from nobody else */
        if (!costs && ((suppliers.b || {}).suppliers || []).some((x) => x.balance_minor != null)) wrong.push('supplier balances');
        expect(!wrong.length, wrong.join(' · '));
        return reads ? 'reads' : 'refused';
      });
    }
    /* who posts: the accountant seat is a seat for the whole business, with or without sight of costs */
    const cash = ((accounts.accounts || accounts.rows || accounts).find((x) => x.role === 'cash') || {}).code;
    const tokenOf = (name) => (seats.find((row) => row[0] === name) || [])[1];
    const POSTERS = [['owner', true], ['Bookkeeper', true], ['manager of the whole business without sight of costs', true], ['manager of one part, not the whole business', false]];
    let p = 0;
    for (const [name, posts] of POSTERS) {
      await kase('PS-' + ++p, name + (posts ? ' posts a journal' : ' is not let post a journal'), async () => {
        const got = await j('/api/books/events', { method: 'POST', token: tokenOf(name), body: { event: { kind: 'journal', narration: 'seat ' + p, date: '2026-12-05', client_ref: RUN + '-ps' + p, lines: [{ code: cash, dr_minor: 100 }, { code: bank, cr_minor: 100 }] } } });
        expect(posts ? got.status === 200 || got.status === 201 : got.status === 403, said(got));
        return String(got.status);
      });
    }
    /* the two named exceptions: what a person at the counter sees without the books */
    await kase('NE-1', 'a person who sells sees the till takings on Home', async () => {
      const got = await j('/api/facts/till', { token: tokenOf('Counter staff') });
      expect(got.status === 200 && Array.isArray(got.b.lines) && !/may read these figures/.test(JSON.stringify(got.b)), said(got));
      return String(got.status);
    });
    await kase('NE-2', 'a person who sells gets what each customer owes at the counter', async () => {
      const added = await j('/api/crm/walk-ins/add', { method: 'POST', token: shop.token, body: { phone: '9' + String(Date.now()).slice(-9), name: 'Counter Dues' } });
      expect(added.status === 200 || added.status === 201, 'added ' + said(added));
      const got = await j('/api/till/snapshot', { token: tokenOf('Counter staff') });
      const found = ((got.b || {}).customers || []).find((row) => row.name === 'Counter Dues');
      expect(got.status === 200 && !!found && typeof found.balance_minor === 'number', JSON.stringify([got.status, found || null, got.status === 200 ? null : got.b]).slice(0, 300));
      return String(found.balance_minor);
    });
  } catch (e) {
    console.log('  FATAL  ' + e.message);
    process.exitCode = 1;
  }
  finish();
})();
