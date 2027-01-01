/**
 * tests/bank-money-in-guard.test.cjs - money in from a statement line is asked "is it already in the books?" before it is written (lib/bank-money-in-guard). No database: the books, the lock and the look are stood in.
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
// @type: unit
// @guard
'use strict';
const assert = require('assert');

const stand = (name, exports) => { require.cache[require.resolve('../lib/' + name)] = { id: name, filename: name, loaded: true, exports }; };
const seen = { locked: [], looked: [], kept: [] };
let there = null, chart = [{ account_id: 'a1', code: '1010', role: 'bank', is_group: false }];
/* what stands outside the bank account: takings per ledger role and open invoices, set by each case */
let takings = {}, invoices = [];
stand('books-store', { accounts: async () => chart, logChange: async (handle, entity, row) => { seen.kept.push(row); }, billNos: async () => ({}) });
stand('books-card-clearing', { cardLedgers: (all) => all.filter((one) => one.role === 'card'), takingsOpen: async (handle, entity, ledgers) => ledgers.flatMap((one) => takings[one.role] || []) });
stand('books-daybook', { partyNames: async () => new Map() });
const bankOpen = require('../lib/bank-open');
bankOpen.openOf = async () => invoices;
bankOpen.partiesOf = () => [{ id: 'p-1', name: 'Hartwell Cafe' }];
stand('xact-lock', { lockKeys: async (handle, entity, keys) => { seen.locked.push(...keys); } });
stand('bank-line-in-books', { lineInBooks: async (handle, entity, ask) => { seen.looked.push(ask); if (there instanceof Error) throw there; return there; } });
const { askIfMoneyStands } = require('../lib/bank-money-in-guard');

const built = (extra) => Object.assign({ money_in: { account: 'bank', minor: 33000 }, ev: { type: 'walkin_day', bank_ref: 'bank:abc-1', date: '2026-09-10', currency: 'AUD', by: 'who' } }, extra);
const run = async (one, opts) => { askIfMoneyStands('e', one, opts); if (opts.before) await opts.before('h'); if (opts.after) await opts.after('h', { entry_id: 'new' }); };
const reset = () => { seen.locked.length = 0; seen.looked.length = 0; seen.kept.length = 0; };

let pass = 0;
const t = async (name, fn) => { reset(); await fn(); pass++; console.log('  ok  ' + name); };

