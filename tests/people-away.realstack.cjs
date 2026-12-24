'use strict';
/**
 * tests/people-away.realstack.cjs — approved leave counts as away, on the REAL stack (Postgres as cb_app with row-level security, the api over HTTP; b968 run on its own test database).
 * CARD 17-people-employees-hr-and-payroll/leave · OWNER cb-people · RISK privacy
 * AW-01 switched off with the tables there: approved leave for today changes nothing on any reader
 * AW-02 Ana on approved leave today: the People list and the Home card say away, a colleague is told no more; Bo (tomorrow), Cy (waiting) and the other shop are not away
 * AW-03 the suggestion and the auto-assign door skip Ana: least loaded gives Bo; the default goes to her cover, and to the pool when the cover is on leave too
 * AW-04 HAND: 4,560 minutes; ten days of 456 approved = 0; back early: cancelled = 4,560, four days entered again and approved = 2,736, and she is on again
 * Run: node tests/people-away.realstack.cjs (api on cb_local with b968 applied)
 */
const { Pool } = require('pg');
const crypto = require('crypto');
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const OWNER_DB = process.env.TRUTH_DB || 'postgres://postgres:cblocal@127.0.0.1:55432/cb_local';
process.env.DATABASE_URL = OWNER_DB.replace(/\/\/[^@]+@/, '//cb_app:cbapp@'); /* the auto door runs here as cb_app, on the database the api uses */
const { autoAssign } = require('../lib/auto-assign');
const clock = require('../lib/shop-clock');
const RUN = 'awx' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const key = (tag) => ('k' + tag + RUN.slice(-6)).slice(0, 12);
const LEAVE = '/api/people/leave';
const post = (token, path, body) => j(LEAVE + path, { method: 'POST', token, body });
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
const dayAt = (shift) => clock.bizDay(new Date(Date.now() + shift * 86400000), 'Australia/Sydney');

async function addPerson(shop, name, tag) {
  const made = ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: name, actor_key: key(tag), email: key(tag) + '@test.chitbridge', access_level: 'editor' } }), 'add ' + name).b;
  const token = ok(await j('/api/actors/login', { method: 'POST', body: { username: made.actor.login_format, otp: H.ENTITY_OTP } }), 'sign-in ' + name).b.token;
  return { id: made.actor.identity_id, token };
}

