'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-line-money-in.realstack.cjs — BANK-PICK-PARTY-1 (api), MONEY IN: a CUSTOMER bill paid through a bank line, on a REAL Postgres as cb_app (RLS on).
 * An AU cash-basis shop. HAND-COMPUTED (AUD, minor units): customer C has a bill of 150.00 (15000) that includes GST 13.64 (1364; net 136.36 = 13636).
 *   1 the bank line (money IN) of 20.00 (2000) is allocated to the bill: the cash-basis return counts the PAID SHARE only: 1A GST = 1.82 (182: 1364 x 2000 / 15000 = 181.87, rounded half up),
 *     G1 sales = 18.18 (1818) as the pack reads it (the part of the 20.00 that is not GST). (The engine's own hand figure, reg-au-v106 documentRows_.)
 *   2 the same press again (lost answer) → the first payment, duplicate true, one row.
 *   3 the same ref with another allocation (1000) → 409 EVENT_REF_REUSED in words; one row.
 *   4 a bill line with no amount_minor → 422 in words (never a 500).
 *   5 30.00 kept on account, settled against the bill in Dues (confirm), the same press late → 409 "already in the books as entry" with NO "reverse it first".
 *   6 the rest, 100.00, settles the bill: 20.00 + 30.00 + 100.00 = 150.00 → G1 150.00, 1A 13.64.
 * Sign-in is a stand-in as tests/payee-memo.realstack.cjs. Throwaway database only. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-line-money-in.realstack.cjs
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankin_test_secret_at_least_32_chars_padding';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));
const EXPECTED = 23;
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const show = (what, value) => console.log('  SEE  ' + what + ' ' + JSON.stringify(value).slice(0, 1500));
const RUN = 'bi' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Money in ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bi-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const day = shopToday('Australia/Sydney'); /* both shops here are in Sydney */
/** the BAS quarter that holds a day, by hand: the year starts in July and carries the number of the year it starts in (2026-08-10 = 2026-Q1, 2027-01-01 = 2026-Q3) */
const quarterOf = (iso) => { const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)); return (m >= 7 ? y : y - 1) + '-Q' + (Math.floor(((m + 5) % 12) / 3) + 1); };
const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);
const LINE = 'bank:' + FP + '-1';

