'use strict';
// @type: unit
// @guard
/**
 * tests/bank-rules-1218.test.cjs - REQ-BANK-PAYEE-MEMORY B3, B8, B9: the payee rules of one book, insert-only on bank_rec_log (b949).
 * HAND FIGURES  made-up: a rule "out:HARBOUR FUEL" taught at 6000 minor units (60.00) then at 9000 is two rows; the same teach again is none; off then on is two more; forget leaves the list.
 * The fake db holds the rows of the SQL the module sends (the newest row per key, the one INSERT), so the test reads the module's own writes back.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const assert = require('assert');
const Module = require('module');
const schema = require('../lib/schema');
schema.hasColumn = async () => true; /* b949 has run */
const Rules = require('../lib/bank-rules');
const RuleRows = require('../lib/bank-rules-rows'); /* the SQL half: asked directly below */
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok  ' + name); } catch (err) { fail++; console.log('  FAIL ' + name + '\n      ' + err.message); } };

/** a db that keeps the rule rows the module writes and answers the module's two reads */
function fakeDb() {
  const rows = [];
  let seq = 0;
  return {
    rows,
    async query(sql, args) {
      if (/^INSERT INTO bank_rec_log/.test(sql)) {
        const width = /grant_id/.test(sql) ? 11 : 8;
        for (let at = 0; at < args.length; at += width) rows.push({ seq: ++seq, entity_id: args[at], kind: args[at + 1], line_key: args[at + 2], act: args[at + 3], rule_answer: args[at + 4] ? JSON.parse(args[at + 4]) : null, rule_pack: args[at + 5], rule_max: args[at + 6], made_by: args[at + 7], made_at: '2026-12-18T00:00:00Z', grant_id: args[at + 8], by_firm: args[at + 10] });
        return { rows: [] };
      }
      const newest = new Map();
      rows.filter((row) => row.entity_id === args[0] && row.kind === 'rule' && (!/ANY/.test(sql) || args[1].includes(row.line_key))).forEach((row) => newest.set(row.line_key, row));
      let out = Array.from(newest.values()).sort((a, b) => (a.line_key < b.line_key ? -1 : 1));
      if (/act <> 'forget'/.test(sql)) out = out.filter((row) => row.act !== 'forget').map((row, _i, all) => Object.assign({}, row, { total: all.length }));
      if (/LIMIT \$2 OFFSET \$3/.test(sql)) out = out.slice(args[2], args[2] + args[1]);
      return { rows: out };
    }
  };
}
const ANSWER = { type: 'expense', class: 'motor_vehicle', paid_from: 'bank', tax_kind: 'gst' };
const teach = (max, extra) => ({ rules: [Object.assign({ act: 'teach', side: 'out', key: 'HARBOUR FUEL', answer: ANSWER, pack: 'AU@1.0.15', max_minor: max }, extra || {})] });
const E1 = '11111111-1111-4111-8111-111111111111', E2 = '22222222-2222-4222-8222-222222222222';
const names = { namesOf: async () => new Map() };
require.cache[require.resolve('../lib/books-store')] = Object.assign(new Module(require.resolve('../lib/books-store')), { exports: names, loaded: true, filename: require.resolve('../lib/books-store') });

