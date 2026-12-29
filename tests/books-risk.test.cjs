'use strict';
// @guard
/**
 * books-risk.test.cjs - REQ-RISK-COMPLIANCE step 1: GET /api/books/risk gathers existing reads, decides a state per CHECK, never reads a failed or unrun check
 * as "nothing late", carries a stable key per item, and answers the owner and the in-house accountant only. Pure: the reads are stubs; no server, no database.
 */
const assert = require('assert');
const path = require('path');
const RiskView = require(path.join(__dirname, '..', 'lib', 'risk-view'));

let passed = 0, failed = 0;
async function ok(name, run) {
  try { await run(); passed++; console.log('  ok   ' + name); } catch (err) { failed++; console.log('  FAIL ' + name + ' - ' + err.message); }
}

const Dues = require(path.join(__dirname, '..', 'lib', 'books-dues'));
const late = (id, minor, worst, side = 'customer') => ({ party_id: id, name: id, side, balance_minor: minor, oldest_due: '2026-11-01', needs: { overdue_minor: minor }, follow_up: side === 'customer' ? { worst, [worst]: minor } : undefined });
const reads = (over = {}) => Object.assign({
  /* the hand case: customer A with three late bills (one row), customer B with one, supplier C with two late bills of ours, one BAS, one privacy request = 5 */
  dues: async () => ({ rows: [late('A', 440000, 'd31_60'), late('B', 120000, 'd0_30'), late('C', 90000, null, 'supplier')], noTaxInvoice: 8 }),
  cash: async () => ({ days: 30, shortfall: { date: '2027-01-02', short_minor: 170000 } }),
  todo: async () => [{ kind: 'cash_below_zero', count: 1, action: { screen: 'daybook' } }, { kind: 'months_not_locked', count: 2 }],
  returns: async () => ({ overdue: [{ form: 'BAS', label: 'Jul-Sep', period: '2026-Q1', due: '2026-10-28', days_late: 58 }], next: { due: '2027-02-28' } }),
  privacy: async () => ({ total: 1, late: 1, requests: [{ request_id: 'r1', due_at: '2026-12-20T00:00:00.000Z' }] })
}, over);
const view = (over) => RiskView.view({ asOf: '2026-12-25', currency: 'AUD', reads: reads(over), report: () => 'ref-1' });
const kind = (out, key) => out.kinds.find((one) => one.key === key);
const credit = async (rows) => kind(await view({ dues: async () => ({ rows, noTaxInvoice: 0 }) }), 'credit');
const boom = async () => { throw new Error('read failed'); };

