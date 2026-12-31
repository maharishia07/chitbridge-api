'use strict';
const { shopToday } = require('./lib/shop-day.cjs');
/**
 * tests/pay-run-money-seats.realstack.cjs — WHO may say whose money was paid on a pay run, and who may name people or take a run back. REAL Postgres, REAL sign-in (signed tokens). OWNER cb-people · RISK money
 *   POST /api/books/pay-runs/:run_id/money: the owner and the shop's accountant (the whole business) 200; a person without the pay seat, a branch manager, an outside accountant (seat and firm owner) 403; another shop 404, as an unknown run.
 *   Naming people on the event, prepared-action and batch doors: the same refusals. A refused call leaves no money row.
 * Run: DATABASE_URL=postgres://cb_app:...@<sit host>:5432/... node tests/pay-run-money-seats.realstack.cjs   (SIT or CI only)
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'payseats_realauth_secret_at_least_32_chars_padding';
const path = require('path');
const express = require('express');
const jsonWebToken = require('jsonwebtoken');
const API = path.join(__dirname, '..');
const net = require(path.join(API, 'src', 'services', 'network'));
/* the trip counter counts a transaction once, so the statements really sent are counted at the driver: wrapped before the first connection, which keeps its own hold of this function */
const Driver = require(require.resolve('pg', { paths: [API] })).Client;
const plainQuery = Driver.prototype.query;
let sent = null;
Driver.prototype.query = function (statement, ...rest) { if (sent) sent.push(String((statement && statement.text) || statement)); return plainQuery.call(this, statement, ...rest); };
const { query, withEntity } = require(path.join(API, 'db'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 500) : '')); } };
const RUN = 'ps' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const KIT = '11111111-1111-4111-8111-111111111111';
const said = (r) => r.status + ' ' + JSON.stringify(r.body).slice(0, 240);

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name`, [bridgeId, 'PaySeat ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function join(parent, member) {
  const asked = await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node);
  await net.approve({ edgeId: asked.id }, member.node);
}
const tokenFor = (claims) => jsonWebToken.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const ownerToken = (biz) => tokenFor({ identity_id: biz.id, identity_type: 'entity', bridge_id: biz.bridgeId, display_name: biz.name });
/* hat 'manager' is what makes a person a manager (lib/owner isManager); 'act' is staff */
async function person(biz, tag, level, whole, costs, hat) {
  const { rows: [row] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, $5, $6, $7, $8) RETURNING identity_id, display_name`, [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), level, whole, costs, hat || 'act']);
  return tokenFor({ identity_id: row.identity_id, identity_type: 'actor', bridge_id: biz.bridgeId, display_name: row.display_name, parent_entity_id: biz.id });
}
let base = '', n = 0;
async function call(token, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'idempotency-key': RUN + '-' + ++n };
  if (o.member) headers['x-books-for'] = o.member;
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body, trips: Number(res.headers.get('x-db-trips')), cache: res.headers.get('cache-control') };
}

