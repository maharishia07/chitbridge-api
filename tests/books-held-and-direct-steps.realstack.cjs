'use strict';
/**
 * tests/books-held-and-direct-steps.realstack.cjs — a held entry (the accountant prepares, the owner accepts; a firm's delegated post) takes the same steps before posting as a direct one.
 * REAL Postgres as cb_app (RLS on), real routes and writer; a sign-in stand-in. OWNER cb-accounting · RISK money
 * HAND (AUD minor units unless said):
 *   staff      pay run gross 120000, withheld 20200, super 14400 → net owed 99800. Held 99900 is above it. Two held payments of 99800: the second finds nothing owed.
 *   refund     invoice 2200.00, paid. Refunds of 1500.00 twice = 3000.00 > 2200.00: the second is refused; after one of 1500.00 a direct 800.00 is more than the 700.00 left. Credit note the same on another invoice.
 *   number     two keyed invoices with no typed number: each gets a number of its own.
 *   move       100.00 from the bank to savings entered by the owner; the same money held before it, accepted after it, is refused: savings holds 100.00 once.
 * Run: DATABASE_URL=postgres://cb_app:...@localhost:5432/<throwaway db> node tests/books-held-and-direct-steps.realstack.cjs   CARD 16-finance/books-grants
 */
const url = process.env.DATABASE_URL || '';
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.CB_JOURNALS = 'on';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'heldsteps_test_secret_at_least_32_chars_pad';
const path = require('path');
const express = require('express');
const { shopDayAt } = require('./lib/shop-day.cjs');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + JSON.stringify(info).slice(0, 700))); } };
const RUN = 'hd' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney', DAY = shopDayAt(-1, ZONE);
let base = '', n = 0;
const lineRef = () => 'bank:' + RUN + '-' + ++n;

async function business(tag, country = 'AU') {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', $4, $5, $3) RETURNING identity_id, display_name", [bridgeId, 'Held ' + tag + ' ' + RUN, bridgeId.toLowerCase(), country, country === 'IN' ? 'INR' : 'AUD']);
  const made = { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
  made.own = { identity_id: made.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: made.name };
  return made;
}
async function person(biz, tag, hat) {
  const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', true, true, $5) RETURNING identity_id, display_name", [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), hat]);
  return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: row.display_name, hat, access_level: 'editor', whole_entity: true, can_see_costs: true };
}
async function call(who, method, route, body, member) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': RUN + Math.random().toString(36).slice(2) };
  if (member) Object.assign(headers, { 'x-books-for': member, 'x-books-role': 'adviser' });
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const said = (r) => [r.status, r.body && (r.body.code || r.body.state), r.body && (r.body.detail || r.body.error)];
const codeOf = (r) => (r.body && r.body.code) || '';

