#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/books-action-personal.test.cjs — PPL-68: the personal body of a held pay run. No database, no network.
 * OWNS      retainUntilOf (period_to + 7 years; a missing, malformed or impossible period_to is refused; a database without b936 is a typed 503) · isPersonal is the POSITIVE test body.kind === 'pay_run' ·
 *           hashOf (keyed for a pay run, deterministic, plain for the rest) · redactClosed (asks the database once; a no-op without b936; a failure is not swallowed) · viewOf's one gate: only the owner seat sees the body ·
 *           the wiring (source-pinned: the closing step redacts in its own transaction, the queue and the owner door pass the owner flag, a pay run never skips retain_until)
 * CALLED BY scripts/guards.cjs · CI
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.DATABASE_URL = '';
process.env.VAULT_ENC_KEY = process.env.VAULT_ENC_KEY || Buffer.alloc(32, 7).toString('base64');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const HERE = path.join(__dirname, '..');
const schemaPath = require.resolve(path.join(HERE, 'lib', 'schema'));
let hasColumn = true;
require.cache[schemaPath] = { id: schemaPath, filename: schemaPath, loaded: true, exports: { hasColumn: async () => hasColumn, hasTable: async () => true } };
/** the database door: every read runs on a fake handle that answers the queue's and the action's SQL from ROWS */
let ROWS = [];
const fakeHandle = { query: async (sql) => {
  if (/count\(\*\)/.test(sql)) return { rows: [{ n: ROWS.length ? 1 : 0 }], rowCount: 1 };
  if (/SELECT p\.action_id/.test(sql)) return { rows: ROWS.length ? [{ action_id: ROWS[0].action_id }] : [], rowCount: 1 };
  if (/FROM books_action_step WHERE/.test(sql)) return { rows: ROWS, rowCount: ROWS.length };
  return { rows: [], rowCount: 0 };
} };
const dbPath = require.resolve(path.join(HERE, 'db'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { withEntity: async (store, fn) => fn(fakeHandle), queryAs: async () => ({ rows: [] }) } };
const personal = require(path.join(HERE, 'lib', 'books-action-personal'));
const action = require(path.join(HERE, 'lib', 'books-action'));
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); } };
const refusedWith = async (fn) => { try { await fn(); } catch (e) { return e; } return null; };
const RUN = { kind: 'pay_run', period_to: '2026-12-06', paste: 'Name\tGross\nAva Quill\t700' };
const ID = '00000000-0000-4000-8000-000000000001';
const step = (extra) => Object.assign({ step_id: 1, action_id: ID, store: 's', step: 'prepared', kind: 'event', body: RUN, body_hash: 'h', total_minor: 70000, currency: 'AUD', action_ref: 'r', actor_identity_id: 'i', role: 'staff', grant_id: null, at: 'now' }, extra);

