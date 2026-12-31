// @guard
/* books-fx-revaluation.test.cjs — the period-end revaluation, rule by rule: what is read, what is refused, what is posted.
 * OWNS      the cases of lib/books-fx-revaluation.js: fail closed when the update is not run, the month the books do not know, the amounts handed to the
 *           engine, a missing rate, nothing to revalue, the second press, and the entry with its reversal
 * CALLED BY scripts/guards.cjs (the // @guard line above)
 * FLOW      the books' reads and the engine replaced by hand-written answers ──▶ revaluation / revalue ──▶ one ok or FAIL line each
 * CARD      16-finance/fx-rates
 * No database and no engines folder is needed: the engine's figures are its own and are not under test here.
 */
'use strict';
const assert = require('assert');
const books = require('../lib/books');
const engines = require('../lib/books-engines');
const store = require('../lib/books-store');
const fxRates = require('../lib/fx-rates');
const { revaluation, revalue } = require('../lib/books-fx-revaluation');

let failed = 0;
let passed = 0;
async function check(name, run) {
  try {
    await run();
    passed++;
    console.log('  ok   ' + name);
  } catch (error) {
    failed++;
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n')[0]);
  }
}

/* one USD bill of 100.00 owed to the shop, carried at 8,300.00 rupees; July 2026 */
let world;
function fresh(change) {
  world = Object.assign({ ready: true, range: { start: '2026-07-01', end: '2026-07-31' }, rate: { rate: '84', date: '2026-07-31', source: 'official' }, missing: [], seen: null, posted: [], asked: null, reads: 0 }, change);
}
books.packOf = () => ({ currency: 'INR' });
books.postEntry = async (handle, entity, event) => {
  world.posted.push(event);
  return { entry_no: 'J-' + world.posted.length };
};
fxRates.ready = async () => world.ready;
fxRates.linesReady = async () => world.ready;
fxRates.rateOn = async () => world.rate;
engines.packs = () => ({ periodRange: () => world.range });
engines.posting = () => ({
  fxRevaluation: (asked) => {
    world.asked = asked;
    const moved = world.items !== 0 && !world.missing.length;
    return { rows: [{ account: 'debtors', party: 'p1', txn_currency: 'USD', diff_minor: 10000 }], missing: world.missing, gain_minor: moved ? 10000 : 0, event: moved ? { type: 'fx_revalue' } : null };
  }
});
store.accounts = async () => [{ account_id: 'a-debtors', role: 'debtors', code: '1200' }];
store.foreignBalances = async () => {
  world.reads++;
  return [{ account_id: 'a-debtors', party_id: 'p1', txn_currency: 'USD', txn_minor: 10000, fn_minor: 830000 }];
};
store.partyNames = async () => ({ p1: 'Maya' });
store.entryBySource = async () => world.seen;

const refused = (words) => (error) => error.refused === true && words.test(error.message);

async function main() {
  await check('fail closed: without the update nothing is read, the preview is not ready and a press is refused', async () => {
    fresh({ ready: false });
    const preview = await revaluation(null, 'e1', {}, 2026, 4);
    assert.deepStrictEqual([preview.ready, preview.rows.length, world.reads], [false, 0, 0]);
    await assert.rejects(revalue(null, 'e1', {}, 2026, 4, 'e1'), (error) => error.code === 'BOOKS_NOT_MIGRATED');
    assert.strictEqual(world.posted.length, 0);
  });

  await check('refusal: a month the books do not know is refused', async () => {
    fresh({ range: null });
    await assert.rejects(revaluation(null, 'e1', {}, 2026, 99), refused(/not one the books know/));
  });

  await check('rule: the engine is handed 100.00 USD carried at 8,300.00, at the closing rate, and the rows come back named', async () => {
    fresh({});
    const preview = await revaluation(null, 'e1', {}, 2026, 4);
    assert.deepStrictEqual(world.asked.items, [{ account: 'debtors', party: 'p1', txn_currency: 'USD', balance_txn: 100, carrying: 8300 }]);
    assert.deepStrictEqual([world.asked.rates.USD, world.asked.date, preview.reverses_on], ['84', '2026-07-31', '2026-08-01']);
    assert.deepStrictEqual([preview.rows[0].code, preview.rows[0].party, preview.rows[0].rate_source], ['1200', 'Maya', 'official']);
  });

  await check('refusal: a currency with no closing rate is named, and nothing is posted', async () => {
    fresh({ rate: null, missing: ['No USD rate for 2026-07-31'] });
    await assert.rejects(revalue(null, 'e1', {}, 2026, 4, 'e1'), refused(/No USD rate for 31 Jul/));
    assert.strictEqual(world.posted.length, 0);
  });

  await check('refusal: nothing moved, nothing posted', async () => {
    fresh({ items: 0 });
    await assert.rejects(revalue(null, 'e1', {}, 2026, 4, 'e1'), refused(/Nothing to revalue/));
    assert.strictEqual(world.posted.length, 0);
  });

  await check('rule: a second press answers with the entry already there and writes nothing', async () => {
    fresh({ seen: { entry_id: 'x', entry_no: 'J-9' } });
    const again = await revalue(null, 'e1', {}, 2026, 4, 'e1');
    assert.deepStrictEqual([again.duplicate, again.entry_no, world.posted.length], [true, 'J-9', 0]);
  });

  await check('rule: one press posts the entry and its reversal on the first day of the next month', async () => {
    fresh({});
    const done = await revalue(null, 'e1', {}, 2026, 4, 'owner1');
    assert.deepStrictEqual([done.entry_no, done.reversal_no, done.gain_minor], ['J-1', 'J-2', 10000]);
    assert.deepStrictEqual([world.posted[0].source_ref, world.posted[1].source_ref], ['fxrev:2026:4', 'fxrev:2026:4:r']);
    assert.deepStrictEqual([world.posted[1].date, world.posted[1].reverse, world.posted[1].reverses], ['2026-08-01', true, 'fxrev:2026:4']);
    assert.strictEqual(world.posted[0].by, 'owner1');
  });

  console.log('\n  ' + passed + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
}
main();
