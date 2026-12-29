'use strict';
// @guard
// @type: unit
/**
 * risk-compliance-register-1226.test.cjs - riskcomp's Sunday cases A to F and L (C:/dev/shots/riskcomp-1225/CASES-SUNDAY.md) by hand figures.
 * OWNS      the proof of days left (lib/days-left), of the compliance rows, their three counts and their order (lib/compliance-register)
 * CARD      21-compliance-attestation-and-trade/README
 * MIN unit-per-rule · refusal-path
 */
const assert = require('assert');
const { daysLeft, paperState } = require('../lib/days-left');
const { register } = require('../lib/compliance-register');

let ran = 0, failed = 0;
const cases = [];
const it = (name, run) => cases.push([name, run]);
const TODAY = '2026-12-26';

/* one shop's reads: a name left out reads as "nothing there"; an Error is thrown */
const shop = (over) => Object.assign({ returns: { overdue: [], next: null, closed: [] }, dues: { noTaxInvoice: 0, rows: [] }, privacy: { requests: [] }, papers: { clearances: [] }, evidence: { no_file: 0, no_source: 0 } }, over);
const ask = (reads) => register(async (name) => { if (reads[name] instanceof Error) throw reads[name]; return reads[name]; }, { asOf: TODAY, currency: 'AUD', day: (moment) => String(moment).slice(0, 10), report: () => {} });
const paper = (doc, over) => Object.assign({ standard: 'std', doc, title: doc, status: 'gathered', valid_until: null }, over);
const period = (label, due, over) => Object.assign({ form: 'BAS', period: label, label, due }, over);

it('who reads the papers on the Risk page: the owner and the in-house accountant; a counter seat and an outside firm are refused (no wider than Trade ready, which every seat of the shop reads)', () => {
  const { mayRead } = require('../lib/risk-view');
  assert.strictEqual(mayRead({ identity: {} }), true);
  assert.strictEqual(mayRead({ identity: { parent_entity_id: 'shop', role: 'staff' } }), false);
  assert.strictEqual(mayRead({ identity: {}, acting_for_grant: 'a grant' }), false);
});

it('A: days left and what that makes the paper, on the edges', () => {
  const at = (until) => [daysLeft(until, TODAY), paperState(until, TODAY).paper];
  assert.deepStrictEqual(at('2027-02-25'), [61, 'valid']);
  assert.deepStrictEqual(at('2027-02-24'), [60, 'renew_soon']);
  assert.deepStrictEqual(at('2026-12-26'), [0, 'renew_soon']);
  assert.deepStrictEqual(at('2026-12-25'), [-1, 'expired']);
  assert.deepStrictEqual(paperState(null, TODAY), { days_left: null, paper: 'no_end' });
  assert.deepStrictEqual(at('2027-12-25'), [364, 'valid']);
});

it('B: one closed quarter, two late, one coming: counts 1 and 2, the coming one in no count; late first, oldest first', async () => {
  const answer = await ask(shop({ returns: { overdue: [period('Q1', '2026-10-28', { days_late: 59 }), period('Q4', '2026-07-28', { days_late: 151 })], next: period('Q2', '2027-02-28'), closed: [period('Q3', '2026-04-28', { closed_at: '2026-04-20T01:00:00Z' })] } }));
  assert.deepStrictEqual(answer.counts, { in_order: 1, not_in_order: 2, not_looked: 0 });
  assert.deepStrictEqual(answer.register.map((row) => [row.period, row.state]), [['Q4', 'not_in_order'], ['Q1', 'not_in_order'], ['Q2', 'coming'], ['Q3', 'in_order']]);
  assert.deepStrictEqual(answer.register[3].proof, { what: 'Closed in the books', at: '2026-04-20' });
  assert(!/lodged/i.test(JSON.stringify(answer)), 'a closed return is never called lodged');
  assert.strictEqual(answer.more_older, false);
});

it('B: a good return due over 12 months ago is left out and said so; a late one of any age stays', async () => {
  const answer = await ask(shop({ returns: { overdue: [period('old late', '2024-07-28', { days_late: 880 })], next: null, closed: [period('old good', '2025-10-28', { closed_at: '2025-10-20T01:00:00Z' })] } }));
  assert.deepStrictEqual(answer.register.map((row) => row.period), ['old late']);
  assert.strictEqual(answer.more_older, true);
});