async function main() {
  const M = await business('m'), OTHER = await business('o'), FIRM = await business('f'), BRANCH = await business('b');
  await join(FIRM, M);
  await join(M, BRANCH); /* a shop with a branch under it: a manager without the whole business is a branch manager */
  const app = express();
  app.use(express.json());
  process.env.CB_TRIPS = '1'; /* the one counter of database round trips answers X-DB-Trips */
  app.use(require(path.join(API, 'lib', 'trips')).middleware());
  app.use(require(path.join(API, 'middleware', 'books-grant')).refuseElsewhere);
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-events-batch.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-pay-runs.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  app.use('/api/books-actions', require(path.join(API, 'routes', 'books-actions.js')));
  app.use((err, req, res, next) => require(path.join(API, 'lib', 'problem')).fromError(req, res, err)); /* as server.js answers a thrown refusal */
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const owner = ownerToken(M), otherOwner = ownerToken(OTHER);
    for (const shop of [M, OTHER]) await withEntity(shop.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, shop.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, shop.id));
    const enabled = [await call(owner, 'POST', '/api/books/enable', { body: {} }), await call(otherOwner, 'POST', '/api/books/enable', { body: {} })];
    const grant = await call(owner, 'POST', '/api/books-grants', { body: { grantee: FIRM.id, preset: 'adviser', posting: 'owner_approves', purpose: 'accountant of the books', consent: true } });
    ok('0 both shops have the books on and the shop grants a firm its accountant', enabled.every((r) => r.status === 200) && grant.status === 201, JSON.stringify([enabled.map(said), said(grant)]));

    const day = shopToday();
    const event = (who, body) => call(who, 'POST', '/api/books/events', { body: Object.assign({ date: day, client_ref: RUN + '-e' + ++n }, body) });
    const run = await event(owner, { kind: 'pay_run', class: 'wages', period_from: day, period_to: day, employees: [{ name: 'Kit Lowen', employee_id: KIT, gross_minor: 10000, withheld_minor: 0, super_minor: 0 }] });
    const money = await event(owner, { kind: 'staff_payment', pays: 'net_wages', amount_minor: 10000, paid_from: 'bank' });
    ok('1 a run of 100.00 and a payment naming nobody are posted', run.status === 201 || run.status === 200, said(run) + ' / ' + said(money));
    const runId = run.body.entry_id, paymentId = money.body.entry_id;
    const people = [{ person: KIT, amount_minor: 100 }];
    const route = '/api/books/pay-runs/' + runId + '/money';
    const rows = async () => (await withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM pay_run_money WHERE entity_id = $1', [M.id]))).rows[0].n;
    const say = (who, opts) => call(who, 'POST', route, Object.assign({ body: { payment_entry_id: paymentId, people, client_ref: RUN + '-m' + ++n } }, opts || {}));

    const refused = [
      ['a viewer', await person(M, 'v', 'viewer', false, false)], ['a commenter who sees costs', await person(M, 'c', 'commenter', true, true)],
      ['a counter seat (editor without the whole business)', await person(M, 't', 'editor', false, false)], ['a branch manager', await person(M, 'g', 'editor', false, true, 'manager')]
    ];
    const firmStaff = await person(FIRM, 'a', 'editor', true, true, 'manager'); /* a manager at home: the pay seat read on its own would let them through */
    const outside = [['the firm\'s accountant', firmStaff], ['the firm\'s owner', ownerToken(FIRM)]];
    for (const [name, who] of refused) { const r = await say(who); ok('2 ' + name + ' is refused 403 on the pay run money', r.status === 403, said(r)); }
    for (const [name, who] of outside) { const r = await say(who, { member: M.id }); ok('3 ' + name + ', named on the shop, is refused 403', r.status === 403, said(r)); }
    const foreign = await say(otherOwner);
    const unknown = await call(otherOwner, 'POST', '/api/books/pay-runs/00000000-0000-4000-8000-000000000000/money', { body: { payment_entry_id: paymentId, people, client_ref: RUN + '-u' } });
    ok('4 another shop is told 404, the same as for a run nobody has', foreign.status === 404 && unknown.status === 404 && foreign.body.code === unknown.body.code, said(foreign) + ' / ' + said(unknown));
    const borrowed = await say(otherOwner, { member: M.id });
    ok('5 another shop naming this shop without a grant is refused', borrowed.status === 403 || borrowed.status === 404, said(borrowed));
    ok('6 no refused call left a money row', (await rows()) === 0, String(await rows()));

    /* the other doors that name people */
    const named = { kind: 'staff_payment', pays: 'net_wages', amount_minor: 100, paid_from: 'bank', run_id: runId, people, date: day };
    for (const [name, who] of refused) {
      const one = await event(who, named);
      const batch = await call(who, 'POST', '/api/books/events/batch', { body: { events: [Object.assign({ client_ref: RUN + '-b' + ++n }, named)] } });
      const prepared = await call(who, 'POST', '/api/books-actions', { body: { store_id: M.id, kind: 'event', body: Object.assign({ client_ref: RUN + '-p' + ++n }, named), client_ref: RUN + '-p' + n } });
      const preview = await call(who, 'POST', '/api/books/preview', { body: named });
      ok('7 ' + name + ' names nobody: the event, batch and prepared-action doors refuse', [one, batch, prepared].every((r) => r.status === 403),[said(one), said(batch), said(prepared)].join(' | '));
      ok('8 ' + name + ' gets no pay figure from a preview naming people', preview.status === 403 || (preview.body && preview.body.owed_minor === undefined), said(preview));
    }
    const firmEvent = await call(firmStaff, 'POST', '/api/books/events', { member: M.id, body: Object.assign({ client_ref: RUN + '-f' }, named) });
    const firmPrepared = await call(firmStaff, 'POST', '/api/books-actions', { member: M.id, body: { store_id: M.id, kind: 'event', body: Object.assign({ client_ref: RUN + '-fp' }, named), client_ref: RUN + '-fp' } });
    ok('9 the firm\'s accountant names nobody through the event or prepared-action door', [firmEvent, firmPrepared].every((r) => r.status >= 400 && r.status < 500), said(firmEvent) + ' | ' + said(firmPrepared));
    ok('9b at the prepared-action door the firm\'s accountant is refused by the seat itself (403), before the body is read', firmPrepared.status === 403 && firmPrepared.body.code === 'OWNER_ONLY', said(firmPrepared));
    /* the two doors the grant front does not stand before: what each answers a firm's person who is a manager at home */
    const atPrepared = await call(firmStaff, 'POST', '/api/books-actions', { member: M.id, body: { store_id: M.id, kind: 'event', body: Object.assign({ client_ref: RUN + '-gp' }, named), client_ref: RUN + '-gp' } });
    const atPreview = await call(firmStaff, 'POST', '/api/books/preview', { member: M.id, body: named });
    console.log('  saw  prepared-action ' + said(atPrepared) + '\n  saw  preview ' + said(atPreview) + '\n  saw  preview owed_minor ' + JSON.stringify(atPreview.body && atPreview.body.owed_minor));
    ok('9c preview refuses the firm\'s accountant by the seat (403)', atPreview.status === 403 && atPreview.body.code === 'OWNER_ONLY', said(atPreview));
    ok('10 and there is still no money row',(await rows()) === 0, String(await rows()));

    const accountant = await person(M, 'w', 'editor', true, true, 'manager');
    /* 1.00 by the accountant, the other 99.00 by the owner: a second naming adds, and no money is left naming nobody for the redo of case 15 */
    const rest = [{ person: KIT, amount_minor: 9900 }];
    const byAccountant = await say(accountant);
    ok('11 the shop\'s accountant (the whole business) may say it', byAccountant.status === 200 && byAccountant.body.ok === true, said(byAccountant));
    const byOwner = await call(owner, 'POST', route, { body: { payment_entry_id: paymentId, people: rest, client_ref: RUN + '-own' } });
    ok('12 the owner may say it', byOwner.status === 200, said(byOwner));
    const line = require(path.join(API, 'round-trips.budget.json')).routes['POST /api/books/pay-runs/:run_id/money'];
    ok('12b naming who was paid costs no more round trips than its budget line', !!line && byOwner.trips > 0 && byOwner.trips <= line.trips, 'measured ' + byAccountant.trips + ' then ' + byOwner.trips + ', the line says ' + (line && line.trips));

    /* the batch door works for the owner: a second run of another day, paid by name through it */
    const before = new Date(Date.parse(day) - 7 * 86400000).toISOString().slice(0, 10);
    const second = await event(owner, { kind: 'pay_run', class: 'wages', period_from: before, period_to: before, employees: [{ name: 'Kit Lowen', employee_id: KIT, gross_minor: 10000, withheld_minor: 0, super_minor: 0 }] });
    const had = await rows();
    const batched = await call(owner, 'POST', '/api/books/events/batch', { body: { events: [{ kind: 'staff_payment', pays: 'net_wages', amount_minor: 10000, paid_from: 'bank', date: day, client_ref: RUN + '-ob', run_id: second.body.entry_id, people: [{ person: KIT, amount_minor: 10000 }] }] } });
    ok('13 the owner pays by name through the batch door, and the money row is kept', batched.status < 300 && (await rows()) === had + 1, said(batched) + ' rows ' + had + ' -> ' + (await rows()));

    /* a run entered again in place of another takes that one back: the owner's alone */
    const earlier = new Date(Date.parse(day) - 14 * 86400000).toISOString().slice(0, 10);
    const wages = (gross) => ({ kind: 'pay_run', class: 'wages', period_from: earlier, period_to: earlier, employees: [{ name: 'Kit Lowen', employee_id: KIT, gross_minor: gross, withheld_minor: 0, super_minor: 0 }] });
    const third = await event(owner, wages(10000));
    const byHand = await event(accountant, Object.assign(wages(9000), { replaces: third.body.entry_id }));
    ok('14 the shop\'s accountant may not enter a run again in place of another (403)', third.status < 300 && byHand.status === 403 && byHand.body.code === 'OWNER_ONLY', said(third) + ' | ' + said(byHand));
    const again = await event(owner, Object.assign(wages(9000), { replaces: third.body.entry_id }));
    ok('15 the owner may', again.status < 300, said(again));

    /* a prepared action that names people goes THROUGH: a run of 100.00 net, the accountant prepares paying all of it to Kit, the owner accepts */
    const policy = require(path.join(API, 'lib', 'policy.js'));
    await policy.set(M.id, { books_owner_approves: 'on' });
    const week = new Date(Date.parse(day) - 21 * 86400000).toISOString().slice(0, 10);
    const fourth = await event(owner, { kind: 'pay_run', class: 'wages', period_from: week, period_to: week, employees: [{ name: 'Kit Lowen', employee_id: KIT, gross_minor: 10000, withheld_minor: 0, super_minor: 0 }] });
    const pay = { kind: 'staff_payment', pays: 'net_wages', amount_minor: 10000, paid_from: 'bank', date: day, run_id: fourth.body.entry_id, people: [{ person: KIT, amount_minor: 10000 }], part: true /* other runs of this shop are still owed */, client_ref: RUN + '-ha' };
    /* other runs of this shop are still owed, so 100.00 is a part: asked when it is prepared, not when the owner accepts */
    const unsaid = Object.assign({}, pay, { part: undefined, client_ref: RUN + '-hn' });
    const asked = await call(accountant, 'POST', '/api/books-actions', { body: { store_id: M.id, kind: 'event', body: unsaid, client_ref: RUN + '-hn' } });
    ok('15b prepared without saying it is a part payment: asked at once, nothing held', asked.status === 409 && asked.body.code === 'STAFF_PAYMENT_NEEDS_PART' && asked.body.needs === 'part_payment', said(asked));
    const held = await call(accountant, 'POST', '/api/books-actions', { body: { store_id: M.id, kind: 'event', body: pay, client_ref: RUN + '-ha' } });
    const before16 = await rows();
    ok('16 the accountant\'s prepared payment naming Kit is held: no money row yet', held.status < 300 && held.body.total_minor === 10000, said(held));
    const took = await call(owner, 'POST', '/api/books-actions/' + held.body.action_id + '/accept', { body: { store_id: M.id, body_hash: held.body.body_hash, total_minor: 10000, currency: 'AUD' } });
    const entryId = took.body && took.body.entry && took.body.entry.entry_id;
    const kept = (await withEntity(M.id, (h) => h.query('SELECT run_id::text, employee_id::text, amount_minor::int FROM pay_run_money WHERE entity_id = $1 AND entry_id = $2', [M.id, entryId || KIT]))).rows;
    ok('17 the owner accepts: posted, and one row of 100.00 for Kit on that run', took.status === 200 && kept.length === 1 && kept[0].amount_minor === 10000 && kept[0].employee_id === KIT && kept[0].run_id === fourth.body.entry_id && (await rows()) === before16 + 1, said(took) + ' ' + JSON.stringify(kept));
    await policy.set(M.id, { books_owner_approves: 'off' });

    /* the list of past runs: the figures by hand. Four live runs, one person: 100.00 paid by naming, 100.00 paid through the batch door, 90.00 entered again and not paid, 100.00 paid by the accepted payment */
    const runsAt = '/api/books/pay-runs';
    sent = [];
    const seen = await call(owner, 'GET', runsAt);
    const onWire = sent;
    sent = null;
    const selects = onWire.filter((one) => /^\s*(SELECT|WITH)\b/i.test(one)).length;
    const figures = (r) => ((r.body && r.body.runs) || []).map((one) => [one.net_minor, one.paid_minor, one.owed_minor, one.unnamed_minor, one.advance_minor]);
    const byHandFigures = [[10000, 10000, 0, 0, 0], [9000, 0, 9000, 0, 0], [10000, 10000, 0, 0, 0], [10000, 10000, 0, 0, 0]];
    ok('18 the owner reads the four live runs, newest booked first, each with what was to be paid, paid, still to pay, unnamed and advance', seen.status === 200 && seen.body.total === 4 && seen.body.currency === 'AUD' && JSON.stringify(figures(seen)) === JSON.stringify(byHandFigures), said(seen));
    const first = seen.body && seen.body.runs && seen.body.runs[0];
    ok('19 each run says its people: the name, the person and their own figures', !!first && first.people.length === 1 && first.people[0].name === 'Kit Lowen' && first.people[0].person === KIT && first.people[0].paid_minor === 10000, JSON.stringify(first));
    ok('20 a read is never kept by a cache', /no-store/.test(String(seen.cache)), String(seen.cache));
    const paged = await call(owner, 'GET', runsAt + '?limit=1&page=2');
    ok('21 a page of one: the second run, and the whole count', paged.status === 200 && paged.body.total === 4 && paged.body.runs.length === 1 && JSON.stringify(figures(paged)[0]) === JSON.stringify(byHandFigures[1]), said(paged));
    const past = await call(owner, 'GET', runsAt + '?limit=12&page=9');
    ok('21b a page past the end is empty and still says four', past.status === 200 && past.body.runs.length === 0 && past.body.total === 4, said(past));
    const kits = await call(owner, 'GET', runsAt + '?person=' + KIT);
    ok('21c one person: the runs their line is on, their figures, and no unnamed figure', kits.status === 200 && kits.body.total === 4 && JSON.stringify(figures(kits)) === JSON.stringify(byHandFigures.map((one) => [one[0], one[1], one[2], null, one[4]])), said(kits));
    const nobody = await call(owner, 'GET', runsAt + '?person=00000000-0000-4000-8000-000000000001');
    ok('21d a person on no run: none', nobody.status === 200 && nobody.body.total === 0 && nobody.body.runs.length === 0, said(nobody));
    const worded = await call(owner, 'GET', runsAt + '?person=Kit');
    ok('21e a person that is not an id is refused as the books routes refuse an input (422)', worded.status === 422 && worded.body.code === 'INVALID_INPUT' &&!/minor/.test(JSON.stringify(worded.body)), said(worded));
    const books = await call(accountant, 'GET', runsAt);
    ok('22 the shop\'s accountant (the whole business) reads the same', books.status === 200 && JSON.stringify(figures(books)) === JSON.stringify(byHandFigures), said(books));
    const silent = (r) => !/Kit Lowen|minor/.test(JSON.stringify(r.body));
    for (const [name, who] of refused) { const r = await call(who, 'GET', runsAt + '?person=' + KIT); ok('23 ' + name + ' is refused 403 and told no name and no figure', r.status === 403 && silent(r), said(r)); }
    for (const [name, who] of outside) { const r = await call(who, 'GET', runsAt, { member: M.id }); ok('24 ' + name + ', named on the shop, is refused 403', r.status === 403 && silent(r), said(r)); }
    const others = await call(otherOwner, 'GET', runsAt);
    ok('25 another shop reads its own runs: none', others.status === 200 && others.body.total === 0 && others.body.runs.length === 0, said(others));
    const listLine = require(path.join(API, 'round-trips.budget.json')).routes['GET /api/books/pay-runs'];
    ok('26 the list costs no more round trips than its budget line', !!listLine && seen.trips > 0 && seen.trips <= listLine.trips && (listLine.wire === null || onWire.length <= listLine.wire),'measured ' + seen.trips + ' for four runs, ' + paged.trips + ' for one, the line says ' + (listLine && listLine.trips));
    console.log('     measured: ' + seen.trips + ' trips, ' + onWire.length + ' statements sent, ' + selects + ' of them reads (SELECT or WITH), for four runs');

    /* a store that is not text: refused at each door, and the answer says nothing of the shop. The event door takes no store at all (422, not accepted here) */
    const rowsBefore = await rows();
    const ofTheShop = [M.name, M.id, M.bridgeId, 'Kit Lowen', paymentId].filter(Boolean);
    const tellsNothing = (r) => ofTheShop.every((word) => !JSON.stringify(r.body).includes(String(word)));
    /* the prepared-action door answers "the owner has not asked to approve" before it reads anything, so it is asked with approvals on */
    await require(path.join(API, 'lib', 'policy.js')).set(M.id, { books_owner_approves: 'on' });
    const notText = [
      ['the money door', 400, await call(owner, 'POST', route, { body: { payment_entry_id: paymentId, people, client_ref: RUN + '-s1', store_id: { id: M.id } } })],
      ['the event door', 422, await call(owner, 'POST', '/api/books/events', { body: Object.assign({ client_ref: RUN + '-s2', store_id: 5 }, named) })],
      ['the prepared-action door', 422,await call(accountant,'POST', '/api/books-actions', { body: { store_id: [M.id], kind: 'event', body: Object.assign({ client_ref: RUN + '-s3' }, named), client_ref: RUN + '-s3' } })]
    ];
    for (const [name, expected, r] of notText) ok('27 ' + name + ': a store_id that is not text is ' + expected + ', and the answer says nothing of the shop', r.status === expected && tellsNothing(r), said(r));
    ok('28 and no money row came of it', (await rows()) === rowsBefore, String(await rows()));

    /* a second money among the rows is refused at the route, never added up. Last: the row stays (the table takes no delete) */
    await withEntity(M.id, (h) => h.query(`INSERT INTO pay_run_money (entity_id, entry_id, run_id, person_key, employee_id, kind, amount_minor, currency, ledger_code, retain_until, naming_key)
      SELECT entity_id, $2::uuid, $3::uuid, person_key, employee_id, kind, amount_minor, 'NZD', ledger_code, retain_until, 'second-money' FROM pay_run_money WHERE entity_id = $1 AND kind = 'paid' LIMIT 1`, [M.id, paymentId, runId]));
    const two = await call(owner, 'GET', runsAt);
    ok('29 money in two currencies: the list is refused (409 MONEY_CURRENCY_MISMATCH, as the code is registered) and gives no figure', two.status === 409 && two.body.code === 'MONEY_CURRENCY_MISMATCH' && !/_minor|Kit Lowen/.test(JSON.stringify(two.body)), said(two));
    const rowsWithTwo = await rows();
    const named2 = await call(owner, 'POST', route, { body: { payment_entry_id: paymentId, people, client_ref: RUN + '-two' } });
    ok('30 naming against a payment that holds two moneys is refused 409 and keeps nothing', named2.status === 409 && named2.body.code === 'MONEY_CURRENCY_MISMATCH' && (await rows()) === rowsWithTwo, said(named2));
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 500).unref();
}
main().catch((e) => { console.error(e); process.exit(1); });
