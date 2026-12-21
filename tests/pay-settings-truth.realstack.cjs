'use strict';
/**
 * tests/pay-settings-truth.realstack.cjs — PPL-59 PAY SETTINGS on the REAL stack (real Postgres, the api running as cb_app, an AU shop): policy_flags.pay_run_owner_approves and the owner's `pay` key on GET /api/entities/policy.
 *
 * owns: flag OFF (default) = the Bookkeeper's pay run posts · a staff seat gets no `pay` key on the policy read and is refused (403) on the owner-only write · the owner reads the payroll accounts (2420 wages payable, 2220 PAYG payable) and the pack version
 *       · flag ON = the Bookkeeper's pay run answers 202 waiting_accept and nothing is posted, while an ordinary entry still posts directly (the books flag is separate)
 * HAND-COMPUTED  pay run gross 1,200.00 = 120000, PAYG 202.00 = 20200 (HAND-FIGURES-PAYROLL-AU.md case 1); the held run posts nothing: entries with source action:<id> = 0. A held pay run needs period_to.
 * NEEDS migration b867 and b884 (the held queue): the fresh-db step builds both.
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * Run: API_BASE=http://127.0.0.1:<port> against a local stack or a named SIT box other than sit-au. Writes through routes only.
 * (adapted from api #2032, tests/pay-settings-truth, which passed 4 of 4 on sit-in against the closed route)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt } = require('./lib/shop-day.cjs');

const RUN = 'ps' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const ZONE = 'Australia/Sydney';
const DAY = shopDayAt(-1, ZONE);
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' } };
const said = (reply) => JSON.stringify([reply.status, reply.b]).slice(0, 300);
const addActor = async (shop, name, tag, extra) => ok(await j('/api/actors', { method: 'POST', token: shop.token, body: Object.assign({ display_name: name, actor_key: key(tag), email: key(tag) + '@local.test', access_level: 'editor', whole_entity: true, can_see_costs: true }, extra) }), 'add ' + name).b;
const signIn = async (person) => ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'sign-in of ' + person.actor.login_format).b.token;
const payRun = (ref) => ({ kind: 'pay_run', class: 'wages', date: DAY, period_from: shopDayAt(-7, ZONE), period_to: DAY, gross_minor: 120000, withheld_minor: 20200, narration: 'Case 1', client_ref: RUN + ref });
const expense = (ref) => ({ kind: 'expense', class: 'rent', date: DAY, amount_minor: 50000, narration: 'Shop rent', paid_from: 'cash', client_ref: RUN + ref });
const byRole = (pay, role) => ((pay.accounts || []).find((row) => row.role === role) || {}).code;

(async () => {
  console.log('\n══ pay settings · real stack · ' + RUN + ' ══\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN, 'Cafe with staff', AU);
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    const ravi = await addActor(shop, 'Ravi Books', 'r', { hat: 'manager' });
    const meena = await addActor(shop, 'Meena Counter', 'm', { hat: 'act' });
    const R = await signIn(ravi), M = await signIn(meena);
    const books = (token, path, body) => j('/api/books' + path, { method: 'POST', token, body });
    const policy = (token, body) => j('/api/entities/policy', { method: 'PATCH', token, body });
    const settings = (token) => j('/api/entities/policy?with=pay', { token });
    const held = async (id) => (await pg.query('SELECT 1 FROM journal_entry WHERE entity_id = $1 AND source_ref = $2', [shop.entity, 'action:' + id])).rows.length;

    await kase('PS-1', 'flag OFF (the default): the Bookkeeper pay run posts as today', async () => {
      const posted = await books(R, '/events', payRun('a'));
      expect(posted.status === 200 && posted.b.ok && posted.b.entry_no, 'direct post ' + said(posted));
      return 'entry ' + posted.b.entry_no;
    });

    await kase('PS-2', 'the facts are owner only: staff see no `pay` key, the owner sees 2420 / 2220, the pack version, the flag off', async () => {
      const bk = ok(await settings(R), 'Ravi read'), counter = ok(await settings(M), 'Meena read');
      expect(bk.b.pay === undefined && counter.b.pay === undefined, 'staff read carries pay ' + said(bk));
      const own = ok(await settings(shop.token), 'owner read').b;
      expect(own.flags.pay_run_owner_approves !== 'on', 'flag ' + JSON.stringify(own.flags.pay_run_owner_approves));
      expect(byRole(own.pay, 'wages_payable') === '2420' && byRole(own.pay, 'payg_withholding_payable') === '2220', 'accounts ' + JSON.stringify(own.pay));
      expect(typeof own.pay.pack_version === 'string' && own.pay.pack_version.length > 0, 'pack version ' + own.pay.pack_version);
      return 'staff no pay key · accounts ' + JSON.stringify(own.pay.accounts) + ' · pack ' + own.pay.pack_version;
    });

    await kase('PS-3', 'only the owner switches the flag on; the staff seat is refused 403', async () => {
      const refused = await policy(R, { pay_run_owner_approves: 'on' });
      expect(refused.status === 403, 'Ravi PATCH ' + said(refused));
      ok(await policy(shop.token, { pay_run_owner_approves: 'on' }), 'owner PATCH');
      const own = ok(await settings(shop.token), 'owner read').b;
      expect(own.flags.pay_run_owner_approves === 'on', 'read after ' + JSON.stringify(own.flags));
      return 'Ravi ' + refused.status + ' · flag ' + own.flags.pay_run_owner_approves;
    });

    await kase('PS-4', 'flag ON: the Bookkeeper pay run answers 202 waiting_accept and posts nothing; an ordinary entry still posts directly', async () => {
      const holdOne = await books(R, '/events', payRun('b'));
      expect(holdOne.status === 202 && holdOne.b.state === 'waiting_accept' && holdOne.b.kind === 'event', 'held ' + said(holdOne));
      expect((await held(holdOne.b.action_id)) === 0, 'an entry was posted for the held run');
      const plain = await books(R, '/events', expense('c'));
      expect(plain.status === 200 && plain.b.ok, 'ordinary entry ' + said(plain));
      const own = await books(shop.token, '/events', payRun('d'));
      expect(own.status === 200 && own.b.ok, "the owner's own pay run is never held " + said(own));
      return 'pay run 202 · ordinary ' + plain.status + ' · owner ' + own.status;
    });
  } finally {
    await pg.end();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => finish('pay-settings', process.env.TRUTH_JSON || null));