/** a shop with books on, and its accountant whose entries wait for the owner */
const SETUP = {
  AU: { country: 'AU', particulars: { period: 'monthly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } },
  IN: { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, tax: { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular' }, source: { tax: 'typed' } } /* a country whose invoice number rule is verified: keyed invoices are numbered */
};
async function shop(tag, country = 'AU') {
  const M = await business(tag, country);
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, SETUP[country], M.id));
  const on = await call(M.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('books on: ' + JSON.stringify(on.body));
  await require('./lib/shop-day.cjs').beganLongAgo(M);
  M.keeper = await person(M, 'k', 'manager');
  await require(path.join(API, 'lib', 'policy.js')).set(M.id, { books_owner_approves: 'on' });
  return M;
}
const post = (M, body) => call(M.own, 'POST', '/api/books/events', body);
const hold = (M, body) => call(M.keeper, 'POST', '/api/books/events', body);
const accept = (M, held) => call(M.own, 'POST', '/api/books-actions/' + held.body.action_id + '/accept', { store_id: M.id, body_hash: held.body.body_hash, total_minor: held.body.total_minor, currency: held.body.currency });
/** hold then accept: the first refusal on the way is the answer */
async function throughOwner(M, body) {
  const held = await hold(M, body);
  return held.status === 202 ? { held, answer: await accept(M, held) } : { held: null, answer: held };
}
const entries = async (M) => (await withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [M.id]))).rows[0].n;
const balanceOf = async (M, code) => Number((await withEntity(M.id, (h) => h.query('SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS n FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.code = $2', [M.id, code]))).rows[0].n);
const must = (what, r) => { if (r.status >= 300) throw new Error(what + ': ' + JSON.stringify(said(r))); return r.body; };
/** the owner sends it back: what was refused at accept can still be taken out of the queue */
async function stillWaiting(M, held, label) {
  const back = await call(M.own, 'POST', '/api/books-actions/' + held.body.action_id + '/return', { store_id: M.id, body_hash: held.body.body_hash, reason: 'not now' });
  ok(label + ': it stayed waiting and can be sent back', back.status === 200, said(back));
}

async function staffCases() {
  const M = await shop('s');
  must('pay run', await post(M, { kind: 'pay_run', class: 'wages', date: DAY, gross_minor: 120000, withheld_minor: 20200, super_minor: 14400, narration: 'week', client_ref: 'run-' + RUN }));
  const pay = (minor) => ({ kind: 'staff_payment', pays: 'net_wages', amount_minor: minor, paid_from: 'bank', date: DAY, client_ref: lineRef() });
  let before = await entries(M);
  const over = await throughOwner(M, pay(99900));
  ok('staff 1: a held payment above what is owed is refused, nothing posted', codeOf(over.answer) === 'STAFF_PAYMENT_ABOVE_OWED' && (await entries(M)) === before, said(over.answer));
  const one = await hold(M, pay(99800)), two = await hold(M, pay(99800));
  ok('staff 2: two payments of the whole amount are held', one.status === 202 && two.status === 202, [said(one), said(two)]);
  before = await entries(M);
  const first = await accept(M, one), second = await accept(M, two);
  ok('staff 2: the first is accepted, the second refused with nothing owed; one entry', first.status === 200 && codeOf(second) === 'STAFF_PAYMENT_NOTHING_OWED' && (await entries(M)) === before + 1, [said(first), said(second), (await entries(M)) - before]);
  if (second.status !== 200) await stillWaiting(M, two, 'staff 2');
  const again = await accept(M, one);
  ok('staff 3: accepting the same one again posts nothing', (await entries(M)) === before + 1 || first.status !== 200, [said(again), (await entries(M)) - before]);
  const sentence = String((over.answer.body || {}).detail || (over.answer.body || {}).error || '');
  if (over.held) ok('staff 4: the refusal says what is owed, what this pays and the way out', /998\.00/.test(sentence) && /999\.00/.test(sentence) && /still waiting/.test(sentence), sentence);
  must('second pay run', await post(M, { kind: 'pay_run', class: 'wages', date: DAY, gross_minor: 120000, withheld_minor: 20200, super_minor: 14400, narration: 'week 2', client_ref: 'run2-' + RUN }));
  const x = await hold(M, pay(99800)), y = await hold(M, pay(99800));
  before = await entries(M);
  const both = await Promise.all([accept(M, x), accept(M, y)]);
  ok('staff 5: two accepted at the same moment give one entry', both.filter((r) => r.status === 200).length === 1 && (await entries(M)) === before + 1, [both.map(said), (await entries(M)) - before]);
}

async function returnCases() {
  const M = await shop('r');
  const made = must('customer', await call(M.own, 'POST', '/api/relationships/customers', { name: 'Buyer ' + RUN })).customer || {};
  const buyer = made.customer_identity_id || made.party_id || made.id;
  const invoice = async (no) => must('invoice ' + no, await post(M, { kind: 'sale_invoice', customer: buyer, doc_no: no, date: DAY, price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: 2200, gst_rate: 10 }], client_ref: RUN + ':' + no }));
  const paid = async (no) => must('payment ' + no, await call(M.own, 'POST', '/api/books/payments', { party_id: buyer, direction: 'in', amount_minor: 220000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: DAY, client_ref: RUN + 'p' + no, acknowledge: true }));
  await invoice('INV-A'); await paid('INV-A');
  await invoice('INV-C'); await paid('INV-C');
  const refund = (no, amount) => ({ kind: 'bank_sales_return', party_id: buyer, against_ref: no, amount, date: DAY, client_ref: lineRef() });
  const credit = (no, amount) => ({ kind: 'sale_credit_note', customer: buyer, against_ref: no, amount, reason: 'Goods returned', date: DAY, client_ref: RUN + ':cn' + ++n });
  await invoice('INV-B');

  for (const [label, body, no] of [['refund', refund, 'INV-A'], ['credit note', credit, 'INV-B']]) {
    const one = await hold(M, body(no, 1500)), two = await hold(M, body(no, 1500));
    ok(label + ' 1: two of 1,500.00 against 2,200.00 are held', one.status === 202 && two.status === 202, [said(one), said(two)]);
    const before = await entries(M);
    const first = await accept(M, one);
    const direct = await post(M, body(no, 800));
    ok(label + ' 2: after one accepted, a direct 800.00 is above the 700.00 left and is refused', first.status === 200 && codeOf(direct) === 'REFUND_ABOVE_SALE', [said(first), said(direct)]);
    const second = await accept(M, two);
    ok(label + ' 3: the second held one is refused REFUND_ABOVE_SALE; one entry in all', codeOf(second) === 'REFUND_ABOVE_SALE' && (await entries(M)) === before + 1, [said(second), (await entries(M)) - before]);
    if (second.status !== 200) await stillWaiting(M, two, label);
  }
}

