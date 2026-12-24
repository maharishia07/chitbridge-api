'use strict';
/**
 * tests/payroll-ytd.realstack.cjs — S06b (23 Dec 2026): per-person pay for the pack's income year, on the REAL stack (a booked SIT box; the throwaway database is built from every migration, b935 included). No pay door is needed: the runs are typed Pay run entries.
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay · OWNER cb-people · RISK money, privacy
 * HAND FIXTURE (as at 2026-12-23, AU income year 2026-27 = 1 July 2026 to 30 June 2027), figures in cents:
 *   Jun Abara: case 2 (3,269.23 / 682.00 / 392.31) on 2026-07-01 and the case-10 line (the same figures) on 2026-09-25 = gross 6,538.46, PAYG 1,364.00, super 784.62, net 5,174.46 (6,538.46 - 1,364.00)
 *   Kit Lowen: case 10 = 2,242.00 / 574.00 / 269.04 / 1,668.00 · Mel Quist: 2,000.00 / 300.00 / 240.00 / 1,700.00
 *   the books begin 1 July 2026 (a line before that is refused), so the year before is read EMPTY: as at 2026-06-30 the year is 2025-26 and Jun's 1 July line is NOT in it (the first day of the new year belongs to the new year)
 *   totals of the five listed: gross 12,780.46 · PAYG 2,438.00 · super 1,533.66 · net 10,342.46 (the sums of the lines above)
 *   a run for Kit of 1,000.00 REVERSED nets out; a totals-only run (2,000.00 / 400.00) has no people lines and is NOT listed; two people with one name stay apart (keyed by employee id)
 * YT-01 the list and every figure of the fixture; YT-02b the day bounds the read (a later run inside the year is not counted); YT-02 the other income year; YT-03 a January-December shop still gets 1 July; YT-04 seats, the switch, a missing day
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'ytd' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const said = (reply) => JSON.stringify([reply.status, reply.b]).slice(0, 300);
const addActor = async (shop, name, tag, extra) => ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: name, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: 'editor', ...(extra || {}) } }), 'add ' + name).b;
const signIn = async (person) => ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'sign-in').b.token;
const row = (name, id, gross, withheld, sup) => ({ name, id, employee_id: id, gross, withheld, super: sup });
const SAM_A = '7a000000-0000-4000-8000-00000000000a', SAM_B = '7a000000-0000-4000-8000-00000000000b';
const FIG = (p) => [p.gross_minor, p.withheld_minor, p.super_minor, p.net_minor];

(async () => {
  console.log('\n── payroll ytd on ' + H.API + ' · run ' + RUN + ' ──');
  const AU = (month) => ({ country: 'AU', currency: 'AUD', fy_start_month: month, timezone: 'Australia/Sydney', tax: { registered: false } });
  const A = await freshShop(RUN + 'a', 'Ytd A', AU(7)), C = await freshShop(RUN + 'c', 'Ytd JanDec', AU(1));
  for (const shop of [A, C]) ok(await j('/api/books/enable', { method: 'POST', token: shop.token, body: {} }), 'books on');
  const jun = (await addActor(A, 'Jun Abara', 'jn')).actor.identity_id, kit = (await addActor(A, 'Kit Lowen', 'kt')).actor.identity_id, mel = (await addActor(A, 'Mel Quist', 'ml')).actor.identity_id;
  const probe = await j('/api/people/payroll/ytd?as_at=2026-12-23', { token: A.token });
  const ytd = (token, day) => j('/api/people/payroll/ytd?as_at=' + day, { token });
  const run = (token, date, from, to, rows, ref) => j('/api/books/events', { method: 'POST', token, body: { kind: 'pay_run', class: 'wages', date, period_from: from, period_to: to, employees: rows, client_ref: RUN + ref, narration: 'Fixture ' + ref } });
  const post = async (token, date, from, to, rows, ref) => ok(await run(token, date, from, to, rows, ref), 'run ' + ref).b;
  ok(await j('/api/entities/policy', { method: 'PATCH', token: A.token, body: { payroll_suite: 'on' } }), 'suite on (A)');
  ok(await j('/api/entities/policy', { method: 'PATCH', token: C.token, body: { payroll_suite: 'on' } }), 'suite on (C)');
  if (probe.status === 404) { console.log('SKIP: the route is not there'); return finish(); }

  await post(A.token, '2026-07-01', '2026-06-18', '2026-07-01', [row('Jun Abara', jun, 3269.23, 682, 392.31)], 'r1');
  await post(A.token, '2026-09-25', '2026-09-12', '2026-09-25', [row('Jun Abara', jun, 3269.23, 682, 392.31), row('Kit Lowen', kit, 2242, 574, 269.04), row('Mel Quist', mel, 2000, 300, 240)], 'r2');
  const r4 = await post(A.token, '2026-10-09', '2026-09-26', '2026-10-09', [row('Kit Lowen', kit, 1000, 100, 120)], 'r4');
  ok(await j('/api/books/entries/' + r4.entry_id + '/reverse', { method: 'POST', token: A.token, body: { reason: 'Fixture: reversed run' } }), 'reverse r4');
  ok(await j('/api/books/events', { method: 'POST', token: A.token, body: { kind: 'pay_run', class: 'wages', date: '2026-08-14', gross: 2000, withheld: 400, client_ref: RUN + 'r5t', narration: 'Totals only' } }), 'totals-only run');
  await post(A.token, '2026-11-06', '2026-10-23', '2026-11-06', [row('Sam Same', SAM_A, 1000, 100, 120), row('Sam Same', SAM_B, 1000, 100, 120)], 'r7');

  await kase('YT-01', 'the 2026-27 list: Jun two lines, Kit and Mel one, the two Sams apart; reversed, previous-year and totals-only runs are not there', async () => {
    const r = ok(await ytd(A.token, '2026-12-23'), 'ytd');
    const b = r.b, by = (id) => b.people.find((p) => p.employee_id === id);
    expect(b.available === true && b.year.label === '2026-27' && b.year.start === '2026-07-01' && b.year.end === '2027-06-30', 'year ' + JSON.stringify(b.year));
    expect(JSON.stringify(FIG(by(jun))) === JSON.stringify([653846, 136400, 78462, 517446]) && by(jun).lines === 2, 'Jun ' + JSON.stringify(by(jun)));
    expect(JSON.stringify(FIG(by(kit))) === JSON.stringify([224200, 57400, 26904, 166800]), 'Kit (the reversed 1,000.00 is not in it) ' + JSON.stringify(by(kit)));
    expect(JSON.stringify(FIG(by(mel))) === JSON.stringify([200000, 30000, 24000, 170000]), 'Mel ' + JSON.stringify(by(mel)));
    expect(by(SAM_A) && by(SAM_B) && JSON.stringify(FIG(by(SAM_A))) === JSON.stringify([100000, 10000, 12000, 90000]) && JSON.stringify(FIG(by(SAM_B))) === JSON.stringify([100000, 10000, 12000, 90000]), 'the two Sams ' + JSON.stringify(b.people.filter((p) => p.name === 'Sam Same')));
    expect(b.people.length === 5, 'five people listed, the totals-only run adds none: ' + b.people.map((p) => p.name).join(','));
    const total = b.totals.by_currency[0];
    expect(JSON.stringify([total.n, total.gross_minor, total.withheld_minor, total.super_minor, total.net_minor]) === JSON.stringify([5, 653846 + 224200 + 200000 + 200000, 136400 + 57400 + 30000 + 20000, 78462 + 26904 + 24000 + 24000, 517446 + 166800 + 170000 + 180000]), 'totals ' + JSON.stringify(total));
  });

  await kase('YT-02', 'the year before: as at 2026-06-30 the year is 2025-26 and nothing is in it (the 1 July run belongs to 2026-27)', async () => {
    const b = ok(await ytd(A.token, '2026-06-30'), 'ytd').b;
    expect(b.year.label === '2025-26' && b.year.end === '2026-06-30' && b.people.length === 0 && b.totals.by_currency.length === 0, JSON.stringify(b));
  });

  await kase('YT-02b', 'to a day: as at 2026-08-01 only the 1 July run of Jun counts (3,269.23 / 682.00 / 392.31 / 2,587.23); the September runs are after the day and not in it', async () => {
    const b = ok(await ytd(A.token, '2026-08-01'), 'ytd').b;
    expect(b.people.length === 1 && b.people[0].employee_id === jun && b.people[0].lines === 1 && JSON.stringify(FIG(b.people[0])) === JSON.stringify([326923, 68200, 39231, 258723]), JSON.stringify(b.people));
  });

  await kase('YT-03', 'a shop whose own year runs January to December still reads the pack\'s income year from 1 July', async () => {
    const cj = (await addActor(C, 'Jun Abara', 'cj')).actor.identity_id;
    ok(await run(C.token, '2026-09-25', '2026-09-12', '2026-09-25', [row('Jun Abara', cj, 3269.23, 682, 392.31)], 'c1'), 'run C');
    const b = ok(await ytd(C.token, '2026-12-23'), 'ytd C').b;
    expect(b.year.start === '2026-07-01' && b.year.end === '2027-06-30' && b.people.length === 1 && b.people[0].gross_minor === 326923, 'year ' + JSON.stringify(b.year) + ' people ' + b.people.length);
  });

  await kase('YT-04', 'an employee seat 403; the switch off 409 PAYROLL_SUITE_OFF; no day 400; never cached', async () => {
    const emp = await signIn(await addActor(A, 'Eli Employee', 'e'));
    const refused = await ytd(emp, '2026-12-23');
    expect(refused.status === 403, 'employee ' + said(refused));
    const off = await freshShop(RUN + 'd', 'Ytd off', AU(7));
    ok(await j('/api/books/enable', { method: 'POST', token: off.token, body: {} }), 'books on (off shop)');
    const shut = await ytd(off.token, '2026-12-23');
    expect(shut.status === 409 && shut.b.code === 'PAYROLL_SUITE_OFF', 'off ' + said(shut));
    const noDay = await j('/api/people/payroll/ytd', { token: A.token });
    expect(noDay.status === 400 || noDay.status === 422, 'no day ' + noDay.status);
    const raw = await H.raw('/api/people/payroll/ytd?as_at=2026-12-23', A.token, {});
    expect(/no-store/.test(raw.headers.get('cache-control') || ''), 'cache-control ' + raw.headers.get('cache-control'));
    console.log('     TRIPS ytd (x-db-trips): ' + raw.headers.get('x-db-trips'));
  });

  await kase('PC-01', 'the pay calendar: the lines of its pay days, added per person, are the figures of the payroll summary for the same people; reversed and totals-only runs are not there', async () => {
    const summary = ok(await ytd(A.token, '2026-12-23'), 'ytd').b;
    const calendar = ok(await j('/api/people/payroll/calendar?from=2026-07-01&to=2026-12-23', { token: A.token }), 'calendar').b;
    const got = {};
    calendar.pay_days.forEach((day) => day.lines.forEach((line) => { got[line.employee_id] = (got[line.employee_id] || [0, 0, 0, 0]).map((v, i) => v + FIG(line)[i]); }));
    expect(summary.people.length === 5 && Object.keys(got).length === 5 && summary.people.every((p) => JSON.stringify(got[p.employee_id]) === JSON.stringify(FIG(p))), 'calendar ' + JSON.stringify(got) + ' summary ' + JSON.stringify(summary.people));
    expect(calendar.pay_days.map((d) => d.date).join() === '2026-07-01,2026-09-25,2026-11-06', 'pay days ' + calendar.pay_days.map((d) => d.date));
    expect(calendar.due.some((d) => d.kind === 'super') && calendar.due.some((d) => d.kind === 'return' && d.label === 'BAS'), 'dues ' + JSON.stringify(calendar.due));
  });

  await kase('PC-03', 'the calendar read costs no more round trips than its budget row says (counted by the server: X-DB-Trips, shop trace on)', async () => {
    ok(await j('/api/testing/trace', { method: 'POST', token: A.token, body: { minutes: 5 } }), 'trace on');
    const url = '/api/people/payroll/calendar?from=2026-07-01&to=2026-12-23';
    const cold = (await H.raw(url, A.token, {})).headers.get('x-db-trips'), warm = (await H.raw(url, A.token, {})).headers.get('x-db-trips');
    console.log('     TRIPS calendar (x-db-trips): cold ' + cold + ' / warm ' + warm);
    const budget = require('../round-trips.budget.json').routes['GET /api/people/payroll/calendar'].trips;
    expect(warm !== null && Number(warm) <= budget, 'trips cold ' + cold + ' warm ' + warm + ' budget ' + budget);
    ok(await j('/api/testing/trace', { method: 'POST', token: A.token, body: { off: true } }), 'trace off');
  });

  await kase('PC-02', 'the calendar refuses more than 13 months and an employee seat', async () => {
    const long = await j('/api/people/payroll/calendar?from=2025-07-01&to=2026-12-23', { token: A.token });
    expect(long.status === 422 && long.b.errors[0].field === 'to', 'long ' + said(long));
    const emp = await signIn(await addActor(A, 'Ira Employee', 'i'));
    const refused = await j('/api/people/payroll/calendar?from=2026-07-01&to=2026-12-23', { token: emp });
    expect(refused.status === 403, 'employee ' + said(refused));
  });

  finish();
})().catch((e) => { console.error(e); process.exitCode = 1; });
