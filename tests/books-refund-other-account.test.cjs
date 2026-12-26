/**
 * books-refund-other-account.test.cjs — FIN-222: a refund (and a customer sale) on a line of a SECOND bank, card or UPI account is booked in that account, never on the main bank.
 * HAND FIGURES (AUD, GST 10% inside; A = the main bank 1500, B = a second bank ledger the shop adds):
 *   a  refund 50.00 from B: Dr sales returns 45.45 · Dr GST 4.55 · Cr B 50.00, A untouched
 *   b  20.00 from B (18.18 + 1.82), then 30.00 from A (27.27 + 2.73); 0.01 more is refused REFUND_ABOVE_SALE
 *   c  none named: Cr 1500 as before · d the same line twice: one entry · e the same line again with another account: 409 EVENT_REF_REUSED
 *   f  Sales, Suspense, a group, a switched-off ledger, another currency, cash (by word and by ledger): refused in words, nothing posted
 *   g  wholly reversed: B back where it was · h the preview shows the entry's account · i India 118.00 at 18%: 100.00 + 9.00 + 9.00, Cr the account named (bank, card, UPI)
 *   j  BAS 1A falls by 4.55
 * Run on a server: node tests/books-refund-other-account.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      16-finance/README
 * UNIT      lib/books-pay-account.js bankEndOf · lib/books-bank-return.js · lib/books-bank-sale.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
require('../lib/country-setup-missing').requireAnswers = async () => null; /* these in-memory shops are not about the switch-on rule */
const { rig, counter, SHOP, CUST } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

const SHOPS = {
  AU: { country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } },
  IN: { country: 'IN', currency_code: 'INR', gstn: '33AAAAA0000A1Z9', timezone: 'Asia/Kolkata', policy_flags: { gst_registration: 'regular' } }
};
const DAY = '2026-10-05';

async function open(code) {
  const R = await rig(SHOPS[code]);
  if (!R) { ok('the engines are there', false, 'the rig could not load them'); return null; }
  const { X, q } = R, T = X.T;
  const setup = require('../lib/country-setup');
  setup.registrationOfShop = async () => 'regular';
  setup.shopTaxNumber = async () => SHOPS[code].gstn;
  T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'P-00001', name: 'Priya Retail', customer: true, credit_days: 0 });
  /* each refund names a paid sale, answered here as the books answer it */
  const held = new Map();
  let made = 0;
  const sale = (lines) => { const id = '0a1b2c3d-0000-4000-8000-' + String(100000000000 + ++made); held.set(id, lines); return id; };
  require('../lib/books-store').inputTaxOfChits = async (db, e, ids) => Object.fromEntries(ids.map(String).filter((id) => held.has(id.toLowerCase())).map((id) => [id.toLowerCase(), held.get(id.toLowerCase())]));
  require('../lib/books-bad-debt').saleOfParty = async (handle, entity, party, typed) => ({ ref: typed, items: [], entry_id: null, open: held.has(String(typed)) ? 0 : null });

  const mine = () => T.accounts.filter((a) => a.entity_id === SHOP);
  const byRole = (role) => mine().find((a) => a.role === role);
  const main = byRole('bank');
  const group = mine().find((a) => a.account_id === main.parent_id);
  const addBank = async (name) => {
    const reply = await q('POST', '/accounts', { name, parent_code: group.code });
    const account = reply.body.account && mine().find((a) => a.code === reply.body.account.code);
    ok('setup: the ledger "' + name + '" is added', !!account, JSON.stringify(reply.body));
    return account;
  };
  const codeOfLine = (line) => line.code || (mine().find((a) => a.account_id === line.account_id) || {}).code;
  const linesOf = (ref) => {
    const entry = T.entries.find((e) => e.source_ref === ref);
    return entry ? T.lines.filter((l) => l.entry_id === entry.entry_id).sort((a, b) => a.line_no - b.line_no).map((l) => [codeOfLine(l), l.dr_minor || 0, l.cr_minor || 0]) : [];
  };
  /* what an account moved by, over every posted line of the shop */
  const moved = (accountCode) => T.lines.filter((l) => T.entries.some((e) => e.entry_id === l.entry_id && e.entity_id === SHOP) && codeOfLine(l) === accountCode).reduce((sum, l) => sum + (l.dr_minor || 0) - (l.cr_minor || 0), 0);
  const count = () => T.entries.length;
  return { R, X, T, q, sale, mine, byRole, main, group, addBank, linesOf, moved, count };
}

