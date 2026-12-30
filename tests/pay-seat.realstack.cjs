'use strict';
/**
 * tests/pay-seat.realstack.cjs — each seat through the real doors on REAL Postgres: pay details, the bank, and hours.
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay · OWNER cb-people · RISK privacy
 * HAND: the owner and the whole-business bookkeeper read and change pay and bank. A manager of one branch, a manager who can only view and a counter
 * are refused (403, in words) and the stored row does not move. Another shop's owner and bookkeeper get the unknown-person answer. Where the business
 * has no branch, a manager who can edit is in. The people list still answers, with no pay in it. Hours: a manager of one branch records and approves as before.
 * Run: API_BASE=http://127.0.0.1:<port> node tests/pay-seat.realstack.cjs   (a named SIT box)
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'ps' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const said = (r) => r.status + ' ' + JSON.stringify(r.b).slice(0, 200);
const GOOD = { pay_basis: 'salary', rate_minor: 7800000, rate_currency: 'AUD', frequency: 'fortnightly', start_date: '2026-07-01', bank: { routing: '062000', account: '40817654' } };
const addActor = async (shop, name, tag, extra) =>
  ok(await j('/api/actors', { method: 'POST', token: shop.token, body: Object.assign({ display_name: name, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: 'editor' }, extra) }), 'add ' + name).b;
const signIn = async (person) => ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'first sign-in').b.token;
const pay = (token, id, body) => j('/api/people/' + id + '/pay', body === undefined ? { token } : { method: 'PUT', token, body });
/* a read-only login is stopped by the hat gate first on a write; either way nothing is written */
const refused = (r) => r.status === 403 && (r.b.code === 'PAY_DETAILS_SEAT' || r.b.code === 'READ_ONLY');

