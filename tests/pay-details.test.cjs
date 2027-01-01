// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK privacy
 * tests/pay-details.test.cjs — PPL-51: a person's pay details. No DB, no network (the real-database side: tests/pay-details.realstack.cjs on a booked SIT box).
 *  · SEAT: owner and in-house accountant (a manager who can edit) may; a manager without edit rights, a firm seat, a key, a plain employee may not (Q1, PEOPLE-STATE 5b)
 *  · TFN: a key naming a TFN, a grouped value ("123 456 782") in the fund name, member number, a pack value or the bank are all refused with PAY_TFN_REFUSED; a bare 9-digit member number is kept (stated limit)
 *  · MONEY: the rate is a whole number of minor units: fraction, negative, text and NaN are refused; bigint text reads back as a number
 *  · BANK: sealed (never plaintext in the stored value), read as the last four only, the log line never holds a value
 *  · PACK: the AU allowlist only, each value checked; a shop of another country has no pack facts
 *  · MIGRATIONS: RLS enabled and forced, no DELETE for cb_app, no column that could hold a TFN or a plain bank number
 *  · MUTANT: with the TFN pattern removed the grouped TFN is kept, so the case above can fail
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '   ' + extra : '')); } };
const FILE = path.join(API, 'lib', 'pay-details.js');
function load(source) {
  const m = new Module(FILE, null);
  m.filename = FILE;
  m.paths = Module._nodeModulePaths(path.dirname(FILE));
  m._compile(source, FILE);
  return m.exports;
}
process.env.VAULT_ENC_KEY = Buffer.alloc(32, 7).toString('base64');
const SRC = fs.readFileSync(FILE, 'utf8');
const real = load(SRC);
const good = { pay_basis: 'salary', rate_minor: 7800000, rate_currency: 'AUD', frequency: 'fortnightly', start_date: '2026-07-01' };
const codeOf = (body, country) => { const r = real.check(body, country || 'AU'); return r.refuse ? r.refuse.code : 'OK'; };

/* seat */
const seat = (identity, extra) => ({ identity, ...(extra || {}) });
t('owner (no parent entity) may', real.payDetailsGate(seat({ identity_type: 'entity' })) === true);
t('in-house accountant (manager who can edit) may', !!real.payDetailsGate(seat({ identity_type: 'actor', parent_entity_id: 'e1', hat: 'manager', access_level: 'editor', whole_entity: true })));
t('a manager who cannot edit may not', !real.payDetailsGate(seat({ identity_type: 'actor', parent_entity_id: 'e1', hat: 'manager', access_level: 'viewer' })));
t('a plain employee may not', !real.payDetailsGate(seat({ identity_type: 'actor', parent_entity_id: 'e1', hat: 'act', access_level: 'editor' })));
t('a key may not', !real.payDetailsGate({ api_key: 'k', identity: { identity_type: 'actor', parent_entity_id: 'e1', hat: 'manager', access_level: 'editor' } }));
t('a grant-synthetic (firm) seat may not', !real.payDetailsGate(seat({ identity_type: 'actor', parent_entity_id: 'e1', hat: 'manager', access_level: 'editor', acting_for_grant: 'g1' })));

/* TFN */
t('a good body is kept', codeOf(good) === 'OK');
t('a key tfn is refused as a TFN', codeOf({ ...good, tfn: '123456782' }) === 'PAY_TFN_REFUSED');
t('a key tax_file_number is refused as a TFN', codeOf({ ...good, tax_file_number: '1' }) === 'PAY_TFN_REFUSED');
t('a TFN key inside pack is refused as a TFN', codeOf({ ...good, pack: { tfn: '123 456 782' } }) === 'PAY_TFN_REFUSED');
t('a grouped TFN in the fund name is refused', codeOf({ ...good, fund_name: 'Fund 123 456 782' }) === 'PAY_TFN_REFUSED');
t('a dashed TFN in the member number is refused', codeOf({ ...good, fund_ref: '123-456-782' }) === 'PAY_TFN_REFUSED');
t('a TFN in a pack value is refused', codeOf({ ...good, pack: { fund_usi: '123 456 782' } }) === 'PAY_TFN_REFUSED');
t('tfn_declaration_held (the FLAG) is kept', codeOf({ ...good, pack: { tfn_declaration_held: true } }) === 'OK');
t('a bare 9-digit member number is kept (real data; the limit is stated in the module header)', codeOf({ ...good, fund_ref: '123456782' }) === 'OK');
t('an unknown key is refused by name', /"colour"/.test((real.check({ ...good, colour: 'x' }).refuse || {}).detail || ''));
const mutant = load(SRC.replace('const GROUPED_TFN = /(^|\\D)\\d{3}[ -]\\d{3}[ -]\\d{2,3}(\\D|$)/;', 'const GROUPED_TFN = /^$a/;'));
t('MUTANT (no TFN pattern): the grouped TFN in the fund name is kept, so the case above can fail', mutant.check({ ...good, fund_name: 'Fund 123 456 782' }).refuse === undefined);