it('C: supplier bills and their tax invoices: two missing, none missing, no open supplier bill', async () => {
  const rowsOf = async (dues) => (await ask(shop({ dues }))).register.map((row) => [row.check, row.state, row.count, row.proof && row.proof.at]);
  assert.deepStrictEqual(await rowsOf({ noTaxInvoice: 2, rows: [{ side: 'supplier' }] }), [['tax_invoices', 'not_in_order', 2, undefined]]);
  assert.deepStrictEqual(await rowsOf({ noTaxInvoice: 0, rows: [{ side: 'supplier' }] }), [['tax_invoices', 'in_order', undefined, TODAY]]);
  assert.deepStrictEqual(await rowsOf({ noTaxInvoice: 0, rows: [{ side: 'customer' }] }), []);
});

it('D: a late privacy request is not in order, one not yet due is coming and in no count', async () => {
  const answer = await ask(shop({ privacy: { requests: [{ request_id: 'r2', due_at: '2027-01-20', late: false }, { request_id: 'r1', due_at: '2026-12-01', late: true }] } }));
  assert.deepStrictEqual(answer.register.map((row) => row.state), ['not_in_order', 'coming']);
  assert.deepStrictEqual(answer.counts, { in_order: 0, not_in_order: 1, not_looked: 0 });
});

it('E: papers: no end date, 60 days left, ended yesterday, not given', async () => {
  const answer = await ask(shop({ papers: { clearances: [paper('open ended'), paper('soon', { valid_until: '2027-02-24' }), paper('ended', { valid_until: '2026-12-25' }), paper('not given', { status: 'pending' })] } }));
  const by = Object.fromEntries(answer.register.map((row) => [row.what, row]));
  assert.deepStrictEqual([by['open ended'].state, by['open ended'].paper, by['open ended'].valid_until], ['in_order', 'no_end', null]);
  assert.deepStrictEqual([by.soon.state, by.soon.paper, by.soon.days_left, by.soon.coming], ['in_order', 'renew_soon', 60, true]);
  assert.deepStrictEqual([by.ended.state, by.ended.paper, by.ended.proof], ['not_in_order', 'expired', undefined]);
  assert.strictEqual(by['not given'].state, 'not_looked');
  assert.deepStrictEqual(answer.counts, { in_order: 2, not_in_order: 1, not_looked: 1 });
});

it('E: an end date with no evidence: not looked at with its date beside it, in no good count and not "expired"; the same with evidence is in order, or not in order once past', async () => {
  const answer = await ask(shop({ papers: { clearances: [paper('date only', { status: 'pending', valid_until: '2027-01-25' }), paper('date past', { status: 'pending', valid_until: '2026-12-01' }), paper('proved', { evidence_ref: 'AB-12', valid_until: '2027-01-25' }), paper('proved past', { status: 'expired', evidence_ref: 'AB-12', valid_until: '2026-12-01' })] } }));
  const by = Object.fromEntries(answer.register.map((row) => [row.what, row]));
  assert.deepStrictEqual([by['date only'].state, by['date only'].valid_until, by['date only'].paper, by['date only'].proof], ['not_looked', '2027-01-25', undefined, undefined]);
  assert.deepStrictEqual([by['date past'].state, by['date past'].valid_until, by['date past'].paper], ['not_looked', '2026-12-01', undefined]);
  assert.deepStrictEqual([by.proved.state, by.proved.paper, by['proved past'].state, by['proved past'].paper], ['in_order', 'renew_soon', 'not_in_order', 'expired']);
  assert.deepStrictEqual(answer.counts, { in_order: 1, not_in_order: 1, not_looked: 2 });
});

/* a moment is the shop's own day: 3 Jan 08:00 in Sydney and in Auckland is 2 Jan on the server */
it('a quarter closed and a paper checked on the morning of 3 January read 3 Jan in AU and in NZ; a date without a time does not move', async () => {
  const day = (moment, zone) => require('../lib/shop-clock').bizDay(moment, zone);
  for (const [country, moment] of [['AU', '2027-01-02T21:00:00Z'], ['NZ', '2027-01-02T19:00:00Z']]) {
    const reads = shop({ returns: { overdue: [], next: null, closed: [period('Q2', '2027-02-28', { closed_at: moment })] }, papers: { clearances: [paper('checked', { verified_at: moment, valid_until: '2028-01-31', earlier: { valid_until: '2027-01-31', replaced_at: new Date(moment) } })] } });
    const answer = await register(async (name) => reads[name], { asOf: '2027-01-03', currency: 'AUD', zone: { country }, day, report: () => {} });
    const by = Object.fromEntries(answer.register.map((row) => [row.check, row]));
    assert.deepStrictEqual([by.returns.proof.at, by.own_papers.proof.at, by.own_papers.earlier_at], ['2027-01-03', '2027-01-03', new Date(moment).toISOString()], country);
    assert.deepStrictEqual([by.own_papers.valid_until, by.own_papers.earlier_until], ['2028-01-31', '2027-01-31'], country);
  }
});

