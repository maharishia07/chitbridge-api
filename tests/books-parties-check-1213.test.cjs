// @guard
/**
 * books-parties-check-1213.test.cjs — 13 Dec 2026 (STEERING §3 r14): GET /ledger/:account?parties_check=1 says "parties agree" itself; the web (cap-books.js bkLgFigs) summed the /dues party balances and compared them to the closing.
 * Offline, the in-memory books (the one-figure-dues fixture). Hand: Ravi owes 1000.00 + 2000.00 + (4000.00 less 1500.00 paid at once) = 5500.00 = 550000 minor; the shop owes Anand 1500.00 + 500.00 = 2000.00 = 200000 (a creditor: -200000).
 * Pinned: debtors agree (ledger_minor 550000 = list_minor 550000, amount 0); the figure is the SAME list total /dues?control=1 shows (tb_control.list_minor); a ledger 10.00 above its parties says agree false and amount 1000 (ledger less list, as the page worked it);
 * the supplier side is signed as the ledger closes (-200000 agrees); the key is opt-in (absent without ?parties_check=1, absent for a party's own ledger, null for a non-control account).
 * CI or a SIT box runs it; never the laptop.
 */
'use strict';
const path = require('path'), http = require('http');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', RAVI = '77777777-7777-4777-8777-777777777777', ANAND = '88888888-8888-4888-8888-888888888888';
const owner = { identity_id: SHOP, identity_type: 'entity', display_name: 'Shop' };
const auth = Object.assign((req, res, next) => { req.identity = owner; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const call = (port, p) => new Promise((done) => { http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { 'Identity-Type': 'entity' } }, (res) => { let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => { let j = {}; try { j = JSON.parse(raw); } catch (e) { /* not json */ } done({ status: res.statusCode, body: j }); }); }).end(); });

