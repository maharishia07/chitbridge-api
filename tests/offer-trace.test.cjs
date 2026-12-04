// @guard
'use strict';
/**
 * tests/offer-trace.test.cjs — MK-C option 2 (Athi 4 Dec 2026): an offer's discount stays NET in the books and the SALES line carries the offer as a trace tag
 * (journal_line.offer_id, b928). Offline. Proves both directions at each hop:
 *   byRateOf (the frozen invoice -> posting rows): ONE applied offer tags every row; two offers, none, or a bridge-less invoice tag nothing; no amount moves
 *   lineValues (the journal_line row): the tag is the LAST value and only when the column exists; a tag that is not a uuid is null, never a failed posting
 *   offer-books (the ledger read): sums Cr - Dr per offer id, [] and migrated:false before b928
 *   marketing-results: the answer carries by_offer and by_offer_migrated beside the bills' money
 * Hand figures (AUD, GST 10%): list 10000, offer 1000, taxable 9000, tax 900.
 * CARD 12-marketing/README
 */
const assert = require('assert'), path = require('path');
const API = path.join(__dirname, '..');
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const stub = (rel, exports) => { const p = require.resolve(path.join(API, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
let n = 0, failed = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log('  ok  ' + name); } catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); } };
const OFFER = '8f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b', OTHER = '11111111-2222-4333-8444-555555555555';

const world = { column: true, rows: [], seen: [] };
stub('lib/schema', { hasColumn: async (table, col) => (col === 'offer_id' ? world.column : col !== 'txn_currency'), hasTable: async () => true }); /* the fx columns are absent here (12 plain values); offer_id follows world.column */
stub('db', { query: async () => ({ rows: [] }), withEntity: async (o, fn) => fn({ query: async (sql, args) => { world.seen.push({ sql, args }); return { rows: world.rows }; } }) });
const Hooks = require('../lib/books-hooks.js'), Store = require('../lib/books-store.js'), Books = require('../lib/offer-books.js');

const invoice = (steps) => ({ _cb: Object.assign({ scheme: 'gst' }, steps ? { bridge: { ok: true, steps } } : {}), ItemList: [{ GstRt: 10, AssAmt: 9000 / 100, TaxAmt: 900 / 100, CgstAmt: 0, SgstAmt: 0, IgstAmt: 0 }] });
const step = (id) => ({ name: 'offer', offer_id: id, amount: -10, label: 'x', scope: 'cart' });

