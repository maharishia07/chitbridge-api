// @guard
'use strict';
/**
 * tests/fw07-chit-document.test.cjs - FW-07 (walk 18 Dec 2026; AW-14 of 3 Dec): "Needs attention · 5 no file" counted the shop's own 3 sales invoices and the 2 bills that arrived on the rail, each of which IS its document.
 * OWNS      both directions on the walk's numbers: the 5 walk entries are held (count 0), and every near case stays "No file" (payment sharing the chit, reversed, reversal, credit note, order that is no counter bill, several chits, expense chit);
 *           the per-row chip (attach → evidence.doc_held) and the count (kindsOf.none) read ONE rule; the SQL twin is built from the same rule text.
 * CALLED BY scripts/guards.cjs, CI. Offline: a fake handle answers the chit read.
 * TRACE     lib/chit-document.js · lib/books-evidence.js (kindsOf.none, attach)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: async () => ({ rows: [], rowCount: 0 }), withEntity: async (entity, fn) => fn({ query: async () => ({ rows: [], rowCount: 0 }) }) } };
const Document = require(path.join(API, 'lib', 'chit-document'));
const Evidence = require(path.join(API, 'lib', 'books-evidence'));
let fail = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name); };

const ME = 'shop-me', THEM = 'shop-them';
const chit = (purpose, sender, json) => ({ chit_id: 'c-' + purpose + '-' + sender, entity_id: ME, purpose, sender_entity_id: sender, business_json: json || {} });
const entry = (type, extra) => Object.assign({ entry_id: 'e-' + type, event_type: type, reverses_entry_id: null, reversed_by_id: null }, extra || {});
/* the walk's five: three sales invoices the shop made (purpose invoice, sender me), two bills that came over the rail (purpose invoice, sender another) */
const WALK = [
  ['sales invoice 1', entry('sale_bill'), chit('invoice', ME)],
  ['sales invoice 2', entry('sale_bill'), chit('invoice', ME)],
  ['sales invoice 3', entry('sale_bill'), chit('invoice', ME)],
  ['rail bill 1', entry('purchase_bill'), chit('invoice', THEM)],
  ['rail bill 2', entry('purchase_bill'), chit('invoice', THEM)]
];
const STAYS = [
  ['a payment entry on the invoice chit', entry('receipt'), chit('invoice', ME)],
  ['a reversed invoice (cancelled)', entry('sale_bill', { reversed_by_id: 'r1' }), chit('invoice', ME)],
  ['the reversal itself', entry('sale_bill', { reverses_entry_id: 'o1' }), chit('invoice', ME)],
  ['a credit note I sent', entry('sale_bill'), chit('credit_note', ME)],
  ['a credit note I received', entry('purchase_bill'), chit('credit_note', THEM)],
  ['an order that is no counter bill', entry('sale_bill'), chit('order', ME)],
  ['an entry of several chits', entry('sale_bill', { source_chit_ids: ['a', 'b'] }), chit('invoice', ME)],
  ['an expense on a general chit', entry('expense'), chit('expense', ME)],
  ['a purchase bill on an invoice I issued myself (the directions are never crossed)', entry('purchase_bill'), chit('invoice', ME)],
  ['a receipt chit with no supplier bill', entry('purchase_bill'), chit('receipt', THEM)]
];
WALK.forEach(([name, e, c]) => ok('held: ' + name, Document.isDocumentEntry(e, c, ME) === true));
STAYS.forEach(([name, e, c]) => ok('stays No file: ' + name, Document.isDocumentEntry(e, c, ME) === false));
ok('no chit, no document', Document.isDocumentEntry(entry('sale_bill'), null, ME) === false);
ok('fail closed: a chit row that is refused or never read is never a document; an entry with no row of its own stays No file', Document.isDocumentEntry(entry('sale_bill'), undefined, ME) === false && Document.isDocumentEntry(null, chit('invoice', ME), ME) === false);
ok('refused: a bill sent by another shop on a sale_bill entry is not my own invoice', Document.isDocumentEntry(entry('sale_bill'), chit('invoice', THEM), ME) === false);

