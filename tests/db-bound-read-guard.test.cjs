'use strict';
// @guard
/**
 * tests/db-bound-read-guard.test.cjs — the context-free warning is for a read that is NOT bound to anyone: queryAs and queryAsEach bind their own statement.
 * OWNER cb-accounting · no database, no network. Run: node tests/db-bound-read-guard.test.cjs
 * Hand: a bound read of a tenant table = 0 warnings and it runs under throw; a blank or missing id = 1 warning, refused under throw with nothing sent.
 */
process.env.DATABASE_URL = 'postgres://u:p@127.0.0.1:5432/x';
process.env.DB_BOOT_WAIT_MS = '2000';
let sent = 0;
const answer = (text) => Array.from({ length: String(text).split(/;\n/).length }, () => ({ rows: [], rowCount: 0 }));
class FakePool {
  on() { return this; }
  async end() {}
  query(text, params, cb) { if (typeof params === 'function') cb = params; sent++; const made = answer(text); if (cb) { cb(null, made); return undefined; } return Promise.resolve(made); }
  connect(cb) { const client = { query: (q) => Promise.resolve(answer(q)), release() {} }; if (typeof cb === 'function') { cb(null, client, () => {}); return undefined; } return Promise.resolve(client); }
}
require('pg').Pool = FakePool;
const db = require('../db');
const warnings = [];
console.warn = (message) => warnings.push(String(message));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '   ' + info)); } };
const TEXT = 'SELECT * FROM stock_balance WHERE item_id = $1';
/** → { warned, threw, wired } for one call under RLS_GUARD=mode */
async function run(mode, call) {
  process.env.RLS_GUARD = mode;
  warnings.length = 0;
  const before = sent;
  let threw = null;
  try { await call(); } catch (failure) { threw = failure.message; }
  return { warned: warnings.filter((line) => /RLS-GUARD/.test(line)).length, threw, wired: sent - before };
}
const one = (id) => () => db.queryAs(id, TEXT, ['a']);
const each = (ids) => () => db.queryAsEach(ids, TEXT, () => ['a']);

(async () => {
  for (const [how, call] of [['queryAs', one('shop-1')], ['queryAsEach', each(['shop-1', 'shop-2'])]]) {
    let got = await run('warn', call);
    ok(how + ' bound: no warning', got.warned === 0 && !got.threw && got.wired === 1, JSON.stringify(got));
    got = await run('throw', call);
    ok(how + ' bound: runs under throw', !got.threw && got.wired === 1, got.threw);
  }
  for (const [how, call] of [['queryAs with no id', one(null)], ['queryAs with a blank id', one('  ')], ['queryAsEach with a blank id among them', each(['shop-1', ''])], ['queryAsEach with no id at all', each([])]]) {
    let got = await run('warn', call);
    ok(how + ': still warns', got.warned === 1 && !got.threw, JSON.stringify(got));
    got = await run('throw', call);
    ok(how + ': still refused under throw, nothing sent', /RLS-GUARD/.test(got.threw || '') && got.wired === 0, got.threw);
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
