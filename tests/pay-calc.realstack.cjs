'use strict';
/**
 * tests/pay-calc.realstack.cjs — PPL-61 part 2 on the REAL stack (a booked SIT box with b957 and b958 run on its own test database).
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay · OWNER cb-people · RISK money, privacy
 * PC-01 the door is OFF by default: the shop's flag off answers 409 PAY_CALC_DOOR_OFF
 * PC-02 flag on and the pack's register row still draft (as shipped) answers 409 PAY_CALC_PACK_DRAFT; the figures below run only when the box's register row has been set live BY HAND (never committed)
 * PC-03 the 12 hand cases of HAND-FIGURES-PAYROLL-AU.md through POST /api/people/pay-calc, to the cent (wages paid, PAYG, super, net) and case 10's run totals per currency
 * PC-04 one person not this shop's, a malformed id and a person twice are refused for the whole request (404, 404, 400), nothing worked
 * PC-05 an employee seat and a manager who cannot edit are refused 403 PAY_DETAILS_SEAT; the answer is never cached (Cache-Control: no-store)
 * Run: node tests/pay-calc.realstack.cjs (on the box, one realstack file at a time; the register row is set live on the box by hand for PC-03 and put back after)
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'pcx' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const addActor = async (shop, name, tag, extra) => ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: name, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: 'editor', ...(extra || {}) } }), 'add ' + name).b;
const tokenOf = async (person) => ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'first sign-in').b.token;
const calc = (token, body) => j('/api/people/pay-calc', { method: 'POST', token, body });
const FACTS = { tfn_declaration_held: true, student_loan: false, offsets_claimed: false, medicare_adjustment: false, foreign_resident: false };
const person = (basis, rate, frequency, facts) => ({ pay_basis: basis, rate_minor: rate, frequency, start_date: '2026-01-01', pack: Object.assign({}, FACTS, facts) });
const cents = (line) => [line.gross_minor, line.withheld_minor, line.super_minor, line.net_minor];

/* the 12 hand cases, typed from docs/17-people-employees-hr-and-payroll/HAND-FIGURES-PAYROLL-AU.md: [name, pay day, pay row, line, [wages paid, PAYG, super, net] in cents] (case 10 is the run below) */
const CASES = [
  ['1 weekly salary, threshold', '2026-07-10', person('salary', 6240000, 'weekly', { tax_free_threshold: true, scale: '2' }), {}, [120000, 20200, 14400, 99800]],
  ['2 fortnightly salary, threshold', '2026-07-17', person('salary', 8500000, 'fortnightly', { tax_free_threshold: true, scale: '2' }), {}, [326923, 68200, 39231, 258723]],
  ['3 monthly salary, 33 cents', '2026-07-31', person('salary', 10000000, 'monthly', { tax_free_threshold: true }), {}, [833333, 188100, 100000, 645233]],
  ['4 weekly hourly, no threshold', '2026-07-24', person('hourly', 3200, 'weekly', { tax_free_threshold: false }), { hours: '28' }, [89600, 21500, 10752, 68100]],
  ['5 fortnightly hourly, no TFN', '2026-08-14', person('hourly', 2500, 'fortnightly', { tfn_declaration_held: false }), { hours: '72.5' }, [181250, 85100, 21750, 96150]],
  ['6 fortnightly, student loan', '2026-08-28', person('salary', 11465350, 'fortnightly', { tax_free_threshold: true, student_loan: true }), {}, [440975, 130800, 52917, 310175]],
  ['7 working holiday maker', '2026-08-07', person('hourly', 2269, 'weekly', { whm: true }), { hours: '30', paid_before_minor: 0 }, [68070, 10200, 8168, 57870]],
  ['8 casual with overtime', '2026-08-21', person('hourly', 3750, 'weekly', { tax_free_threshold: true }), { hours: '30', overtime_minor: 33750 }, [146250, 28600, 13500, 117650]],
  ['9 salary sacrifice', '2026-09-11', person('salary', 7280000, 'fortnightly', { tax_free_threshold: true }), { sacrifice_minor: 40000 }, [240000, 40400, 73600, 199600]],
  ['11 monthly, student loan', '2026-09-30', person('salary', 12753456, 'monthly', { tax_free_threshold: false, student_loan: true }), {}, [1062788, 413400, 127535, 649388]],
  ['12 nil withholding', '2026-12-18', person('hourly', 2600, 'weekly', { tax_free_threshold: true }), { hours: '14' }, [36400, 0, 4368, 36400]]
];
const RUN10 = [
  ['Jun', person('salary', 8500000, 'fortnightly', { tax_free_threshold: true, scale: '2' }), {}, [326923, 68200, 39231, 258723]],
  ['Kit', person('hourly', 2950, 'fortnightly', { tax_free_threshold: false, scale: '1' }), { hours: '76' }, [224200, 57400, 26904, 166800]],
  ['Mel', person('hourly', 2500, 'fortnightly', { whm: true }), { hours: '80', paid_before_minor: 0 }, [200000, 30000, 24000, 170000]]
];