/* money */
for (const rate of [12.5, -1, '100', NaN, Infinity, 1e15, null]) t('rate ' + String(rate) + ' is refused', codeOf({ ...good, rate_minor: rate }) === 'PAY_DETAILS_INVALID');
t('rate 0 is kept', codeOf({ ...good, rate_minor: 0 }) === 'OK');
t('bigint text reads back as a number', real.rateOf('7800000') === 7800000 && real.rateOf(null) === null);
t('a basis outside salary/hourly is refused', codeOf({ ...good, pay_basis: 'daily' }) === 'PAY_DETAILS_INVALID');
t('a bad date is refused', codeOf({ ...good, start_date: '01/07/2026' }) === 'PAY_DETAILS_INVALID' && codeOf({ ...good, start_date: '2026-13-45' }) === 'PAY_DETAILS_INVALID');

/* bank */
const bankBody = { ...good, bank: { routing: '062000', account: '12345678' } };
const checked = real.check(bankBody);
t('a bank of digits is kept', !checked.refuse && checked.value.bank.account === '12345678');
t('a bank with a sentence in it is refused', codeOf({ ...good, bank: { routing: '062000', account: 'my tfn is 1' } }) === 'PAY_DETAILS_INVALID');
const sealed = real.sealBank(checked.value.bank);
t('the sealed bank holds no digit of the number', !JSON.stringify(sealed).includes('12345678') && !JSON.stringify(sealed).includes('062000'));
const view = real.shape({ person_id: 'p', pay_basis: 'salary', rate_minor: '7800000', rate_currency: 'AUD', frequency: 'fortnightly', start_date: '2026-07-01', end_date: null, bank_enc: sealed, fund_name: 'F', fund_ref: null, pack_json: { whm: false }, updated_at: 'x' });
t('the read shows the last four only', view.bank.account_masked === '****5678' && view.bank.routing_masked === '****2000' && !JSON.stringify(view).includes('12345678') && view.rate_minor === 7800000 && view.rate_currency === 'AUD');
for (const bad of ['aud', 'XYZ', 'AU', 5, null]) t('rate_currency ' + String(bad) + ' is refused (CUR-1: an ISO 4217 code)', codeOf({ ...good, rate_currency: bad }) === 'PAY_DETAILS_INVALID');
const firstBody = { pay_basis: 'salary', rate_minor: 1, frequency: 'weekly', start_date: '2026-07-01' };
t('a first save with no currency named takes the shop\'s stated money; none stated = incomplete (never a guess)', real.mergeRow(null, firstBody, 'AUD').rate_currency === 'AUD' && real.mergeRow(null, firstBody, null) === null);
const lines = [];
const logger = require('../lib/logger');
const original = logger.info;
logger.info = (msg, ctx) => lines.push(JSON.stringify({ msg, ctx }));
real.logAccess({ id: 'r1', identity: { identity_id: 'a1' } }, 'p1', 'write', Object.keys(bankBody));
logger.info = original;
t('the log line names fields, never a value', lines.length === 1 && /"bank"/.test(lines[0]) && !/12345678|062000|7800000/.test(lines[0]) && /r1/.test(lines[0]));

