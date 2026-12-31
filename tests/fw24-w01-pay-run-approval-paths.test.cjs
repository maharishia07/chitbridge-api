#!/usr/bin/env node
// @guard
// @type: unit
/**
 * tests/fw24-w01-pay-run-approval-paths.test.cjs — FW24-W01 (P1, 24 Dec 2026): the owner's approval of pay runs cannot be passed by the spelling of a field, by the batch door, or by a new posting path.
 * OWNS      every spelling the events door takes (kind · event string · event.kind · event.type · padded) is ONE answer of the one predicate and is held (202, nothing posted) at the single door ·
 *           the batch door holds a batch that carries a pay run in any spelling (409 BOOKS_BATCH_HELD, 0 written) and lets a batch without one through · a held pay run is stored in the one spelling ·
 *           THE PATH GUARD: every file that reaches the event writer (lib/books-manual post / eventOf, lib/books-events-batch postEventsBatch) is in PATHS with the gate it stands behind and HOW MANY times it reaches it; a new caller, or a second call in a listed file, is red until it is listed with its gate.
 * RESIDUAL  the path guard is DETECTIVE (a source read), not preventive. It does not see: a handle taken apart later (const { post } = M · M['post']), a caller outside lib/ and routes/ or in a sub-folder, or a writer built from the exported BUILD plus books-event-guard.posted.
 *           Those need a reviewer; the gate itself (one reader, one rule) does not depend on this guard.
 * CALLED BY scripts/guards.cjs (marked) · CI
 * No database: the real gate and the real batch capability; the setting, the queue writer and the event writer are swapped.
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.DATABASE_URL = '';
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const HERE = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111';
const seat = () => ({ identity_id: '44444444-4444-4444-8444-444444444444', parent_entity_id: SHOP, identity_type: 'actor', display_name: 'Ravi Books', access_level: 'editor', whole_entity: true, can_see_costs: true, hat: 'manager' });
const OWNER = { identity_id: SHOP, identity_type: 'entity', display_name: 'Test shop' };
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + String((e && e.message) || e).slice(0, 600)); } };
const world = { flags: {}, held: [] };
require(path.join(HERE, 'lib', 'policy')).get = async () => world.flags;
require(path.join(HERE, 'lib', 'books-action')).prepareAction = async (entity, maker, input) => { world.held.push(input); return { state: 'waiting_accept', entry: null }; };
const approval = require(path.join(HERE, 'lib', 'books-approval'));
const personal = require(path.join(HERE, 'lib', 'books-action-personal'));
const kinds = require(path.join(HERE, 'lib', 'books-event-kind'));
const { postEventsBatch } = require(path.join(HERE, 'lib', 'books-events-batch'));

const FIELDS = { gross: 1000, withheld: 100, super: 120, date: '2026-12-18', period_from: '2026-12-05', period_to: '2026-12-18', client_ref: 'pr-1' };
/** the same pay run by every spelling the writer reads (lib/books-event-kind.kindOf) */
const SPELLINGS = {
  'kind:': Object.assign({ kind: 'pay_run' }, FIELDS),
  'event: string': Object.assign({ event: 'pay_run' }, FIELDS),
  'event: { kind }': { client_ref: 'pr-1', event: Object.assign({ kind: 'pay_run' }, FIELDS) },
  'event: { type }': { client_ref: 'pr-1', event: Object.assign({ type: 'pay_run' }, FIELDS) },
  'event: padded string': Object.assign({ event: ' pay_run ' }, FIELDS),
  'event string beside another kind:': Object.assign({ event: 'pay_run', kind: 'expense' }, FIELDS)
};
const EXPENSE = { event: 'expense', class: 'rent', amount: 100, client_ref: 'ex-1' };
const reqOf = (identity, body) => ({ identity, body, params: {}, books: { enabled: true }, headers: {}, get: () => null });
async function through(identity, body) {
  const out = { nexted: false, status: null, body: null };
  const res = { status(c) { out.status = c; return res; }, json(p) { out.body = p; return res; }, setHeader() {}, type() { return res; }, send(p) { out.body = p; return res; } };
  await approval.heldGate('event', (err) => ({ status: 500, code: 'X', detail: String(err) }))(reqOf(identity, body), res, () => { out.nexted = true; });
  return out;
}
/** the batch door as the route wires it: the real capability, isHeld = the real predicate, a writer that only counts */
async function batch(identity, events) {
  const written = [];
  const out = await postEventsBatch({ entity: SHOP, books: {}, by: identity.identity_id, request_id: 'rq', isHeld: () => approval.batchHeld(reqOf(identity, { events }), SHOP, events), said: (err) => ({ status: 500, code: 'X', detail: String(err) }), post: async (e, b, event) => { written.push(event); return { ok: true, entry_no: written.length }; } }, events);
  return { out, written };
}
const read = (rel) => fs.readFileSync(path.join(HERE, rel), 'utf8');
/** a route file cut at each router.<verb>( line: [the route line + its body] */
const routesOf = (src) => src.split(/\n(?=router\.(?:get|post|put|patch|delete)\()/);

/* ── THE PATH GUARD: who reaches the event writer, and the gate each stands behind ───────────────────────────────── */
const MANUAL = "require\\(['\"][^'\"]*\\/books-manual(?:\\.js)?['\"]\\)";
const WRITER = new RegExp(MANUAL);
/** the names a file gives the writer module (const X = require(...), const X = () => require(...)) */
function handlesOf(src) {
  const names = [], find = new RegExp('(?:const|let|var|,)\\s*(\\w+)\\s*=\\s*(?:\\(\\)\\s*=>\\s*)?' + MANUAL, 'g');
  for (let hit = find.exec(src); hit; hit = find.exec(src)) names.push(hit[1]);
  return names;
}
/** how many times this source reaches `fn` of the writer module: on the require itself, through a named handle, or destructured */
function reachCount(src, fn) {
  if (!WRITER.test(src)) return 0;
  const count = (find) => (src.match(find) || []).length;
  const direct = count(new RegExp(MANUAL + '\\s*\\.\\s*' + fn + '\\b', 'g')) + count(new RegExp('\\{[^}]*\\b' + fn + '\\b[^}]*\\}\\s*=\\s*' + MANUAL, 'g'));
  return handlesOf(src).reduce((sum, name) => sum + count(new RegExp('\\b' + name + '\\s*(?:\\(\\))?\\s*\\.\\s*' + fn + '\\b', 'g')), direct);
}
const reaches = (src, fn) => reachCount(src, fn) > 0;
/** every reach of a file: the direct writer, the event builder, and calls of the batch capability (its own file defines it, so its calls are not counted) */
const reachOf = (rel, src) => ({ post: reachCount(src, 'post'), eventOf: reachCount(src, 'eventOf'), batch: rel === 'lib/books-events-batch.js' ? 0 : (src.match(/\bpostEventsBatch\(/g) || []).length });
const sourceFiles = () => ['lib', 'routes'].flatMap((dir) => fs.readdirSync(path.join(HERE, dir)).filter((name) => /\.js$/.test(name) && !/\.browser\.js$/.test(name)).map((name) => dir + '/' + name));
/**
 * PATHS: every file that can put an event in the books, and the proof that the owner-approves predicate (or the owner alone) stands in front of it.
 * A NEW FILE that calls the writer fails 'no unlisted path' until it is added here WITH a proof that reads its gate from the source.
 */
const PATHS = {
  'routes/books.js': {
    reach: { post: 1, eventOf: 0, batch: 0 },
    why: 'POST /events: heldGate on the route line · recurring templates: every write route is owner-only',
    proof(src) {
      const posting = routesOf(src).filter((route) => /manualBook\(\)\s*\.\s*post\b/.test(route));
      assert.ok(posting.length >= 1, 'the events door is found');
      for (const route of posting) assert.ok(/heldGate\('event'/.test(route.split('\n')[0]), 'a route that posts an event carries heldGate on its line: ' + route.slice(0, 60));
      const recurring = routesOf(src).filter((route) => /^router\.(?:post|put|patch|delete)\(\s*'\/recurring/.test(route));
      assert.ok(recurring.length >= 4, 'the recurring write routes are found');
      for (const route of recurring) assert.ok(/, owner, /.test(route.split('\n')[0]), 'a recurring write is the owner alone: ' + route.slice(0, 60));
    }
  },
  'routes/people.js': {
    reach: { post: 1, eventOf: 0, batch: 0 },
    why: 'POST /pay-run: heldGate on the route line (the body is built by the server)',
    proof(src) {
      const posting = routesOf(src).filter((route) => /books-manual'\)\s*\.\s*post\b/.test(route));
      assert.ok(posting.length >= 1, 'the pay run door is found');
      for (const route of posting) assert.ok(/heldGate\('event'/.test(route.split('\n')[0]), 'the pay run door carries heldGate on its line');
    }
  },
  'lib/books-events-batch.js': {
    reach: { post: 1, eventOf: 0, batch: 0 },
    why: 'the batch capability: ctx.isHeld is asked before the first line is posted; its doors wire isHeld',
    proof(src) {
      const body = src.slice(src.indexOf('async function postEventsBatch('));
      assert.ok(body.indexOf('await ctx.isHeld()') > 0 && body.indexOf('await ctx.isHeld()') < body.indexOf('postOne('), 'isHeld is asked before any line posts');
    }
  },
  'routes/books-events-batch.js': {
    reach: { post: 0, eventOf: 0, batch: 1 },
    why: 'POST /events/batch: isHeld is the one predicate over the rows (batchHeld), never the every-entry switch alone',
    proof(src) {
      assert.ok(/isHeld: \(\) => require\('\.\.\/lib\/books-approval'\)\.batchHeld\(req, entity, req\.body && req\.body\.events\)/.test(src), 'isHeld is batchHeld over the rows');
      assert.ok(!/bindsRequest/.test(src), 'the every-entry switch alone is not asked here');
    }
  },
  'lib/books-approval.js': {
    reach: { post: 0, eventOf: 0, batch: 1 },
    why: 'grantProposeGate: an adviser PROPOSES through the batch (post = proposeOne, the queue), never the writer',
    proof(src) {
      const call = src.slice(src.indexOf('.postEventsBatch('), src.indexOf('.postEventsBatch(') + 400);
      assert.ok(/post: \(store, books, line\) => proposeOne\(store, req, line\)/.test(call), 'the proposing batch posts nothing: its writer is proposeOne');
    }
  },
  'lib/bank-rules-post.js': {
    reach: { post: 1, eventOf: 0, batch: 0 },
    why: 'posting by rules: the same heldHere question is asked before any line (mayNow), a propose seat never passes (mayPostByRules), and what it writes is an expense or other income, never a pay run',
    proof(src) {
      assert.ok(/return mayPostByRules\(req\) && !\(await heldHere\(req, entity, 'event', \{\}\)\);/.test(src), 'the one gate asks the held question');
      const run = src.slice(src.indexOf('async function postLines('));
      assert.ok(run.indexOf('await mayNow(req, entity)') > 0 && run.indexOf('await mayNow(req, entity)') < run.indexOf('oneLine('), 'the gate is asked before any line');
      assert.ok(/const direction = line\.side === 'in' \? \{ kind: 'other_income', into: bank \} : \{ kind: 'expense', paid_from: bank \};\s+const words = [^\n]+\s+const narration = [^\n]+\s+const body = Object\.assign\(direction, \{ class: answer\.class,/.test(src), 'a rule writes an expense or other income, never a pay run'); /* owner, 31 Dec 2026 */
    }
  },
  'lib/books-recurring.js': {
    reach: { post: 1, eventOf: 1, batch: 0 },
    why: 'a template is made, changed and posted by the owner alone (routes/books.js proof above); the sweep posts what the owner set to auto',
    proof(src) { assert.ok(/manualLib\(\)\.post\(entity, settings, eventFor\(template, date\), by\)/.test(src), 'the one post of a due template'); }
  },
  'lib/books-action.js': {
    reach: { post: 0, eventOf: 1, batch: 0 },
    why: 'the queue itself: it builds the event to show it (eventOf) and posts only on the accept; a pay run in it is stored personal (isPersonal)',
    proof(src) {
      assert.ok(/bodyOf[^\n]*require\('\.\/books-action-body'\)/.test(src) && /\bbodyOf\(/.test(src.replace(/require\('\.\/books-action-body'\)/, '')), 'the queue reads a body through books-action-body');
      assert.ok(/return personal\.storedBodyOf\('event'/.test(read('lib/books-action-body.js')), 'which keeps a pay run personal');
      assert.ok(!/require\('\.\/books-manual'\)\s*\.\s*post\b/.test(src), 'the queue never calls the direct writer');
    }
  },
  'lib/bank-transfers.js': {
    reach: { post: 1, eventOf: 1, batch: 0 },
    why: 'moves between own bank accounts: the same held question as POST /events is asked before anything is posted, and what it writes is a contra, never a pay run',
    proof(src) {
      const one = src.slice(src.indexOf('async function onePair('), src.indexOf('async function accept('));
      assert.ok(one.indexOf('await heldFor(') > 0 && one.indexOf('await heldFor(') < one.indexOf('postBoth('), 'the gate is asked before the post');
      assert.ok(/await approval\.heldHere\(req, entity, 'event', \{\}\)/.test(src), 'it is the held question');
      assert.ok(/const body = \{ kind: 'contra',/.test(src), 'a contra only');
    }
  }
};

(async () => {
  console.log('\nFW24-W01 pay run approval: every spelling, the batch door, every posting path');
  for (const [name, body] of Object.entries(SPELLINGS)) {
    await t('one predicate: a pay run sent as ' + name + ' is a pay run', () => {
      assert.strictEqual(kinds.kindOfBody(body), 'pay_run');
      assert.strictEqual(personal.isPersonal('event', body), true);
    });
    await t('single door, pay approval on: ' + name + ' is held 202, nothing goes on to the writer', async () => {
      world.flags = { pay_run_owner_approves: 'on' }; world.held = [];
      const out = await through(seat(), body);
      assert.deepStrictEqual([out.nexted, out.status, world.held.length], [false, 202, 1]);
    });
    await t('batch door, pay approval on: a batch with ' + name + ' among its rows is not taken (409 BOOKS_BATCH_HELD, 0 written)', async () => {
      world.flags = { pay_run_owner_approves: 'on' };
      const { out, written } = await batch(seat(), [EXPENSE, body]);
      assert.deepStrictEqual([out.ok, (out.refusal || {}).status, (out.refusal || {}).code, out.held, written.length], [false, 409, 'BOOKS_BATCH_HELD', 2, 0]);
    });
    await t('stored spelling: ' + name + ' is held flat with kind pay_run and its period_to', () => {
      const stored = personal.storedBodyOf('event', body);
      assert.deepStrictEqual([stored.kind, stored.event, stored.period_to, stored.gross, stored.client_ref], ['pay_run', undefined, '2026-12-18', 1000, 'pr-1']);
      assert.strictEqual(personal.isPersonal('event', stored), true);
    });
  }
  await t('a reference typed inside event:{} is the held action reference (the writer reads it there too)', async () => {
    world.flags = { pay_run_owner_approves: 'on' }; world.held = [];
    const inside = Object.assign({}, FIELDS, { kind: 'pay_run', client_ref: 'pr-inside' });
    await through(seat(), { event: inside });
    await through(seat(), { client_ref: 'pr-outer', event: inside });
    assert.deepStrictEqual(world.held.map((input) => input.client_ref), ['pr-inside', 'pr-inside']);
  });
  await t('pay approval on: an ordinary event (either spelling) is not held, alone or in a batch', async () => {
    world.flags = { pay_run_owner_approves: 'on' }; world.held = [];
    assert.strictEqual((await through(seat(), EXPENSE)).nexted, true);
    assert.strictEqual((await through(seat(), { kind: 'expense', amount: 1 })).nexted, true);
    const { out, written } = await batch(seat(), [EXPENSE, { kind: 'expense' }, 'junk', null]);
    assert.deepStrictEqual([out.refusal, written.length], [undefined, 2]);
    assert.deepStrictEqual(personal.storedBodyOf('event', EXPENSE), EXPENSE);
  });
  await t('pay approval off: a pay run in any spelling goes on, alone and in a batch', async () => {
    world.flags = { pay_run_owner_approves: 'off' };
    for (const body of Object.values(SPELLINGS)) {
      assert.strictEqual((await through(seat(), body)).nexted, true);
      assert.strictEqual((await batch(seat(), [body])).written.length, 1);
    }
  });
  await t('the owner is never held by it, alone or in a batch', async () => {
    world.flags = { pay_run_owner_approves: 'on' };
    for (const body of Object.values(SPELLINGS)) {
      assert.strictEqual((await through(OWNER, body)).nexted, true);
      assert.strictEqual((await batch(OWNER, [body])).written.length, 1);
    }
  });
  await t('every-entry approval still holds any batch (unchanged)', async () => {
    world.flags = { books_owner_approves: 'on' };
    assert.strictEqual((await batch(seat(), [EXPENSE])).out.refusal.code, 'BOOKS_BATCH_HELD');
  });
  await t('an unreadable setting stops the batch (thrown to the door), never lets a pay run through', async () => {
    const policy = require(path.join(HERE, 'lib', 'policy')), was = policy.get;
    policy.get = async () => { throw new Error('unavailable'); };
    try { await assert.rejects(() => batch(seat(), [SPELLINGS['event: string']])); } finally { policy.get = was; }
  });
  await t('one reader: the writer and the predicate read the kind from lib/books-event-kind, and neither keeps a reader of its own', () => {
    const manual = read('lib/books-manual.js'), person = read('lib/books-action-personal.js');
    assert.ok(/const \{ innerOf, kindOf \} = require\('\.\/books-event-kind'\)/.test(manual), 'the writer imports the reader');
    assert.ok(/const kind = kindOf\(payload, inner\);/.test(manual) && /const inner = innerOf\(payload\);/.test(manual), 'eventOf reads the kind through it');
    assert.ok(!/const kindOf\s*=/.test(manual) && !/typeof payload\.event/.test(manual), 'no second reader in the writer');
    const again = sourceFiles().filter((rel) => rel !== 'lib/books-event-kind.js' && /\.event && typeof \w+\.event === 'object'/.test(read(rel)));
    assert.deepStrictEqual(again, [], 'no other file reads an inner event by hand (lib/books-event-kind.innerOf)');
    assert.ok(/const isPersonal = \(kind, body\) => kind === 'event' && kindOfBody\(body\) === PAY_RUN;/.test(person), 'the predicate reads the same reader');
    assert.ok(!/body\.kind === 'pay_run'/.test(person), 'the one-spelling test is gone');
  });
  await t('path guard: no unlisted file reaches the event writer or the batch capability', () => {
    const callers = sourceFiles().filter((rel) => {
      if (rel === 'lib/books-manual.js') return false;
      const src = read(rel);
      return Object.values(reachOf(rel, src)).some((n) => n > 0);
    });
    assert.deepStrictEqual(callers.filter((rel) => !PATHS[rel]), [], 'a new posting path: list it in PATHS with the gate it stands behind (lib/books-approval heldGate or batchHeld, or the owner alone)');
    assert.deepStrictEqual(Object.keys(PATHS).filter((rel) => !callers.includes(rel)), [], 'a listed path no longer reaches the writer: remove its row');
  });
  await t('path guard: only lib/books-pay-run.js builds the engine event of a pay run (a second builder would be a second door)', () => {
    assert.deepStrictEqual(sourceFiles().filter((rel) => /\btype:\s*['"]pay_run['"]/.test(read(rel))), ['lib/books-pay-run.js']);
  });
  for (const [rel, row] of Object.entries(PATHS)) await t('path guard: ' + rel + ' stands behind its gate (' + row.why + ') and reaches the writer exactly as listed', () => {
    assert.deepStrictEqual(reachOf(rel, read(rel)), row.reach, 'a second call in a listed file: prove its gate, then change reach');
    row.proof(read(rel));
  });
  await t('path guard can fail: a made-up caller is seen, and a route without the gate is refused', () => {
    assert.strictEqual(reaches("const m = require('../lib/books-manual');\nrouter.post('/x', auth, async (req, res) => { await m.post(1, 2, 3); });", 'post'), true);
    assert.strictEqual(reaches("const { post } = require('./books-manual');", 'post'), true);
    assert.strictEqual(reaches("const lines = require('./books-manual').givenLines(x);", 'post'), false);
    assert.strictEqual(reaches("const m = require('./books-manual.js'); m.post(1);", 'post'), true);
    assert.strictEqual(reachCount("const m = () => require('./books-manual');\nm().post(1); m().post(2); require('./books-manual').post(3);", 'post'), 3);
    const bare = "x\nrouter.post('/events', auth, async (req, res) => {\n  await manualBook().post(a, b, c);\n});\n" + Array.from({ length: 4 }, (_, n) => "router.post('/recurring/" + n + "', auth, owner, on, async () => {});").join('\n');
    assert.throws(() => PATHS['routes/books.js'].proof(bare), /heldGate/);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