const refOfKind = (kind, ref) => 'ev:' + kind + ':' + ref;
const sorted = (lines) => lines.map((l) => l.join(' ')).sort();

async function australia() {
  const S = await open('AU');
  if (!S) return;
  const { q, sale, byRole, main, group, addBank, linesOf, moved, count } = S;
  const A = main.code;
  const second = await addBank('Second Bank');
  if (!second) return;
  const B = second.code;
  const GST = (byRole('gst_collected') || {}).code || '2200';
  const returns = (byRole('sales_returns') || {}).code || '4090';
  const fifty = () => sale({ gst_collected: -455, debtors: 5000 });
  const body = (ref, extra) => Object.assign({ kind: 'bank_sales_return', date: DAY, amount: 50, party_id: CUST, tax_rate: '10', client_ref: ref }, extra);
  const send = (ref, extra) => q('POST', '/events', body(ref, extra));
  const entry = (ref) => linesOf(refOfKind('bank_sales_return', ref));
  const oneA = async () => {
    const first = await q('GET', '/returns');
    /* the quarter that holds the refunds' day: the default may be the one before */
    const wanted = ((first.body && first.body.periods) || []).map((p) => (typeof p === 'string' ? { period: p } : p)).find((p) => p.from <= DAY && p.to >= DAY);
    const id = wanted && (wanted.period || wanted.id || wanted.key);
    const reply = id ? await q('GET', '/returns?period=' + encodeURIComponent(id)) : first;
    console.log('   j return read: period ' + JSON.stringify(reply.body && reply.body.period) + ' · periods offered ' + JSON.stringify(first.body && first.body.periods).slice(0, 300));
    const box = ((reply.body && reply.body.boxes) || []).find((b) => b.code === '1A');
    return box ? box.amount_minor : 'no 1A box: ' + reply.status + ' ' + JSON.stringify(reply.body).slice(0, 600);
  };

  console.log('\n══ AU — a refund from the second bank account ══\n');
  const basBefore = await oneA();
  const startA = moved(A), startB = moved(B);
  const a = await send('a', { against_ref: fifty(), paid_from: B });
  ok('a the refund posts', a.status === 200 && a.body.ok, JSON.stringify(a.body));
  eq('a Dr sales returns 45.45 · Dr GST 4.55 · Cr the second bank 50.00', sorted(entry('a')), sorted([[returns, 4545, 0], [GST, 455, 0], [B, 0, 5000]]));
  eq('a the second bank moved by -50.00, the main bank not at all', [moved(B) - startB, moved(A) - startA], [-5000, 0]);
  const basAfter = await oneA();
  eq('j BAS 1A falls by 4.55', typeof basBefore === 'number' && typeof basAfter === 'number' ? basAfter - basBefore : [basBefore, basAfter], -455);

  const half = fifty();
  const b1 = await send('b1', { against_ref: half, amount: 20, paid_from: B });
  const b2 = await send('b2', { against_ref: half, amount: 30, paid_from: A });
  ok('b both parts post', b1.status === 200 && b1.body.ok && b2.status === 200 && b2.body.ok, JSON.stringify([b1.body, b2.body]));
  eq('b 20.00 from B: 18.18 + 1.82', sorted(entry('b1')), sorted([[returns, 1818, 0], [GST, 182, 0], [B, 0, 2000]]));
  eq('b 30.00 from A: 27.27 + 2.73', sorted(entry('b2')), sorted([[returns, 2727, 0], [GST, 273, 0], [A, 0, 3000]]));
  let before = count();
  const b3 = await send('b3', { against_ref: half, amount: 0.01, paid_from: B });
  ok('b 0.01 more is refused REFUND_ABOVE_SALE, nothing posted', b3.status === 422 && JSON.stringify(b3.body).indexOf('REFUND_ABOVE_SALE') >= 0 && count() === before, b3.status + ' ' + JSON.stringify(b3.body));

  const oldSale = fifty();
  const c = await send('c', { against_ref: oldSale });
  ok('c none named: posts', c.status === 200 && c.body.ok, JSON.stringify(c.body));
  eq('c …Cr the main bank, as before', sorted(entry('c')), sorted([[returns, 4545, 0], [GST, 455, 0], [A, 0, 5000]]));

  const twice = fifty();
  const d1 = await send('d', { against_ref: twice, paid_from: B });
  before = count();
  const d2 = await send('d', { against_ref: twice, paid_from: B });
  ok('d the same line twice is one entry (duplicate:true)', d1.status === 200 && d2.status === 200 && d2.body.duplicate === true && count() === before, JSON.stringify(d2.body));

  before = count();
  const e = await send('c', { against_ref: oldSale, paid_from: B });
  ok('e an earlier refund on the main bank, the same line again with the second bank: 409 EVENT_REF_REUSED, nothing posted', e.status === 409 && JSON.stringify(e.body).indexOf('EVENT_REF_REUSED') >= 0 && count() === before, e.status + ' ' + JSON.stringify(e.body));

  const off = await addBank('Closed Bank');
  const dollars = await addBank('US Bank');
  if (off) off.active = false;
  if (dollars) dollars.currency = 'USD';
  const cash = byRole('cash'), suspense = byRole('suspense'), sales = byRole('sales');
  const refusals = [['Sales', sales && sales.code], ['Suspense', suspense && suspense.code], ['a group', group.code], ['a switched-off ledger', off && off.code], ['another currency', dollars && dollars.code], ['cash, by word', 'cash'], ['cash, by ledger', cash && cash.code]];
  let n = 0;
  for (const [what, account] of refusals) {
    before = count();
    const reply = await send('f' + ++n, { against_ref: fifty(), paid_from: account });
    /* Suspense is stopped one door earlier, by its own sentence (it is never keyed by hand); every other account by the account's one fit */
    const word = what === 'Suspense' ? 'Suspense is not keyed by hand' : 'BANK_ACCOUNT_INVALID';
    ok('f ' + what + ' is refused in words, nothing posted', !!account && reply.status >= 400 && reply.status < 500 && JSON.stringify(reply.body).indexOf(word) >= 0 && count() === before, account + ' → ' + reply.status + ' ' + JSON.stringify(reply.body).slice(0, 400));
    console.log('        said: ' + reply.status + ' ' + JSON.stringify(reply.body).slice(0, 260));
  }

  const beforeB = moved(B);
  const g = await send('g', { against_ref: fifty(), paid_from: B });
  const back = await q('POST', '/entries/' + g.body.entry_id + '/reverse', { reason: 'posted by mistake' });
  ok('g the refund is reversed whole', g.status === 200 && back.status === 200 && back.body.ok !== false, JSON.stringify([g.body, back.body]));
  eq('g …the second bank is where it was', moved(B) - beforeB, 0);

  before = count();
  const shown = await q('POST', '/preview', body('h', { against_ref: fifty(), paid_from: B }));
  const shownText = JSON.stringify(shown.body.lines || []);
  ok('h the preview shows the second bank, posts nothing', shown.status === 200 && shown.body.ok && shownText.indexOf(B) >= 0 && shownText.indexOf('"' + A + '"') < 0 && count() === before, shown.status + ' ' + JSON.stringify(shown.body).slice(0, 500));
  const refusedShown = await q('POST', '/preview', body('h2', { against_ref: fifty(), paid_from: 'cash' }));
  console.log('   h preview of a refused account answers: ' + refusedShown.status + ' ' + JSON.stringify(refusedShown.body).slice(0, 320));
  ok('h the preview of a refused account posts nothing and is no 5xx', refusedShown.status < 500 && !(refusedShown.body.lines || []).length && count() === before, refusedShown.status + ' ' + JSON.stringify(refusedShown.body).slice(0, 300));

  before = count();
  const both = await q('POST', '/events/batch', { events: [body('batch-b', { against_ref: fifty(), paid_from: B }), body('batch-cash', { against_ref: fifty(), paid_from: 'cash' })] });
  ok('the batch route: the second-bank line posts, the cash line is refused by name', both.status === 200 && both.body.posted === 1 && both.body.failed === 1 && count() === before + 1 && JSON.stringify(both.body.results).indexOf('BANK_ACCOUNT_INVALID') >= 0, both.status + ' ' + JSON.stringify(both.body).slice(0, 500));
  eq('…Cr the second bank', sorted(entry('batch-b')), sorted([[returns, 4545, 0], [GST, 455, 0], [B, 0, 5000]]));

  const card = byRole('card');
  ok('setup: this pack has a card ledger', !!card);
  if (card) {
    const paid = await send('card', { against_ref: fifty(), paid_from: card.code });
    ok('a refund on a card statement posts', paid.status === 200 && paid.body.ok, JSON.stringify(paid.body));
    eq('…Cr the card ledger', sorted(entry('card')), sorted([[returns, 4545, 0], [GST, 455, 0], [card.code, 0, 5000]]));
  }

  console.log('   j BAS 1A read before the refunds: ' + JSON.stringify(basBefore) + ' · after case a: ' + JSON.stringify(basAfter));
  S.R.close();
}