/* pack */
t('AU facts are kept', codeOf({ ...good, pack: { tax_free_threshold: true, scale: '2', student_loan: false, whm: false, fund_abn: '12345678901', fund_usi: 'ABC123456789' } }) === 'OK');
t('an AU key outside the list is refused', codeOf({ ...good, pack: { medicare_exempt: true } }) === 'PAY_DETAILS_INVALID');
t('a scale outside 1-6 is refused', codeOf({ ...good, pack: { scale: '9' } }) === 'PAY_DETAILS_INVALID');
t('a shop of another country keeps no pack facts', codeOf({ ...good, pack: { whm: true } }, 'NZ') === 'PAY_DETAILS_INVALID' && codeOf(good, 'NZ') === 'OK');

/* merge and retention */
const old = { pay_basis: 'salary', rate_minor: '100', rate_currency: 'AUD', frequency: 'weekly', start_date: '2026-01-01', end_date: null, fund_name: 'A', fund_ref: null, pack_json: { whm: false, scale: '2' } };
const merged = real.mergeRow(old, { rate_minor: 200, pack: { whm: true } });
t('a change keeps the fields not sent and merges the pack', merged.rate_minor === 200 && merged.frequency === 'weekly' && merged.pack.whm === true && merged.pack.scale === '2');
t('a first save without a rate is incomplete', real.mergeRow(null, { pay_basis: 'salary' }) === null);
t('retention is the end date plus 7 years', real.retainUntil('2026-12-31') === '2033-12-31' && real.retainUntil(null) === null);

/* pay items */
const items = require('../lib/pay-items');
t('five default items; a deduction books to wages_payable, never the PAYG role', items.DEFAULTS.length === 5 && items.defaultOf('deduction').ledger_role === 'wages_payable' && !items.DEFAULTS.some((i) => i.ledger_role === 'payg_withholding_payable'));
t('merge applies the shop label and switch only', items.merge([{ item_key: 'overtime', label: 'Penalty', enabled: false }]).find((i) => i.item_key === 'overtime').enabled === false);
t('an override outside enabled/label is refused', !!items.overrideOf({ ledger_role: 'x' }).refuse && !!items.overrideOf({ label: '' }).refuse && !items.overrideOf({ enabled: false }).refuse);

