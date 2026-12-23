'use strict';
/**
 * tests/attendance-hours.realstack.cjs — hours worked into the pay preview on the REAL stack (a booked SIT box with b957, b958, b961 and b962 run on its own test database).
 * CARD 17-people-employees-hr-and-payroll/attendance-shifts · OWNER cb-people · RISK money, privacy
 * AH-01 a person records their OWN hours and reads their own week; another person's week is refused 403 ATT_SEAT, a person cannot approve (403)
 * AH-02 refusals both ways: an overlapping shift 409 ATT_SHIFT_OVERLAP, a day past 24 hours 409, a stray key 4xx, "7.333" hours 400; a touching shift is fine
 * AH-04 an UNAPPROVED week named in pay-calc is refused inside the line (PAY_CALC_HOURS_NOT_APPROVED), nothing worked (needs the door open)
 * AH-03 the owner approves a week; twice is 409; an approved week refuses a new shift (409 ATT_WEEK_APPROVED) until reopened with a note; a cancelled shift leaves the total
 * AH-05 THE HAND FIGURES, two staff, through approved weeks to the cent: Pat (hand case 4: 28 h at 32.00, four days of 7 h) = [89600, 21500, 10752, 68100]; Quinn (hand case 8: 30 h ordinary + 6 TYPED overtime hours at 56.25) = [146250, 28600, 13500, 117650] (needs the register row set live on the box by hand, put back after)
 * AH-06 a casual with no agreed ordinary hours: the employment facts save, a casual who is full-time is refused 400, every approved minute is ordinary and none is overtime
 * Run: node tests/attendance-hours.realstack.cjs (on the box, after b961 and b962 are applied to its test DB; the register row set live by hand for AH-04 and AH-05)
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'ahx' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const addActor = async (shop, name, tag, extra) => ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: name, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: 'editor', ...(extra || {}) } }), 'add ' + name).b;
const tokenOf = async (person) => ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'first sign-in').b.token;
const FACTS = { tfn_declaration_held: true, student_loan: false, offsets_claimed: false, medicare_adjustment: false, foreign_resident: false };
const payRow = (rate, facts, more) => Object.assign({ pay_basis: 'hourly', rate_minor: rate, frequency: 'weekly', start_date: '2026-01-01', pack: Object.assign({}, FACTS, facts) }, more || {});
const cents = (line) => [line.gross_minor, line.withheld_minor, line.super_minor, line.net_minor];
const ATT = '/api/people/attendance';

(async () => {
  console.log('\n── attendance hours on ' + H.API + ' · run ' + RUN + ' ──');
  ok(await j('/health'), 'health');
  const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
  const shop = await freshShop(RUN + 'a', 'Hours A', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token, body: {} }), 'books on');
  const pat = await addActor(shop, 'Pat Hours', 'p'), quinn = await addActor(shop, 'Quinn Hours', 'q'), rae = await addActor(shop, 'Rae Casual', 'r');
  const patId = pat.actor.identity_id, quinnId = quinn.actor.identity_id, raeId = rae.actor.identity_id;
  const probe = await j(ATT + '/week?week_start=2026-07-13&person_id=' + patId, { token: shop.token });
  if (probe.b && probe.b.available === false) { console.log('SKIP: b961 is not run on this box (the api answered in words, as designed)'); return finish(); }
  const patToken = await tokenOf(pat), quinnToken = await tokenOf(quinn);
  const record = (token, body) => j(ATT + '/record', { method: 'POST', token, body });
  const approve = (body) => j(ATT + '/approve', { method: 'POST', token: shop.token, body });
  const week = (token, day, person) => j(ATT + '/week?week_start=' + day + (person ? '&person_id=' + person : ''), { token });
  const calc = (payDate, line) => j('/api/people/pay-calc', { method: 'POST', token: shop.token, body: { pay_date: payDate, extra_pay_period: false, lines: [line] } });
  ok(await j('/api/people/' + patId + '/pay', { method: 'PUT', token: shop.token, body: payRow(3200, { tax_free_threshold: false }) }), 'pat pay');
  ok(await j('/api/people/' + quinnId + '/pay', { method: 'PUT', token: shop.token, body: payRow(3750, { tax_free_threshold: true }) }), 'quinn pay');
  ok(await j('/api/entities/policy', { method: 'PATCH', token: shop.token, body: { pay_calc_door: 'on', whm_employer_registered: 'on' } }), 'flags on');
  let live = false;

  await kase('AH-01', 'a person records and reads their own week; another person\'s is refused; a person cannot approve', async () => {
    for (const day of ['13', '14', '15', '16']) ok(await record(patToken, { work_date: '2026-07-' + day, hours: '7' }), 'pat day ' + day);
    const mine = ok(await week(patToken, '2026-07-15'), 'pat week').b;
    expect(mine.worked_minutes === 1680 && mine.shifts.length === 4 && mine.week_start === '2026-07-13' && mine.approved === null, 'week ' + JSON.stringify(mine).slice(0, 240));
    const peek = await week(quinnToken, '2026-07-13', patId);
    expect(peek.status === 403 && peek.b.code === 'ATT_SEAT', 'quinn reads pat ' + peek.status + ' ' + JSON.stringify(peek.b).slice(0, 160));
    const forged = await record(quinnToken, { person_id: patId, work_date: '2026-07-17', hours: '1' });
    expect(forged.status === 403, 'quinn records for pat ' + forged.status);
    const self = await j(ATT + '/approve', { method: 'POST', token: patToken, body: { person_id: patId, week_start: '2026-07-13' } });
    expect(self.status === 403, 'pat approves his own week ' + self.status);
  });

  await kase('AH-02', 'refusals both ways: overlap, a day past 24 hours, a stray key, a third of a minute; a touching shift is fine', async () => {
    ok(await record(quinnToken, { work_date: '2026-08-10', start: '09:00', finish: '12:00' }), 'first span');
    const clash = await record(quinnToken, { work_date: '2026-08-10', start: '11:00', finish: '13:00' });
    expect(clash.status === 409 && clash.b.code === 'ATT_SHIFT_OVERLAP', 'overlap ' + clash.status + ' ' + JSON.stringify(clash.b).slice(0, 160));
    const long = await record(quinnToken, { work_date: '2026-08-10', hours: '23' });
    expect(long.status === 409 && long.b.code === 'ATT_DAY_TOO_LONG', 'past 24 h ' + long.status);
    const stray = await record(quinnToken, { work_date: '2026-08-10', hours: '1', rate_minor: 5 });
    expect(stray.status >= 400 && stray.status < 500, 'stray key ' + stray.status);
    const third = await record(quinnToken, { work_date: '2026-08-11', hours: '7.333' });
    expect(third.status === 400 && third.b.code === 'ATT_INPUT_INVALID', 'a third of a minute ' + third.status);
    ok(await record(quinnToken, { work_date: '2026-08-10', start: '12:00', finish: '15:00' }), 'touching shift');
  });

  await kase('AH-04', 'an unapproved week named in pay-calc is refused inside the line, nothing worked', async () => {
    const r = await calc('2026-07-24', { person_id: patId, attendance_weeks: ['2026-07-13'] });
    live = r.status === 200;
    console.log('     the box register row is ' + (live ? 'LIVE (set by hand)' : 'draft (as shipped): ' + (r.b && r.b.code)));
    if (!live) return;
    expect(r.b.lines[0].refused && r.b.lines[0].refused.code === 'PAY_CALC_HOURS_NOT_APPROVED' && !('gross_minor' in r.b.lines[0]), 'answered ' + JSON.stringify(r.b).slice(0, 240));
  });

  await kase('AH-03', 'approve; twice is 409; an approved week refuses a new shift until reopened with a note; a cancelled shift leaves the total', async () => {
    const first = ok(await approve({ person_id: patId, week_start: '2026-07-13' }), 'approve pat').b.week;
    expect(first.worked_minutes === 1680 && first.overtime_minutes === 0 && first.self_approved === false, 'week ' + JSON.stringify(first));
    const again = await approve({ person_id: patId, week_start: '2026-07-13' });
    expect(again.status === 409 && again.b.code === 'ATT_WEEK_ALREADY', 'twice ' + again.status);
    const sealed = await record(patToken, { work_date: '2026-07-17', hours: '1' });
    expect(sealed.status === 409 && sealed.b.code === 'ATT_WEEK_APPROVED', 'sealed ' + sealed.status);
    const noNote = await j(ATT + '/reopen', { method: 'POST', token: shop.token, body: { person_id: patId, week_start: '2026-07-13' } });
    expect(noNote.status === 400, 'reopen without a note ' + noNote.status);
    ok(await j(ATT + '/reopen', { method: 'POST', token: shop.token, body: { person_id: patId, week_start: '2026-07-13', note: 'Checking a Friday shift' } }), 'reopen');
    ok(await record(patToken, { work_date: '2026-07-17', hours: '1' }), 'recorded after reopen');
    const open = (await week(shop.token, '2026-07-13', patId)).b;
    const friday = open.shifts.find((one) => one.work_date === '2026-07-17');
    ok(await j(ATT + '/cancel', { method: 'POST', token: patToken, body: { shift_id: friday.id, note: 'Not worked after all' } }), 'cancel own shift');
    const sealedAgain = ok(await approve({ person_id: patId, week_start: '2026-07-13' }), 'approve pat again').b.week;
    expect(sealedAgain.worked_minutes === 1680, 'the cancelled shift is not in the total: ' + sealedAgain.worked_minutes);
  });

  await kase('AH-05', 'THE HAND FIGURES through approved weeks: Pat = hand case 4, Quinn = hand case 8 (30 h + 6 typed overtime hours), to the cent', async () => {
    expect(live, 'the register row is not live on this box: set the AU row of the LATEST pack (1.0.18) in data/pay-door-register.json live on the box by hand, run again, then put it back');
    for (const day of ['11', '12', '13', '14', '15']) ok(await record(quinnToken, { work_date: '2026-08-' + day, hours: '6' }), 'quinn day ' + day);
    const quinnWeek = ok(await approve({ person_id: quinnId, week_start: '2026-08-10', overtime_minutes: 360, overtime_note: 'Stocktake' }), 'approve quinn').b.week;
    expect(quinnWeek.worked_minutes === 2160 && quinnWeek.overtime_minutes === 360, 'quinn week ' + JSON.stringify(quinnWeek));
    const patLine = ok(await calc('2026-07-24', { person_id: patId, attendance_weeks: ['2026-07-13'] }), 'pat calc').b.lines[0];
    expect(JSON.stringify(cents(patLine)) === JSON.stringify([89600, 21500, 10752, 68100]) && patLine.ordinary_minutes === 1680 && patLine.overtime_minutes === 0, 'pat ' + JSON.stringify(patLine));
    const quinnLine = ok(await calc('2026-08-21', { person_id: quinnId, attendance_weeks: ['2026-08-10'], overtime_rate_minor: 5625 }), 'quinn calc').b.lines[0];
    expect(JSON.stringify(cents(quinnLine)) === JSON.stringify([146250, 28600, 13500, 117650]) && quinnLine.overtime_minor === 33750 && quinnLine.ordinary_minutes === 1800 && quinnLine.overtime_minutes === 360, 'quinn ' + JSON.stringify(quinnLine));
    const both = (await calc('2026-08-21', { person_id: quinnId, attendance_weeks: ['2026-08-10'], overtime_rate_minor: 5625, overtime_minor: 100 })).b.lines[0];
    expect(both.refused && both.refused.code === 'PAY_CALC_HOURS_CONFLICT', 'overtime as an amount and in the weeks: ' + JSON.stringify(both).slice(0, 200));
    const noRate = (await calc('2026-08-21', { person_id: quinnId, attendance_weeks: ['2026-08-10'] })).b.lines[0];
    expect(noRate.refused && noRate.refused.code === 'PAY_CALC_INPUT_MISSING', 'overtime minutes with no typed rate: ' + JSON.stringify(noRate).slice(0, 200));
  });

  await kase('AH-06', 'a casual with no agreed ordinary hours: facts save, casual + full-time refused, every approved minute ordinary', async () => {
    ok(await j('/api/people/' + raeId + '/pay', { method: 'PUT', token: shop.token, body: payRow(3000, { tax_free_threshold: true }, { engagement: 'casual', hours_basis: 'part_time', ordinary_week_minutes: null, fund_chosen_on: '2026-07-01' }) }), 'rae pay with facts');
    const saved = ok(await j('/api/people/' + raeId + '/pay', { token: shop.token }), 'read').b.pay;
    expect(saved.engagement === 'casual' && saved.hours_basis === 'part_time' && saved.ordinary_week_minutes === null && saved.fund_chosen_on === '2026-07-01', 'facts ' + JSON.stringify(saved).slice(0, 300));
    const conflict = await j('/api/people/' + raeId + '/pay', { method: 'PUT', token: shop.token, body: { hours_basis: 'full_time' } });
    expect(conflict.status === 400, 'a casual who is full-time ' + conflict.status);
    const bad = await j('/api/people/' + raeId + '/pay', { method: 'PUT', token: shop.token, body: { ordinary_week_minutes: 38.5 } });
    expect(bad.status === 400, 'a fraction of a minute ' + bad.status);
    ok(await record(shop.token, { person_id: raeId, work_date: '2026-09-07', hours: '6' }), 'owner records for rae');
    const done = ok(await approve({ person_id: raeId, week_start: '2026-09-07' }), 'approve rae').b.week;
    expect(done.worked_minutes === 360 && done.overtime_minutes === 0 && done.engagement === 'casual' && done.ordinary_week_minutes === null, 'week ' + JSON.stringify(done));
  });

  await kase('AH-07', 'the round trips of each route, read from X-DB-Trips (written into round-trips.budget.json by the builder; nothing asserted here)', async () => {
    ok(await j('/api/testing/trace', { method: 'POST', token: shop.token, body: { minutes: 10 } }), 'switch the shop round-trip trace on (the api is a separate process here, so CB_TRIPS cannot be set from this file)');
    const trips = async (label, path, method, token, body) => {
      const r = await H.raw(path, token, { method, headers: { 'content-type': 'application/json', 'idempotency-key': 'trips-' + label + '-' + RUN }, body: body ? JSON.stringify(body) : undefined });
      console.log('     TRIPS ' + label + ' → ' + r.status + ' X-DB-Trips ' + r.headers.get('x-db-trips'));
      return r;
    };
    /* the counter answers for the shop's OWNER token only (lib/trips allowed(entity)), so the probes come from the owner naming the person: the gate path, the dearer one */
    await trips('GET week', ATT + '/week?week_start=2026-07-13&person_id=' + patId, 'GET', shop.token);
    await trips('GET week (again, warm)', ATT + '/week?week_start=2026-07-13&person_id=' + patId, 'GET', shop.token);
    const made = await trips('POST record', ATT + '/record', 'POST', shop.token, { person_id: patId, work_date: '2026-10-05', hours: '1' });
    const row = (await made.json()).shift;
    await trips('POST cancel', ATT + '/cancel', 'POST', shop.token, { shift_id: row.id, note: 'trips probe' });
    await trips('POST record (again)', ATT + '/record', 'POST', shop.token, { person_id: patId, work_date: '2026-10-06', hours: '1' });
    await trips('POST approve', ATT + '/approve', 'POST', shop.token, { person_id: patId, week_start: '2026-10-05' });
    await trips('POST reopen', ATT + '/reopen', 'POST', shop.token, { person_id: patId, week_start: '2026-10-05', note: 'trips probe' });
    await trips('PUT pay with facts', '/api/people/' + raeId + '/pay', 'PUT', shop.token, { engagement: 'casual' });
  });

  finish();
})().catch((e) => { console.error(e); process.exitCode = 1; });