async function numberCases() {
  const M = await shop('n', 'IN');
  const made = must('customer', await call(M.own, 'POST', '/api/relationships/customers', { name: 'Buyer n ' + RUN })).customer || {};
  const buyer = made.customer_identity_id || made.party_id || made.id;
  const keyed = () => ({ kind: 'sale_invoice', customer: buyer, date: DAY, price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: 110, gst_rate: 10 }], client_ref: RUN + ':num' + ++n });
  const billOf = async (entryId) => ((await withEntity(M.id, (h) => h.query("SELECT ref FROM party_item WHERE entity_id = $1 AND entry_id = $2 AND ref_kind = 'bill'", [M.id, entryId]))).rows[0] || {}).ref || '';
  const direct = must('direct invoice', await post(M, keyed()));
  const numbered = await billOf(direct.entry_id);
  ok('number 0: the direct door gives a number, not the client reference', /\d/.test(numbered) && !numbered.startsWith('ev:'), numbered);
  const one = await hold(M, keyed()), two = await hold(M, keyed());
  const [a, b] = await Promise.all([accept(M, one), accept(M, two)]);
  const refs = [];
  for (const r of [a, b]) refs.push(r.status === 200 ? await billOf(r.body.entry.entry_id) : '');
  ok('number 1: two accepted at once are both posted', a.status === 200 && b.status === 200, [said(a), said(b)]);
  ok('number 2: each has a number of its own, of the same series as the direct one', /\d/.test(refs[0]) && /\d/.test(refs[1]) && new Set(refs.concat(numbered)).size === 3 && refs.every((ref) => ref.replace(/\d+$/, '') === numbered.replace(/\d+$/, '')), { numbered, refs });

  /* an accept refused after the number step (the month is locked at the write) spends no number */
  const seq = (ref) => Number((/\d+$/.exec(ref) || [NaN])[0]);
  const last = Math.max(seq(refs[0]), seq(refs[1]), seq(numbered));
  const OLD = shopDayAt(-45, ZONE); /* a month that has ended, so it can be locked */
  const held = await hold(M, Object.assign(keyed(), { date: OLD })), next = await hold(M, keyed());
  const month = (await withEntity(M.id, (h) => h.query('SELECT fiscal_year, period FROM fiscal_period WHERE entity_id = $1 AND $2::date BETWEEN start_date AND end_date AND period > 0', [M.id, OLD]))).rows[0];
  const setPeriod = (status, why) => require(path.join(API, 'lib', 'books.js')).setPeriod(null, M.id, month.fiscal_year, month.period, status, M.id, why);
  await setPeriod('soft_locked', 'test');
  const refused = await accept(M, held);
  await setPeriod('open', 'test again');
  ok('number 3: with the month locked the accept is refused', refused.status >= 400, said(refused));
  const after = await accept(M, next);
  const taken = after.status === 200 ? await billOf(after.body.entry.entry_id) : '';
  ok('number 4: the next accept takes the very next number: no gap', seq(taken) === last + 1, { last, taken, refused: said(refused) });
}