(async () => {
  await t('retain_until is period_to + 7 years', async () => assert.strictEqual(await personal.retainUntilOf(RUN), '2033-12-06'));
  await t('a leap day lands on the same date or later, never earlier (the database CHECK is >= period_to + 7 years)', async () => assert.ok(await personal.retainUntilOf({ period_to: '2024-02-29' }) >= '2031-02-28'));
  for (const bad of [undefined, '', '06-12-26', '2026-13-01', '2026-02-30', '26-12-06', 20261206]) {
    await t('a pay run with period_to ' + JSON.stringify(bad) + ' is refused, never defaulted', async () => assert.strictEqual((await refusedWith(() => personal.retainUntilOf({ period_to: bad }))).code, 'ACTION_BODY_INVALID'));
  }
  await t('a database without b936 refuses in words (503), never a 500', async () => {
    hasColumn = false;
    const err = await refusedWith(() => personal.retainUntilOf(RUN));
    hasColumn = true;
    assert.strictEqual(err.code, 'BOOKS_ACTION_NOT_SWITCHED_ON');
    assert.strictEqual(err.status, 503);
  });
  await t('personal = body.kind pay_run on an event, whatever other keys it has (no key-absence test)', () => {
    assert.ok(personal.isPersonal('event', { kind: 'pay_run', people: [{ n: 'x' }] }));
    assert.ok(personal.isPersonal('event', { kind: 'pay_run' }));
    assert.ok(!personal.isPersonal('event', { kind: 'sale' }) && !personal.isPersonal('journal', { kind: 'pay_run' }));
  });
  await t('the hash of a pay run is keyed and deterministic; any other kind keeps the plain hash', () => {
    const keyed = personal.hashOf('s', 'event', RUN);
    assert.strictEqual(keyed, personal.hashOf('s', 'event', RUN));
    assert.notStrictEqual(keyed, require(path.join(HERE, 'lib', 'canon')).hash(JSON.parse(JSON.stringify({ store: 's', kind: 'event', body: RUN }))));
    assert.notStrictEqual(keyed, personal.hashOf('s', 'event', Object.assign({}, RUN, { paste: 'x' })));
    const plain = { kind: 'sale', amount: 5 };
    assert.strictEqual(personal.hashOf('s', 'event', plain), require(path.join(HERE, 'lib', 'canon')).hash(JSON.parse(JSON.stringify({ store: 's', kind: 'event', body: plain }))));
  });
  await t('redactClosed asks the database once, and does nothing without b936', async () => {
    const seen = [];
    await personal.redactClosed({ query: async (sql) => { seen.push(sql); return { rows: [] }; } });
    assert.deepStrictEqual(seen, ['SELECT public.books_action_redact_closed()']);
    hasColumn = false;
    await personal.redactClosed({ query: async () => { throw new Error('must not be asked'); } });
    hasColumn = true;
  });
  await t('a failed redaction is not swallowed (the close rolls back)', async () => assert.ok(await refusedWith(() => personal.redactClosed({ query: async () => { throw new Error('boom'); } }))));
  await t('viewOf: the preparer, a firm and an auditor see no body of a held pay run; the owner seat does; any other kind is unchanged', () => {
    const run = [step()];
    for (const seat of [undefined, false, 'yes', 1, null]) assert.strictEqual(action.viewOf(run, true, seat).body, null, 'seat ' + seat);
    assert.deepStrictEqual(action.viewOf(run, true, true).body, RUN);
    const journal = [step({ kind: 'journal', body: { lines: [] } })];
    assert.deepStrictEqual(action.viewOf(journal, true).body, { lines: [] });
  });
  await t('GET /:id and the list: a firm seat, an auditor and the preparer get body null; the owner seat gets the body (the gate is viewOf: remove it and this fails)', async () => {
    ROWS = [step({ grant_id: 'g1', role: 'maker' })];
    const seats = { firm: { identity_id: 'f', grant_id: 'g1' }, auditor: { identity_id: 'u', owner: false }, preparer: { identity_id: 'i' } };
    for (const name of Object.keys(seats)) {
      assert.strictEqual((await action.getAction('s', ID, seats[name])).body, null, name + ' one action');
      assert.strictEqual((await action.listActions('s', {}, seats[name])).actions[0].body, null, name + ' list');
    }
    const owner = { identity_id: 'o', owner: true };
    assert.deepStrictEqual((await action.getAction('s', ID, owner)).body, RUN);
    assert.deepStrictEqual((await action.listActions('s', {}, owner)).actions[0].body, RUN);
  });
  await t('the wiring is in the source: close → redact, owner flag passed, retain_until set for every pay run', () => {
    const src = (file) => fs.readFileSync(path.join(HERE, file), 'utf8');
    assert.ok(/TERMINAL\.includes\(row\.step\)\) await personal\.redactClosed\(handle\)/.test(src('lib/books-action.js')), 'addStep redacts after a closing step');
    assert.ok(/closed\.rowCount\) await personal\.redactClosed\(handle\)/.test(src('lib/books-action.js')), 'withdrawEnded redacts');
    assert.ok(/personal\.retainOf\(input\.kind, body\)/.test(src('lib/books-action.js')), 'prepare sets retain_until for a personal body');
    assert.ok(/viewsOfPage\(handle, store, heads, rows, asked\.owner\)/.test(src('lib/books-action-queue.js')), 'the queue passes the owner flag');
    assert.ok(/owner: !actingAuditor\(req\)/.test(src('routes/books-actions.js')), 'only the owner seat, not an auditor, reads the body');
  });
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
