'use strict';
/**
 * tests/books-two-bills-one-number.realstack.cjs - one supplier's number typed on two bills: reversing (or correcting) one entry takes only THAT entry's money off what is owed. On a REAL Postgres
 * as cb_app through the real routes.
 * HAND FIGURES  made-up, a shop not registered for GST. Two bills CB-120 of 120.00: reverse one, 120.00 still owed. 120.00 and 80.00: reverse the 120.00, 80.00 still owed. 120.00 twice with 50.00 paid: reverse one,
 *               70.00 still owed. A credit note of 20.00 on one of two 120.00 invoices, reversed: 240.00 again. In every case the open items on the control account add up to the ledger's balance.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-two-bills-one-number.realstack.cjs
 * CARD      14-accounting/books-posting
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'twobills_test_secret_at_least_32_chars_pad';
const { shopDayAt } = require('./lib/shop-day.cjs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
let owner = null;
const fakeAuth = (req, res, next) => { req.identity = owner; return next(); };
fakeAuth.entityOf = (req) => req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const Setup = require(path.join(API, 'lib', 'country-setup.js'));
const EXPECTED = 11; /* the checks below, counted; fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + JSON.stringify(info).slice(0, 700) : '')); } };
const RUN = 'tb' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const DAY = shopDayAt(-5, 'Australia/Sydney');

async function call(method, route, body) {
  const res = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'idempotency-key': 'tb-' + crypto.randomUUID() }, body: body === undefined ? undefined : JSON.stringify(body) });
  let answer = null;
  try { answer = await res.json(); } catch (_) { answer = null; }
  return { status: res.status, body: answer || {} };
}
async function identityOf(tag, name) {
  const bridge = 'CB' + RUN + tag;
  const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id", [bridge, name, bridge.toLowerCase()]);
  return { id: row.identity_id, bridge };
}
async function posted(body) {
  const answer = await call('POST', '/api/books/events', Object.assign({ date: DAY, client_ref: RUN + crypto.randomUUID() }, body));
  if (answer.status !== 200) throw new Error(body.event + ' ' + JSON.stringify([answer.status, answer.body]).slice(0, 600));
  return answer.body;
}
/** [what the party's open items add up to, what the control account's open items add up to, what its ledger balance is] in minor units, each plus when owed (a creditor's ledger is a credit) */
const standing = (party, role) => withEntity(owner.identity_id, async (handle) => {
  const control = 'SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = $2';
  const { rows: [one] } = await handle.query(`SELECT
    (SELECT coalesce(sum(amount_minor), 0) FROM party_item WHERE entity_id = $1 AND account_id IN (${control}) AND party_id = $3)::bigint AS party,
    (SELECT coalesce(sum(amount_minor), 0) FROM party_item WHERE entity_id = $1 AND account_id IN (${control}))::bigint AS items,
    (SELECT coalesce(sum(dr_minor - cr_minor), 0) FROM journal_line WHERE entity_id = $1 AND account_id IN (${control}))::bigint AS ledger`, [owner.identity_id, role, party]);
  return [Number(one.party), Number(one.items), (role === 'creditors' ? -1 : 1) * Number(one.ledger)];
});
/** what the party's page still shows as owed, over its bills */
const owedOnPage = async (party, side) => {
  const answer = (await call('GET', '/api/books/party/' + party + '/bills?side=' + side + '&state=all&tab=all&limit=50')).body;
  return (answer.bills || answer.rows || []).reduce((total, bill) => total + Number(bill.owed_minor || 0), 0);
};
const reverse = (entry) => call('POST', '/api/books/entries/' + entry.entry_id + '/reverse', { reason: 'typed twice' });
/** reverse one of the entries and check: the party owes `owed` minor units on its page and in its items, and the items are the ledger */
async function afterReversal(what, { party, role, side, entry, owed }) {
  const answer = await reverse(entry);
  ok(what + ': the entry is reversed', answer.status >= 200 && answer.status < 300, answer);
  const [mine, items, ledger] = await standing(party, role), shown = await owedOnPage(party, side);
  ok(what + ': ' + (owed / 100).toFixed(2) + ' still owed, and the open items are the ledger', Math.abs(mine) === owed && shown === owed && items === ledger, { mine, items, ledger, shown });
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-correct.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const shop = await identityOf('m', 'Two bills ' + RUN);
    owner = { identity_id: shop.id, bridge_id: shop.bridge, identity_type: 'entity', parent_entity_id: null, display_name: 'Two bills ' + RUN };
    await net.nodeOf(shop.id, { ensure: true });
    await withEntity(shop.id, (h) => Setup.save(h, shop.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, source: { tax: 'typed' } }, shop.id));
    const on = await call('POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + JSON.stringify(on));
    await require('./lib/shop-day.cjs').beganLongAgo(shop.id);
    const supplier = async (tag) => {
      const made = await identityOf(tag, 'Supplier ' + tag + ' ' + RUN);
      await withEntity(shop.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [shop.id, made.id, 'Supplier ' + tag]));
      return made.id;
    };
    const klass = (await call('GET', '/api/books/events')).body.picks.expense_class[0];
    const line = (price) => [{ name: 'Supplies', qty: 1, unit_price: price, gst_rate: 0 }];
    const bill = (party, price) => posted({ event: 'supplier_bill', supplier: party, class: klass.role || klass.code, price_includes_tax: 'true', lines: line(price), doc_no: 'CB-120' });
    const creditors = (party, entry, owed) => ({ party, role: 'creditors', side: 'supplier', entry, owed });

    const same = await supplier('a'), first = await bill(same, 120);
    await bill(same, 120);
    await afterReversal('two bills of 120.00', creditors(same, first, 12000));

    const differ = await supplier('b'), big = await bill(differ, 120);
    await bill(differ, 80);
    await afterReversal('120.00 and 80.00', creditors(differ, big, 8000));

    const paid = await supplier('c'), one = await bill(paid, 120);
    await bill(paid, 120);
    /* another supplier holds CB-120 already, so this one's is kept under the number and its own id: the payment names the bill as it is kept */
    const kept = await withEntity(shop.id, async (h) => (await h.query('SELECT ref FROM party_item WHERE entity_id = $1 AND party_id = $2 AND ref = against_ref ORDER BY created_at, item_id LIMIT 1', [shop.id, paid])).rows[0].ref); /* the FIRST bill, the one reversed below */
    const paidOut = await call('POST', '/api/books/payments', { party_id: paid, direction: 'out', amount_minor: 5000, mode: 'cash', received_at: DAY, client_ref: RUN + 'pay', allocations: [{ against_ref: kept, amount_minor: 5000 }], acknowledge: ['seems_duplicated'] /* two of 120.00: paying one is asked once */ });
    if (paidOut.status !== 200) throw new Error('payment ' + JSON.stringify(paidOut).slice(0, 600));
    await afterReversal('two bills of 120.00, 50.00 paid', creditors(paid, one, 7000));

    const corrected = await supplier('d'), wrong = await bill(corrected, 120);
    await bill(corrected, 120);
    const lines = await withEntity(shop.id, async (h) => (await h.query(`SELECT a.code, l.dr_minor, l.cr_minor, l.party_id FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id WHERE l.entity_id = $1 AND l.entry_id = $2`, [shop.id, wrong.entry_id])).rows);
    const redone = await call('POST', '/api/books/entries/' + wrong.entry_id + '/correct', { reason: 'it was 90.00', client_ref: RUN + 'fix', lines: lines.map((row) => Object.assign({ code: row.code, dr_minor: Number(row.dr_minor) ? 9000 : 0, cr_minor: Number(row.cr_minor) ? 9000 : 0 }, row.party_id ? { party_id: row.party_id } : {})) });
    const [mine, items, ledger] = await standing(corrected, 'creditors'), shown = await owedOnPage(corrected, 'supplier');
    ok('one of two bills corrected to 90.00: 210.00 owed on the page and in the items, and the open items are the ledger', redone.status >= 200 && redone.status < 300 && Math.abs(mine) === 21000 && shown === 21000 && items === ledger, { redone, mine, items, ledger, shown });

    const customer = (await withEntity(shop.id, (h) => require(path.join(API, 'lib', 'local-identity')).addCustomer(h, shop.id, { name: 'Customer ' + RUN }))).local.identity_id;
    const invoice = () => posted({ event: 'sale_invoice', customer, price_includes_tax: 'true', lines: line(120), doc_no: 'INV-9' });
    const sold = await invoice();
    await invoice();
    const note = await posted({ event: 'sale_credit_note', customer, against_ref: 'INV-9', amount: 20 });
    const debtors = (entry, owed) => ({ party: customer, role: 'debtors', side: 'customer', entry, owed });
    await afterReversal('a credit note of 20.00 on one of two invoices', debtors(note, 24000));
    await afterReversal('then one of the two invoices', debtors(sold, 12000));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((error) => { console.log('FAIL threw: ' + (error.stack || error.message)); process.exit(1); });