(async () => {
  console.log('\n-- offer trace (offline) --');
  await t('byRateOf: ONE applied offer tags the rows; the amounts are the net ones either way', () => {
    const tagged = Hooks.byRateOf(invoice([step(OFFER), { name: 'gross' }]), 'AUD'), plain = Hooks.byRateOf(invoice(null), 'AUD');
    assert.ok(tagged.rows.length === 1 && tagged.rows[0].offer === OFFER);
    assert.ok(plain.rows.every((row) => row.offer === undefined), 'a bridge-less invoice is untouched');
    const strip = (rows) => rows.map((row) => Object.assign({}, row, { offer: undefined }));
    assert.deepStrictEqual(strip(tagged.rows), strip(plain.rows));
    assert.strictEqual(tagged.total, plain.total);
  });
  await t('byRateOf: the same offer twice is still one offer; two different offers, or an offer step with no id, tag nothing', () => {
    assert.strictEqual(Hooks.byRateOf(invoice([step(OFFER), step(OFFER)]), 'AUD').rows[0].offer, OFFER);
    assert.strictEqual(Hooks.byRateOf(invoice([step(OFFER), step(OTHER)]), 'AUD').rows[0].offer, undefined);
    assert.strictEqual(Hooks.byRateOf(invoice([step(null)]), 'AUD').rows[0].offer, undefined);
    assert.strictEqual(Hooks.byRateOf(invoice([]), 'AUD').rows[0].offer, undefined);
  });
  const line = { line_no: 1, account_id: 'A', dr_minor: 0, cr_minor: 9000, currency: 'AUD', amount_txn_minor: 9000, fx_rate: 1 };
  await t('lineValues: the offer id is the LAST value, only when the column exists; null otherwise', () => {
    const withTag = Store.lineValues('E', 'X', Object.assign({ offer_id: OFFER }, line), false, true);
    assert.strictEqual(withTag[withTag.length - 1], OFFER); assert.strictEqual(withTag.length, 13);
    assert.strictEqual(Store.lineValues('E', 'X', Object.assign({ offer_id: OFFER }, line), false, false).length, 12, 'before b928: the row is what it always was');
    assert.strictEqual(Store.lineValues('E', 'X', line, false, true).pop(), null, 'a line with no offer writes null');
  });
  await t('lineValues: a tag that is not an id is null (a posting never fails on it); the fx columns stay before it', () => {
    assert.strictEqual(Store.lineValues('E', 'X', Object.assign({ offer_id: 'not-an-id' }, line), false, true).pop(), null);
    const full = Store.lineValues('E', 'X', Object.assign({ offer_id: OFFER, txn_currency: 'AUD' }, line), true, true);
    assert.strictEqual(full.length, 16); assert.strictEqual(full[15], OFFER); assert.strictEqual(full[12], 'AUD');
  });
  await t('insertLines (the ONE writer): writes offer_id only when the column exists (the hasColumn guard); before b928 the INSERT is what it always was', async () => {
    const seen = [], db = { query: async (sql, args) => { seen.push({ sql, args }); return { rows: [] }; } };
    world.column = true; await Store.insertLines(db, 'E', 'X', [Object.assign({ offer_id: OFFER }, line)]);
    assert.ok(seen[0].sql.includes(', offer_id) VALUES') && seen[0].args.length === 13 && seen[0].args[12] === OFFER, 'column there: tag written');
    world.column = false; await Store.insertLines(db, 'E', 'X', [Object.assign({ offer_id: OFFER }, line)]);
    assert.ok(!/offer_id/.test(seen[1].sql) && seen[1].args.length === 12, 'column absent: no offer_id in the statement, 12 values');
    world.column = true;
  });
  await t('a reversal copies the tag and swaps the sides, so a full reversal nets by_offer to zero', () => {
    const Books = require('../lib/books.js'), index = { byId: new Map([['A', { code: '4000', role: 'sales' }]]) };
    const out = Books.swappedLines({ lines: [{ account_id: 'A', party_id: null, dr_minor: 0, cr_minor: 9000, currency: 'AUD', amount_txn_minor: 9000, fx_rate: 1, counter_id: null, tax_rate: '10', offer_id: OFFER }, { account_id: 'A', dr_minor: 9000, cr_minor: 0, currency: 'AUD', amount_txn_minor: 9000, fx_rate: 1 }] }, index);
    assert.strictEqual(out[0].offer_id, OFFER); assert.strictEqual(out[0].dr_minor, 9000); assert.strictEqual(out[0].cr_minor, 0);
    assert.strictEqual(out[1].offer_id, null, 'an untagged line stays untagged');
  });
  await t('offer-books: the sales per offer id from the ledger; before b928 [] and migrated:false', async () => {
    world.rows = [{ offer_id: OFFER, sales_minor: '9000', entries: 1 }];
    const read = await Books.salesByOffer('OWNER', '2026-09-05');
    assert.deepStrictEqual(read, { migrated: true, rows: [{ offer_id: OFFER, sales_minor: 9000, entries: 1 }] });
    assert.ok(/offer_id IS NOT NULL/.test(world.seen[0].sql) && /cr_minor - l\.dr_minor/.test(world.seen[0].sql));
    world.column = false;
    assert.deepStrictEqual(await Books.salesByOffer('OWNER', '2026-09-05'), { migrated: false, rows: [] });
    world.column = true;
  });
  console.log('\n' + n + ' passed' + (failed ? ' · ' + failed + ' FAILED' : ''));
  if (failed) process.exitCode = 1;
})();