(async () => {
  if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }
  const X = H.load({ auth });
  X.T.parties.push({ owner: SHOP, party_id: RAVI, party_no: 'P-00001', name: 'Ravi', customer: true, credit_days: 30, credit_limit_minor: null, terms: {} });
  X.T.parties.push({ owner: SHOP, party_id: ANAND, party_no: 'P-00002', name: 'Anand Mills', supplier: true, credit_days: 30, credit_limit_minor: null, terms: {} });
  const express = require('express'), app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0), port = srv.address().port;
  require(path.join(H.API, 'lib', 'bill-checks')).attach = async (h, e, req, prop) => { prop.proposal.forEach((r) => Object.assign(r, { entry_id: null, chit_id: null })); };
  require(path.join(H.API, 'lib', 'shop-clock')).set('2026-11-16T06:00:00Z');
  const cost = require(path.join(H.API, 'lib', 'cost')); const realBlind = cost.isCostBlind; cost.isCostBlind = async () => false;
  const Check = require(path.join(H.API, 'lib', 'books-parties-check'));
  try {
    await call(port, '/x');
    await new Promise((done) => { const r = http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => { res.resume(); res.on('end', done); }); r.on('error', done); r.end('{}'); });
    const sale = (day, no, amount, paid) => X.B.postEntry(X.db, SHOP, { type: 'sale_bill', date: day, currency: 'INR', party: RAVI, source_chit_id: 'c0000000-0000-4000-8000-0000000000' + no, by_rate: [{ rate: 0, taxable: amount }], paid: paid || {}, round: false });
    const buy = (day, no, amount) => X.B.postEntry(X.db, SHOP, { type: 'purchase_bill', ref: 'P' + no, date: day, currency: 'INR', party: ANAND, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round: false });
    await sale('2026-07-10', '01', 1000); await sale('2026-08-10', '02', 2000); await sale('2026-11-10', '03', 4000, { cash: 1500 });
    await buy('2026-08-01', '01', 1500); await buy('2026-10-20', '02', 500);
    const q = '?from=2026-04-01&to=2026-11-16';
    const ledger = await call(port, '/api/books/ledger/debtors' + q + '&parties_check=1');
    const pc = ledger.body.parties_check;
    ok('hand: debtors agree: ledger 550000 = parties 550000, amount 0', ledger.status === 200 && pc && pc.agree === true && pc.amount_minor === 0 && pc.ledger_minor === 550000 && pc.list_minor === 550000 && pc.currency === 'INR', JSON.stringify([ledger.status, pc]));
    ok('the check carries the reply\'s own closing (one closing, not a second read)', pc && pc.ledger_minor === ledger.body.closing_minor, JSON.stringify([pc, ledger.body.closing_minor]));
    const dues = await call(port, '/api/books/dues?side=customer&control=1');
    ok('the list figure is the one /dues?control=1 shows (tb_control.list_minor)', pc && dues.body.tb_control && dues.body.tb_control.customer && dues.body.tb_control.customer.list_minor === pc.list_minor, JSON.stringify(dues.body.tb_control));
    ok('opt-in: no key without ?parties_check=1', !('parties_check' in (await call(port, '/api/books/ledger/debtors' + q)).body));
    ok('a party\'s own ledger carries no check', !('parties_check' in (await call(port, '/api/books/ledger/debtors' + q + '&parties_check=1&party=' + RAVI)).body));
    const withReq = (account, closingMinor) => ({ req: { books: X.T.setting.get(SHOP) }, account, asOf: '2026-11-16', closingMinor, currency: 'INR', lines: [{ party_id: RAVI }, { party_id: null, party_name: null }] });
    const chart = await X.store.accounts(X.db, SHOP), debtors = chart.find((a) => a.role === 'debtors'), creditors = chart.find((a) => a.role === 'creditors'), other = chart.find((a) => a.role !== 'debtors' && a.role !== 'creditors');
    const off = await Check.partiesCheckOf(X.db, SHOP, withReq(debtors, 551000));
    ok('a ledger 10.00 above its parties: agree false, amount 1000 (ledger less list), one entry names no party', off && off.agree === false && off.amount_minor === 1000 && off.entries === 1, JSON.stringify(off));
    const sup = await Check.partiesCheckOf(X.db, SHOP, withReq(creditors, -200000));
    ok('hand: the supplier side is signed as the ledger closes: -200000 agrees', sup && sup.agree === true && sup.list_minor === -200000 && sup.amount_minor === 0, JSON.stringify(sup));
    ok('a non-control account has no check (null)', (await Check.partiesCheckOf(X.db, SHOP, withReq(other, 0))) === null);
    /* off-diagonal 1: an entry dated AFTER `to` is in neither the closing nor the list (asOf = to). Hand: to 2026-10-31 -> only the 1000.00 and 2000.00 sales: 300000 both. */
    const early = await call(port, '/api/books/ledger/debtors?from=2026-04-01&to=2026-10-31&parties_check=1');
    ok('hand: an entry after `to` (the 4000.00 sale of 10 Nov) is in neither side: ledger 300000 = list 300000', early.body.parties_check && early.body.parties_check.agree === true && early.body.parties_check.ledger_minor === 300000 && early.body.parties_check.list_minor === 300000, JSON.stringify(early.body.parties_check));
    /* off-diagonal 2: a BACK-DATED entry (posted now, dated 1 May) is inside the range for both. Hand: 550000 + 10000 = 560000 */
    await sale('2026-05-01', '04', 100);
    const back = await call(port, '/api/books/ledger/debtors' + q + '&parties_check=1');
    ok('hand: a back-dated 100.00 sale: ledger 560000 = list 560000', back.body.parties_check && back.body.parties_check.agree === true && back.body.parties_check.ledger_minor === 560000, JSON.stringify(back.body.parties_check));
    /* off-diagonal 3: a party on BOTH sides. Ravi is also a supplier: we owe him 800.00. The control accounts are per side: debtors stay 560000, creditors 200000 + 80000 = 280000 (negative as the ledger closes). */
    X.T.parties.find((p) => p.party_id === RAVI).supplier = true;
    await X.B.postEntry(X.db, SHOP, { type: 'purchase_bill', ref: 'P03', date: '2026-11-12', currency: 'INR', party: RAVI, by_rate: [{ rate: 0, taxable: 800 }], paid: {}, round: false });
    const dDebt = await call(port, '/api/books/ledger/debtors' + q + '&parties_check=1'), dCred = await call(port, '/api/books/ledger/creditors' + q + '&parties_check=1');
    ok('hand: a party on both sides: each control account agrees with its own side (debtors 560000, creditors -280000)', dDebt.body.parties_check.agree === true && dDebt.body.parties_check.list_minor === 560000 && dCred.body.parties_check.agree === true && dCred.body.parties_check.list_minor === -280000, JSON.stringify([dDebt.body.parties_check, dCred.body.parties_check]));
    const merged = await call(port, '/api/books/dues');
    const mergedRows = (merged.body.parties || []).filter((row) => String(row.party_id) === RAVI);
    console.log('   note: the merged /dues rows for Ravi (what the web summed): ' + JSON.stringify(mergedRows.map((row) => [row.side, row.balance_minor])));
    ok('the merged dues read nets the both-sides party into ONE row, so the old web sum could not agree with either control account', mergedRows.length === 1 && mergedRows[0].balance_minor !== 560000 && mergedRows[0].balance_minor !== -280000, JSON.stringify(mergedRows));
    /* a REAL advance (cb-critic, STD 4 and 11): an unallocated 1000.00 receipt from Ravi (no bill named). Hand: debtors 560000 - 100000 = 460000; the list nets the advance inside the party (negative in by_party), so ledger 460000 = list 460000.
       The opposite direction is the check just above: without the receipt the same books read 560000 on both; the receipt moves BOTH by exactly 100000, so a list that ignored advances (560000) would be 100000 off and agree false. */
    await X.B.postEntry(X.db, SHOP, { type: 'payment_received', source_ref: 'adv:1', party: RAVI, amount: 1000, mode: 'cash', against_ref: 'adv-no-bill', date: '2026-11-14', currency: 'INR' });
    const afterAdvance = await call(port, '/api/books/ledger/debtors' + q + '&parties_check=1');
    ok('hand: a real unallocated advance of 1000.00: ledger 460000 = list 460000 (the list is not 560000)', afterAdvance.body.parties_check && afterAdvance.body.parties_check.agree === true && afterAdvance.body.parties_check.ledger_minor === 460000 && afterAdvance.body.parties_check.list_minor === 460000 && dDebt.body.parties_check.list_minor - afterAdvance.body.parties_check.list_minor === 100000, JSON.stringify(afterAdvance.body.parties_check));
    const Dues = require(path.join(H.API, 'lib', 'books-dues')), realPartyDues = Dues.partyDues;
    /* a dues read that is refused (503, unavailable) is never read as "agree": the check throws and the route answers its refusal */
    Dues.partyDues = async () => { throw Object.assign(new Error('refused: books unavailable'), { status: 503 }); };
    const refusedRead = await Check.partiesCheckOf(X.db, SHOP, withReq(debtors, 560000)).then(() => 'answered', (err) => 'refused ' + err.status);
    ok('a dues read that is refused or unavailable (503) fails closed: no check answered, never agree', refusedRead === 'refused 503', refusedRead);
    Dues.partyDues = realPartyDues;
  } finally { cost.isCostBlind = realBlind; srv.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exitCode = 1; });