(async () => {
  console.log('\n── away on approved leave · ' + H.API + ' · run ' + RUN + ' ──');
  const shop = await freshShop(RUN + 'a', 'Away A', AU), other = await freshShop(RUN + 'b', 'Away B', AU);
  const ana = await addPerson(shop, 'Ana', 'a'), bo = await addPerson(shop, 'Bo', 'b'), cy = await addPerson(shop, 'Cy', 'c');
  const zed = await addPerson(other, 'Zed', 'z');
  const admin = new Pool({ connectionString: OWNER_DB, max: 2 });
  const shopId = (await admin.query('SELECT parent_entity_id AS id FROM identities WHERE identity_id = $1', [ana.id])).rows[0].id;
  const suite = (token, to) => j('/api/entities/policy', { method: 'PATCH', token, body: { payroll_suite: to } });
  const ask = async (owner, person, from, to, minutes) => ok(await post(owner.token, '/request', { person_id: person.id, type_key: 'annual', from_day: from, to_day: to, minutes: minutes || 456 }), 'ask').b.request.id;
  const approve = async (owner, id) => ok(await post(owner.token, '/approve', { request_id: id, accept_short: true }), 'approve').b;
  const seenBy = async (token, person) => ok(await j('/api/people', { token }), 'people').b.people.find((item) => item.id === person.id);
  const card = async () => ok(await j('/api/facts/people', { token: shop.token }), 'home card').b.figures;
  const suggested = async () => ok(await j('/api/actors?for=task', { token: shop.token }), 'actors').b;
  const mode = (to, person) => admin.query(`INSERT INTO entity_actor_settings (entity_id, assignment_model, auto_assign_mode, default_assignee_actor_id, default_max_tasks) VALUES ($1, 'both', $2, $3, 10)
    ON CONFLICT (entity_id) DO UPDATE SET auto_assign_mode = $2, default_assignee_actor_id = $3`, [shopId, to, person ? person.id : null]);
  /** a task that arrives and goes through the auto door → who holds it (null: the pool) */
  const arrives = async () => {
    const chit = crypto.randomUUID();
    await admin.query("INSERT INTO chit_header (chit_id, entity_id, sender_entity_id, sender_entity_bridge_id, sender_entity_display_name, direction, role) SELECT $1, identity_id, identity_id, bridge_id, display_name, 'received', 'Act' FROM identities WHERE identity_id = $2", [chit, shopId]);
    await admin.query("INSERT INTO chit_status (chit_id, entity_id, current_status, direction) VALUES ($1, $2, 'delivered', 'received')", [chit, shopId]);
    return autoAssign(shopId, chit, 'task');
  };
  ok(await suite(shop.token, 'on'), 'on'); ok(await suite(other.token, 'on'), 'on, other');
  const hers = await ask(shop, ana, dayAt(0), dayAt(0));
  await approve(shop, hers);
  await approve(shop, await ask(shop, bo, dayAt(1), dayAt(1)));
  await ask(shop, cy, dayAt(0), dayAt(0));
  await approve(other, await ask(other, zed, dayAt(0), dayAt(0)));

  await kase('AW-01', 'switched off, with approved leave in the tables: every reader answers as before', async () => {
    ok(await suite(shop.token, 'off'), 'off');
    expect((await seenBy(shop.token, ana)).state === 'on', 'People');
    expect(JSON.stringify(await card()) === JSON.stringify({ total: 3, at_work: 3, away: 0, off: 0 }), 'Home ' + JSON.stringify(await card()));
    await mode('default_assignee', ana); expect((await arrives()) === ana.id, 'the default still gets the work');
    await admin.query('UPDATE identities SET current_task_count = 0 WHERE parent_entity_id = $1', [shopId]);
    ok(await suite(shop.token, 'on'), 'on');
  });

  await kase('AW-02', 'on approved leave today: away on the People list and the Home card, and a colleague is told no more', async () => {
    const owners = await seenBy(shop.token, ana), colleagues = await seenBy(bo.token, ana);
    expect(owners.state === 'away' && owners.away === null && owners.may.away.ok === false && /call off the leave/.test(owners.may.away.why), JSON.stringify(owners));
    expect(colleagues.state === 'away' && colleagues.away === null && !/leave|annual/i.test(JSON.stringify(colleagues)), JSON.stringify(colleagues));
    expect((await seenBy(shop.token, bo)).state === 'on' && (await seenBy(shop.token, cy)).state === 'on', 'tomorrow, or only asked, is not away');
    expect(JSON.stringify(await card()) === JSON.stringify({ total: 3, at_work: 2, away: 1, off: 0 }), 'Home ' + JSON.stringify(await card()));
  });

  await kase('AW-03', 'the suggestion and the auto-assign door skip them: the next free person, their cover, else the pool', async () => {
    const list = await suggested();
    expect(list.actors.length === 3 && list.actors.find((item) => item.identity_id === ana.id).break_status === 'active', 'the list keeps every person and their own break state');
    expect(!list.actors.some((item) => item.identity_id === ana.id && item.suggested), 'Ana is suggested');
    await mode('least_loaded', null);
    const got = [await arrives(), await arrives()];
    expect(got.every(Boolean) && !got.includes(ana.id), 'least loaded gave ' + got);
    await mode('default_assignee', ana); expect((await arrives()) === null, 'no cover: the pool');
    ok(await j('/api/actors/' + ana.id + '/delegate', { method: 'PUT', token: shop.token, body: { delegate_actor_id: bo.id } }), 'cover');
    expect((await arrives()) === bo.id, 'her cover');
    await approve(shop, await ask(shop, bo, dayAt(0), dayAt(0)));
    expect((await arrives()) === null, 'the cover is on leave too: the pool');
  });

  await kase('AW-04', 'HAND back early: 4,560 · ten days approved 0 · cancelled 4,560 · four days entered again 2,736, and on again', async () => {
    ok(await post(shop.token, '/cancel', { request_id: hers }), 'the first day goes');
    ok(await post(shop.token, '/adjust', { person_id: ana.id, type_key: 'annual', minutes: 4560, effective_on: '2026-01-01', note: 'Opening balance', client_ref: 'opening-ana' }), 'opening');
    const ten = await ask(shop, ana, dayAt(-4), dayAt(5), 4560);
    expect((await approve(shop, ten)).balance_minutes === 0, 'ten days');
    expect((await seenBy(shop.token, ana)).state === 'away', 'away');
    expect(ok(await post(shop.token, '/cancel', { request_id: ten }), 'cancel').b.balance_minutes === 4560, 'cancelled');
    expect((await approve(shop, await ask(shop, ana, dayAt(-4), dayAt(-1), 1824))).balance_minutes === 2736, 'four days');
    expect((await seenBy(shop.token, ana)).state === 'on', 'on again');
  });
  await admin.end();
  await finish();
})().catch((e) => { console.error(e); process.exitCode = 1; });