/* the SQL twin is made from the same rule: the same event list, the same document kinds, the folder inventory's own CASE, the reversal and several-chit exits */
const sql = Document.documentSql('je', 'ch');
ok('sql: the held events are the JS list', Document.HELD_EVENTS.every((name) => sql.includes("'" + name + "'")) && Document.HELD_EVENTS.length === 2);
ok('sql: built from folder-inventory docSql', sql.includes(require(path.join(API, 'lib', 'folder-inventory')).docSql('ch', 'ch')));
ok('sql: reversed, reversal and several-chit exits', /reverses_entry_id IS NULL/.test(sql) && /je\.entry_id = ANY \(SELECT rv\.reverses_entry_id/.test(sql) && /source_chit_ids/.test(sql));
ok('sql: a sale bill takes the issued side, a purchase bill the received side', /event_type = 'sale_bill' AND/.test(sql) && /event_type = 'purchase_bill' AND/.test(sql));
ok('sql: the own invoice is the chit-paid rule (invoice sent by the holder)', /purpose = 'invoice' AND ch\.sender_entity_id = ch\.entity_id/.test(sql));
const src = fs.readFileSync(path.join(API, 'lib', 'books-evidence.js'), 'utf8');
ok('the no-file count (kindsOf.none) leaves a held document out', /none: `[^`]*AND NOT \$\{DOC_HELD\}`/.test(src) && src.includes("require('./chit-document').documentSql('je', 'ch')"));
ok('the per-row chip reads the same rule (attach → doc_held)', src.includes('Document.isDocumentEntry') && src.includes('heldMark(documents, mine)'));
ok('chit-paid.isMyInvoice and the evidence rule are one function', /isMyInvoiceRow\(read\.rows\[0\], entity_id\)/.test(fs.readFileSync(path.join(API, 'lib', 'chit-paid.js'), 'utf8')));

/* FW-09: how far the books reach (lib/books-reach): the newest entry's day, null when none; never a made-up day */
const Reach = require(path.join(API, 'lib', 'books-reach'));
(async () => {
  ok('FW-09: the newest entry day is read from the row', (await Reach.newestEntryDay({ query: async () => ({ rows: [{ day: '2026-12-02' }] }) }, 'e')) === '2026-12-02');
  ok('FW-09: no entry (only an opening, or none) is null, never a day (fail closed)', (await Reach.newestEntryDay({ query: async () => ({ rows: [{ day: null }] }) }, 'e')) === null);
})();

/* FW-06 guard: only the Accounts card carries the To do row count (figures.todo; the count itself is GET /todo?count=1): no other facts file may name it, or Home's Do first digit would add one thing twice */
const others = fs.readdirSync(path.join(API, 'lib')).filter((name) => /^home-facts.*\.js$/.test(name) && name !== 'home-facts.js');
const homeSrc = fs.readFileSync(path.join(API, 'lib', 'home-facts.js'), 'utf8');
ok('FW-06: figures.todo is made by home-facts.js (Accounts) alone, and todo_rows is gone', others.every((name) => !/todo_rows|todo: /.test(fs.readFileSync(path.join(API, 'lib', name), 'utf8'))) && (homeSrc.match(/todo: await/g) || []).length === 1 && !/todo_rows/.test(homeSrc));
ok('FW-06 (d): the server never says "Nothing waiting" on the Home card (no literal in home-facts)', !/'Nothing waiting'/.test(homeSrc));

/* attach(): the chip's evidence.doc_held for the walk's five, and not for the near cases, through a fake handle that answers the chit read */
(async () => {
  const all = WALK.concat(STAYS);
  const items = all.map(([name, e, c], at) => ({ item: { entry_id: 'id' + at }, chit_id: c.chit_id + at, ref: null, entry: Object.assign({}, e, { entry_id: 'id' + at }), lines: [] }));
  const handle = { query: async (text, params) => {
    if (/FROM chit_header WHERE chit_id = ANY/.test(text)) return { rows: all.map(([name, e, c], at) => Object.assign({}, c, { chit_id: c.chit_id + at })).filter((row) => params[0].includes(row.chit_id)) };
    return { rows: [] };
  } };
  const storage = require(path.join(API, 'lib', 'storage'));
  storage.listForChits = async () => []; storage.listForEntries = async () => []; storage.hasEntryColumns = async () => false;
  await Evidence.attach(handle, items, { flag: false });
  WALK.forEach(([name], at) => ok('chip: ' + name + ' → doc_held', items[at].item.evidence.doc_held === true && items[at].item.evidence.count === 0));
  STAYS.forEach(([name], at) => ok('chip: ' + name + ' → not held', !items[WALK.length + at].item.evidence.doc_held));
  /* FW-09: the practice band's client row carries books_through beside sales_through (one spelling of the newest entry: books-reach.newestEntrySql) */
  const yoy = require(path.join(API, 'lib', 'books-practice-yoy')).yoyOf({ sales_ytd_minor: 100, sales_prev_ytd_minor: 50, sales_through: '2026-11-20', books_through: '2026-12-02' }, { currencies: 1 }, ['2026-07-01', '2026-12-18', '2025-07-01', '2025-12-18'], '2026-12-18');
  ok('FW-09: the practice row says books_through (the newest entry) and keeps sales_through (the last sale)', yoy.books_through === '2026-12-02' && yoy.sales_through === '2026-11-20');
  ok('FW-09: the YoY statement reads the same newest-entry SQL as the Overview', fs.readFileSync(path.join(API, 'lib', 'books-store.js'), 'utf8').includes("require('./books-reach').newestEntrySql('$1::uuid')"));
  console.log(fail ? 'FW-07 chit document: FAILED ' + fail : 'FW-07 chit document: all ok');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('FAIL ' + err.stack); process.exitCode = 1; });