(async () => {
  console.log('\n── seats on pay and hours · ' + H.API + ' · run ' + RUN + ' ──');
  try {
    const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
    const shop = await freshShop(RUN + 'a', 'Seats A', AU);
    const other = await freshShop(RUN + 'b', 'Seats B', AU);
    const single = await freshShop(RUN + 'c', 'Seats C', AU);
    const owned = new (require('pg').Pool)({ connectionString: process.env.TRUTH_DB, max: 1 });
    const place = (bridge, name, at) => owned.query("INSERT INTO cb_entity (bridge_id, name, mode, owner_scope, path, claimed) VALUES ($1, $2, 'b2b', 'entity', $3::ltree, true)", [bridge, name, at]);
    await place(shop.bridge, shop.name, 'r' + RUN);
    await place('BR' + RUN, 'A Branch', 'r' + RUN + '.a');
    await owned.end();

    const wage = (await addActor(shop, 'Wage Person', 'w')).actor.identity_id;
    const soloWage = (await addActor(single, 'Solo Person', 's')).actor.identity_id;
    const book = await signIn(await addActor(shop, 'Own Bookkeeper', 'k', { hat: 'manager', whole_entity: true }));
    const branch = await signIn(await addActor(shop, 'Branch Manager', 'm', { hat: 'manager', whole_entity: false }));
    const viewer = await signIn(await addActor(shop, 'View Manager', 'v', { hat: 'manager', access_level: 'viewer', whole_entity: true }));
    const counter = await signIn(await addActor(shop, 'Counter Staff', 'c', { hat: 'act' }));
    const otherBook = await signIn(await addActor(other, 'Other Bookkeeper', 'o', { hat: 'manager', whole_entity: true }));
    const soloManager = await signIn(await addActor(single, 'Solo Manager', 'n', { hat: 'manager' }));

    const first = await pay(shop.token, wage, GOOD);
    if (first.status === 409 || (await pay(shop.token, wage)).b.available === false) {
      console.log('SKIP: the pay tables are not on this database');
      return finish();
    }
    ok(first, 'the owner saves');
    const stored = async () => JSON.stringify(ok(await pay(shop.token, wage), 'owner reads').b.pay);

    await kase('PS-01', 'the owner reads and changes pay and bank', async () => {
      ok(await pay(shop.token, wage, { rate_minor: 7900000, bank: { routing: '062000', account: '11112222' } }), 'change');
      const read = JSON.parse(await stored());
      expect(read.rate_minor === 7900000 && read.bank.account_masked === '****2222', 'kept: ' + JSON.stringify(read));
    });
    await kase('PS-02', 'the whole-business bookkeeper reads and changes pay and bank', async () => {
      ok(await pay(book, wage), 'read');
      ok(await pay(book, wage, { rate_minor: 8000000, bank: { routing: '062000', account: '33334444' } }), 'change');
      const read = JSON.parse(await stored());
      expect(read.rate_minor === 8000000 && read.bank.account_masked === '****4444', 'kept: ' + JSON.stringify(read));
    });
    let n = 2;
    for (const [who, token] of [['a manager of one branch', branch], ['a manager who can only view', viewer], ['a counter', counter]]) {
      await kase('PS-0' + ++n, who + ' cannot read or change pay or bank', async () => {
        const before = await stored();
        const tried = [
          await pay(token, wage),
          await pay(token, wage, { rate_minor: 1 }),
          await pay(token, wage, { bank: { routing: '062000', account: '99990000' } }),
          await j('/api/people/pay-items', { token }),
          await j('/api/people/payroll/ytd?as_at=2026-12-30', { token }),
          await j('/api/people/payroll/calendar?from=2026-12-01&to=2026-12-31', { token })
        ];
        expect(tried.every(refused), tried.map(said).join(' | '));
        expect((await stored()) === before, 'the row changed');
      });
    }
    await kase('PS-06', 'another shop gets the unknown-person answer, owner and bookkeeper alike', async () => {
      const before = await stored();
      for (const token of [other.token, otherBook]) {
        const read = await pay(token, wage), write = await pay(token, wage, GOOD);
        expect(read.status === 404 && write.status === 404, said(read) + ' | ' + said(write));
      }
      expect((await stored()) === before, 'the row changed');
    });
    await kase('PS-07', 'where the business has no branch, a manager who can edit reads and changes', async () => {
      ok(await pay(soloManager, soloWage, GOOD), 'write');
      expect(ok(await pay(soloManager, soloWage), 'read').b.pay.rate_minor === 7800000, 'not kept');
    });
    await kase('PS-08', 'the people list still answers a branch manager, with no pay in it', async () => {
      const list = ok(await j('/api/people', { token: branch }), 'list').b;
      expect((list.people || []).length >= 1, 'no people: ' + JSON.stringify(list).slice(0, 200));
      expect(!/rate_minor|account_masked|routing_masked|pay_basis|bank_enc|fund_ref/.test(JSON.stringify(list)), 'the list carries pay');
    });
    await kase('PS-09', 'a manager of one branch records, reads, approves and reopens hours as before', async () => {
      const shift = await j('/api/people/attendance/record', { method: 'POST', token: branch, body: { person_id: wage, work_date: '2026-12-08', hours: '8' } });
      if (shift.status === 409 && shift.b.code === 'ATT_UNAVAILABLE') return 'the hours tables are not on this database';
      expect(shift.status === 201, 'record ' + said(shift));
      const week = await j('/api/people/attendance/week?person_id=' + wage + '&week_start=2026-12-07', { token: branch });
      expect(week.status === 200 && week.b.worked_minutes === 480, 'week ' + said(week));
      const approved = await j('/api/people/attendance/approve', { method: 'POST', token: branch, body: { person_id: wage, week_start: '2026-12-07' } });
      expect(approved.status === 201, 'approve ' + said(approved));
      const reopened = await j('/api/people/attendance/reopen', { method: 'POST', token: branch, body: { person_id: wage, week_start: '2026-12-07', note: 'checking' } });
      expect(reopened.status === 200, 'reopen ' + said(reopened));
      const counterTry = await j('/api/people/attendance/approve', { method: 'POST', token: counter, body: { person_id: wage, week_start: '2026-12-07' } });
      expect(counterTry.status === 403 && counterTry.b.code === 'ATT_SEAT', 'counter ' + said(counterTry));
    });
  } catch (error) {
    await kase('PS-00', 'the setup ran', async () => { throw error; });
  }
  finish();
})().catch((error) => { console.error(error); process.exitCode = 1; });
