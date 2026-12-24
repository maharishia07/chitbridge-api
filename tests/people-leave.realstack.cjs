'use strict';
/**
 * tests/people-leave.realstack.cjs — leave on the REAL stack (Postgres as cb_app with row-level security, the api over HTTP; b968 run on its own test database).
 * CARD 17-people-employees-hr-and-payroll/leave · OWNER cb-people · RISK privacy
 * LV-01 the switch: off (the default) every route answers 409 PAYROLL_SUITE_OFF; only the owner can turn it on
 * LV-02 THE HAND FIGURES (Ana): 3 accruals of 351 = 1,053; 456 asked = 597 after it; approved 597; cancelled 1,053
 * LV-03 seats: a person their own only; a manager who can edit reads and asks but never decides; a viewer and a commenter ask and take back their own and nothing else
 * LV-04 another shop's person, request and type answer like unknown ones
 * LV-05 below zero is refused unless accepted; a type with no balance is never short; an overlap is refused; an adjustment is saved once
 * LV-06 races, each run several times: two yeses, two approvals against one balance, two overlapping requests, withdraw against approve, two cancels
 * LV-07 raw cb_app: no approved insert, no illegal move, no edit or delete of a row, no self-decision, no entry against another shop's request, nothing without a binding
 * Run: node tests/people-leave.realstack.cjs (api on cb_local with b968 applied)
 */
const { Pool } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'lvx' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const LEAVE = '/api/people/leave';
const OWNER_DB = process.env.TRUTH_DB || 'postgres://postgres:cblocal@127.0.0.1:55432/cb_local';
const APP_DB = OWNER_DB.replace(/\/\/[^@]+@/, '//cb_app:cbapp@');
const get = (token, path) => j(LEAVE + path, { token });
const post = (token, path, body) => j(LEAVE + path, { method: 'POST', token, body });
const said = (reply) => reply.status + ' ' + JSON.stringify(reply.b).slice(0, 200);
const is = (reply, status, code) => expect(reply.status === status && (!code || reply.b.code === code), 'wanted ' + status + ' ' + (code || '') + ', got ' + said(reply));
const annual = (reply) => reply.b.balances.find((type) => type.type_key === 'annual');

async function addPerson(shop, name, tag, access) {
  const made = ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: name, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: 'editor', ...(access || {}) } }), 'add ' + name).b;
  const token = ok(await j('/api/actors/login', { method: 'POST', body: { username: made.actor.login_format, otp: H.ENTITY_OTP } }), 'sign-in ' + name).b.token;
  return { id: made.actor.identity_id, token };
}