async function main() {
  const M = await business('m'), C = await business('c');
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [M.id, C.id, 'Customer C']));
    const own = ownerOf(M);
    ok('0 the ledger is on', (await call(own, 'POST', '/api/books/enable', {})).status === 200);
    const accounts = (await call(own, 'GET', '/api/books/accounts')).body;
    const list = accounts.accounts || accounts.rows || accounts || [];
    show('accounts', list.map((a) => [a.code, a.name, a.role]));
    const byRole = (role, re) => (list.find((a) => a.role === role) || list.find((a) => re.test(a.name || '')) || {}).code;
    const debtors = byRole('debtors', /receivable|debtor/i), sales = byRole('sales', /^sales/i), gst = byRole('output_tax', /gst/i);
    ok('0 the chart has debtors, sales and a GST ledger', !!(debtors && sales && gst), JSON.stringify([debtors, sales, gst]));
    const journal = await call(own, 'POST', '/api/books/entries', { narration: 'Invoice 150.00 incl GST', date: day, client_ref: 'inv-' + RUN, lines: [{ code: debtors, dr_minor: 15000, party_id: C.id }, { code: sales, cr_minor: 13636, tax_rate: '10' }, { code: gst, cr_minor: 1364 }] });
    show('journal', [journal.status, journal.body]);
    ok('0 the invoice journal posts', journal.status === 200 && journal.body && journal.body.entry_id, JSON.stringify([journal.status, journal.body]));
    const bills = await withEntity(M.id, (h) => h.query("SELECT ref, ref_kind, side, amount_minor, entry_id FROM party_item WHERE entity_id = $1 AND party_id = $2 ORDER BY item_id", [M.id, C.id])).then((r) => r.rows);
    show('party items', bills);
    const billRef = (bills.find((b) => b.ref_kind !== 'allocation') || {}).ref;
    ok('0 the invoice made a bill the customer owes (a party item)', !!billRef, JSON.stringify(bills));
    const pay = (extra) => call(own, 'POST', '/api/books/payments', Object.assign({ party_id: C.id, direction: 'in', amount_minor: 2000, mode: 'bank', received_at: day, reference: LINE, client_ref: LINE, bank_line: true, allocations: [{ against_ref: billRef, amount_minor: 2000 }] }, extra));
    const first = await pay({});
    show('first press', [first.status, first.body]);
    ok('1 the 20.00 line posts against the bill', first.status === 200 && first.body && first.body.payment && first.body.payment.duplicate === false, JSON.stringify([first.status, first.body]));
    /* booksfix2-1224: no period named, so the read's own default (the period holding today) answers; a month named on a quarterly business is refused now, where it used to fall to this same default */
    const boxesOf = async () => ((await call(own, 'GET', '/api/books/returns')).body.boxes || []).map((x) => [x.code, x.amount_minor, x.tax_minor]);
    const boxes1 = await boxesOf();
    show('boxes after 20.00', boxes1.filter((x) => x[1] || x[2]));
    const at = (boxes, code) => (boxes.find((x) => x[0] === code) || [])[1] === undefined ? null : boxes.find((x) => x[0] === code);
    ok('1 the cash-basis return counts the PAID SHARE: G1 20.00 and 1A GST 1.82 (1364 x 2000 / 15000, half up)', (at(boxes1, 'G1') || [])[1] === 2000 && [(at(boxes1, '1A') || [])[1], (at(boxes1, '1A') || [])[2]].includes(182), JSON.stringify(boxes1.filter((x) => x[1] || x[2])));
    const again = await pay({});
    ok('2 the same press again: duplicate true, the same payment', again.status === 200 && again.body.payment.duplicate === true && again.body.payment.payment_id === first.body.payment.payment_id, JSON.stringify([again.status, again.body]));
    const other = await pay({ allocations: [{ against_ref: billRef, amount_minor: 1000 }] });
    ok('3 another allocation on the same ref: 409 EVENT_REF_REUSED in words', other.status === 409 && other.body && other.body.code === 'EVENT_REF_REUSED' && JSON.stringify(other.body).includes('Reverse it first to change it.'), JSON.stringify([other.status, other.body]));
    const rows = await withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM books_payment WHERE entity_id = $1 AND client_ref = $2", [M.id, LINE])).then((r) => r.rows[0].n);
    ok('3 ONE payment row', rows === 1, rows);
    /* 4 — a body with a bill and no amount is a 4xx in words, never a 500, and nothing is left */
    const LINE2 = 'bank:' + FP + '-2', LINE3 = 'bank:' + FP + '-3';
    const noAmount = await pay({ client_ref: LINE2, reference: LINE2, amount_minor: 3000, allocations: [{ against_ref: billRef }] });
    ok('4 a bill line with no amount_minor: 422 in words, not a 500', noAmount.status === 422 && /no amount/i.test(JSON.stringify(noAmount.body)), JSON.stringify([noAmount.status, noAmount.body]));
    /* 5 — money in kept on account, settled in Dues later, then the same press late: "already in the books", nothing to reverse */
    const kept = await pay({ client_ref: LINE2, reference: LINE2, amount_minor: 3000, allocations: undefined, allocate: 'none' });
    ok('5 a 30.00 line kept on account posts', kept.status === 200 && kept.body.payment && kept.body.payment.duplicate === false, JSON.stringify([kept.status, kept.body]));
    const confirm = await call(own, 'POST', '/api/books/payments/' + kept.body.payment.payment_id + '/confirm', { allocations: [{ against_ref: billRef, amount_minor: 3000 }] });
    ok('5 Dues settles it against the bill (confirm 200)', confirm.status === 200, JSON.stringify([confirm.status, confirm.body]));
    const late = await pay({ client_ref: LINE2, reference: LINE2, amount_minor: 3000, allocations: undefined, allocate: 'none' });
    ok('5 the same press late: 409 "already in the books as entry", and NO "reverse it first"', late.status === 409 && late.body.code === 'EVENT_REF_REUSED' && /already in the books as entry/.test(JSON.stringify(late.body)) && !/Reverse it first/.test(JSON.stringify(late.body)), JSON.stringify([late.status, late.body]));
    /* 6 — the rest later: 130.00 settles the bill, the return then holds all of its GST (13.64) and G1 150.00 */
    const rest = await pay({ client_ref: LINE3, reference: LINE3, amount_minor: 10000, allocations: [{ against_ref: billRef, amount_minor: 10000 }] });
    ok('6 the rest of the bill (100.00) posts', rest.status === 200 && rest.body.payment.duplicate === false, JSON.stringify([rest.status, rest.body]));
    const boxes2 = await boxesOf();
    show('boxes after the bill is settled', boxes2.filter((x) => x[1] || x[2]));
    ok('6 the bill is fully paid (20.00 + 30.00 + 100.00): G1 150.00 and 1A 13.64', (at(boxes2, 'G1') || [])[1] === 15000 && [(at(boxes2, '1A') || [])[1], (at(boxes2, '1A') || [])[2]].includes(1364), JSON.stringify(boxes2.filter((x) => x[1] || x[2])));
    /* 7 — a bill line of 0 or a minus amount is refused in words (billsOf), and nothing is posted */
    const LINE4 = 'bank:' + FP + '-4', LINE5 = 'bank:' + FP + '-5';
    const zero = await pay({ client_ref: LINE4, reference: LINE4, amount_minor: 500, allocations: [{ against_ref: billRef, amount_minor: 0 }] });
    ok('7 a bill line of 0: 422 in words, nothing posted', zero.status === 422 && /settles nothing/.test(JSON.stringify(zero.body)), JSON.stringify([zero.status, zero.body]));
    const minus = await pay({ client_ref: LINE5, reference: LINE5, amount_minor: 500, allocations: [{ against_ref: billRef, amount_minor: -100 }] });
    ok('7 a bill line of -100: 422 in words, nothing posted', minus.status === 422 && /minus amount/.test(JSON.stringify(minus.body)), JSON.stringify([minus.status, minus.body]));
    const stray = await withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM books_payment WHERE entity_id = $1 AND client_ref IN ($2, $3)", [M.id, LINE4, LINE5])).then((r) => r.rows[0].n);
    ok('7 and no payment row for either', stray === 0, stray);
    ok('7 a text amount "3000" is refused in words (the web and the bank page send numbers)', (await pay({ client_ref: 'bank:' + FP + '-8', allocations: [{ against_ref: billRef, amount_minor: '3000' }] })).status === 422);

    /* 8 — a NORMAL sales bill (sale_bill to a named customer, as a sent invoice posts it): 20.00 of 150.00 in one BAS quarter, the rest in the next */
    const M2 = await business('n'), C2 = await business('d');
    await withEntity(M2.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M2.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M2.id));
    await withEntity(M2.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [M2.id, C2.id, 'Customer D']));
    const own2 = ownerOf(M2);
    ok('8 the second shop ledger is on', (await call(own2, 'POST', '/api/books/enable', {})).status === 200);
    const chitId = crypto.randomUUID();
    const sold = await withEntity(M2.id, async (h) => {
      const invoice = await require(path.join(API, 'lib', 'send-money.js')).invoiceOfLines({ lines: [{ particulars: 'Goods', quantity: 1, unit: 'pc', price: 150, total: 150, list_price: 150, gst_rate: 10 }], sellerId: M2.id, buyerId: C2.id, business_json: { billed_at: '2026-08-10T00:00:00Z' }, currency_code: 'AUD' });
      return require(path.join(API, 'lib', 'books.js')).postEntry(h, M2.id, { type: 'sale_bill', date: '2026-08-10', currency: 'AUD', party: C2.id, source_chit_id: chitId, source_ref: 'chit:' + chitId, against_ref: chitId, by_rate: require(path.join(API, 'lib', 'books-hooks.js')).byRateOf(invoice).rows, paid: {}, round_off: 0 });
    }).then((r) => ({ ok: true, r }), (e) => ({ ok: false, e }));
    show('sale_bill', sold.ok ? sold.r : [sold.e && sold.e.code, sold.e && sold.e.message]);
    ok('8 the sale_bill of 150.00 (136.36 + GST 13.64) posts', sold.ok && sold.r.entry_id, sold.ok ? '' : String(sold.e && sold.e.stack).slice(0, 600));
    const items = await withEntity(M2.id, (h) => h.query("SELECT ref, ref_kind, side, amount_minor FROM party_item WHERE entity_id = $1 AND party_id = $2 ORDER BY item_id", [M2.id, C2.id])).then((r) => r.rows);
    show('sale_bill party items', items);
    const sref = (items.find((x) => x.ref_kind === 'bill') || {}).ref;
    const payAt = (ref, amount, date) => call(own2, 'POST', '/api/books/payments', { party_id: C2.id, direction: 'in', amount_minor: amount, mode: 'bank', received_at: date, reference: ref, client_ref: ref, bank_line: true, allocations: [{ against_ref: sref, amount_minor: amount }] });
    const p1 = await payAt('bank:' + FP + '-91', 2000, '2026-08-15'), p2 = await payAt('bank:' + FP + '-92', 13000, day);
    ok('8 20.00 in the first quarter and 130.00 in this one both post', p1.status === 200 && p2.status === 200, JSON.stringify([p1.status, p1.body, p2.status, p2.body]).slice(0, 700));
    const boxesFor = async (period) => ((await call(own2, 'GET', '/api/books/returns?period=' + period)).body.boxes || []).map((x) => [x.code, x.amount_minor]);
    const q1 = await boxesFor('2026-Q1'), q2 = await boxesFor(quarterOf(day)); /* the owner, 1 Jan 2027: this quarter from today's date */
    show('quarter 1 and ' + quarterOf(day), [q1.filter((x) => x[1]), q2.filter((x) => x[1])]);
    const box = (list, code) => (list.find((x) => x[0] === code) || [])[1];
    ok('8 first quarter: G1 20.00, 1A 1.82; this quarter: G1 130.00, 1A 11.82; together 150.00 and 13.64', box(q1, 'G1') === 2000 && box(q1, '1A') === 182 && box(q2, 'G1') === 13000 && box(q2, '1A') === 1182, JSON.stringify([q1.filter((x) => x[1]), q2.filter((x) => x[1])]));
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail || pass < EXPECTED) { console.log(fail ? '' : 'FAIL only ' + pass + ' of ' + EXPECTED + ' checks ran'); process.exitCode = 1; }
  process.exit(process.exitCode || 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