async function india() {
  const S = await open('IN');
  if (!S) return;
  const { q, sale, byRole, addBank, linesOf, moved, count } = S;
  console.log('\n══ IN — 118.00 at 18% ══\n');
  const second = await addBank('Second Bank');
  if (!second) return;
  const B = second.code;
  const code = (role) => (byRole(role) || {}).code;
  const sold = () => sale({ output_cgst: -900, output_sgst: -900, debtors: 11800 });
  const send = (ref, extra) => q('POST', '/events', Object.assign({ kind: 'bank_sales_return', date: DAY, amount: 118, party_id: CUST, client_ref: ref, against_ref: sold() }, extra));
  const want = (bankCode) => sorted([[code('sales_returns') || '4090', 10000, 0], [code('output_cgst'), 900, 0], [code('output_sgst'), 900, 0], [bankCode, 0, 11800]]);
  for (const [what, ref, paidFrom, into] of [['the second bank', 'i-bank', B, B], ['a card statement, by ledger', 'i-card', code('card'), code('card')], ['a UPI statement, by ledger', 'i-upi', code('upi'), code('upi')], ['a UPI statement, by word', 'i-upiword', 'upi', code('upi')]]) {
    const reply = await send(ref, { paid_from: paidFrom });
    ok('i ' + what + ': posts', !!into && reply.status === 200 && reply.body.ok, paidFrom + ' → ' + reply.status + ' ' + JSON.stringify(reply.body));
    eq('i ' + what + ': 100.00 + 9.00 + 9.00, Cr that account', sorted(linesOf(refOfKind('bank_sales_return', ref))), want(into));
  }
  const before = count();
  const cash = await send('i-cash', { paid_from: 'cash' });
  ok('i cash on a bank line is refused', cash.status >= 400 && count() === before, cash.status + ' ' + JSON.stringify(cash.body));
  eq('i the main bank never moved', moved(S.main.code), 0);

  /* a customer sale with no invoice (a kind India books here; Australia has its own sale answer) goes INTO the account named */
  const takes = (ref, extra) => q('POST', '/events', Object.assign({ kind: 'bank_customer_sale', date: DAY, amount: 118, party_id: CUST, sale_kind: 'gst_18', place_of_supply: '33', client_ref: ref }, extra));
  const was = [moved(S.main.code), moved(B)];
  const s1 = await takes('s1', { into: B });
  ok('a customer sale into the second bank posts', s1.status === 200 && s1.body.ok, JSON.stringify(s1.body));
  eq('…the second bank +118.00, the main bank not at all', [moved(B) - was[1], moved(S.main.code) - was[0]], [11800, 0]);
  const held = count();
  const s2 = await takes('s2', { into: 'cash' });
  ok('a customer sale into cash is refused in words', s2.status >= 400 && JSON.stringify(s2.body).indexOf('BANK_ACCOUNT_INVALID') >= 0 && count() === held, s2.status + ' ' + JSON.stringify(s2.body));
  S.R.close();
}

/* one country per process: the in-memory store and the module cache belong to one shop */
const only = process.env.ROA_COUNTRY;
if (!only) {
  let failed = 0;
  for (const code of Object.keys(SHOPS)) failed += require('child_process').spawnSync(process.execPath, [__filename], { env: Object.assign({}, process.env, { ROA_COUNTRY: code }), stdio: 'inherit', windowsHide: true }).status ? 1 : 0;
  console.log('\n  ' + (failed ? '✗ ' + failed + ' country run(s) failed' : '✓ both countries'));
  process.exitCode = failed ? 1 : 0;
} else {
  (only === 'AU' ? australia() : india()).then(done).catch((failure) => { console.log('   FAIL the run stopped: ' + failure.stack); process.exit(1); });
}
