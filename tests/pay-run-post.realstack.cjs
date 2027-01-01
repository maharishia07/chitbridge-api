'use strict';
/**
 * tests/pay-run-post.realstack.cjs — S05 (23 Dec 2026): the calculated pay run posted, on the REAL stack (a booked SIT box with b935, b957, b958 and b964 on its own test database; the pay door opened as tests/pay-calc.realstack.cjs says: the register row of the latest AU pack set to `test` and CB_PAY_TEST_DOOR=1 on the box api).
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay · OWNER cb-people · RISK money
 * PR-01 payroll_suite off (the default): 409 PAYROLL_SUITE_OFF, nothing posted
 * PR-02 HAND CASE 10 posted: ONE entry, Dr 7,511.23 + 901.35 = 8,412.58 and Cr 1,556.00 + 901.35 + 5,955.23 = 8,412.58, dated the pay day, people keyed by employee id (read from the database, never from the answer)
 *       S06a: Kit Lowen's line keeps the pay day, rate 2,950 AUD, 7,600 hundredths of an hour (76.00 h) and 224,200 earned (b965 columns)
 * PR-03 a second Post of the same run replays the same entry (duplicate), the entry count stays one
 * PR-04 tamper: a gross, a line of figures or an employees list sent with the run is refused 400, nothing posted
 * PR-05 a rate changed between Preview and Post: 409 PAY_RUN_CHANGED, nothing posted; no period or no basis: 400
 * PR-06 approval on, the in-house accountant: 202 and ZERO entries; the owner accepts and ONE entry stands with the same lines; the accountant's own accept is refused
 * PR-08 an approved week (hand case 4: Pat 28 h at 32.00 = 896.00, PAYG 215.00, super 107.52, net 681.00) is paid once: the run posts, a second run naming the same week is refused ATTENDANCE_WEEK_PAID and posts nothing
 * PR-07 a firm-less employee seat is refused 403; a person of another shop answers 404, nothing posted
 * PR-09 GET /api/people/pay-items?with=basis: salary or hourly per person, no rate, the pay seat only
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'prp' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const said = (reply) => JSON.stringify([reply.status, reply.b]).slice(0, 300);
const addActor = async (shop, name, tag, extra) => ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: name, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: 'editor', ...(extra || {}) } }), 'add ' + name).b;
const signIn = async (person) => ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'sign-in').b.token;
const FACTS = { tfn_declaration_held: true, student_loan: false, offsets_claimed: false, medicare_adjustment: false, foreign_resident: false };
const person = (basis, rate, frequency, facts) => ({ pay_basis: basis, rate_minor: rate, frequency, start_date: '2026-01-01', pack: Object.assign({}, FACTS, facts) });
const RUN10 = [
  ['Jun', person('salary', 8500000, 'fortnightly', { tax_free_threshold: true, scale: '2' }), {}],
  ['Kit', person('hourly', 2950, 'fortnightly', { tax_free_threshold: false, scale: '1' }), { hours: '76' }],
  ['Mel', person('hourly', 2500, 'fortnightly', { whm: true }), { hours: '80', paid_before_minor: 0 }]
];
const PAY_DATE = '2026-09-25', PERIOD = { period_from: '2026-09-12', period_to: '2026-09-25' };
/* the hand journal of case 10, in minor units, by side: debits wages 751,123 and super expense 90,135; credits PAYG 155,600, super payable 90,135, wages payable 595,523 */
const HAND_DR = [90135, 751123], HAND_CR = [90135, 155600, 595523];

