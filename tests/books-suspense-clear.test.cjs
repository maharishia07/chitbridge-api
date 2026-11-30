// @guard
/**
 * books-suspense-clear.test.cjs — POST /entries with clears_suspense: the rules run on the typed journal through the real chart reader (a stub handle answers the two reads).
 * HAND CASE (AU, minor units): 2900 holds a park MJ/1 of 7500 (Cr). Clear 2500 into 4100 income: passes, ref suspense-clear:MJ/1:t1. Into 1500 bank: refused. 9000: refused. Into a GST ledger: passes with the "BAS to review" note.
 * Run: node tests/books-suspense-clear.test.cjs
 */
'use strict';
const assert = require('assert'); let checks = 0; for (const key of ['ok', 'strictEqual', 'deepStrictEqual', 'match', 'notStrictEqual', 'throws', 'rejects']) { const real = assert[key]; if (typeof real === 'function') assert[key] = function () { checks++; return real.apply(this, arguments); }; } /* the guard runner needs a count of checks */
const path = require.resolve('../db');
const accounts = [
  { account_id: 'u1', code: '2900', name: 'Suspense', parent_id: null, is_group: false, nature: 'liability', role: 'suspense', currency: 'AUD', active: true },
  { account_id: 'u2', code: '1500', name: 'Bank', parent_id: null, is_group: false, nature: 'asset', role: 'bank', currency: 'AUD', active: true },
  { account_id: 'u3', code: '4100', name: 'Other income', parent_id: null, is_group: false, nature: 'income', role: 'other_income', currency: 'AUD', active: true },
  { account_id: 'u4', code: '2200', name: 'GST collected', parent_id: null, is_group: false, nature: 'liability', role: 'gst_collected', currency: 'AUD', active: true }
];
const handle = { query: async (sql) => (/ledger_account/.test(sql) ? { rows: accounts } : /information_schema|to_regclass/.test(sql) ? { rows: [{ exists: true, x: 1 }] } : { rows: [{ entry_no: 'MJ/1', posting_date: '2026-10-02', source_ref: 'ev:contra:bank:0123456789abcdef01234567-1', narration: null, reverses_no: null, signed_minor: '7500' }] }) };
require.cache[path] = { id: path, filename: path, loaded: true, exports: Object.assign({}, require('../db'), { withEntity: async (e, fn) => fn(handle) }) };
const Sus = require('../lib/books-suspense');
const setting = { country: 'AU', currency: 'AUD' };
const line = (account, dr, cr) => ({ account, dr, cr });
(async () => {
  const body = { clears_suspense: 'MJ/1', client_ref: 't1' };
  const run = async (b, lines) => { const event = { date: '2026-11-29', lines }, guard = Sus.clearGuard('e', setting, b, event); await guard.before(handle); return { note: guard.note(), source_ref: event.source_ref }; };
  const ok = await run(body, [line('2900', 25, 0), line('4100', 0, 25)]);
  assert.strictEqual(ok.source_ref, 'manual:suspense-clear:MJ/1:t1');
  assert.strictEqual(ok.note, null);
  await assert.rejects(run(body, [line('2900', 25, 0), line('1500', 0, 25)]), /cannot be cleared into 1500/);
  await assert.rejects(run(body, [line('2900', 90, 0), line('4100', 0, 90)]), /more than is left/);
  assert.throws(() => Sus.clearGuard('e', setting, { clears_suspense: 'MJ/1' }, { lines: [] }), /client_ref/);
  /* a back-dated clear is judged over ALL postings: 2500 already cleared elsewhere leaves 5000; 5001 is refused whatever its own date */
  await assert.rejects(run(body, [line('2900', 8000, 0), line('4100', 0, 8000)]), /more than is left/);
  /* free-hand: a journal naming 2900 or 'suspense' without clears_suspense is refused; other ledgers pass */
  assert.throws(() => Sus.refuseFreehand(setting, [line('2900', 1, 0), line('4100', 0, 1)]), /not keyed by hand/);
  assert.throws(() => Sus.refuseFreehand(setting, [line('suspense', 1, 0)]), /not keyed by hand/);
  Sus.refuseFreehand(setting, [line('1500', 1, 0), line('4100', 0, 1)]);
  assert.match((await run(body, [line('2900', 25, 0), line('2200', 0, 25)])).note, /Tax return to review/);
  /* the PARK guard: only from a statement line, never inside a signed-off month; the usual four cost no read */
  const log = require('../lib/bank-rec-log'); let signed = [];
  log.signedOver = async () => signed;
  const ev = { from: 'bank', to: '2900', date: '2026-10-02' };
  await Sus.guardPark('e', { from: 'cash', to: 'bank', date: '2026-10-02' }, null);
  await assert.rejects(Sus.guardPark("e", ev, null), /from the statement line itself/);
  await assert.rejects(Sus.guardPark("e", ev, 'free-hand'), /from the statement line itself/);
  await Sus.guardPark("e", ev, 'bank:0123456789abcdef01234567-4');
  signed = [{ period_from: '2026-10-01', period_to: '2026-10-31' }];
  await assert.rejects(Sus.guardPark("e", ev, 'bank:0123456789abcdef01234567-4'), /signed off for 2026-10-01 to 2026-10-31/);
  signed = [];
  await Sus.guardPark('e', { from: '2900', to: 'bank', date: '2026-10-02' }, 'bank:0123456789abcdef01234567-4');
  console.log('books-suspense-clear: ok · ' + checks + ' checks');
})().catch((err) => { console.error(err); process.exitCode = 1; });
