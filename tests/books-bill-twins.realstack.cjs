'use strict';
/**
 * tests/books-bill-twins.realstack.cjs - two supplier bills under one number stay two rows, marked -01 and -02. On a REAL Postgres as cb_app through the real routes; needs b996.
 * HAND FIGURES  made-up, a shop not registered for GST. Bills CB-120 of 120.00 twice on one day: two rows of 120.00, -01 and -02, 240.00 owed. A third: -03, 360.00. The first reversed: 240.00; a new one is -04, 360.00.
 *               Another supplier's CB-120, and one supplier's CB-7 of 80.00 and then 90.00 on another day: no "Seems duplicated". Two of 120.00 with 50.00 paid on -01, -01 reversed: 70.00 owed, the 50.00 on -02.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-bill-twins.realstack.cjs
 * CARD      14-accounting/books-posting
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'billtwins_test_secret_at_least_32_chars_pad';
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
const EXPECTED = 20; /* the checks below, counted; fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + JSON.stringify(info).slice(0, 3000) : '')); } };
const RUN = 'bt' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const DAY = shopDayAt(-5, 'Australia/Sydney');

async function call(method, route, body) {
  const res = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'idempotency-key': 'bt-' + crypto.randomUUID() }, body: body === undefined ? undefined : JSON.stringify(body) });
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
/** the supplier's bills as the party page lists them, in mark order: { label, words, owed, ref, no } */
async function rowsOf(party) {
  const answer = (await call('GET', '/api/books/party/' + party + '/bills?side=supplier&state=all&tab=all&limit=50')).body;
  return (answer.bills || answer.rows || [])
    .map((bill) => ({ label: bill.duplicate ? bill.duplicate.label : null, words: bill.duplicate ? bill.duplicate.words : null, owed: Number(bill.owed_minor || 0), fromAccount: bill.from_account_minor, status: bill.status, ref: bill.ref, no: bill.bill_no }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));
}
/** money paid to the supplier that stands on no bill, as the same list says it (printed when a case is red) */
const onAccount = async (party) => (await call('GET', '/api/books/party/' + party + '/bills?side=supplier&state=all&tab=all&limit=50')).body.on_account_minor;
const owed = (rows) => rows.reduce((total, one) => total + one.owed, 0);
/** what stands open on one bill by its own payments: what the list still owes on it plus the money on account the list counts against it */
const openOn = (row) => row ? row.owed + Number(row.fromAccount) : null;
const labels = (rows) => rows.map((one) => one.label).join();

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-correct.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const shop = await identityOf('m', 'Twin bills ' + RUN);
    owner = { identity_id: shop.id, bridge_id: shop.bridge, identity_type: 'entity', parent_entity_id: null, display_name: 'Twin bills ' + RUN };
    await net.nodeOf(shop.id, { ensure: true });
    await withEntity(shop.id, (h) => Setup.save(h, shop.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, source: { tax: 'typed' } }, shop.id));
    const on = await call('POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + JSON.stringify(on));
    const supplier = async (tag) => {
      const made = await identityOf(tag, 'Supplier ' + tag + ' ' + RUN);
      await withEntity(shop.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [shop.id, made.id, 'Supplier ' + tag]));
      return made.id;
    };
    const klass = (await call('GET', '/api/books/events')).body.picks.expense_class[0];
    const lines = (price) => [{ name: 'Supplies', qty: 1, unit_price: price, gst_rate: 0 }];
    const body = (party, number, price, extra) => Object.assign({ event: 'supplier_bill', supplier: party, class: klass.role || klass.code, price_includes_tax: 'true', lines: lines(price), doc_no: number }, extra);

    const one = await supplier('a');
    const first = await posted(body(one, 'CB-120', 120));
    ok('the first bill says nothing about duplicates', !/Seems duplicated/.test(String(first.note || '')), first);
    const look = await call('POST', '/api/books/preview', Object.assign({ date: DAY }, body(one, 'cb 120', 120)));
    ok('before saving the second, it is said', (look.body.flags || []).some((flag) => /Seems duplicated/.test(flag)), look.body);
    const second = await posted(body(one, 'CB-120', 120));
    ok('the second is saved, never refused, and says it', /Seems duplicated.*CB-120-01 and CB-120-02/.test(String(second.note || '')), second);
    let rows = await rowsOf(one);
    ok('two rows of 120.00, marked -01 and -02, 240.00 owed, the printed number unchanged', rows.length === 2 && labels(rows) === 'CB-120-01,CB-120-02' && rows.every((r) => r.words === 'Seems duplicated' && r.no === 'CB-120') && owed(rows) === 24000, rows);

    const pay = await call('POST', '/api/books/payments/preview', { party_id: one, direction: 'out', amount_minor: 12000, currency: 'AUD', allocate: 'oldest_first' });
    ok('before paying, it is said', (pay.body.warnings || []).some((w) => w.code === 'seems_duplicated'), pay.body);

    const note = await call('POST', '/api/books/events', { event: 'debit_note', date: DAY, client_ref: RUN + 'note', supplier: one, against_ref: 'CB-120', lines: lines(20) });
    ok('a debit note naming the plain number is asked which, with both', note.status === 409 && /CB-120-01/.test(JSON.stringify(note.body)) && /CB-120-02/.test(JSON.stringify(note.body)), note);

    await posted(body(one, 'CB-120', 120));
    rows = await rowsOf(one);
    ok('a third is -03', labels(rows) === 'CB-120-01,CB-120-02,CB-120-03' && owed(rows) === 36000, rows);
    const undone = await call('POST', '/api/books/entries/' + first.entry_id + '/reverse', { reason: 'typed twice' });
    await posted(body(one, 'CB-120', 120));
    rows = await rowsOf(one);
    ok('the first reversed: its money leaves, and a new one is -04', undone.status < 300 && owed(rows) === 36000 && rows.some((r) => r.label === 'CB-120-04'), { undone, rows });

    const other = await supplier('b');
    const theirs = await posted(body(other, 'CB-120', 120));
    ok('another supplier with the same number is no duplicate', !/Seems duplicated/.test(String(theirs.note || '')), theirs);

    const monthly = await supplier('c');
    await posted(body(monthly, 'CB-7', 80, { date: shopDayAt(-40, 'Australia/Sydney') }));
    const next = await posted(body(monthly, 'CB-7', 90));
    ok('another day and another amount: no "Seems duplicated"', !/Seems duplicated/.test(String(next.note || '')), next);
    rows = await rowsOf(monthly);
    ok('and still two rows, marked apart', labels(rows) === 'CB-7-01,CB-7-02' && owed(rows) === 17000, rows);

    const asked = async (party, number, price) => ((await call('POST', '/api/books/preview', Object.assign({ date: DAY }, body(party, number, price)))).body.flags || []).filter((flag) => /Seems duplicated/.test(flag));
    const thrice = await supplier('y');
    await posted(body(thrice, 'CB-120', 120, { date: shopDayAt(-9, 'Australia/Sydney') }));
    const writings = [await asked(thrice, 'CB-120', 110), await asked(thrice, 'cb 120', 110), await asked(thrice, 'CB120', 110)];
    ok('before saving, the number is asked about at another day and amount, however it is written, naming the other bill', writings.every((flags) => flags.length === 1 && /bill CB-120 \(.*120\.00, /.test(flags[0])), writings);
    const elsewhere = await asked(await supplier('z'), 'CB-120', 110);
    ok('another supplier with that number is not asked', elsewhere.length === 0, elsewhere);

    const paid = await supplier('d');
    const mistake = await posted(body(paid, 'CB-9', 120));
    await posted(body(paid, 'CB-9', 120));
    const mine = (await rowsOf(paid))[0];
    const paidOut = await call('POST', '/api/books/payments', { party_id: paid, direction: 'out', amount_minor: 5000, mode: 'cash', received_at: DAY, client_ref: RUN + 'pay', allocations: [{ against_ref: mine.ref, amount_minor: 5000 }], acknowledge: ['seems_duplicated'] });
    const back = await call('POST', '/api/books/entries/' + mistake.entry_id + '/reverse', { reason: 'typed twice' });
    rows = await rowsOf(paid);
    ok('the paid one of a pair reversed: the 50.00 goes to the other, 70.00 owed, and it is said', paidOut.status === 200 && /CB-9-02/.test(String(back.body.words || '')) && owed(rows) === 7000, { paidOut, back, rows });

    /* A to G (cb-critic, 1 Jan 2027; added with Athi's yes of that day): a correction keeps the payment on the corrected bill, freed money is said, the question ends when the pair is paid */
    const byLabel = (list, label) => (list.find((one) => one.label === label) || {}).owed;
    const payOn = (party, ref, minor, day, tag) => call('POST', '/api/books/payments', { party_id: party, direction: 'out', amount_minor: minor, mode: 'cash', received_at: day, client_ref: RUN + tag, allocations: [{ against_ref: ref, amount_minor: minor }], acknowledge: ['seems_duplicated'] });
    /** the entry's own lines again at another amount (one debit, one credit), through the real correct door */
    const correctTo = async (entry, minor, tag) => {
      const old = await withEntity(shop.id, async (h) => (await h.query('SELECT a.code, l.dr_minor, l.cr_minor, l.party_id FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id WHERE l.entity_id = $1 AND l.entry_id = $2', [shop.id, entry])).rows);
      return call('POST', '/api/books/entries/' + entry + '/correct', { reason: 'wrong amount', client_ref: RUN + tag, lines: old.map((row) => Object.assign({ code: row.code, dr_minor: Number(row.dr_minor) ? minor : 0, cr_minor: Number(row.cr_minor) ? minor : 0 }, row.party_id ? { party_id: row.party_id } : {})) });
    };
    /** two bills of 120.00 under one number, 50.00 paid on -01, then -01 corrected to `minor` */
    const correctedPair = async (tag, number, minor) => {
      const party = await supplier(tag);
      const wrong = await posted(body(party, number, 120)), right = await posted(body(party, number, 120));
      const paidFirst = await payOn(party, (await rowsOf(party))[0].ref, 5000, DAY, 'pay' + tag);
      const fixed = await correctTo(wrong.entry_id, minor, 'fix' + tag);
      return { party, right, done: paidFirst.status === 200 && fixed.status >= 200 && fixed.status < 300, fixed, rows: await rowsOf(party) };
    };
    const a = await correctedPair('e', 'CB-11', 9000);
    ok('A corrected to 90.00: the 50.00 stays on it, 40.00 and 120.00 owed', a.done && a.rows.length === 2 && byLabel(a.rows, 'CB-11-01') === 4000 && byLabel(a.rows, 'CB-11-02') === 12000, a);
    const b = await correctedPair('f', 'CB-12', 3000);
    const untouched = b.rows.find((one) => one.label === 'CB-12-02') || {};
    ok('B corrected to 30.00: it is paid, the other has 120.00 open with 20.00 of it from money on account and is not part paid, and 20.00 is said to stay on account', b.done && (byLabel(b.rows, 'CB-12-01') || 0) === 0 && openOn(untouched) === 12000 && untouched.fromAccount === 2000 && untouched.status !== 'part' && /20\.00.*stays on account/.test(String(b.fixed.body.words || '')), { rows: b.rows, onAccount: await onAccount(b.party), words: b.fixed.body.words, done: b.done });
    const c = await correctedPair('g', 'CB-13', 12000);
    const gone = await call('POST', '/api/books/entries/' + c.right.entry_id + '/reverse', { reason: 'typed twice' });
    rows = (await rowsOf(c.party)).filter((one) => one.owed > 0);
    ok('C corrected, then the other reversed: 70.00 owed in all, on the corrected bill', c.done && gone.status < 300 && owed(rows) === 7000 && rows.length === 1 && rows[0].label === 'CB-13-01', { c, gone, rows });

    const unlike = await supplier('h');
    const early = await posted(body(unlike, 'CB-7', 80, { date: shopDayAt(-40, 'Australia/Sydney') }));
    await posted(body(unlike, 'CB-7', 90));
    const ahead = await payOn(unlike, (await rowsOf(unlike))[0].ref, 5000, DAY, 'payh');
    const off = await call('POST', '/api/books/entries/' + early.entry_id + '/reverse', { reason: 'not ours' });
    rows = (await rowsOf(unlike)).filter((one) => one.owed > 0);
    ok('D 80.00 and 90.00, the paid 80.00 reversed: 90.00 open on the other with 50.00 of it from money on account, not part paid, and 50.00 is said to stay on account', ahead.status === 200 && off.status < 300 && rows.length === 1 && rows[0].label === 'CB-7-02' && openOn(rows[0]) === 9000 && rows[0].fromAccount === 5000 && rows[0].status !== 'part' && /50\.00 paid on CB-7-01 stays on account with this supplier/.test(String(off.body.words || '')), { rows, onAccount: await onAccount(unlike), words: off.body.words, off: off.status, ahead });

    const settled = await supplier('k');
    await posted(body(settled, 'CB-15', 120));
    await posted(body(settled, 'CB-15', 120));
    const pair = await rowsOf(settled);
    const asks = async (minor) => ((await call('POST', '/api/books/payments/preview', { party_id: settled, direction: 'out', amount_minor: minor, currency: 'AUD', allocate: 'oldest_first' })).body.warnings || []).some((w) => w.code === 'seems_duplicated');
    const half = await payOn(settled, pair[0].ref, 12000, DAY, 'payk1'), whileOpen = await asks(12000);
    const rest = await payOn(settled, pair[1].ref, 12000, DAY, 'payk2');
    await posted(body(settled, 'CB-16', 60));
    const afterwards = await asks(6000);
    ok('G one of the pair still open: it is asked; both paid: a payment for another bill is not asked', half.status === 200 && rest.status === 200 && whileOpen === true && afterwards === false, { half, rest, whileOpen, afterwards });

    /* I a bank line of 120.00 for a doubled bill: asked first, nothing posted; "Pay anyway" posts it once */
    const fromBank = await supplier('q');
    await posted(body(fromBank, 'CB-17', 120));
    await posted(body(fromBank, 'CB-17', 120));
    const line = 'bank:' + crypto.randomBytes(12).toString('hex') + '-1';
    const payLine = (extra) => call('POST', '/api/books/payments', Object.assign({ party_id: fromBank, direction: 'out', amount_minor: 12000, mode: 'bank', received_at: DAY, allocate: 'oldest_first', reference: line, client_ref: line }, extra));
    const payments = () => withEntity(shop.id, async (h) => (await h.query('SELECT count(*)::int AS n FROM books_payment WHERE entity_id = $1 AND party_id = $2', [shop.id, fromBank])).rows[0].n);
    const held = await payLine(), none = await payments();
    const anyway = await payLine({ acknowledge: ['seems_duplicated'] }), once = await payments();
    rows = await rowsOf(fromBank);
    ok('I the bank line is asked first and posts nothing; "Pay anyway" posts one payment, 120.00 still owed', held.status === 409 && (held.body.warnings || []).some((w) => w.code === 'seems_duplicated') && none === 0 && anyway.status === 200 && once === 1 && owed(rows) === 12000, { held, none, anyway, once, rows });

    /* E stands last in this shop: it moves the creditors role to another ledger */
    const moved = await supplier('m2');
    await posted(body(moved, 'CB-44', 120));
    await posted(body(moved, 'CB-44', 120));
    const added = await call('POST', '/api/books/accounts', { name: 'Trade creditors two', parent_id: await withEntity(shop.id, async (h) => (await h.query("SELECT parent_id FROM ledger_account WHERE entity_id = $1 AND role = 'creditors' AND is_group = false", [shop.id])).rows[0].parent_id) });
    await withEntity(shop.id, async (h) => {
      /* the code goes with the role: two ledgers never share one, and the books refuse a role whose code another ledger holds */
      const code = (await h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'creditors' AND is_group = false", [shop.id])).rows[0].code;
      await h.query("UPDATE ledger_account SET role = NULL, code = '2199', name = 'Old creditors' WHERE entity_id = $1 AND role = 'creditors' AND is_group = false", [shop.id]);
      await h.query("UPDATE ledger_account SET role = 'creditors', code = $3 WHERE entity_id = $1 AND account_id = $2", [shop.id, added.body.account.account_id, code]);
    });
    const third = await call('POST', '/api/books/events', Object.assign({ date: DAY, client_ref: RUN + 'third' }, body(moved, 'CB-44', 120)));
    ok('E the creditors ledger changed in between: the third is saved and says -03, no error', third.status === 200 && /CB-44-03/.test(String(third.body.note || '')), { added, third });

    /* F another shop, registered, cash basis, quarterly: what was paid in October stays in October */
    const cash = await identityOf('n', 'Twin cash ' + RUN);
    owner = { identity_id: cash.id, bridge_id: cash.bridge, identity_type: 'entity', parent_entity_id: null, display_name: 'Twin cash ' + RUN };
    await net.nodeOf(cash.id, { ensure: true });
    await withEntity(cash.id, (h) => Setup.save(h, cash.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, cash.id));
    await call('POST', '/api/books/enable', {});
    const maker = await identityOf('p', 'Supplier p ' + RUN);
    await withEntity(cash.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [cash.id, maker.id, 'Supplier p']));
    const taxed = () => posted({ event: 'supplier_bill', supplier: maker.id, class: klass.role || klass.code, price_includes_tax: 'true', supplier_gstin: '12345679016', date: '2026-09-12', doc_no: 'CB-20', tax_invoice: 'held' /* over A$82.50 the GST waits until the tax invoice is held */, lines: [{ name: 'Supplies', qty: 1, unit_price: 110, gst_rate: 10 }] });
    const sept = await taxed();
    await taxed();
    const october = await payOn(maker.id, (await rowsOf(maker.id))[0].ref, 5500, '2026-10-05', 'payp');
    const undo = await call('POST', '/api/books/entries/' + sept.entry_id + '/reverse', { reason: 'typed twice' });
    const claimed = async (day) => {
      const table = (await call('GET', '/api/books/returns?frequency=quarterly&on=' + day)).body;
      const period = (table.periods || []).find((one) => one.start <= day && day <= one.end);
      const form = period ? (await call('GET', '/api/books/returns?frequency=quarterly&period=' + encodeURIComponent(period.period))).body : table;
      const box = (form.boxes || []).find((one) => one.code === '1B');
      return box ? Number(box.amount_minor) : null;
    };
    const quarters = [await claimed('2026-09-30'), await claimed('2026-10-05')];
    ok('F cash basis: 55.00 paid on 5 October, the September twin reversed: 1B 0.00 in Jul-Sep and 5.00 in Oct-Dec', october.status === 200 && undo.status < 300 && quarters[0] === 0 && quarters[1] === 500, { quarters, billNote: sept.note, undo: undo.body.words, undone: undo.status, october });
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((error) => { console.log('FAIL threw: ' + (error.stack || error.message)); process.exit(1); });