(async () => {
  await t('a taught payee is kept for this book with its key, side, answer ids, pack and largest amount; the server stamps who', async () => {
    const db = fakeDb();
    const out = await Rules.write(db, E1, teach(6000), 'ident-1', null);
    assert.strictEqual(out.written, 1);
    assert.deepStrictEqual([out.rules[0].id, out.rules[0].key, out.rules[0].side, out.rules[0].max_minor, out.rules[0].on, out.rules[0].by], ['out:HARBOUR FUEL', 'HARBOUR FUEL', 'out', 6000, true, 'ident-1']);
    assert.deepStrictEqual(out.rules[0].answer, ANSWER);
  });
  await t('FW3-01: the owner\'s word on the tax invoice is a flat kind word of the answer: kept, returned, and a changed word is a new row', async () => {
    const db = fakeDb(), withWord = (word) => ({ answer: Object.assign({}, ANSWER, { tax_invoice: word }) });
    const kept = await Rules.write(db, E1, teach(11000, withWord('held')), 'i', null);
    assert.strictEqual(kept.written, 1);
    assert.strictEqual(kept.rules[0].answer.tax_invoice, 'held');
    assert.strictEqual((await Rules.write(db, E1, teach(11000, withWord('held')), 'i', null)).written, 0, 'the same word writes nothing');
    const changed = await Rules.write(db, E1, teach(11000, withWord('none')), 'i', null);
    assert.strictEqual(changed.written, 1);
    assert.strictEqual((await Rules.read(db, E1, { page: 1, limit: 10 })).rules[0].answer.tax_invoice, 'none', 'a read gives back the newest word');
  });
  await t('the same answer again writes nothing; a higher largest amount or a changed answer is a new row (newest wins)', async () => {
    const db = fakeDb();
    await Rules.write(db, E1, teach(6000), 'i', null);
    assert.strictEqual((await Rules.write(db, E1, teach(6000), 'i', null)).written, 0);
    assert.strictEqual((await Rules.write(db, E1, teach(5000), 'i', null)).written, 0, 'a lower amount never lowers the band');
    assert.strictEqual((await Rules.write(db, E1, teach(9000), 'i', null)).written, 1);
    const changed = await Rules.write(db, E1, teach(9000, { answer: Object.assign({}, ANSWER, { tax_kind: 'gst_free' }) }), 'i', null);
    assert.strictEqual(changed.written, 1);
    assert.strictEqual(changed.rules[0].answer.tax_kind, 'gst_free');
    assert.strictEqual(db.rows.length, 3);
  });
  await t('off, on and forget: one row each; a repeat of off writes nothing; forget leaves the list; the answer rides on the off row', async () => {
    const db = fakeDb();
    await Rules.write(db, E1, teach(6000), 'i', null);
    const off = await Rules.write(db, E1, { rules: [{ act: 'off', side: 'out', key: 'HARBOUR FUEL' }] }, 'i', null);
    assert.deepStrictEqual([off.written, off.rules[0].on, off.rules[0].max_minor], [1, false, 6000]);
    assert.strictEqual((await Rules.write(db, E1, { rules: [{ act: 'off', side: 'out', key: 'HARBOUR FUEL' }] }, 'i', null)).written, 0);
    assert.strictEqual((await Rules.write(db, E1, { rules: [{ act: 'on', side: 'out', key: 'HARBOUR FUEL' }] }, 'i', null)).rules[0].on, true);
    const gone = await Rules.write(db, E1, { rules: [{ act: 'forget', side: 'out', key: 'HARBOUR FUEL' }] }, 'i', null);
    assert.deepStrictEqual([gone.written, gone.rules.length], [1, 0]);
    assert.strictEqual((await Rules.read(db, E1, {})).total, 0);
  });
  await t('B8 one book only: another book reads none of these rules, and the same key there is its own rule', async () => {
    const db = fakeDb();
    await Rules.write(db, E1, teach(6000), 'i', null);
    const other = await Rules.read(db, E2, {});
    assert.deepStrictEqual([other.kept, other.rules.length, other.total], [true, 0, 0]);
    assert.strictEqual((await Rules.read(db, E1, {})).rules.length, 1);
  });
  await t('the read is a page: total, page and limit at the top, limit capped at 500', async () => {
    const db = fakeDb();
    const many = { rules: ['AAA', 'BBB', 'CCC'].map((key) => ({ act: 'teach', side: 'in', key, answer: ANSWER, pack: 'AU@1.0.15', max_minor: 1 })) };
    await Rules.write(db, E1, many, 'i', null);
    const first = await Rules.read(db, E1, { limit: '2', page: '1' });
    assert.deepStrictEqual([first.rules.length, first.total, first.page, first.limit], [2, 3, 1, 2]);
    assert.strictEqual((await Rules.read(db, E1, { limit: '99999' })).limit, 500);
  });
  await t('B9 key words and ids only: a narration, a digit, a name, a note or an amount is refused, with the unknown-field code for a stray key', async () => {
    const db = fakeDb();
    const refused = (body, word) => Rules.write(db, E1, body, 'i', null).then(() => assert.fail('accepted: ' + word), (err) => assert.ok(err.refused === true, word + ': ' + err.message));
    await refused(teach(1, { key: 'VISA DEBIT PURCHASE CARD 4111 HARBOUR FUEL SYDNEY NSW' }), 'a narration with digits');
    await refused(teach(1, { key: 'harbour fuel' }), 'lower case words');
    await refused(teach(1, { key: 'A B C D E F G H I' }), 'nine words');
    await refused(teach(1, { answer: Object.assign({}, ANSWER, { narration: 'x' }) }), 'a narration in the answer');
    await refused(teach(1, { answer: Object.assign({}, ANSWER, { party_name: 'Ravi Stores' }) }), 'a typed name in the answer');
    await refused(teach(1, { answer: { nested: { a: 1 } } }), 'a nested answer');
    await refused(teach(1, { max_minor: 1.5 }), 'a fractional amount');
    await refused(teach(1, { by: 'someone' }), 'who is the server\'s');
    await refused({ rules: [] }, 'no rules');
    await refused({ rules: [{ act: 'teach', side: 'sideways', key: 'X' }] }, 'a bad side');
    assert.strictEqual(db.rows.length, 0, 'nothing was written by a refused body');
  });
  await t('a handle is a key (lower case name@bank); a firm seat acting for a client is stamped on the row', async () => {
    const db = fakeDb();
    await Rules.write(db, E1, { rules: [{ act: 'teach', side: 'in', key: 'ravi@okbank', answer: { party: 'p-ravi' }, pack: 'IN@1.0.0', max_minor: 100 }] }, 'i', { grant_id: 'g1', name: 'Adviser A', firm: 'Firm F' });
    assert.deepStrictEqual([db.rows[0].grant_id, db.rows[0].by_firm, db.rows[0].line_key], ['g1', 'Firm F', 'in:ravi@okbank']);
  });
  await t('before b949 a write is the 503 in words and a read is an empty list that says kept: false', async () => {
    const was = schema.hasColumn;
    schema.hasColumn = async () => false;
    try {
      const db = fakeDb();
      await Rules.write(db, E1, teach(1), 'i', null).then(() => assert.fail('wrote'), (err) => { assert.strictEqual(err.code, 'BOOKS_NOT_MIGRATED'); assert.ok(!/b9\d\d/.test(err.message), 'no migration id in the words'); });
      assert.deepStrictEqual(await Rules.read(db, E1, {}), { kept: false, rules: [], total: 0, page: 1, limit: 200, conditions_kept: false, conditions: [], ordered: false, posting: false });
    } finally { schema.hasColumn = was; }
  });
  await t('the doors: GET is gated by auth, noKey, the bank-record reader (owner, accountant, a person the owner gave access), on and the cost-blind stop;POST by auth, noKey, editor, bankWriter and on; a refusal is the books problem answer, never an empty list', async () => {
    const mounted = {}, steps = [];
    const router = { get: (path, ...fns) => { mounted['GET ' + path] = fns; }, post: (path, ...fns) => { mounted['POST ' + path] = fns; } };
    const gate = (name) => { const fn = () => {}; fn.gate = name; return fn; };
    const deps = { auth: gate('auth'), noKey: gate('noKey'), editor: gate('editor'), bankWriter: gate('bankWriter'), bankRecordReader: gate('bankRecordReader'), on: gate('on'), declaresStatuses: () => gate('statuses'), checked: () => [gate('checked')],
      costBlindStops: async () => true, ctx: () => E1, byOf: () => 'i', actingOf: () => null, withEntity: async (e, fn) => fn(fakeDb()), refusalOf: (err) => ({ refused: err.message }), problem: (req, res, answer) => { steps.push(answer); } };
    require('../lib/bank-rules-route')(router, deps);
    require('../lib/bank-rules-save-route')(router, deps);
    const gates = (key) => mounted[key].filter((fn) => fn.gate).map((fn) => fn.gate).join(',');
    assert.strictEqual(gates('GET /bank/rules'), 'auth,noKey,bankRecordReader,on,statuses,checked');
    assert.strictEqual(gates('POST /bank/rules'), 'auth,noKey,editor,bankWriter,on,statuses,checked');
    const sent = [], res = { json: (x) => sent.push(x), status: () => ({ json: (x) => sent.push(x) }) };
    await mounted['GET /bank/rules'].slice(-1)[0]({ query: {} }, res);
    assert.strictEqual(sent.length, 0, 'a cost-blind seat is stopped before any read (fail closed)');
    await mounted['POST /bank/rules'].slice(-1)[0]({ body: { rules: [] } }, res);
    assert.deepStrictEqual([sent.length, steps.length], [0, 0], 'the POST stops a cost-blind seat too: it writes nothing');
    deps.costBlindStops = async () => false;
    await mounted['POST /bank/rules'].slice(-1)[0]({ body: { rules: [] } }, res);
    assert.deepStrictEqual(steps.map((x) => Boolean(x.refused)), [true], 'a bad body is the books refusal answer');
  });
  await t('strict input: the contract of POST /bank/rules refuses an unknown key at the top and inside a rule (422 by name), never drops it', async () => {
    const { bodySchemaOf, errorsOf, bodyEngine } = require('../middleware/validate');
    const contract = require('../lib/books-contract');
    const operation = contract.OPERATIONS['POST /api/books/bank/rules'];
    assert.ok(operation, 'the contract carries POST /bank/rules');
    const check = bodyEngine.compile(bodySchemaOf(operation));
    const good = { act: 'teach', side: 'out', key: 'HARBOUR FUEL', answer: { class: 'fuel' }, pack: 'AU@1.0.15', max_minor: 6000 };
    assert.deepStrictEqual(errorsOf(check, { rules: [good] }), [], 'a fitting body passes');
    assert.ok(errorsOf(check, { rules: [good], extra: 1 }).length, 'an unknown top-level key is refused');
    assert.ok(errorsOf(check, { rules: [Object.assign({ made_by: 'x' }, good)] }).length, 'an unknown key inside a rule is refused');
    /* the body is one of two (rules, or conditions), so neither is required by the contract: the door itself refuses a body with neither */
    await Rules.write(fakeDb(), E1, {}, 'i', null).then(() => assert.fail('accepted a body with neither rules nor conditions'), (err) => assert.ok(err.refused === true, err.message));
  });
  await t('the two doors answer the shapes the register closes over: recorded with --capture F (the output allow-list is derived from these answers, never typed)', async () => {
    const db = fakeDb(), recording = {}, mounted = {};
    const router = { get: (path, ...fns) => { mounted['GET ' + path] = fns.slice(-1)[0]; }, post: (path, ...fns) => { mounted['POST ' + path] = fns.slice(-1)[0]; } };
    const deps = { auth: 0, noKey: 0, editor: 0, bankWriter: 0, on: 0, declaresStatuses: () => 0, checked: () => [], costBlindStops: async () => false, ctx: () => E1, byOf: () => 'ident-1', actingOf: () => null, withEntity: async (e, fn) => fn(db), refusalOf: (err) => ({ refused: err.message }), problem: (req, res, answer) => assert.fail(answer.refused || 'refused') };
    require('../lib/bank-rules-route')(router, deps);
    require('../lib/bank-rules-save-route')(router, deps);
    let n = 0;
    const call = async (key, req) => {
      let status = 200, body;
      await mounted[key](req, { status(code) { status = code; return this; }, json(x) { body = x; } });
      recording[key.replace(' ', ' /api/books') + '|bank-rules-' + String(++n).padStart(3, '0')] = { route: key.replace(' ', ' /api/books'), status, type: 'application/json', body };
      return body;
    };
    assert.strictEqual((await call('POST /bank/rules', { body: teach(6000), books: { country: 'AU' } })).written, 1); /* the door runs with the book's own settings */
    assert.strictEqual((await call('GET /bank/rules', { query: {} })).total, 1);
    const file = process.argv.includes('--capture') ? process.argv[process.argv.indexOf('--capture') + 1] : null;
    if (file) require('fs').writeFileSync(file, JSON.stringify(recording, null, 1));
  });
  await t('lib/bank-rules-rows: the rows of one book only (another book gets none: fail closed), the newest per key, a page with its total; a refusal never reaches the table', async () => {
    const db = fakeDb();
    await Rules.write(db, E1, teach(6000), 'ident-1', null);
    assert.strictEqual((await RuleRows.ruleRowsNewest(db, E1, ['out:HARBOUR FUEL'])).length, 1);
    assert.deepStrictEqual(await RuleRows.ruleRowsNewest(db, E2, ['out:HARBOUR FUEL']), [], 'another book holds no row of this key');
    assert.strictEqual((await RuleRows.ruleRowsPage(db, E1, 200, 0))[0].total, 1);
    const before = db.rows.length;
    await Rules.write(db, E1, { rules: [{ act: 'teach', side: 'out', key: 'harbour 7', answer: {}, pack: 'AU@1', max_minor: 1 }] }, 'i', null).then(() => assert.fail('wrote'), (err) => assert.ok(err.refused || /key|upper/i.test(err.message)));
    assert.strictEqual(db.rows.length, before, 'a refused rule wrote nothing');
  });
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