(async () => {
  console.log('\n── leave on ' + H.API + ' · run ' + RUN + ' ──');
  const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
  const shop = await freshShop(RUN + 'a', 'Leave A', AU), other = await freshShop(RUN + 'b', 'Leave B', AU);
  const ana = await addPerson(shop, 'Ana', 'a'), bo = await addPerson(shop, 'Bo', 'b');
  const mia = await addPerson(shop, 'Mia', 'm', { hat: 'manager' });
  const vic = await addPerson(shop, 'Vic', 'v', { access_level: 'viewer', hat: 'view_only' }), col = await addPerson(shop, 'Col', 'c', { access_level: 'commenter' });
  const zed = await addPerson(other, 'Zed', 'z');
  const admin = new Pool({ connectionString: OWNER_DB, max: 2 }), app = new Pool({ connectionString: APP_DB, max: 2 });
  const shopId = (await admin.query('SELECT parent_entity_id AS id FROM identities WHERE identity_id = $1', [ana.id])).rows[0].id;
  const otherId = (await admin.query('SELECT parent_entity_id AS id FROM identities WHERE identity_id = $1', [zed.id])).rows[0].id;
  const switchOn = (token) => j('/api/entities/policy', { method: 'PATCH', token, body: { payroll_suite: 'on' } });
  let day = 0; /* each case asks for its own days, so no case meets another's */
  const nextDay = () => new Date(Date.parse('2027-03-01T00:00:00Z') + day++ * 86400000).toISOString().slice(0, 10);
  const asked = (more) => { const on = nextDay(); return { type_key: 'annual', from_day: on, to_day: on, minutes: 456, ...more }; };
  const adjust = (personId, minutes, ref) => post(shop.token, '/adjust', { person_id: personId, type_key: 'annual', minutes, effective_on: '2026-01-01', note: 'Opening balance', client_ref: ref });
  const minutesOf = async (person) => annual(ok(await get(shop.token, '?person_id=' + person.id), 'read')).minutes;
  const writes = [['/approve', { request_id: ana.id }], ['/decline', { request_id: ana.id, note: 'no' }], ['/cancel', { request_id: ana.id }], ['/adjust', { person_id: bo.id, type_key: 'annual', minutes: 60, effective_on: '2026-01-01', note: 'x', client_ref: 'seat-test-1' }]];

  await kase('LV-01', 'off by default: every route says so; only the owner turns it on', async () => {
    for (const path of ['', '/types', '/requests']) is(await get(shop.token, path), 409, 'PAYROLL_SUITE_OFF');
    for (const [path, body] of writes.concat([['/request', asked()], ['/withdraw', { request_id: ana.id }]])) is(await post(shop.token, path, body), 409, 'PAYROLL_SUITE_OFF');
    for (const path of ['/request', '/withdraw']) is(await post(vic.token, path, path === '/request' ? asked() : { request_id: ana.id }), 409, 'PAYROLL_SUITE_OFF');
    is(await j(LEAVE + '/types/annual', { method: 'PUT', token: shop.token, body: { label: 'X' } }), 409, 'PAYROLL_SUITE_OFF');
    is(await switchOn(mia.token), 403);
    ok(await switchOn(shop.token), 'switch on'); ok(await switchOn(other.token), 'switch on, other shop');
    ok(await get(shop.token, '/types'), 'types after the switch');
  });

  await kase('LV-02', 'the hand figures: 1,053 · 597 after the request · 597 approved · 1,053 cancelled', async () => {
    for (const on of ['2026-07-10', '2026-07-24', '2026-08-07']) await admin.query("INSERT INTO leave_entry (entity_id, person_id, type_key, kind, minutes, effective_on, recorded_by) VALUES ($1, $2, 'annual', 'accrual', 351, $3, $1)", [shopId, ana.id, on]);
    expect(annual(ok(await get(ana.token, ''), 'own')).minutes === 1053, 'not 1,053');
    const wanted = asked();
    const request = ok(await post(ana.token, '/request', wanted), 'ask').b.request;
    const waiting = annual(await get(ana.token, ''));
    expect(waiting.minutes === 1053 && waiting.pending_minutes === 456 && waiting.after_pending === 597, JSON.stringify(waiting));
    const queue = ok(await get(shop.token, '/requests'), 'queue').b.requests;
    expect(queue.length === 1 && queue[0].id === request.id && queue[0].person_name === 'Ana', 'queue ' + JSON.stringify(queue).slice(0, 200));
    const yes = ok(await post(shop.token, '/approve', { request_id: request.id }), 'approve').b;
    expect(yes.balance_minutes === 597 && yes.request.state === 'approved' && yes.open_jobs === 0, JSON.stringify(yes).slice(0, 200));
    expect(await minutesOf(ana) === 597, 'not 597 once approved');
    is(await post(ana.token, '/request', wanted), 409, 'LEAVE_OVERLAP');
    expect(await minutesOf(ana) === 597 && annual(await get(ana.token, '')).pending_minutes === 0, 'a refused ask moved the balance');
    const back = ok(await post(shop.token, '/cancel', { request_id: request.id }), 'cancel').b;
    expect(back.balance_minutes === 1053 && await minutesOf(ana) === 1053, 'not 1,053 once cancelled');
    is(await post(shop.token, '/approve', { request_id: request.id }), 409, 'LEAVE_ALREADY_DECIDED');
    const no = ok(await post(ana.token, '/request', asked()), 'ask again').b.request;
    is(await post(shop.token, '/decline', { request_id: no.id }), 400, 'LEAVE_INPUT_INVALID');
    expect(ok(await post(shop.token, '/decline', { request_id: no.id, note: 'Stocktake' }), 'decline').b.request.decision_note === 'Stocktake' && await minutesOf(ana) === 1053, 'a no moves nothing');
  });

  await kase('LV-03', 'seats: own only; a manager never decides; a viewer and a commenter ask and take back their own', async () => {
    is(await get(bo.token, '?person_id=' + ana.id), 403, 'LEAVE_NOT_YOURS');
    is(await get(bo.token, '/requests'), 403, 'LEAVE_SEAT');
    is(await post(bo.token, '/request', asked({ person_id: ana.id })), 403, 'LEAVE_NOT_YOURS');
    expect(!JSON.stringify((await get(bo.token, '')).b).includes(ana.id), "Bo's answer names Ana");
    ok(await get(mia.token, '?person_id=' + ana.id), 'a manager who can edit reads');
    const queue = ok(await get(mia.token, '/requests'), 'and sees the queue').b; expect(queue.may.decide.ok === false && /owner/.test(queue.may.decide.why), 'the manager is told who decides: ' + JSON.stringify(queue.may));
    for (const path of ['/requests', '?person_id=' + ana.id]) expect((await get(shop.token, path)).b.may.decide.ok === true, 'the owner may decide: ' + path);
    for (const person of [bo, mia]) for (const [path, body] of writes) is(await post(person.token, path, body), 403, 'LEAVE_SEAT');
    is(await post(mia.token, '/adjust', { person_id: mia.id, type_key: 'annual', minutes: 6000, effective_on: '2026-01-01', note: 'me', client_ref: 'self-raise-1' }), 403, 'LEAVE_SEAT');
    for (const person of [vic, col]) {
      const mine = await post(person.token, '/request', asked()); is(mine, 201);
      is(await post(person.token, '/request', asked({ person_id: ana.id })), 403, 'LEAVE_NOT_YOURS');
      ok(await post(person.token, '/withdraw', { request_id: mine.b.request.id }), 'take back');
      for (const [path, body] of writes) is(await post(person.token, path, body), 403);
      is(await j(LEAVE + '/types/annual', { method: 'PUT', token: person.token, body: { label: 'Mine' } }), 403);
    }
    const hers = ok(await post(ana.token, '/request', asked()), 'ana asks').b.request;
    is(await post(bo.token, '/withdraw', { request_id: hers.id }), 404, 'NOT_FOUND');
    is(await post(vic.token, '/withdraw', { request_id: hers.id }), 404, 'NOT_FOUND');
    ok(await post(ana.token, '/withdraw', { request_id: hers.id }), 'her own'); is(await post(ana.token, '/withdraw', { request_id: hers.id }), 409, 'LEAVE_ALREADY_DECIDED');
    is(await get(null, ''), 401); is(await get(shop.token, ''), 404, 'NOT_FOUND');
  });

  await kase('LV-04', "another shop's person, request and type are unknown", async () => {
    const theirs = ok(await post(zed.token, '/request', asked()), 'zed asks').b.request;
    ok(await j(LEAVE + '/types/study', { method: 'PUT', token: other.token, body: { label: 'Study' } }), 'their type');
    is(await get(shop.token, '?person_id=' + zed.id), 404, 'NOT_FOUND');
    is(await post(shop.token, '/request', asked({ person_id: zed.id })), 404, 'NOT_FOUND');
    is(await adjust(zed.id, 60, 'cross-shop-1'), 404, 'NOT_FOUND');
    for (const path of ['/approve', '/cancel']) is(await post(shop.token, path, { request_id: theirs.id }), 404, 'NOT_FOUND');
    is(await post(shop.token, '/decline', { request_id: theirs.id, note: 'x' }), 404, 'NOT_FOUND');
    is(await post(ana.token, '/request', asked({ type_key: 'study' })), 404, 'LEAVE_TYPE_UNKNOWN');
    expect(!JSON.stringify(ok(await get(shop.token, '/types'), 'types').b).includes('study'), 'their type is listed here');
  });

  await kase('LV-05', 'below zero needs a yes in words; no-balance types never short; overlap and a repeated change refused', async () => {
    const first = ok(await post(bo.token, '/request', asked()), 'bo asks').b.request;
    is(await post(shop.token, '/cancel', { request_id: first.id }), 409, 'LEAVE_STILL_WAITING');
    is(await post(shop.token, '/approve', { request_id: first.id }), 409, 'LEAVE_BALANCE_SHORT');
    is(await post(shop.token, '/approve', { request_id: first.id, accept_short: 'yes' }), 400, 'LEAVE_INPUT_INVALID');
    expect(ok(await post(shop.token, '/approve', { request_id: first.id, accept_short: true }), 'accepted').b.balance_minutes === -456, 'not -456');
    is(await post(bo.token, '/request', { type_key: 'unpaid', from_day: first.from_day, to_day: first.to_day, minutes: 60 }), 409, 'LEAVE_OVERLAP');
    const unpaid = ok(await post(bo.token, '/request', asked({ type_key: 'unpaid' })), 'unpaid').b.request;
    const yes = ok(await post(shop.token, '/approve', { request_id: unpaid.id }), 'unpaid yes').b;
    expect(yes.balance_minutes === null && await minutesOf(bo) === -456, 'unpaid moved a balance');
    ok(await post(shop.token, '/cancel', { request_id: unpaid.id }), 'unpaid cancelled');
    is(await adjust(bo.id, 456, 'bo-opening-1'), 201); is(await adjust(bo.id, 456, 'bo-opening-1'), 409, 'LEAVE_ADJUST_REPEAT');
    is(await adjust(bo.id, 60, 'bo-opening-1'), 409, 'LEAVE_REF_USED'); is(await adjust(ana.id, 456, 'bo-opening-1'), 409, 'LEAVE_REF_USED');
    expect(await minutesOf(bo) === 0, 'the change counted twice');
    /* a type with its balance switched off still records what was taken; a correction dated ahead counts before a yes */
    const sick = async () => ok(await get(shop.token, '?person_id=' + bo.id), 'read').b.balances.find((type) => type.type_key === 'personal').minutes;
    const track = (to) => j(LEAVE + '/types/personal', { method: 'PUT', token: shop.token, body: { tracks_balance: to } });
    const change = (minutes, effective_on, client_ref) => post(shop.token, '/adjust', { person_id: bo.id, type_key: 'personal', minutes, effective_on, note: 'Opening', client_ref });
    ok(await track(false), 'untracked');
    const off = ok(await post(bo.token, '/request', asked({ type_key: 'personal' })), 'sick').b.request;
    expect(ok(await post(shop.token, '/approve', { request_id: off.id }), 'sick yes').b.balance_minutes === null, 'untracked shows a balance');
    ok(await track(true), 'tracked again');
    expect(await sick() === -456, 'leave taken while untracked was forgotten');
    is(await change(1056, '2026-01-01', 'bo-sick-open'), 201);
    is(await change(-600, '2030-01-01', 'bo-sick-ahead'), 201);
    const short = ok(await post(bo.token, '/request', asked({ type_key: 'personal' })), 'sick again').b.request;
    is(await post(shop.token, '/approve', { request_id: short.id }), 409, 'LEAVE_BALANCE_SHORT');
    expect(await sick() === 600, 'a refused yes moved the balance');
    ok(await post(bo.token, '/withdraw', { request_id: short.id }), 'tidy');
    is(await post(bo.token, '/request', asked({ from_day: '2027-02-30' })), 400, 'LEAVE_INPUT_INVALID');
    is(await post(bo.token, '/request', { ...asked(), reason: 'flu' }), 422, 'INVALID_INPUT');
  });

  await kase('LV-06', 'races: one yes, one balance, one request, one reversal', async () => {
    const tally = (replies) => replies.map((reply) => reply.status).sort().join();
    for (let round = 0; round < 5; round++) {
      const one = ok(await post(ana.token, '/request', asked()), 'ask').b.request;
      const twice = await Promise.all([1, 2].map(() => post(shop.token, '/approve', { request_id: one.id, accept_short: true })));
      expect(tally(twice) === '200,409', 'two yeses ' + tally(twice));
      const undo = await Promise.all([1, 2].map(() => post(shop.token, '/cancel', { request_id: one.id })));
      expect(tally(undo) === '200,409' && await minutesOf(ana) === 1053, 'two cancels ' + tally(undo));
      const same = asked();
      const both = await Promise.all([1, 2].map(() => post(ana.token, '/request', same)));
      expect(tally(both) === '201,409', 'two overlapping requests ' + tally(both));
      const kept = both.find((reply) => reply.status === 201).b.request;
      const duel = await Promise.all([post(ana.token, '/withdraw', { request_id: kept.id }), post(shop.token, '/approve', { request_id: kept.id })]);
      expect(tally(duel) === '200,409', 'withdraw against approve ' + tally(duel));
      if (duel[1].status === 200) ok(await post(shop.token, '/cancel', { request_id: kept.id }), 'put back');
      const pair = [ok(await post(ana.token, '/request', asked({ minutes: 600 })), 'a').b.request, ok(await post(ana.token, '/request', asked({ minutes: 600 })), 'b').b.request];
      const spend = await Promise.all(pair.map((item) => post(shop.token, '/approve', { request_id: item.id })));
      expect(tally(spend) === '200,409' && await minutesOf(ana) === 453, 'two approvals against one balance ' + tally(spend));
      for (const [at, item] of pair.entries()) ok(await post(shop.token, spend[at].status === 200 ? '/cancel' : '/decline', spend[at].status === 200 ? { request_id: item.id } : { request_id: item.id, note: 'race' }), 'tidy');
    }
  });

  await kase('LV-07', 'raw cb_app: the database refuses what the routes refuse', async () => {
    const live = ok(await post(ana.token, '/request', asked()), 'a live one').b.request, declined = ok(await post(ana.token, '/request', asked()), 'one to decline').b.request;
    ok(await post(shop.token, '/decline', { request_id: declined.id, note: 'x' }), 'declined');
    const bound = async (entity, sql, params) => { const conn = await app.connect(); try { await conn.query('BEGIN'); if (entity) await conn.query("SELECT set_config('app.current_entity', $1, true)", [entity]); return await conn.query(sql, params); } finally { await conn.query('ROLLBACK'); conn.release(); } };
    const refused = async (what, codes, entity, sql, params) => { let code = 'allowed'; try { await bound(entity, sql, params); } catch (error) { code = error.code; } expect(codes.includes(code), what + ': ' + code); };
    const NEW = 'INSERT INTO leave_request (entity_id, person_id, type_key, from_day, to_day, minutes, requested_by, state, decided_by, decided_at) VALUES ';
    await refused('an approved insert', ['23514'], shopId, NEW + "($1, $2, 'annual', '2028-01-03', '2028-01-03', 60, $1, 'approved', $1, now())", [shopId, ana.id]);
    await refused('declined to approved', ['23514'], shopId, "UPDATE leave_request SET state = 'approved' WHERE id = $1", [declined.id]);
    await refused('a self-decision', ['23514'], shopId, "UPDATE leave_request SET state = 'approved', decided_by = person_id, decided_at = now() WHERE id = $1", [live.id]);
    await refused('editing the minutes', ['42501'], shopId, 'UPDATE leave_request SET minutes = 1 WHERE id = $1', [live.id]);
    await refused('editing an entry', ['42501'], shopId, 'UPDATE leave_entry SET minutes = 1 WHERE person_id = $1', [ana.id]);
    await refused('deleting an entry', ['42501'], shopId, 'DELETE FROM leave_entry WHERE person_id = $1', [ana.id]);
    await refused('a self-adjustment', ['23514'], shopId, "INSERT INTO leave_entry (entity_id, person_id, type_key, kind, minutes, effective_on, note, client_ref, recorded_by) VALUES ($1, $2, 'annual', 'adjustment', 60, '2026-01-01', 'x', 'raw-self-1', $2)", [shopId, ana.id]);
    await refused("an entry on another shop's request", ['23503', '23514'], otherId, "INSERT INTO leave_entry (entity_id, person_id, type_key, kind, minutes, effective_on, request_id, recorded_by) VALUES ($1, $2, 'annual', 'taken', -60, '2026-01-01', $3, $1)", [otherId, ana.id, live.id]);
    const ENTRY = "INSERT INTO leave_entry (entity_id, person_id, type_key, kind, minutes, effective_on, request_id, reverses_entry_id, recorded_by) VALUES ($1, $2, $3, $4, $5, '2026-01-01', $6, $7, $1)";
    const seeded = (await admin.query("SELECT id FROM leave_entry WHERE person_id = $1 AND kind = 'accrual' LIMIT 1", [ana.id])).rows[0].id;
    const undone = (await admin.query("SELECT id, minutes, request_id FROM leave_entry WHERE person_id = $1 AND kind = 'reversal' LIMIT 1", [ana.id])).rows[0];
    await bound(shopId, ENTRY, [shopId, ana.id, 'annual', 'taken', -456, live.id, null]); /* the honest row is allowed, so the refusals below are the guard's */
    await bound(shopId, ENTRY, [shopId, ana.id, 'annual', 'reversal', -351, null, seeded]);
    await refused('taken: other minutes than asked', ['23514'], shopId, ENTRY, [shopId, ana.id, 'annual', 'taken', -99999, live.id, null]);
    await refused('taken: another type', ['23514'], shopId, ENTRY, [shopId, ana.id, 'personal', 'taken', -456, live.id, null]);
    await refused('taken: a declined request', ['23514'], shopId, ENTRY, [shopId, ana.id, 'annual', 'taken', -456, declined.id, null]);
    await refused('reversal: other minutes', ['23514'], shopId, ENTRY, [shopId, ana.id, 'annual', 'reversal', 5, null, seeded]);
    await refused('reversal: another type', ['23514'], shopId, ENTRY, [shopId, ana.id, 'personal', 'reversal', -351, null, seeded]);
    await refused('reversal of a reversal', ['23514'], shopId, ENTRY, [shopId, ana.id, 'annual', 'reversal', -undone.minutes, undone.request_id, undone.id]);
    await refused("a row in another shop's name", ['42501'], shopId, NEW + "($1, $2, 'annual', '2028-01-03', '2028-01-03', 60, $1, 'pending', NULL, NULL)", [otherId, zed.id]);
    for (const table of ['leave_type', 'leave_request', 'leave_entry']) {
      expect((await bound(null, 'SELECT 1 FROM ' + table)).rows.length === 0, table + ' read with no binding');
      expect((await bound(shopId, 'SELECT 1 FROM ' + table + ' WHERE entity_id = $1', [otherId])).rows.length === 0, table + " read across shops");
    }
  });

  await admin.end(); await app.end();
  finish();
})().catch((error) => { console.error(error); process.exit(1); });