(async () => {
  await t('not money in, or no bank line: the post is left as it was', async () => {
    for (const one of [built({ money_in: undefined }), built({ ev: { type: 'walkin_day' } })]) { const opts = {}; askIfMoneyStands('e', one, opts); assert.deepStrictEqual(opts, {}); }
  });
  await t('nothing there: the account is locked, the look asks money in of that amount on that account, the door\'s own steps still run', async () => {
    there = null; const ran = [];
    await run(built(), { before: async () => ran.push('before'), after: async () => ran.push('after') });
    assert.deepStrictEqual(seen.locked, ['bankrule|a1']);
    assert.deepStrictEqual([seen.looked[0].side, seen.looked[0].amount_minor, seen.looked[0].account_id, seen.looked[0].ref], ['in', 33000, 'a1', 'bank:abc-1']);
    assert.deepStrictEqual([ran, seen.kept], [['before', 'after'], []]);
  });
  await t('the same money is there: refused with the entry named, and the door\'s own look does not run', async () => {
    there = { entry_id: 'x', entry_no: 'MJ-1', posting_date: '2026-09-09' }; const ran = [];
    await assert.rejects(run(built(), { before: async () => ran.push('before') }), (e) => e.code === 'BANK_MONEY_STANDS' && e.refused === true && e.existing[0].entry_no === 'MJ-1' && e.existing[0].amount_minor === 33000);
    assert.deepStrictEqual(ran, []);
  });
  await t('the line itself already posted is another guard\'s answer', async () => {
    there = { why: 'posted_before' };
    await run(built(), {});
  });
  await t('"this is another one": the answer is passed to the look and kept with who said it', async () => {
    there = null;
    await run(built({ ev: Object.assign(built().ev, { ask: { another_than: ['x'] } }) }), {});
    assert.deepStrictEqual(seen.looked[0].taken, ['x']);
    assert.deepStrictEqual([seen.kept[0].by, seen.kept[0].row_id, seen.kept[0].new], ['who', 'new', 'x']);
  });
  await t('the look that cannot answer stops the post', async () => {
    there = new Error('no answer');
    await assert.rejects(run(built(), {}), /no answer/);
  });
  /* HAND: a till day of 330.00 by card; the books also hold 220.00 of cash takings and invoices */
  const held = async (one, way, count) => assert.rejects(run(one, {}), (e) => e.code === 'BANK_MONEY_STANDS' && e.existing.length === count && e.existing[0].way === way && e.existing[0].count === count);
  const cardDay = { account_id: 'c1', code: '1520', name: 'Card clearing', currency: 'AUD', balance_minor: 53000, days: [{ day: '2026-09-09', minor: 33000 }, { day: '2026-09-10', minor: 20000 }] };
  chart = [{ account_id: 'a1', code: '1010', role: 'bank' }, { account_id: 'c1', code: '1520', role: 'card' }, { account_id: 'h1', code: '1000', role: 'cash' }];
  const bill = (ref, party, minor) => ({ ref, party, open_minor: minor, date: '2026-09-01' });
  await t('a card day of the same figure, or the whole of what is on the card account, is held; a figure near it is not', async () => {
    there = null; takings = { card: [cardDay] };
    await held(built(), 'clear_takings', 1);
    await held(built({ money_in: { account: 'bank', minor: 53000 } }), 'clear_takings', 1);
    await run(built({ money_in: { account: 'bank', minor: 32700 } }), {}); /* not said to be a sale: only the exact figure holds */
  });
  await t('a sale of 327.00: asked while 330.00 or two days of 200.00 and 130.00 are open, not with 300.00; the owner\'s money is not asked', async () => {
    const open = (minor, days) => ({ account_id: 'c1', code: '1520', name: 'Card clearing', currency: 'AUD', balance_minor: minor, days });
    const near = built({ money_in: { account: 'bank', minor: 32700, sale: true } });
    takings = { card: [open(33000, [{ day: '2026-09-09', minor: 33000 }])] };
    await held(near, 'part_of_takings', 1);
    takings = { card: [open(33000, [{ day: '2026-09-08', minor: 20000 }, { day: '2026-09-09', minor: 13000 }])] };
    await assert.rejects(run(near, {}), (e) => /Card takings of A\$330\.00 are not banked yet/.test(e.message));
    takings = { card: [open(30000, [{ day: '2026-09-09', minor: 30000 }])] };
    await run(near, {});
    takings = { card: [cardDay] };
    await run(built({ money_in: { account: 'bank', minor: 32700 } }), {});
  });
  await t('cash takings still in hand: held with the way "move from cash in hand"; the answer "other money" lets it through', async () => {
    takings = { cash: [{ account_id: 'h1', code: '1000', name: 'Cash in hand', currency: 'AUD', balance_minor: 33000, days: [{ day: '2026-09-09', minor: 33000 }] }] };
    await held(built(), 'move_cash', 1);
    await run(built({ ev: Object.assign(built().ev, { ask: { another_than: ['h1'] } }) }), {});
  });
  /* HAND: a 330.00 AUD deposit; 200.00 AUD and 130.00 USD of card takings open. The open takings in the deposit's currency are 200.00: not enough, so nothing is asked. With 320.00 and 20.00 AUD open beside the USD, asked, and the figure is A$340.00 */
  await t('takings in another currency are never part of the deposit', async () => {
    const open = (id, currency, minor) => ({ account_id: id, code: '1520', name: 'Card clearing', currency, balance_minor: minor, days: [{ day: '2026-09-09', minor }] });
    const sale = built({ money_in: { account: 'bank', minor: 33000, sale: true } });
    takings = { card: [open('c1', 'AUD', 20000), open('c2', 'USD', 13000)] };
    await run(sale, {});
    takings = { card: [open('c1', 'AUD', 32000), open('c3', 'AUD', 2000), open('c2', 'USD', 13000)] };
    await assert.rejects(run(sale, {}), (e) => /Card takings of A\$340\.00 are not banked yet/.test(e.message) && e.existing.length === 2 && e.existing[0].total_minor === 34000);
  });
  await t('open invoices: two of the same figure are both named and counted; with none of that figure, the payer\'s; an unnamed payer is let through', async () => {
    takings = {}; invoices = [bill('i-1', 'p-1', 33000), bill('i-2', 'p-2', 33000), bill('i-3', 'p-1', 50000)];
    await held(built(), 'match_invoice', 2);
    await held(built({ money_in: { account: 'bank', minor: 10000, words: 'OSKO HARTWELL' } }), 'match_invoice', 2);
    await run(built({ money_in: { account: 'bank', minor: 10000, words: 'OSKO SOMEONE ELSE' } }), {});
  });
  await t('a books read that fails stops the post', async () => {
    takings = { get card() { throw new Error('no read'); } };
    await assert.rejects(run(built(), {}), /no read/);
  });
  console.log(pass + ' checks passed');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
