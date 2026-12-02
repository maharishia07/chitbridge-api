#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/acc375-auditor-proposes.test.cjs — ACC-375 (an auditor PROPOSES an adjusting journal): the guard half that needs no database.
 *   · the auditor's ONE write: the look allows a POST that is the proposal door, and every other non-GET stays read_only (the adviser's rule is untouched)
 *   · an auditor proposes the journal kind only; any other kind is refused in words (422) before the table is asked
 *   · the proposal reads waiting_accept (no review step) and the queue SQL reads the same role list (ONE list: NO_REVIEW_ROLES)
 *   · an auditor grant that carries adviser_posts never auto-posts: the prepare skips delegation for an auditor (source pin)
 *   · the migration admits the role only as a PREPARED journal step under a LIVE AUDITOR grant
 * The database half (the step under RLS, the owner's accept with both totals compared, a revoked grant withdraws) is proved by the hand-computed run on SIT (PR body); a realstack twin is a follow-up.
 * OWNS      the offline checks of the auditor's proposal door.   CALLED BY scripts/guards.cjs (CI guards job).   CARD  14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'acc375_test_secret_at_least_32_chars_padding';
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const API = path.join(__dirname, '..');
let fail = 0;
const t = async (name, fn) => {
  try { await fn(); console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + String((e && e.message) || e).slice(0, 300)); }
};
const read = (...parts) => fs.readFileSync(path.join(API, ...parts), 'utf8');
const grants = require(path.join(API, 'lib', 'books-grant.js'));
const action = require(path.join(API, 'lib', 'books-action.js'));
const queue = require(path.join(API, 'lib', 'books-action-queue.js'));
const live = (preset) => ({ preset, revoked_at: null, unexpired: true, edge_live: true });

(async () => {
  await t('the look lets an auditor make the proposal write and nothing else', () => {
    assert.strictEqual(grants.verdictOf(live('auditor'), { method: 'POST', listed: false, auditor_propose: true }), 'allowed');
    assert.strictEqual(grants.verdictOf(live('auditor'), { method: 'POST', listed: false }), 'read_only');
    assert.strictEqual(grants.verdictOf(live('auditor'), { method: 'POST', listed: false, auditor_propose: false }), 'read_only');
    assert.strictEqual(grants.verdictOf(live('auditor'), { method: 'DELETE', listed: true }), 'read_only');
  });
  await t('the proposal is made at editor level for that ONE request only (the hat gate lets the step through; found on sit-in: COMMENT_ONLY)', () => {
    const src = read('middleware', 'books-grant.js');
    assert.ok(/syntheticOf\(req\.realIdentity, verdict\.grant, proposesAsAuditor\(req, verdict\.grant\)\)/.test(src));
    assert.ok(/proposesAsAuditor = \(req, grant\) => grant\.preset === grants\.AUDITOR && auditorProposeDoor\(req\)/.test(src));
  });
  await t('an ended auditor grant proposes nothing', () => {
    assert.notStrictEqual(grants.verdictOf({ preset: 'auditor', revoked_at: new Date(), unexpired: true, edge_live: true }, { method: 'POST', auditor_propose: true }), 'allowed');
  });
  await t('the proposal door is exactly POST /api/books-actions (source pin)', () => {
    const src = read('middleware', 'books-grant.js');
    assert.ok(/auditorProposeDoor = \(req\) => req\.method === 'POST' && fullPathOf\(req\) === '\/api\/books-actions'/.test(src));
    assert.ok(/auditor_propose: auditorProposeDoor\(req\)/.test(src));
  });
  await t('an auditor prepares a journal only: another kind is a 422 in words, before the table', async () => {
    for (const kind of ['event', 'reverse', 'lock', 'unlock', 'year_close']) {
      await assert.rejects(() => action.prepareAction('00000000-0000-4000-8000-000000000001', { identity_id: 'x', auditor: true }, { kind, body: {}, client_ref: 'r' }, {}), (err) => err.code === 'ACTION_KIND_NOT_FOR_AUDITOR' && err.status === 422 && /adjusting journal/.test(err.words));
    }
  });
  await t('the proposal reads waiting_accept: no review step for the auditor role, one list for the state and the queue', () => {
    assert.deepStrictEqual(action.NO_REVIEW_ROLES.slice().sort(), ['auditor', 'staff']);
    const step = (extra) => Object.assign({ step_id: 1, action_id: 'a', store: 's', step: 'prepared', kind: 'journal', body: {}, body_hash: 'h', total_minor: 5000, currency: 'AUD', action_ref: 'r', role: 'auditor', grant_id: 'g', at: new Date() }, extra);
    assert.strictEqual(action.viewOf([step()], true).state, 'waiting_accept');
    assert.strictEqual(action.viewOf([step({ role: 'maker' })], true).state, 'waiting_review');
    assert.ok(/NO_REVIEW_ROLES/.test(read('lib', 'books-action-queue.js')));
    assert.ok(!/p\.role = 'staff'/.test(read('lib', 'books-action-queue.js')), 'the queue must not spell the role list itself');
  });
  await t('an auditor grant with adviser_posts never auto-posts (the prepare skips delegation for an auditor)', () => {
    assert.ok(/if \(!staff && !auditor && \(await delegatedFor\(/.test(read('lib', 'books-action.js')));
  });
  await t('the auditor cannot review, accept or return: the routes keep their gates', () => {
    const src = read('routes', 'books-actions.js');
    assert.ok(/router\.post\('\/:id\/review', auth, noKey, firmOnly,/.test(src));
    assert.ok(/router\.post\('\/:id\/accept', auth, noKey, ownerOnly,/.test(src));
    assert.ok(/router\.post\('\/:id\/return', auth, noKey, firmOrOwner,/.test(src));
  });
  await t('the migration admits the role only as a prepared journal under a live auditor grant', () => {
    const sql = read('migrations', 'b924_books_action_step_auditor.sql');
    assert.ok(/role <> 'auditor' OR \(step = 'prepared' AND grant_id IS NOT NULL AND kind = 'journal'\)/.test(sql));
    assert.ok(/g\.preset = 'auditor' AND g\.revoked_at IS NULL AND g\.expires_at > now\(\)/.test(sql));
  });
  await t('the 51st open proposal of one auditor grant is a 429; the 50th is not', async () => {
    const handle = (n) => ({ query: async () => ({ rows: [{ n }] }) });
    await queue.refuseQueueFull(handle(queue.AUDITOR_OPEN_MAX - 1), 's', 'g', 'journal', true, ['returned']);
    await assert.rejects(() => queue.refuseQueueFull(handle(queue.AUDITOR_OPEN_MAX), 's', 'g', 'journal', true, ['returned']), (err) => err.code === 'ACTION_QUEUE_FULL' && err.status === 429);
  });
  await t('an adviser grant of the same firm cannot review or return an auditor proposal: another grant is a 404', async () => {
    const first = { grant_id: 'auditor-grant' };
    await assert.rejects(() => action.refuseUnlessNamedOfGrant({ grant_id: 'adviser-grant', named: true }, first), (err) => err.status === 404);
    await action.refuseUnlessNamedOfGrant({ grant_id: 'auditor-grant', named: true }, first);
  });
  console.log(fail ? fail + ' FAILED' : 'all ok');
  process.exitCode = fail ? 1 : 0;
})();