it('E: only what Trade ready counts as met is in order: a self-declaration and an unknown status are not; a chit id is never answered as proof', async () => {
  const chit = '11111111-2222-4333-8444-555555555555';
  const answer = await ask(shop({ papers: { clearances: [paper('declared', { status: 'declared' }), paper('junk', { status: 'approved by me', evidence_ref: 'x' }), paper('attached', { evidence_ref: chit }), paper('numbered', { evidence_ref: 'AB-12' })] } }));
  const by = Object.fromEntries(answer.register.map((row) => [row.what, row]));
  assert.deepStrictEqual([by.declared.state, by.declared.paper, by.declared.proof], ['not_looked', 'declared', undefined]);
  assert.deepStrictEqual([by.junk.state, by.junk.proof], ['not_looked', undefined]);
  assert.deepStrictEqual([by.attached.proof.what, by.numbered.proof.what], ['Document attached', 'AB-12 (number given, no document)']);
  assert.ok(!JSON.stringify(answer).includes(chit), 'the chit id is answered somewhere');
});

it('the papers and the entries with no receipt are read only when the list is asked for', async () => {
  const { view } = require('../lib/risk-view');
  for (const [list, asked] of [[false, false], [true, true]]) {
    const names = new Set();
    const reads = new Proxy({}, { get: (target, name) => async () => { names.add(name); throw new Error('not here'); } });
    const answer = await view({ asOf: TODAY, currency: 'AUD', reads, report: () => {}, list });
    assert.deepStrictEqual([names.has('papers'), names.has('evidence')], [asked, asked]);
    assert.strictEqual('register' in answer.kinds.find((one) => one.key === 'compliance'), list);
  }
});

it('a paper counts three ways: the shop holds it, the shop has said it applies, or the standard names a condition that fits; with no condition it proves nothing', async () => {
  const readiness = require('../lib/readiness');
  const standards = [{ standard_key: 'quality', applicability: {} }, { standard_key: 'au-chem', applicability: { destination: ['AU'] } }, { standard_key: 'eu-only', applicability: { destination: ['EU'] } }];
  Object.assign(require('../lib/profile'), { getProfile: async () => ({ sectors: ['retail'] }) });
  Object.assign(require('../lib/govresolve'), { sectorsOrTrade: (declared) => declared, verticalOf: async () => null });
  Object.assign(readiness, { originOf: async () => 'AU', verticalCategories: async () => [], activeStandards: async () => standards,
    resolveReadiness: async () => ({ clearances: [{ standard: 'quality', doc: 'held', status: 'gathered' }, { standard: 'quality', doc: 'said', status: 'declared' }, { standard: 'au-chem', doc: 'fits', status: 'pending' }, { standard: 'quality', doc: 'manual', status: 'pending' }, { standard: 'eu-only', doc: 'abroad', status: 'pending' }] }) });
  const read = await require('../lib/readiness-applies').papersFor('shop');
  assert.deepStrictEqual(read.clearances.filter((one) => !one.other).map((one) => one.doc), ['held', 'said', 'fits']);
  assert.deepStrictEqual((await ask(shop({ papers: read }))).counts, { in_order: 1, not_in_order: 0, not_looked: 2 });
});

it('F: a country whose returns are not followed, a shop not registered, a shop with no papers: nothing is called in order', async () => {
  for (const returns of [null, { unregistered: true }]) {
    const answer = await ask(shop({ returns }));
    assert.deepStrictEqual(answer.register.map((row) => [row.check, row.state]), [['returns', 'not_looked']]);
    assert.deepStrictEqual(answer.counts, { in_order: 0, not_in_order: 0, not_looked: 1 });
  }
});

it('F: a read that throws is one "could not be read" row, not looked at, and the other rows stand', async () => {
  const answer = await ask(shop({ dues: new Error('down'), papers: { clearances: [paper('held')] } }));
  assert.deepStrictEqual(answer.register.map((row) => [row.check, row.state]), [['own_papers', 'in_order'], ['dues', 'not_looked']]);
  assert(/could not be read/.test(answer.register[1].what));
});

it('L: entries with no file or no source are one count, not looked at; none, no row', async () => {
  const answer = await ask(shop({ evidence: { no_file: 3, no_source: 2 } }));
  assert.deepStrictEqual(answer.register.map((row) => [row.check, row.state, row.count, row.screen]), [['receipts', 'not_looked', 5, 'daybook']]);
  assert.strictEqual((await ask(shop({}))).register.length, 0);
});

(async () => {
  for (const [name, run] of cases) {
    try { await run(); ran++; console.log('ok  ' + name); } catch (error) { failed++; console.log('XX  ' + name + '\n' + (error.stack || error).toString().split('\n').slice(0, 8).join('\n')); }
  }
  console.log(ran + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
})();
