'use strict';
/**
 * tests/pay-details.realstack.cjs — PPL-51 on the REAL stack (a booked SIT box with b957 and b958 run on its own test database).
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay · OWNER cb-people
 * PD-01 the owner saves pay details, reloads and reads the same; the bank is the last four only, never the number
 * PD-02 the in-house accountant (hat manager, editor) reads and writes; an employee, and a manager who cannot edit, get 403 PAY_DETAILS_SEAT on every pay route
 * PD-03 a TFN (key, grouped value in free text, inside the pack) is refused 400 PAY_TFN_REFUSED and the stored row is unchanged
 * PD-04 a rate that is a fraction or negative is refused; a second save keeps the fields not sent
 * PD-05 RLS: another shop's owner cannot read or write this shop's person (404, the same as an unknown id)
 * PD-06 pay items: the pack's five, a switch and a rename are kept, an employee is refused
 * Run: node tests/pay-details.realstack.cjs (on the box, one realstack file at a time)
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'pdx' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const addActor = async (shop, name, tag, extra) => ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: name, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: 'editor', ...(extra || {}) } }), 'add ' + name).b;
const tokenOf = async (person) => ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'first sign-in').b.token;
const GOOD = { pay_basis: 'salary', rate_minor: 7800000, rate_currency: 'AUD', frequency: 'fortnightly', start_date: '2026-07-01', bank: { routing: '062000', account: '40817654' }, fund_name: 'Example Super Fund', fund_ref: '123456782', pack: { tax_free_threshold: true, tfn_declaration_held: true, scale: '2', student_loan: false, whm: false } };
const pay = (token, id, body) => j('/api/people/' + id + '/pay', body === undefined ? { token } : { method: 'PUT', token, body });
/* a read-only login is stopped by the hat gate first on a write (403 READ_ONLY); either way nothing is written */
const seatRefused = (r) => r.status === 403 && (r.b.code === 'PAY_DETAILS_SEAT' || r.b.code === 'READ_ONLY');

(async () => {
  console.log('\n── pay details on ' + H.API + ' · run ' + RUN + ' ──');
  ok(await j('/health'), 'health');
  const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
  const A = await freshShop(RUN + 'a', 'Pay details A', AU);
  const B = await freshShop(RUN + 'b', 'Pay details B', AU);
  const asha = (await addActor(A, 'Asha Wage', 'a')).actor.identity_id;
  const probe = await pay(A.token, asha);
  if (probe.b && probe.b.available === false) { console.log('SKIP: b957 is not run on this box (the api answered in words, as designed)'); return finish(); }

  await kase('PD-01', 'the owner saves, reloads and reads the same; the bank is the last four only', async () => {
    const saved = ok(await pay(A.token, asha, GOOD), 'save').b.pay;
    const read = ok(await pay(A.token, asha), 'reload').b.pay;
    expect(read.rate_minor === 7800000 && read.rate_currency === 'AUD' && read.pay_basis === 'salary' && read.frequency === 'fortnightly' && read.pack.scale === '2' && read.pack.tfn_declaration_held === true, 'reload differs: ' + JSON.stringify(read));
    expect(read.bank.account_masked === '****7654' && !JSON.stringify([saved, read]).includes('40817654'), 'bank shown: ' + JSON.stringify(read.bank));
  });

  await kase('PD-02', 'accountant reads and writes; employee and a manager who cannot edit get 403', async () => {
    const acct = await tokenOf(await addActor(A, 'Ann Accountant', 'b', { hat: 'manager', access_level: 'editor' }));
    const emp = await tokenOf(await addActor(A, 'Eli Employee', 'c'));
    const viewer = await tokenOf(await addActor(A, 'Vic Viewer', 'd', { hat: 'manager', access_level: 'viewer' }));
    ok(await pay(acct, asha), 'accountant reads');
    ok(await pay(acct, asha, { rate_minor: 7900000 }), 'accountant writes');
    for (const [who, token] of [['employee', emp], ['manager who cannot edit', viewer]]) {
      const tried = [await pay(token, asha), await pay(token, asha, { rate_minor: 1 }), await j('/api/people/pay-items', { token })];
      expect(tried.every(seatRefused), who + ' answered ' + tried.map((r) => r.status + ' ' + (r.b && r.b.code)).join(', '));
    }
    expect(ok(await pay(A.token, asha), 'owner reads').b.pay.rate_minor === 7900000, 'the accountant write did not stick');
  });

  await kase('PD-03', 'a TFN is refused three ways and nothing is written', async () => {
    const before = JSON.stringify(ok(await pay(A.token, asha), 'before').b.pay);
    for (const body of [{ tfn: '123456782' }, { fund_name: 'Fund 123 456 782' }, { pack: { fund_usi: '123 456 782' } }, { pack: { tax_file_number: '123456782' } }]) {
      const r = await pay(A.token, asha, body);
      /* a top-level tfn key is refused by the closed body schema (400, by name); every other shape reaches check() and answers PAY_TFN_REFUSED */
      expect((r.status === 400 || r.status === 422) && (body.tfn !== undefined || r.b.code === 'PAY_TFN_REFUSED'), JSON.stringify(body) + ' answered ' + r.status + ' ' + JSON.stringify(r.b).slice(0, 160));
    }
    expect(JSON.stringify(ok(await pay(A.token, asha), 'after').b.pay) === before, 'a refused body changed the row');
  });

  await kase('PD-04', 'a fraction or negative rate is refused; a later save keeps what it did not send', async () => {
    for (const rate of [12.5, -5]) expect((await pay(A.token, asha, { rate_minor: rate })).status === 400, 'rate ' + rate + ' was accepted');
    ok(await pay(A.token, asha, { fund_name: 'Other Fund' }), 'partial save');
    const read = ok(await pay(A.token, asha), 'read').b.pay;
    expect(read.fund_name === 'Other Fund' && read.rate_minor === 7900000 && read.bank.account_masked === '****7654', 'partial save lost fields: ' + JSON.stringify(read));
  });

  await kase('PD-05', 'another shop cannot read or write this shop\'s person', async () => {
    const read = await pay(B.token, asha), write = await pay(B.token, asha, GOOD);
    expect(read.status === 404 && write.status === 404, 'shop B got ' + read.status + ' and ' + write.status);
  });

  await kase('PD-06', 'pay items: the five defaults, a switch and a rename kept', async () => {
    const list = ok(await j('/api/people/pay-items', { token: A.token }), 'list').b.items;
    expect(list.length === 5 && list.find((i) => i.item_key === 'deduction').ledger_role === 'wages_payable', 'list: ' + JSON.stringify(list.map((i) => i.item_key)));
    ok(await j('/api/people/pay-items/overtime', { method: 'PUT', token: A.token, body: { enabled: false, label: 'Penalty rates' } }), 'change');
    const after = ok(await j('/api/people/pay-items', { token: A.token }), 'list again').b.items.find((i) => i.item_key === 'overtime');
    expect(after.enabled === false && after.label === 'Penalty rates', 'kept: ' + JSON.stringify(after));
    expect((await j('/api/people/pay-items/nothing', { method: 'PUT', token: A.token, body: { enabled: false } })).status === 404, 'an unknown item was accepted');
  });

  finish();
})().catch((e) => { console.error(e); process.exitCode = 1; });