(async () => {
  await ok('the summary carries the next date and the shortfall, and no count added up across lists', async () => {
    const out = await view();
    assert.strictEqual(out.summary.late, undefined);
    assert.deepStrictEqual(out.summary.short, { minor: 170000, date: '2027-01-02', window_days: 30 });
    assert.strictEqual(out.summary.next_date, '2027-02-28');
    assert.strictEqual(out.summary.complete, true);
    assert.strictEqual(out.summary.accepted, null);
  });
  await ok('five kinds in one order; Market not looked at; Operations by name; no bank pattern from the server', async () => {
    const out = await view();
    assert.deepStrictEqual(out.kinds.map((one) => one.key), ['credit', 'cash', 'operations', 'market', 'compliance']);
    assert.strictEqual(kind(out, 'market').state, 'not_looked');
    assert.deepStrictEqual(kind(out, 'operations').checks.map((one) => one.key), ['cash_below_zero', 'bank_unexplained']);
  });
  await ok('a privacy day is the shop\'s own day, and late is the read\'s own answer', async () => {
    const out = await RiskView.view({ asOf: '2026-12-26', currency: 'AUD', reads: reads({ privacy: async () => ({ zone: 'Australia/Sydney', total: 1, late: 0, requests: [{ request_id: 'r2', due_at: '2026-12-26T13:30:00.000Z', late: false }] }) }), report: () => 'ref-1' });
    const points = kind(out, 'compliance').items.concat(kind(out, 'compliance').groups).filter((one) => one.rule === 'privacy_request' && one.date);
    for (const one of points) assert.deepStrictEqual([one.date, one.late], ['2026-12-27', false]);
    assert.strictEqual(out.summary.next_date, '2027-02-28', 'the summary names no privacy day: a request has no screen of its own yet');
    assert.strictEqual(out.summary.next.days_left, 64, '26 Dec to 28 Feb, by hand: 5 + 31 + 28');
  });
  await ok('more open privacy requests than were read: the group counts them all, and the next date is still the return', async () => {
    const out = await view({ privacy: async () => ({ total: 51, late: 1, requests: [{ request_id: 'r1', due_at: '2026-12-20T00:00:00.000Z' }] }) });
    assert.deepStrictEqual([out.summary.complete, out.summary.next_date], [true, '2027-02-28']);
    assert.strictEqual(kind(out, 'compliance').groups.find((one) => one.rule === 'privacy_request').count, 51);
  });
  await ok('a failed read is failed, and the summary says no next date', async () => {
    const out = await view({ returns: boom });
    assert.strictEqual(kind(out, 'compliance').state, 'failed');
    assert.strictEqual(out.summary.next_date, null);
    assert.strictEqual(out.summary.complete, false);
  });
  await ok('a failed cash read is failed, not "never short"', async () => {
    assert.strictEqual(kind(await view({ cash: boom }), 'cash').state, 'failed');
  });
  await ok('the return day is still said when the cash or the dues read failed, and the answer says it is not whole', async () => {
    for (const lost of [{ cash: boom }, { dues: boom }]) {
      const out = await view(lost);
      assert.deepStrictEqual([out.summary.next_date, out.summary.complete], ['2027-02-28', false]);
    }
  });
  await ok('cash and the summary name what is not counted', async () => {
    const out = await view();
    assert.deepStrictEqual(kind(out, 'cash').not_counted, ['wages', 'super']);
    assert.deepStrictEqual(out.summary.not_counted, ['wages', 'super']);
  });
  await ok('a late return carries no amount', async () => {
    const one = kind(await view(), 'compliance').items.find((item) => item.rule === 'return_overdue');
    assert.ok(one && !Object.keys(one).some((key) => /_minor$/.test(key)));
    assert.strictEqual(one.period, '2026-Q1'); /* the screen opens that period, not only the list */
  });
  await ok('a key says the rule, the subject and the facts: it changes when the amount changes', async () => {
    assert.strictEqual(kind(await view(), 'credit').items[0].key, 'credit|late|A|440000|2026-11-01');
  });
  await ok('paid, then late again with the same amount: a new key, for a customer and for a supplier', async () => {
    const keys = async (oldest_due) => {
      const rows = [late('A', 10000, 'd0_30'), late('C', 10000, null, 'supplier')].map((row) => Object.assign(row, { oldest_due }));
      const out = await view({ dues: async () => ({ rows, noTaxInvoice: 0 }) });
      return ['credit', 'cash'].map((name) => kind(out, name).items.find((one) => /late/.test(one.rule)).key);
    };
    const first = await keys('2026-10-01'), again = await keys('2026-12-01');
    assert.deepStrictEqual(first, ['credit|late|A|10000|2026-10-01', 'cash|supplier_late|C|10000|2026-10-01']);
    assert.notStrictEqual(again[0], first[0]);
    assert.notStrictEqual(again[1], first[1]);
  });
  await ok('a big shop travels as groups, no names; each group equals the Dues list filtered the same way', async () => {
    const rows = [['d90_plus', 18], ['d31_60', 37], ['d0_30', 57]].flatMap(([worst, n]) => Array.from({ length: n }, (_, i) => late(worst + i, 1000 + i, worst)));
    const got = await credit(rows);
    assert.deepStrictEqual(got.items, []);
    for (const [band, count] of [['over_60', 18], ['31_60', 37], ['up_to_30', 57]]) {
      const list = Dues.listOf(rows, { late: band });
      const one = got.groups.find((item) => item.rule === band);
      assert.strictEqual(one.count, count);
      assert.strictEqual(one.amount_minor, Dues.lateHead(list, { late: band }, 'AUD').late_total_minor);
    }
    assert.strictEqual(Dues.listOf(rows, { late: 'any' }).length, 112);
  });
  await ok('250 customers late 10.00 each and 5 not yet due: 250 and 2,500.00 while a page holds 100, never 3,000.00', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => late('L' + i, 1000, 'd31_60')).concat(Array.from({ length: 5 }, (_, i) => ({ party_id: 'N' + i, side: 'customer', balance_minor: 10000, needs: { overdue_minor: 0 } })));
    const list = Dues.listOf(rows, { late: 'any' });
    assert.strictEqual(Dues.pageOfParties(list, { limit: 100, offset: 0 }).parties.length, 100);
    const head = Dues.lateHead(list, { late: 'any' }, 'AUD');
    assert.deepStrictEqual([head.late_count, head.late_total_minor], [250, 250000]);
    const got = await credit(rows);
    assert.strictEqual(got.amount_minor, 250000);
    assert.strictEqual(got.groups.find((one) => one.rule === '31_60').count, 250);
    assert.strictEqual(got.late_count, 250, 'the kind says how many customers are late, the Dues count itself');
  });
  await ok('one customer 50.00 at 45 days and 10.00 at 10 days: money by each bill\'s age (the Dues boxes), the customer counted once, by the oldest', async () => {
    const rows = [Object.assign(late('X', 6000, 'd31_60'), { follow_up: { worst: 'd31_60', d0_30: 1000, d31_60: 5000 } })];
    assert.deepStrictEqual(Dues.listOf(rows, { late: 'up_to_30' }).map((one) => one.party_id), ['X']); /* listed behind 0 to 30 days for his 10.00, though counted under 31 to 60 */
    const got = await credit(rows);
    assert.deepStrictEqual(got.groups.map((one) => [one.rule, one.count, one.amount_minor]), [['31_60', 1, 5000], ['up_to_30', 1, 1000]]); /* each box counts who has a bill of that age */
    assert.strictEqual(got.several_ages, 1);
    const boxes = Dues.agedTotals(rows, ['debtors'], 'AUD').customer; /* what the Dues page and How we are doing draw */
    assert.deepStrictEqual([boxes.d31_60, boxes.d0_30], [5000, 1000]);
    assert.strictEqual(got.amount_minor, 6000);
  });
  await ok('all bands together = everything late in Dues', async () => {
    const rows = [late('a', 15000, 'd90_plus'), late('b', 500, 'd0_30'), late('c', 700, 'd31_60')];
    const bands = (await credit(rows)).groups.filter((one) => ['over_60', '31_60', 'up_to_30'].includes(one.rule));
    assert.strictEqual(bands.reduce((sum, one) => sum + one.amount_minor, 0), Dues.needsBySide(rows.map((row) => Object.assign({}, row, { needs: Object.assign({ bills: 1 }, row.needs) })), ['debtors']).customer.overdue_minor);
  });
  await ok('a customer who is also a supplier: only the customer half is his late money', async () => {
    const both = { party_id: 'B', side: 'both', needs: { overdue_minor: 900 }, follow_up: { worst: 'd31_60' }, sides: { customer: { needs: { overdue_minor: 500 }, follow_up: { worst: 'd31_60' } }, supplier: { needs: { overdue_minor: 400 } } } };
    const out = await view({ dues: async () => ({ rows: [both], noTaxInvoice: 0 }) });
    assert.strictEqual(kind(out, 'credit').amount_minor, 500);
    assert.strictEqual(kind(out, 'cash').groups.find((one) => one.rule === 'suppliers_late').amount_minor, 400);
    assert.strictEqual(Dues.lateHead(Dues.listOf([both], { late: 'any' }), { late: 'any' }, 'AUD').late_total_minor, 500);
  });
  await ok('a seat without costs: the late total is hidden wherever total_minor is', () => {
    assert.deepStrictEqual(Dues.lateHead([late('a', 1, 'd0_30')], { late: 'any' }, 'AUD', true), { late_count: null, late_total_minor: null, age_total_minor: null });
  });
  await ok('cash below zero today is the Operations row only; the forecast makes no second point', async () => {
    const out = await view({ cash: async () => ({ days: 30, opening_minor: -100, shortfall: { date: '2026-12-25', short_minor: 100 } }) });
    assert.strictEqual(kind(out, 'cash').groups.some((one) => one.rule === 'short'), false);
    assert.strictEqual(out.summary.short, null);
    assert.strictEqual(out.summary.below_zero_now, true);
  });
  await ok('the tax-invoice flag that could not be read fails that check only; late customers are still looked at', async () => {
    const out = await view({ dues: async () => ({ rows: [late('A', 440000, 'd31_60')], noTaxInvoice: null }) });
    const checks = Object.fromEntries(out.kinds.flatMap((one) => one.checks).map((one) => [one.key, one.state]));
    assert.strictEqual(checks.tax_invoices, 'failed');
    assert.strictEqual(checks.customers_late, 'looked');
  });
  await ok('bank -5,000.00 and drawer 200.00: a Cash point below zero today, 4,800.00 as the forecast says it; a drawer below zero is the Operations row alone', async () => {
    const cash = (drawer) => async () => ({ days: 30, opening_minor: -480000, drawer_minor: drawer, shortfall: { date: '2026-12-25', short_minor: 480000 } });
    const out = await view({ cash: cash(20000) });
    assert.strictEqual(out.summary.below_zero_now, true);
    assert.deepStrictEqual(kind(out, 'cash').items.filter((one) => one.rule === 'below_now').map((one) => one.amount_minor), [480000]);
    assert.strictEqual(kind(await view({ cash: cash(-100) }), 'cash').items.some((one) => one.rule === 'below_now'), false);
  });
  await ok('drawer and bank both below zero: the bank line stands; the amount is positive and says whether today\'s dues are counted in it', async () => {
    const point = async (over) => kind(await view({ cash: async () => Object.assign({ days: 30 }, over) }), 'cash').items.find((one) => one.rule === 'below_now');
    const both = await point({ opening_minor: -500100, drawer_minor: -100, bank_minor: -500000 });
    assert.deepStrictEqual([both.amount_minor, both.words], [500100, 'Below zero today']);
    const coming = await point({ opening_minor: -480000, drawer_minor: 0, bank_minor: -480000 });
    assert.deepStrictEqual([coming.amount_minor, coming.words], [480000, 'Below zero today']);
    const paying = await point({ opening_minor: -480000, drawer_minor: 0, bank_minor: -480000, shortfall: { date: '2026-12-25', short_minor: 580000 } });
    assert.deepStrictEqual([paying.amount_minor, paying.words], [580000, 'Short today, counting what is due today']);
  });
  await ok('the cash-below-zero row says the day it happened', async () => {
    const out = await view({ todo: async () => [{ kind: 'cash_below_zero', count: 1, action: { screen: 'daybook' }, items: [{ date: '2026-08-14' }] }] });
    assert.strictEqual(kind(out, 'operations').items[0].date, '2026-08-14');
  });
  await ok('a party on both lists: each list adds up its own half', async () => {
    const both = { party_id: 'B', side: 'both', sides: { customer: { needs: { bills: 1, overdue_minor: 50000 } }, supplier: { needs: { bills: 1, overdue_minor: 90000 } } } };
    const needs = Dues.needsBySide([both], ['debtors', 'creditors']);
    assert.strictEqual(needs.customer.overdue_minor, 50000);
    assert.strictEqual(needs.supplier.overdue_minor, 90000);
  });
  await ok('2,000 late parties are grouped within 300 ms (this module only; the reads are not in it)', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => late('p' + i, 100 + i, 'd31_60'));
    const started = Date.now();
    await credit(rows);
    assert.ok(Date.now() - started < 300, Date.now() - started + ' ms');
  });
  await ok('the route answers the owner only: a key, a co-assist and a firm under a grant are refused', () => {
    assert.strictEqual(RiskView.mayRead({}), true);
    assert.strictEqual(RiskView.mayRead({ identity: { identity_type: 'actor', parent_entity_id: 'e', hat: 'manager', whole_entity: true /* requirement 21: a page of the books, so the accountant holds the whole business (or the business has no branch) */ } }), true, 'the in-house accountant');
    assert.strictEqual(RiskView.mayRead({ identity: { identity_type: 'actor', parent_entity_id: 'e', hat: 'cashier' } }), false, 'the counter');
    assert.strictEqual(RiskView.mayRead({ api_key: {} }), false);
    assert.strictEqual(RiskView.mayRead({ acting_for_grant: {} }), false, 'an outside firm');
  });
  await ok('the door refuses a seat that may not see costs (403 COST_BLIND), the counter too, and lets the owner through', async () => {
    const mount = require(path.join(__dirname, '..', 'lib', 'books-risk-route'));
    const Cost = require(path.join(__dirname, '..', 'lib', 'cost'));
    const REPORT_SAY = require('fs').readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8').match(/const REPORT_COST_BLIND_SAY = '([^']+)'/)[1];
    let gate, words = null;
    const pass = (req, res, next) => next();
    mount({ get: (...handlers) => { gate = handlers[4]; } }, { auth: pass, noKey: pass, ownerOrAccountant: pass, on: pass,declaresStatuses: () => pass, checked: () => [], ctx: () => 'e', costBlindSay: REPORT_SAY, problem: (req, res, refusal) => res.refused(refusal) });
    const ask = async (req, blind) => {
      const was = Cost.isCostBlind;
      Cost.isCostBlind = async () => blind;
      try {
        let said = null;
        await gate(req, { refused: (refusal) => { said = refusal.code; words = refusal.detail; } }, () => { said = 'through'; });
        return said;
      } finally { Cost.isCostBlind = was; }
    };
    assert.strictEqual(await ask({}, false), 'through');
    assert.strictEqual(await ask({}, true), 'COST_BLIND');
    assert.strictEqual(words, 'Your access does not include costs and margins, so this report is hidden.', 'the words of a report, never of the bank statements');
    assert.strictEqual(await ask({ identity: { identity_type: 'actor', parent_entity_id: 'e', hat: 'cashier' } }, false), 'OWNER_ONLY');
  });
  await ok('the real mount hands the report words in, and no reader of ?asOf=', () => {
    const line = require('fs').readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8').split('\n').find((one) => one.startsWith("require('../lib/books-risk-route')"));
    assert.ok(/costBlindSay: REPORT_COST_BLIND_SAY/.test(line) && !/agedAt/.test(line), line);
  });
  await ok('the day is always the shop\'s today, in the shop\'s zone: a past day and a word in ?asOf= change nothing', async () => {
    const mount = require(path.join(__dirname, '..', 'lib', 'books-risk-route'));
    const Clock = require(path.join(__dirname, '..', 'lib', 'shop-clock'));
    const was = { view: RiskView.view, today: Clock.today }, zones = [];
    let answer;
    const pass = (req, res, next) => next();
    mount({ get: (...handlers) => { answer = handlers[handlers.length - 1]; } }, { auth: pass, noKey: pass, ownerOrAccountant: pass, on: pass, declaresStatuses: () => pass, checked: () => [], ctx: () => 'e', curOf: () => 'AUD', withEntity: async () => null, refusalOf: (err) => ({ detail: err.message }), problem: (req, res, refusal) => res.json({ refused: refusal.detail }) });
    Clock.today = (zone) => { zones.push(zone); return '2026-12-26'; };
    RiskView.view = async (asked) => ({ as_of: asked.asOf });
    try {
      const books = { country: 'AU' };
      for (const query of [{}, { asOf: '2026-01-01' }, { asOf: 'abc' }]) {
        let sent = null;
        await answer({ query, books }, { json: (body) => { sent = body; } });
        assert.deepStrictEqual(sent, { as_of: '2026-12-26' }, JSON.stringify(query));
      }
      assert.deepStrictEqual(zones, [books, books, books]);
    } finally { RiskView.view = was.view; Clock.today = was.today; }
  });
  await ok('a country whose return the books do not follow: returns are not looked at, never "nothing late"', async () => {
    const out = await view({ returns: async () => null });
    const compliance = kind(out, 'compliance');
    assert.strictEqual(compliance.checks.find((one) => one.key === 'returns').state, 'not_looked');
    assert.ok(!compliance.groups.some((one) => one.rule === 'return_overdue'));
    assert.deepStrictEqual([out.summary.complete, out.summary.next, out.summary.next_date], [false, null, null]);
    assert.deepStrictEqual(out.summary.short, { minor: 170000, date: '2027-01-02', window_days: 30 }, 'the shortfall still stands');
  });
  await ok('the door asks the returns read in Australia only; the Emirates and India answer "not looked at" without a read', async () => {
    const mount = require(path.join(__dirname, '..', 'lib', 'books-risk-route'));
    const was = RiskView.view, pass = (req, res, next) => next(), read = Symbol('read');
    let answer;
    mount({ get: (...handlers) => { answer = handlers[handlers.length - 1]; } }, { auth: pass, noKey: pass, ownerOrAccountant: pass, on: pass, declaresStatuses: () => pass, checked: () => [], ctx: () => 'e', curOf: () => 'AUD', withEntity: async () => read, refusalOf: (err) => ({ detail: err.message }), problem: (req, res, refusal) => res.json({ refused: refusal.detail }) });
    RiskView.view = (asked) => asked.reads.returns();
    try {
      for (const [country, expected] of [['AU', read], ['AE', null], ['IN', null]]) {
        let sent;
        await answer({ query: {}, books: { country } }, { json: (body) => { sent = body; } });
        assert.strictEqual(sent, expected, country);
      }
    } finally { RiskView.view = was; }
  });
  await ok('the answer carries no key the contract does not name', async () => {
    const { prune } = require(path.join(__dirname, '..', 'lib', 'output-allowlist'));
    const { RISK_SUMMARY, RISK_KIND } = require(path.join(__dirname, '..', 'lib', 'risk-contract'));
    const out = await view();
    for (const one of out.kinds) for (const list of [one.groups, one.items]) for (const point of list) for (const key of Object.keys(point)) assert.ok(key in RISK_KIND.properties.groups.items.properties, one.key + ' point key ' + key);
    for (const one of out.kinds) for (const key of Object.keys(one)) assert.ok(key in RISK_KIND.properties, 'kind key ' + key);
    for (const key of Object.keys(out.summary)) assert.ok(key in RISK_SUMMARY.properties, 'summary key ' + key);
    assert.ok(typeof prune === 'function');
  });
  await ok('the overview\'s may_read_risk reaches the page: the output allow-list of GET /overview keeps it', () => {
    const { prune } = require(path.join(__dirname, '..', 'lib', 'output-allowlist'));
    const { schema } = require(path.join(__dirname, '..', 'docs', 'contracts', 'api-output-shapes.json')).routes['GET /api/books/overview'];
    assert.strictEqual(schema.additionalProperties, false, 'the list is closed, so an unnamed key would be dropped');
    const out = prune(schema, { may_read_risk: true, side_groups: { rcv: { count: 1, total_minor: 5 } } });
    assert.deepStrictEqual([out.dropped.join(), out.value.may_read_risk, out.value.side_groups.rcv.total_minor], ['', true, 5]);
  });
  await ok('GUARD: the risk files gather only: no money or day arithmetic, no database call of their own', () => {
    const banned = [/\.query\(/, /sumMinor|addMinor|\.reduce\(|\bMath\./, /getTime\(|86400|\bnew Date\(/, /_(minor|late)\b\s*[+\-*/]=?[^/*]/, /[+\-*/]\s*\w+(\.\w+)*_minor\b/];
    for (const file of ['../lib/risk-view.js', '../lib/books-risk-route.js']) {
      const code = require('fs').readFileSync(require('path').join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const rule of banned) assert.ok(!rule.test(code), file + ' does its own work: ' + rule + ' at ' + (code.split('\n').find((line) => rule.test(line)) || '').trim());
    }
  });
  console.log('books-risk: ' + passed + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
})();