(async () => {
  console.log('\n── pay run post on ' + H.API + ' · run ' + RUN + ' ──');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
    const A = await freshShop(RUN + 'a', 'Pay run A', AU), B = await freshShop(RUN + 'b', 'Pay run B', AU);
    ok(await j('/api/books/enable', { method: 'POST', token: A.token, body: {} }), 'books on');
    const probe = await j('/api/people/' + (await addActor(A, 'Probe Person', 'p')).actor.identity_id + '/pay', { token: A.token });
    if (probe.b && probe.b.available === false) { console.log('SKIP: b957 is not run on this box'); return finish(); }
    const policy = (token, body) => j('/api/entities/policy', { method: 'PATCH', token, body });
    const runBody = (ids, extra) => Object.assign({ pay_date: PAY_DATE, extra_pay_period: false, lines: RUN10.map((one, at) => Object.assign({ person_id: ids[at] }, one[2])) }, extra);
    const preview = (token, ids) => j('/api/people/pay-calc', { method: 'POST', token, body: runBody(ids) });
    const post = (token, ids, basis, extra) => j('/api/people/pay-run', { method: 'POST', token, body: runBody(ids, Object.assign({ ...PERIOD, basis }, extra)) });
    const entries = async () => (await pg.query("SELECT entry_id, posting_date::text AS posting_date FROM journal_entry WHERE entity_id = $1 AND event_type = 'pay_run' AND reverses_entry_id IS NULL", [A.entity])).rows;
    const linesOf = async (entryId) => (await pg.query('SELECT l.dr_minor::bigint AS dr, l.cr_minor::bigint AS cr FROM journal_line l WHERE l.entity_id = $1 AND l.entry_id = $2', [A.entity, entryId])).rows.map((r) => ({ dr: Number(r.dr), cr: Number(r.cr) }));
    const ids = [];
    for (const [name, row] of RUN10) {
      const id = (await addActor(A, 'Run ' + name, 'r' + name.slice(0, 2).toLowerCase())).actor.identity_id;
      ok(await j('/api/people/' + id + '/pay', { method: 'PUT', token: A.token, body: row }), 'save pay ' + name);
      ids.push(id);
    }

    await kase('PR-01', 'payroll_suite off (the default): 409 PAYROLL_SUITE_OFF, nothing posted', async () => {
      const r = await post(A.token, ids, 'a'.repeat(32));
      expect(r.status === 409 && r.b.code === 'PAYROLL_SUITE_OFF', said(r));
      expect((await entries()).length === 0, 'an entry was posted');
    });

    ok(await policy(A.token, { pay_calc_door: 'on', whm_employer_registered: 'on', payroll_suite: 'on' }), 'flags on');
    const shown = await preview(A.token, ids);
    if (shown.status !== 200) { console.log('SKIP: the pay door is not open on this box (' + said(shown) + ')'); return finish(); }
    const basis = shown.b.basis;
    const rawCalc = await H.raw('/api/people/pay-calc', A.token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(runBody(ids)) });
    console.log('     TRIPS pay-calc (x-db-trips): ' + rawCalc.headers.get('x-db-trips'));

    await kase('PR-02', 'HAND CASE 10 posted: one entry, 8,412.58 both sides, dated the pay day, people keyed by employee id', async () => {
      expect(/^[0-9a-f]{32}$/.test(basis), 'preview basis ' + basis);
      const r = await post(A.token, ids, basis);
      expect(r.status === 200 && r.b.ok && r.b.entry_id, said(r));
      const stood = await entries();
      expect(stood.length === 1 && stood[0].posting_date === PAY_DATE, 'entries ' + JSON.stringify(stood));
      const lines = await linesOf(stood[0].entry_id);
      const dr = lines.filter((l) => l.dr).map((l) => l.dr).sort((a, b) => a - b), cr = lines.filter((l) => l.cr).map((l) => l.cr).sort((a, b) => a - b);
      expect(JSON.stringify(dr) === JSON.stringify(HAND_DR) && JSON.stringify(cr) === JSON.stringify(HAND_CR), 'journal dr ' + JSON.stringify(dr) + ' cr ' + JSON.stringify(cr));
      const kept = (await pg.query('SELECT employee_id::text AS id, gross_minor::bigint AS gross FROM pay_run_line WHERE entity_id = $1 AND entry_id = $2 ORDER BY gross_minor', [A.entity, stood[0].entry_id])).rows;
      expect(JSON.stringify(kept.map((r) => r.id).sort()) === JSON.stringify(ids.slice().sort()), 'pay_run_line people ' + JSON.stringify(kept));
      const kit = (await pg.query('SELECT pay_date::text AS pay_date, rate_minor::bigint AS rate, rate_currency, hours_hundredths, earned_minor::bigint AS earned FROM pay_run_line WHERE entity_id = $1 AND entry_id = $2 AND employee_id = $3', [A.entity, stood[0].entry_id, ids[1]])).rows[0];
      expect(kit && kit.pay_date === PAY_DATE && Number(kit.rate) === 2950 && kit.rate_currency === 'AUD' && kit.hours_hundredths === 7600 && Number(kit.earned) === 224200, 'S06a Kit facts ' + JSON.stringify(kit));
      return 'entry ' + r.b.entry_no + ' · Dr ' + dr.join('+') + ' · Cr ' + cr.join('+');
    });

    await kase('PR-03', 'the same run posted again replays the same entry', async () => {
      const first = (await entries())[0].entry_id;
      const r = await post(A.token, ids, basis);
      expect(r.status === 200 && r.b.duplicate === true && String(r.b.entry_id) === String(first), said(r));
      expect((await entries()).length === 1, 'a second entry stands');
    });

    await kase('PR-04', 'tamper: a gross, a line of figures or an employees list sent with the run is refused, nothing posted', async () => {
      const before = (await entries()).length;
      const lineOfFigures = await post(A.token, ids, basis, { lines: RUN10.map((one, at) => ({ person_id: ids[at], gross: 1, withheld: 0 })) });
      const topAmount = await post(A.token, ids, basis, { gross: 1, employees: [{ name: 'X', gross: 1 }] });
      const refusedAt = (r) => r.status === 400 || r.status === 422; /* a line key is the pay door's own 400; an unknown top-level key is the closed schema's 422 */
      expect(refusedAt(lineOfFigures) && refusedAt(topAmount), 'refused ' + lineOfFigures.status + ' ' + topAmount.status);
      expect((await entries()).length === before, 'an entry was posted');
    });

    await kase('PR-05', 'a rate changed between Preview and Post: 409 PAY_RUN_CHANGED; no period or basis: 400', async () => {
      const before = (await entries()).length;
      ok(await j('/api/people/' + ids[1] + '/pay', { method: 'PUT', token: A.token, body: person('hourly', 3000, 'fortnightly', { tax_free_threshold: false, scale: '1' }) }), 'rate change');
      const changed = await post(A.token, ids, basis);
      const later = await j('/api/people/pay-calc', { method: 'POST', token: A.token, body: runBody(ids, { pay_date: '2026-10-09' }) }); /* the variance, while Kit's rate is 30.00: 76 h x 30.00 = 2,280.00 against the last 2,242.00 */
      const noBasis = await j('/api/people/pay-run', { method: 'POST', token: A.token, body: runBody(ids, PERIOD) });
      const noPeriod = await j('/api/people/pay-run', { method: 'POST', token: A.token, body: runBody(ids, { basis }) });
      ok(await j('/api/people/' + ids[1] + '/pay', { method: 'PUT', token: A.token, body: RUN10[1][1] }), 'rate put back'); /* before any expectation, so a red here cannot leave the rate changed for the cases after */
      expect(changed.status === 409 && changed.b.code === 'PAY_RUN_CHANGED', said(changed));
      const kitLine = later.b && later.b.lines && later.b.lines[1];
      expect(kitLine && kitLine.gross_minor === 228000 && kitLine.last && kitLine.last.gross_minor === 224200 && kitLine.last.pay_date === PAY_DATE && kitLine.change && kitLine.change.gross_minor === 3800, 'S04 variance: Kit 2,280.00 against the last 2,242.00 is +38.00: ' + JSON.stringify(kitLine));
      expect([400, 422].includes(noBasis.status) && [400, 422].includes(noPeriod.status), 'missing parts ' + noBasis.status + ' ' + noPeriod.status);
      expect((await entries()).length === before, 'an entry was posted');
    });

    await kase('PR-06', 'approval on: the in-house accountant is held (202, no entry); the owner accepts and one entry stands with the hand lines', async () => {
      const acc = await signIn(await addActor(A, 'Ravi Books', 'ac', { hat: 'manager' }));
      ok(await policy(A.token, { pay_run_owner_approves: 'on' }), 'approval on');
      /* a different pay day so it is a new run (the first run stands) */
      const day2 = { pay_date: '2026-10-09' }, per2 = { period_from: '2026-09-26', period_to: '2026-10-09' };
      const body2 = (basis2) => Object.assign(runBody(ids, Object.assign({ ...per2, basis: basis2 }, day2)));
      const seen = ok(await j('/api/people/pay-calc', { method: 'POST', token: A.token, body: runBody(ids, day2) }), 'preview 2').b;
      const lastGross = [326923, 224200, 200000]; /* the S04 variance against the run posted on the pay day: same pay, so no change, and a last for each */
      expect(seen.lines.every((line, at) => line.last && line.last.pay_date === PAY_DATE && line.last.gross_minor === lastGross[at] && line.change && line.change.gross_minor === 0 && line.change.net_minor === 0), 'variance lines ' + JSON.stringify(seen.lines.map((line) => [line.last, line.change])));
      expect(shown.b.lines.every((line) => line.last === undefined && line.change === undefined), 'a first run has no last and no change');
      const held = await j('/api/people/pay-run', { method: 'POST', token: acc, body: body2(seen.basis) });
      expect(held.status === 202 && held.b.state === 'waiting_accept', 'held ' + said(held));
      expect((await entries()).length === 1, 'the held run posted an entry');
      const own = await j('/api/books-actions/' + held.b.action_id + '/accept', { method: 'POST', token: acc, headers: { 'idempotency-key': RUN + 'x' }, body: { store_id: A.entity, body_hash: held.b.body_hash, total_minor: held.b.total_minor, currency: 'AUD' } });
      expect(own.status === 403 || own.status === 409, "the accountant's own accept answered " + own.status);
      const accepted = await j('/api/books-actions/' + held.b.action_id + '/accept', { method: 'POST', token: A.token, headers: { 'idempotency-key': RUN + 'y' }, body: { store_id: A.entity, body_hash: held.b.body_hash, total_minor: held.b.total_minor, currency: 'AUD' } });
      expect(accepted.status === 200, 'owner accept ' + said(accepted));
      const stood = await entries();
      expect(stood.length === 2, 'entries after accept ' + stood.length);
      const lines = await linesOf(stood.find((e) => e.posting_date === '2026-10-09').entry_id);
      expect(JSON.stringify(lines.filter((l) => l.dr).map((l) => l.dr).sort((a, b) => a - b)) === JSON.stringify(HAND_DR), 'accepted lines ' + JSON.stringify(lines));
    });

    await kase('PR-07', 'an employee seat is refused 403; a person of another shop answers 404, nothing posted', async () => {
      const before = (await entries()).length;
      const emp = await signIn(await addActor(A, 'Eli Employee', 'e'));
      const refused = await post(emp, ids, basis);
      expect(refused.status === 403, 'employee ' + said(refused));
      const stranger = (await addActor(B, 'Bob Other', 'b')).actor.identity_id;
      const other = await post(A.token, [ids[0], ids[1], stranger], basis);
      expect(other.status === 404, 'another shop ' + said(other));
      expect((await entries()).length === before, 'an entry was posted');
    });
    await kase('PR-09', 'how each person is paid, for the pay run sheet: salary or hourly only, no rate; without ?with=basis nothing about people; an employee seat is refused 403', async () => {
      const plain = await j('/api/people/pay-items', { token: A.token });
      expect(plain.status === 200 && plain.b.basis === undefined, 'plain ' + said(plain));
      const asked = await j('/api/people/pay-items?with=basis', { token: A.token });
      expect(asked.status === 200 && JSON.stringify(ids.map((id) => asked.b.basis[id])) === JSON.stringify(['salary', 'hourly', 'hourly']), 'basis ' + said(asked));
      expect(Object.values(asked.b.basis).every((word) => word === 'salary' || word === 'hourly'), 'only the word: ' + JSON.stringify(asked.b.basis));
      const emp = await signIn(await addActor(A, 'Ola Floor', 'ol'));
      const refused = await j('/api/people/pay-items?with=basis', { token: emp });
      expect(refused.status === 403 && !refused.b.basis, 'employee ' + said(refused));
    });

    await kase('PR-08', 'an approved week is paid once: hand case 4 posts, a second run naming the same week is refused', async () => {
      const pat = await addActor(A, 'Pat Hours', 'pa'), patId = pat.actor.identity_id, patToken = await signIn(pat);
      ok(await j('/api/people/' + patId + '/pay', { method: 'PUT', token: A.token, body: person('hourly', 3200, 'weekly', { tax_free_threshold: false }) }), 'pat pay');
      for (const day of ['13', '14', '15', '16']) ok(await j('/api/people/attendance/record', { method: 'POST', token: patToken, body: { work_date: '2026-07-' + day, hours: '7' } }), 'pat day ' + day);
      ok(await j('/api/people/attendance/approve', { method: 'POST', token: A.token, body: { person_id: patId, week_start: '2026-07-13' } }), 'approve week');
      const one = (payDate, per) => ({ pay_date: payDate, extra_pay_period: false, lines: [{ person_id: patId, attendance_weeks: ['2026-07-13'] }], ...per });
      const seen = ok(await j('/api/people/pay-calc', { method: 'POST', token: A.token, body: one('2026-07-24') }), 'preview pat').b;
      expect(JSON.stringify([seen.lines[0].gross_minor, seen.lines[0].withheld_minor, seen.lines[0].super_minor, seen.lines[0].net_minor]) === JSON.stringify([89600, 21500, 10752, 68100]), 'case 4 ' + JSON.stringify(seen.lines[0]));
      const before = (await entries()).length;
      const raw = await H.raw('/api/people/pay-run', A.token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(one('2026-07-24', { period_from: '2026-07-13', period_to: '2026-07-19', basis: seen.basis })) });
      console.log('     TRIPS pay-run (x-db-trips): ' + raw.headers.get('x-db-trips'));
      const first = { status: raw.status, b: await raw.json() };
      expect(first.status === 200 && first.b.ok, said(first));
      const stood = (await entries()).find((e) => e.posting_date === '2026-07-24');
      const lines = await linesOf(stood.entry_id);
      expect(JSON.stringify(lines.filter((l) => l.dr).map((l) => l.dr).sort((a, b) => a - b)) === JSON.stringify([10752, 89600]) && JSON.stringify(lines.filter((l) => l.cr).map((l) => l.cr).sort((a, b) => a - b)) === JSON.stringify([10752, 21500, 68100]), 'case 4 journal ' + JSON.stringify(lines));
      const paid = (await pg.query('SELECT 1 FROM attendance_week_paid WHERE entity_id = $1 AND entry_id = $2', [A.entity, stood.entry_id])).rows.length;
      expect(paid === 1, 'the week link ' + paid);
      const seen2 = ok(await j('/api/people/pay-calc', { method: 'POST', token: A.token, body: one('2026-07-31') }), 'preview 2').b;
      const second = await j('/api/people/pay-run', { method: 'POST', token: A.token, body: one('2026-07-31', { period_from: '2026-07-20', period_to: '2026-07-26', basis: seen2.basis }) });
      expect(second.status === 409 && /ATTENDANCE_WEEK_PAID|already on another pay run/.test(JSON.stringify(second.b)), 'second run ' + said(second));
      expect((await entries()).length === before + 1, 'a second entry stands');
    });
  } finally {
    await pg.end();
  }
  finish();
})().catch((e) => { console.error(e); process.exitCode = 1; });