/* migrations, the flag and the routes */
const mig = (name) => fs.readFileSync(path.join(API, 'migrations', name), 'utf8');
for (const [file, table] of [['b957_employee_pay.sql', 'employee_pay'], ['b958_pay_item.sql', 'pay_item']]) {
  const sql = mig(file).split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
  t(table + ': RLS enabled and forced, entity policy with CHECK, no DELETE for cb_app', new RegExp('ALTER TABLE ' + table + ' ENABLE ROW LEVEL SECURITY').test(sql) && new RegExp('ALTER TABLE ' + table + ' FORCE').test(sql) && /WITH CHECK \(entity_id = NULLIF/.test(sql) && new RegExp('REVOKE DELETE ON ' + table + ' FROM cb_app').test(sql) && !/GRANT[^;]*DELETE/.test(sql));
}
const colsOf = mig('b957_employee_pay.sql').split('\n').filter((l) => !/^\s*--/.test(l) && /^\s{2}[a-z_]+\s/.test(l)).map((l) => l.trim().split(/\s+/)[0]);
t('employee_pay has no column that could hold a TFN or a plain bank number', colsOf.length > 8 && !colsOf.some((c) => /tfn|tax_file|bsb|account_no|bank_account/.test(c)) && colsOf.includes('bank_enc'));
const flag = require('../lib/policy-payroll').flagsFor({ may: 'owner' }).whm_employer_registered;
t('the WHM employer flag is off by default, owner only', flag.def === 'off' && flag.options.join() === 'off,on' && flag.may === 'owner');
const routeSrc = fs.readFileSync(path.join(API, 'routes', 'people.js'), 'utf8');
t('every pay route sits behind the seat gate', ["get('/pay-items'", "put('/pay-items/:key'", "get('/:id/pay'", "put('/:id/pay'"].every((r) => routeSrc.includes('router.' + r + ', auth, seatGate')));

/* the store, with the database and the schema stood in: the person is proved in the same transaction, a first save with too little writes nothing, no key = nothing sealed and nothing written */
async function storeCases() {
  const calls = [];
  let personRows = [{ identity_id: 'p1', country: 'AU' }], oldRow = null, tables = { employee_pay: true, pay_item: false };
  const fakeClient = { query: async (text, params) => { calls.push({ text, params }); if (/FROM identities e JOIN/.test(text)) return { rows: personRows }; if (/FOR UPDATE/.test(text)) return { rows: oldRow ? [oldRow] : [] }; return { rows: [{ person_id: 'p1', pay_basis: 'salary', rate_minor: '5', frequency: 'weekly', start_date: '2026-07-01', pack_json: {} }] }; } };
  const stubs = {
    '../db': { readBatch: async (entity, identity, list) => list.map((item) => (/identities e JOIN/.test(item.text) ? { rows: personRows } : { rows: [] })), withEntity: async (entity, fn) => fn(fakeClient) },
    './schema': { hasTables: async () => tables },
    './pay-facts-store': { readOf: async () => ({}), plan: async () => ({ off: true, old: {}, next: {}, sent: [] }), apply: async () => ({}) } /* b962: the employment facts and the change history have their own test (tests/pay-facts.test.cjs) */
  };
  const storePath = path.join(API, 'lib', 'pay-details-store.js');
  const load = Module._load;
  Module._load = function (request, parent, ...rest) { return stubs[request] && parent && parent.filename === storePath ? stubs[request] : load.call(this, request, parent, ...rest); };
  delete require.cache[storePath];
  const store = require(storePath);
  Module._load = load;
  t('store: ready says which tables exist (before b958: items false)', JSON.stringify(await store.ready()) === JSON.stringify({ pay: true, items: false }));
  t('store: a person who is not the shop\'s is unknown, on read and on save', (await store.read('e1', 'a1', 'zz')).known === true && ((personRows = []), (await store.read('e1', 'a1', 'zz')).known === false) && (await store.save('e1', 'a1', 'zz', { rate_minor: 1 })).known === false);
  personRows = [{ identity_id: 'p1', country: 'AU' }];
  const before = calls.length;
  const incomplete = await store.save('e1', 'a1', 'p1', { rate_minor: 1 });
  t('store: a first save without a basis writes nothing', incomplete.incomplete === true && !calls.slice(before).some((call) => /INSERT INTO employee_pay/.test(call.text)));
  const savedFirst = await store.save('e1', 'a1', 'p1', { ...good, bank: { routing: '062000', account: '12345678' } });
  const insert = calls.filter((call) => /INSERT INTO employee_pay/.test(call.text)).pop();
  t('store: a save writes the person, the sealed bank (no digit of it) and the retention day, and answers the masked view', !!savedFirst.saved && !JSON.stringify(insert.params).includes('12345678') && insert.params[0] === 'e1' && insert.params[1] === 'p1' && insert.params[13] === 'a1' && insert.params[4] === 'AUD');
  oldRow = { person_id: 'p1', pay_basis: 'salary', rate_minor: '5', rate_currency: 'AUD', frequency: 'weekly', start_date: '2026-07-01', end_date: null, pack_json: {} };
  const moved = await store.save('e1', 'a1', 'p1', { rate_currency: 'NZD' });
  oldRow = null;
  t('store: a rate held in AUD is never restated in NZD by a save (refused, nothing written)', moved.currencyChange === 'AUD');
  const keyBefore = process.env.VAULT_ENC_KEY;
  delete process.env.VAULT_ENC_KEY;
  const writesBefore = calls.filter((call) => /INSERT INTO employee_pay/.test(call.text)).length;
  let thrown = null;
  try { await store.save('e1', 'a1', 'p1', { ...good, bank: { routing: '062000', account: '12345678' } }); } catch (err) { thrown = err; }
  process.env.VAULT_ENC_KEY = keyBefore;
  t('store: FAIL CLOSED, with no vault key a bank save throws VAULT_ENC_UNCONFIGURED and writes nothing', !!thrown && thrown.code === 'VAULT_ENC_UNCONFIGURED' && calls.filter((call) => /INSERT INTO employee_pay/.test(call.text)).length === writesBefore);
  const list = await store.items('e1', 'a1', false);
  t('store: before b958 the pay items are the pack list, nothing is read', list.length === 5 && list.every((item) => item.enabled === true));
}
storeCases().then(() => { console.log(pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0; }, (err) => { console.log('  FAIL store cases threw ' + err.message); process.exitCode = 1; });