async function moveCases() {
  const M = await shop('m'), F = await business('f');
  const bank = (await withEntity(M.id, (h) => h.query("SELECT a.code, p.code AS parent FROM ledger_account a JOIN ledger_account p ON p.account_id = a.parent_id WHERE a.entity_id = $1 AND a.role = 'bank'", [M.id]))).rows[0];
  const savings = must('savings account', await call(M.own, 'POST', '/api/books/accounts', { name: 'Savings account', parent_code: bank.parent })).account.code;
  const move = () => ({ kind: 'contra', from: bank.code, to: savings, amount: 100, date: DAY, client_ref: lineRef() });

  const held = await hold(M, move());
  ok('move 1: the accountant\'s move is held while nothing stands', held.status === 202, said(held));
  must('the owner enters it', await post(M, move()));
  const twin = await post(M, move());
  ok('move 2: the direct door asks about the same move again', codeOf(twin) === 'BANK_TRANSFER_STANDS', said(twin));
  const late = await accept(M, held);
  ok('move 3: the held one is refused BANK_TRANSFER_STANDS at accept; savings holds 100.00 once', codeOf(late) === 'BANK_TRANSFER_STANDS' && (await balanceOf(M, savings)) === 10000, [said(late), await balanceOf(M, savings)]);
  const way = String((late.body || {}).detail || (late.body || {}).error || '');
  ok('move 3b: the refusal of a move names the Bank page, where the line is answered again', /answer(ed)? .*Bank page/.test(way), way);
  if (late.status !== 200) await stillWaiting(M, held, 'move');

  await net.approve({ edgeId: (await net.requestConnect({ parentId: F.node.id, childId: M.node.id }, F.node)).id }, M.node);
  const staff = await person(F, 'a', 'act');
  const grant = await call(M.own, 'POST', '/api/books-grants', { grantee: F.id, purpose: 'adviser of the books', consent: true, preset: 'adviser', posting: 'adviser_posts' });
  ok('move 4: the firm may post', grant.status === 201, said(grant));
  const body = move();
  const firms = await call(staff, 'POST', '/api/books-actions', { store_id: M.id, kind: 'event', body, client_ref: body.client_ref }, M.id);
  ok('move 4: a firm\'s delegated post of the same move is refused BANK_TRANSFER_STANDS; savings still 100.00', codeOf(firms) === 'BANK_TRANSFER_STANDS' && (await balanceOf(M, savings)) === 10000, [said(firms), await balanceOf(M, savings)]);
}

