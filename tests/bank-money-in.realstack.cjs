'use strict';
/**
 * tests/bank-money-in.realstack.cjs - money in from a statement line recorded as a sale or as the owner's money, on a REAL Postgres as cb_app, through the real routes.
 * HAND-COMPUTED  AU, registered, 10% inside the price.
 *   owner's money 5,000.00 to a second bank account: that account up 5,000.00, capital 5,000.00.
 *   GST-free deposit 200.00: the GST-free sales ledger 200.00, no tax. Taxable 1,100.00 = 1,000.00 + 100.00.
 *   a 330.00 deposit when 330.00 is already in the bank from a typed entry: refused; "this is other money" posts it, once.
 *   STANDING ELSEWHERE: a till day 330.00 by card (300.00 + 30.00) and 220.00 cash (200.00 + 20.00), an open invoice 660.00 (600.00 + 60.00). A Sale of each figure is held and names its way;
 *   327.00 (the card day less a fee) asks "part of them?" and clears as 327.00 + 3.00 fee; 326.00 the day before posts; 325.00 after clearing posts; 100.00 (90.91 + 9.09) from the invoice's payer is held.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-money-in.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'moneyin_test_secret_at_least_32_chars_pad_';
const { shopDayAt } = require('./lib/shop-day.cjs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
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
const Setup = require(path.join(API, 'lib', 'country-setup.js'));
const EXPECTED = 23; /* the checks below, counted; fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 800);
const RUN = 'mi' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const D = shopDayAt(-10, 'Australia/Sydney');

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'mi-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let answered = null;
  try { answered = await res.json(); } catch (_) { answered = null; }
  return { status: res.status, body: answered };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-actions', require(path.join(API, 'routes', 'books-actions.js')));
  app.use('/api/relationships', require(path.join(API, 'routes', 'relationships.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const bridgeId = 'CB' + RUN;
    const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Money in ' + RUN, bridgeId.toLowerCase()]);
    const id = identity.identity_id, who = { identity_id: id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
    await net.nodeOf(id, { ensure: true });
    await withEntity(id, (h) => Setup.save(h, id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, id));
    const on = await call(who, 'POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + said(on));
    await require('./lib/shop-day.cjs').beganLongAgo(id);
    const bank = (await withEntity(id, (h) => h.query("SELECT code, parent_id FROM ledger_account WHERE entity_id = $1 AND role = 'bank' AND is_group = false ORDER BY code LIMIT 1", [id]))).rows[0];
    const added = await call(who, 'POST', '/api/books/accounts', { name: 'Second bank ' + RUN, parent_id: bank.parent_id });
    if (added.status >= 300) throw new Error('account ' + said(added));
    const second = added.body.account.code;
    const fp = RUN.replace(/[^0-9a-f]/g, 'c').padEnd(24, 'c').slice(0, 24);
    let n = 0;
    const lineRef = () => 'bank:' + fp + '-' + ++n;
    const event = (body) => call(who, 'POST', '/api/books/events', Object.assign({ date: D }, body));
    /* what the entry moved, as [role or code, dr - cr] */
    const moved = async (got) => (got.status === 200 ? JSON.stringify((await withEntity(id, (h) => h.query('SELECT coalesce(la.role, la.code) AS acct, (li.dr_minor - li.cr_minor)::int AS net FROM journal_line li JOIN ledger_account la ON la.entity_id = li.entity_id AND la.account_id = li.account_id WHERE li.entity_id = $1 AND li.entry_id = $2', [id, got.body.entry_id]))).rows.map((r) => [r.acct, r.net]).sort()) : null);
    const roleOfSecond = (await withEntity(id, (h) => h.query('SELECT coalesce(role, code) AS acct FROM ledger_account WHERE entity_id = $1 AND code = $2', [id, second]))).rows[0].acct;
    const OUTPUT = require(path.join(API, 'lib', 'country')).packFor('AU').taxLedgers.gst.output;

    /* ── money that already stands outside the bank account: seventy days back, out of the reach of the entries below ── */
    const E = shopDayAt(-70, 'Australia/Sydney');
    const count = async () => (await withEntity(id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [id]))).rows[0].n;
    const sale = (net, tax, extra) => event(Object.assign({ date: E, kind: 'bank_sale', amount_minor: net, output_tax_minor: tax, client_ref: lineRef() }, extra));
    const stopped = async (what, way, deposit) => {
      const had = await count(), got = await deposit();
      ok(what, got.status === 409 && got.body.code === 'BANK_MONEY_STANDS' && got.body.existing[0].way === way && (await count()) === had, said(got));
      return got;
    };
    const till = [await sale(30000, 3000, { into: 'card', client_ref: 'till-card-' + RUN }), await sale(20000, 2000, { into: 'cash', client_ref: 'till-cash-' + RUN })];
    const customer = await call(who, 'POST', '/api/relationships/customers', { name: 'Hartwell Cafe ' + RUN });
    const buyer = customer.body && customer.body.customer && (customer.body.customer.customer_identity_id || customer.body.customer.party_id || customer.body.customer.id);
    const invoice = await event({ date: E, kind: 'sale_invoice', customer: buyer, doc_no: 'INV-' + RUN, price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: 660, gst_rate: 10 }], client_ref: 'inv-' + RUN });
    ok('setup: a till day of 330.00 by card and 220.00 in cash, and an open invoice of 660.00', till.every((one) => one.status === 200) && invoice.status === 200, said(till[0]) + said(till[1]) + said(customer) + said(invoice));
    await stopped('the 330.00 card deposit answered Sale is held: the takings are still on the card account', 'clear_takings', () => sale(30000, 3000));
    const earlier = await sale(29636, 2964, { date: shopDayAt(-71, 'Australia/Sydney') });
    ok('326.00 the day before the takings: takings dated after the deposit do not count, it posts', earlier.status === 200, said(earlier));
    const near = await stopped('327.00 with 330.00 of card takings open: asked whether it is part of them', 'part_of_takings', () => sale(29727, 2973));
    ok('and the takings are named with their total', /Card takings of A\$330\.00 are not banked yet/.test(JSON.stringify(near.body)), said(near));
    const cash = await stopped('220.00 of takings still in cash in hand: a 220.00 Sale is held', 'move_cash', () => sale(20000, 2000));
    const otherRef = lineRef(), otherId = cash.body && cash.body.existing && cash.body.existing[0].entry_id;
    const other = [await sale(20000, 2000, { client_ref: otherRef, another_than: [otherId] }), await sale(20000, 2000, { client_ref: otherRef, another_than: [otherId] })];
    const answers = (await withEntity(id, (h) => h.query("SELECT by FROM books_change_log WHERE entity_id = $1 AND field = 'another_than' AND new = $2", [id, String(otherId)]))).rows;
    ok('"No, this is other money": posted once on two presses, kept with the name', other[0].status === 200 && other[1].body.entry_id === other[0].body.entry_id && answers.length === 1 && !!answers[0].by, said(other[0]) + said(other[1]) + JSON.stringify(answers));
    await stopped('660.00 is an open invoice: a Sale of it is held', 'match_invoice', () => sale(60000, 6000));
    await stopped('and so is the same figure as the owner\'s money', 'match_invoice', () => event({ date: E, kind: 'capital', amount_minor: 66000, into: 'bank', client_ref: lineRef() }));
    await stopped('100.00 from the payer of an open invoice, named in the bank\'s words, is held', 'match_invoice', () => sale(9091, 909, { narration: 'OSKO HARTWELL 100' }));
    const cleared = await event({ date: E, kind: 'contra', from: 'card', to: 'bank', amount_minor: 32700, fee: 3, client_ref: lineRef() });
    ok('"Yes, clear them": 327.00 to the bank and 3.00 of fee posts through the card settlement', cleared.status === 200, said(cleared));
    const after = await sale(29545, 2955);
    ok('325.00 once nothing is open on the card account: no question, it posts', after.status === 200, said(after));

    const own = await event({ kind: 'capital', amount_minor: 500000, into: second, client_ref: lineRef() });
    ok('owner\'s money 5,000.00 into the second bank account', (await moved(own)) === JSON.stringify([[roleOfSecond, 500000], ['capital', -500000]].sort()), said(own) + (await moved(own)));
    const free = await event({ kind: 'bank_sale', amount_minor: 20000, supply_kind: 'gst_free', client_ref: lineRef() });
    ok('GST-free 200.00 on the GST-free sales ledger, no tax', (await moved(free)) === JSON.stringify([['bank', 20000], ['sales_gst_free', -20000]].sort()), said(free) + (await moved(free)));
    const taxed = await event({ kind: 'bank_sale', amount_minor: 100000, output_tax_minor: 10000, client_ref: lineRef() });
    ok('taxable 1,100.00 = 1,000.00 + 100.00', (await moved(taxed)) === JSON.stringify([['bank', 110000], ['sales', -100000], [OUTPUT, -10000]].sort()), said(taxed) + (await moved(taxed)));

    const typed = await event({ kind: 'capital', amount_minor: 33000, into: 'bank', client_ref: 'typed-' + RUN });
    const deposit = { kind: 'bank_sale', amount_minor: 30000, output_tax_minor: 3000, client_ref: lineRef() };
    const held = await event(deposit);
    ok('330.00 already in the bank: the sale is refused and names the entry', typed.status === 200 && held.status === 409 && held.body.code === 'BANK_MONEY_STANDS' && held.body.existing[0].entry_id === typed.body.entry_id, said(typed) + said(held));
    const passed = await event(Object.assign({ another_than: [typed.body.entry_id] }, deposit));
    ok('said to be other money: posted', passed.status === 200, said(passed));
    const again = await event(Object.assign({ another_than: [typed.body.entry_id] }, deposit));
    ok('pressed twice: posted once', again.status === 200 && again.body.entry_id === passed.body.entry_id, said(again));
    const kept = (await withEntity(id, (h) => h.query("SELECT new, by FROM books_change_log WHERE entity_id = $1 AND field = 'another_than' AND new = $2", [id, String(typed.body.entry_id)]))).rows;
    ok('the answer is kept with the name', kept.length === 1 && !!kept[0].by, JSON.stringify(kept));
    const stray = await event({ kind: 'capital', amount_minor: 100, into: 'bank', supply_kind: 'gst_free', client_ref: lineRef() });
    ok('a sale kind on owner\'s money is refused, not ignored', stray.status === 422, said(stray));

    /* held for the owner's OK: the same question is asked again at accept. The bookkeeper is a whole-business manager seat where the owner asked to approve. */
    const { rows: [made] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', true, true, 'manager') RETURNING identity_id, display_name", [bridgeId + 'k', 'Keeper ' + RUN, id, (bridgeId + 'k').toLowerCase()]);
    const keeper = { identity_id: made.identity_id, identity_type: 'actor', parent_entity_id: id, bridge_id: bridgeId, display_name: made.display_name, hat: 'manager', access_level: 'editor', whole_entity: true, can_see_costs: true };
    await require(path.join(API, 'lib', 'policy.js')).set(id, { books_owner_approves: 'on' });
    const held440 = await call(keeper, 'POST', '/api/books/events', { kind: 'bank_sale', date: D, amount_minor: 40000, output_tax_minor: 4000, client_ref: lineRef() });
    const meanwhile = await event({ kind: 'capital', amount_minor: 44000, into: 'bank', client_ref: 'meanwhile-' + RUN });
    const entriesNow = async () => (await withEntity(id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [id]))).rows[0].n;
    const before = await entriesNow();
    const accept = (held) => call(who, 'POST', '/api/books-actions/' + held.body.action_id + '/accept', { store_id: id, body_hash: held.body.body_hash, total_minor: held.body.total_minor, currency: held.body.currency });
    const lateYes = await accept(held440);
    ok('held, then the same money typed in: the accept is refused and nothing is posted', held440.status === 202 && meanwhile.status === 200 && lateYes.status === 409 && /already in the books/.test(JSON.stringify(lateYes.body)) && (await entriesNow()) === before, said(held440) + said(lateYes));
    const held550 = await call(keeper, 'POST', '/api/books/events', { kind: 'bank_sale', date: D, amount_minor: 50000, output_tax_minor: 5000, client_ref: lineRef() });
    const yes = await accept(held550);
    ok('held with nothing standing: accepted and posted once', held550.status === 202 && yes.status === 200 && (await entriesNow()) === before + 1, said(held550) + said(yes));
    await require(path.join(API, 'lib', 'policy.js')).set(id, { books_owner_approves: 'off' });
    /* a company has no owner's capital: the same answer from a bank line is refused in words and writes nothing */
    await withEntity(id, (h) => Setup.save(h, id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash', form: 'company' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, id));
    const had = await count();
    const company = await event({ kind: 'capital', amount_minor: 12345, into: 'bank', client_ref: lineRef() });
    ok('a company: money in as the owner\'s capital is refused and nothing is written', company.status === 422 && /keeps no owner's capital/.test(JSON.stringify(company.body)) && (await count()) === had, said(company));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