(async () => {
  console.log('\n── pay calculation on ' + H.API + ' · run ' + RUN + ' ──');
  ok(await j('/health'), 'health');
  const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
  const A = await freshShop(RUN + 'a', 'Pay calc A', AU);
  const B = await freshShop(RUN + 'b', 'Pay calc B', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: A.token, body: {} }), 'books on');
  const first = (await addActor(A, 'Asha Wage', 'a')).actor.identity_id;
  const probe = await j('/api/people/' + first + '/pay', { token: A.token });
  if (probe.b && probe.b.available === false) { console.log('SKIP: b957 is not run on this box (the api answered in words, as designed)'); return finish(); }
  const sendOne = (id, payDate, line) => calc(A.token, { pay_date: payDate, extra_pay_period: false, lines: [Object.assign({ person_id: id }, line)] });
  const savePay = async (id, row) => ok(await j('/api/people/' + id + '/pay', { method: 'PUT', token: A.token, body: row }), 'save pay');
  let live = false;

  await kase('PC-01', 'the door is OFF by default: the shop flag off answers 409 PAY_CALC_DOOR_OFF, with no figure', async () => {
    await savePay(first, CASES[1][2]);
    const r = await sendOne(first, '2026-07-17', {});
    expect(r.status === 409 && r.b.code === 'PAY_CALC_DOOR_OFF', 'answered ' + r.status + ' ' + JSON.stringify(r.b).slice(0, 200));
    expect(!JSON.stringify(r.b).includes('326923') && !JSON.stringify(r.b).includes('8500000'), 'the refusal holds a figure');
  });

  await kase('PC-02', 'flag on, the pack row as shipped: 409 PAY_CALC_PACK_DRAFT (or, with the box row set live, or `test` plus CB_PAY_TEST_DOOR=1 on the box, by hand, the door opens)', async () => {
    ok(await j('/api/entities/policy', { method: 'PATCH', token: A.token, body: { pay_calc_door: 'on', whm_employer_registered: 'on', payroll_suite: 'on' } }), 'flags on'); /* S03: payroll_suite lets a `test` row open (with CB_PAY_TEST_DOOR=1 on the box's api); a `live` row ignores it */
    const r = await sendOne(first, '2026-07-17', {});
    live = r.status === 200;
    expect(live || (r.status === 409 && r.b.code === 'PAY_CALC_PACK_DRAFT'), 'answered ' + r.status + ' ' + JSON.stringify(r.b).slice(0, 200));
    console.log('     the box register row is ' + (live ? 'LIVE (set by hand)' : 'draft (as shipped)'));
  });

  await kase('PC-03', 'the 12 hand cases through the route, to the cent; case 10 and its totals per currency', async () => {
    expect(live, 'the register row is not live on this box: set the AU row of the LATEST pack (1.0.18 at engines v1.170.0) in data/pay-door-register.json to test (and CB_PAY_TEST_DOOR=1 on the box api, S03) on the box by hand, run again, then put it back');
    for (const [name, payDate, row, line, want] of CASES) {
      const id = (await addActor(A, 'Case ' + name.slice(0, 2).trim(), 'c' + name.slice(0, 2).trim())).actor.identity_id;
      await savePay(id, row);
      const r = ok(await sendOne(id, payDate, line), 'case ' + name);
      expect(JSON.stringify(cents(r.b.lines[0])) === JSON.stringify(want), 'case ' + name + ': ' + JSON.stringify(r.b.lines[0]).slice(0, 300));
      expect(r.b.totals && r.b.totals.by_currency[0].gross_minor === want[0], 'case ' + name + ' totals: ' + JSON.stringify(r.b.totals));
    }
    const ids = [];
    for (const [name, row] of RUN10) { const id = (await addActor(A, 'Run ' + name, 'r' + name.slice(0, 2).toLowerCase())).actor.identity_id; await savePay(id, row); ids.push(id); }
    const run = ok(await calc(A.token, { pay_date: '2026-09-25', extra_pay_period: false, lines: RUN10.map((one, at) => Object.assign({ person_id: ids[at] }, one[2])) }), 'case 10').b;
    expect(JSON.stringify(run.lines.map(cents)) === JSON.stringify(RUN10.map((one) => one[3])), 'case 10 lines: ' + JSON.stringify(run.lines.map(cents)));
    expect(JSON.stringify(run.totals) === JSON.stringify({ by_currency: [{ currency: 'AUD', n: 3, gross_minor: 751123, withheld_minor: 155600, super_minor: 90135, net_minor: 595523 }] }), 'case 10 totals: ' + JSON.stringify(run.totals));
  });

  await kase('PC-04', 'a person of another shop, a malformed id and a person twice are refused for the whole request', async () => {
    const mine = first, theirs = (await addActor(B, 'Bob Other', 'b')).actor.identity_id;
    const other = await calc(A.token, { pay_date: '2026-07-17', extra_pay_period: false, lines: [{ person_id: mine }, { person_id: theirs }] });
    const missing = await calc(A.token, { pay_date: '2026-07-17', extra_pay_period: false, lines: [{ person_id: mine }, { person_id: '66666666-6666-4666-8666-0000000000ff' }] });
    expect(other.status === 404 && missing.status === 404 && JSON.stringify(other.b.detail) === JSON.stringify(missing.b.detail), 'another shop ' + other.status + ' and unknown ' + missing.status);
    const bad = await calc(A.token, { pay_date: '2026-07-17', extra_pay_period: false, lines: [{ person_id: 'SENTINEL-1' }] });
    expect(bad.status === 404 && !JSON.stringify(bad.b).includes('SENTINEL-1'), 'malformed ' + bad.status + ' ' + JSON.stringify(bad.b).slice(0, 160));
    const twice = await calc(A.token, { pay_date: '2026-07-17', extra_pay_period: false, lines: [{ person_id: mine }, { person_id: mine }] });
    expect(twice.status === 400 && twice.b.code === 'PAY_CALC_INPUT_INVALID', 'twice ' + twice.status + ' ' + JSON.stringify(twice.b).slice(0, 160));
    const noDay = await calc(A.token, { extra_pay_period: false, lines: [{ person_id: mine }] });
    expect(noDay.status === 400, 'no pay date ' + noDay.status);
  });

  await kase('PC-05', 'an employee and a manager who cannot edit are refused 403; the answer is never cached', async () => {
    const emp = await tokenOf(await addActor(A, 'Eli Employee', 'e'));
    const viewer = await tokenOf(await addActor(A, 'Vic Viewer', 'v', { hat: 'manager', access_level: 'viewer' }));
    for (const [who, token] of [['employee', emp], ['manager who cannot edit', viewer]]) {
      const r = await sendOne(first, '2026-07-17', {});
      const refused = await calc(token, { pay_date: '2026-07-17', extra_pay_period: false, lines: [{ person_id: first }] });
      expect(refused.status === 403 && (refused.b.code === 'PAY_DETAILS_SEAT' || refused.b.code === 'READ_ONLY'), who + ' answered ' + refused.status + ' ' + (refused.b && refused.b.code) + ' (owner ' + r.status + ')');
    }
    const raw = await H.raw('/api/people/pay-calc', A.token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pay_date: '2026-07-17', extra_pay_period: false, lines: [{ person_id: first }] }) });
    expect(/no-store/.test(raw.headers.get('cache-control') || ''), 'cache-control: ' + raw.headers.get('cache-control'));
  });

  finish();
})().catch((e) => { console.error(e); process.exitCode = 1; });