/** a held reversal, a held month lock and a held move meet what changed while they waited, and keep what was asked */
async function otherKindCases() {
  const M = await shop('o'), F = await business('g');
  const chart = (await withEntity(M.id, (h) => h.query('SELECT a.code, a.role, a.nature, p.code AS parent FROM ledger_account a LEFT JOIN ledger_account p ON p.account_id = a.parent_id WHERE a.entity_id = $1 AND a.is_group IS NOT TRUE', [M.id]))).rows;
  const bank = chart.find((a) => a.role === 'bank'), suspense = chart.find((a) => a.role === 'suspense'), expense = chart.find((a) => a.nature === 'expense' && !a.role) || chart.find((a) => a.nature === 'expense');
  const cash = chart.find((a) => a.role === 'cash');
  const journal = (date, extra) => Object.assign({ narration: 'other kinds', date, lines: [{ code: expense.code, dr_minor: 5000 }, { code: cash.code, cr_minor: 5000 }], client_ref: RUN + ':j' + ++n }, extra || {});
  const written = (body) => call(M.own, 'POST', '/api/books/entries', body);
  const reverseHeld = (entryId, extra) => call(M.keeper, 'POST', '/api/books/entries/' + entryId + '/reverse', Object.assign({ reason: 'wrong' }, extra || {}));
  const reversalOf = async (entryId) => (await withEntity(M.id, (h) => h.query('SELECT posting_date::text AS day FROM journal_entry WHERE entity_id = $1 AND reverses_entry_id = $2', [M.id, entryId]))).rows[0];

  const dated = must('entry', await written(journal(shopDayAt(-10, ZONE))));
  const asked = shopDayAt(-3, ZONE);
  const held = await reverseHeld(dated.entry_id, { date: asked });
  const done = held.status === 202 ? await accept(M, held) : held;
  ok('reversal 1: a held reversal posts on the day that was asked', done.status === 200 && ((await reversalOf(dated.entry_id)) || {}).day === asked, [said(held), said(done), await reversalOf(dated.entry_id), asked]);

  const statementRef = 'bank:' + require('crypto').randomBytes(12).toString('hex') + '-1'; /* a park is taken only from a statement line's own reference */
  const parked = must('park', await post(M, { kind: 'contra', from: bank.code, to: suspense.code, amount: 440, date: shopDayAt(-8, ZONE), client_ref: statementRef }));
  const early = await reverseHeld(parked.entry_id);
  must('clear part', await post(M, { kind: 'journal', date: DAY, narration: 'said what it is', lines: [{ code: expense.code, dr_minor: 10000 }, { code: suspense.code, cr_minor: 10000 }], clears_suspense: parked.entry_no, client_ref: RUN + ':clear' }));
  const late = early.status === 202 ? await accept(M, early) : early;
  ok('reversal 2: part cleared while it waited: the accept is refused and nothing is reversed', early.status === 202 && late.status === 409 && !(await reversalOf(parked.entry_id)), [said(early), said(late)]);

  /* the same moment: the accept of a held reversal and a clearing of the same parked item. One wins, the other is refused: never a reversed item with a clearing standing on it */
  const rounds = [];
  for (let turn = 0; turn < 6; turn++) {
    const ref = 'bank:' + require('crypto').randomBytes(12).toString('hex') + '-1';
    const item = must('park ' + turn, await post(M, { kind: 'contra', from: bank.code, to: suspense.code, amount: 50 + turn, date: shopDayAt(-8, ZONE), client_ref: ref }));
    const waiting = await reverseHeld(item.entry_id);
    const clear = () => post(M, { kind: 'journal', date: DAY, narration: 'said what it is', lines: [{ code: expense.code, dr_minor: 1000 }, { code: suspense.code, cr_minor: 1000 }], clears_suspense: item.entry_no, client_ref: RUN + ':race' + turn });
    const race = turn % 2 ? [clear(), accept(M, waiting)] : [accept(M, waiting), clear()];
    const [first, second] = await Promise.all(race);
    const [taken, cleared] = turn % 2 ? [second, first] : [first, second];
    const reversed = !!(await reversalOf(item.entry_id));
    rounds.push({ turn, held: waiting.status, accept: taken.status, clear: cleared.status, reversed });
  }
  ok('reversal 3: at the same moment as a clearing, one wins and the other is refused, six times', rounds.every((r) => r.held === 202 && (r.accept === 200) !== (r.clear === 200) && r.reversed === (r.accept === 200)), rounds);

  await net.approve({ edgeId: (await net.requestConnect({ parentId: F.node.id, childId: M.node.id }, F.node)).id }, M.node);
  const staff = await person(F, 'a', 'act');
  must('grant', await call(M.own, 'POST', '/api/books-grants', { grantee: F.id, purpose: 'adviser of the books', consent: true, preset: 'adviser', posting: 'owner_approves' }));
  const prepare = (kind, body) => call(staff, 'POST', '/api/books-actions', { store_id: M.id, kind, body, client_ref: RUN + ':a' + ++n }, M.id);
  const month = (await withEntity(M.id, (h) => h.query('SELECT fiscal_year, period FROM fiscal_period WHERE entity_id = $1 AND $2::date BETWEEN start_date AND end_date AND period > 0', [M.id, shopDayAt(0, ZONE)]))).rows[0];
  const hard = await prepare('lock', { fy: month.fiscal_year, period: month.period, hard: true });
  ok('lock 1: a hard lock cannot be held: refused in words, never made a soft one', hard.status === 422 && !hard.body.action_id, said(hard));
  const lock = await prepare('lock', { fy: month.fiscal_year, period: month.period });
  const early2 = lock.status === 201 ? await call(M.own, 'POST', '/api/books-actions/' + lock.body.action_id + '/accept', { store_id: M.id, body_hash: lock.body.body_hash }) : lock;
  const words = String((early2.body || {}).detail || (early2.body || {}).error || '');
  ok('lock 2: a refused lock speaks of no amount', early2.status >= 400 && words.length > 0 && !/This entry is for|0\.00/.test(words), [said(lock), said(early2), words]);

  const savings = must('savings account', await call(M.own, 'POST', '/api/books/accounts', { name: 'Savings account', parent_code: bank.parent })).account.code;
  const moved = shopDayAt(-45, ZONE), shut = shopDayAt(-40, ZONE);
  must('an older entry, so the books start before the month signed', await written(journal(shopDayAt(-50, ZONE))));
  const move = await hold(M, { kind: 'contra', from: bank.code, to: savings, amount: 70, date: moved, line_account: bank.code, client_ref: lineRef() });
  const signed = await call(M.own, 'POST', '/api/books/bank/statements', { account: savings, period_from: shopDayAt(-60, ZONE), period_to: shut, statement_end: shut, opening_minor: 0, closing_bank_minor: 0, closing_books_minor: 0, difference_minor: 0, exceptions_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: RUN.padEnd(16, '0').slice(0, 16) });
  const shutMove = move.status === 202 ? await accept(M, move) : move;
  ok('move 5: the month signed off while it waited: the accept is refused BANK_MONTH_CLOSED_TO_MOVES', move.status === 202 && signed.status === 201 && codeOf(shutMove) === 'BANK_MONTH_CLOSED_TO_MOVES' && (await balanceOf(M, savings)) === 0, [said(move), said(signed), said(shutMove)]);
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  app.use('/api/books-actions', require(path.join(API, 'routes', 'books-actions.js')));
  app.use('/api/relationships', require(path.join(API, 'routes', 'relationships.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const run of [staffCases, returnCases, numberCases, moveCases, otherKindCases]) {
      try { await run(); } catch (err) { ok(run.name + ' ran to its end', false, String(err && err.message)); }
    }
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
