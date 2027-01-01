'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/books-paper.realstack.cjs — ACC-598 on a REAL Postgres as cb_app (RLS on), through the real routes (routes/books.js, routes/books-paper.js): the paper of a keyed sale
 * invoice is kept at the first save (one books_document row, migration b967) and read back unchanged by GET /api/books/entries/:id/paper. Only the sign-in is a stand-in (as
 * tests/payee-memo.realstack.cjs, whose harness this follows). Throwaway database only.
 * HAND-COMPUTED (AUD): THE SHOP is AU, GST registered. Invoice P-1: 2 x 50.00, GST 10 % on top = 100.00 + 10.00 = 110.00. Credit note against it: 55.00 gross = 50.00 + 5.00.
 *   the same save twice = one entry, one paper · a changed shop name leaves the paper as it was · the row cannot be updated or deleted · another shop gets 404
 *   501 lines = refused, nothing posted, the next number is the next one · 500 lines post · a failed insert posts nothing · reversed = the paper says when, figures unchanged
 *   an invoice saved while the table was not there = its number, date and total only, nothing made up.
 * The last line fails when fewer checks than EXPECTED ran.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-paper.realstack.cjs
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bookspaper_test_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const schema = require(path.join(API, 'lib', 'schema'));
const EXPECTED = 18;
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + JSON.stringify(info).slice(0, 700) : '')); } };
const RUN = 'bp' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Paper ' + tag + ' ' + RUN, (tag === 'c' ? '~' : '') + bridgeId.toLowerCase()]); /* the customer is the shop's own record ('~' handle): one who is connected is sent the invoice, never keyed */
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bp-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out || {} };
}
const day = shopToday();
async function shopOf(tag) {
  const biz = await business(tag);
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  return biz;
}
const countOf = (M, table) => withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM ' + table + ' WHERE entity_id = $1', [M.id])).then((r) => r.rows[0].n);
const tail = (number) => Number(String(number).replace(/^.*\D/, ''));

async function main() {
  const M = await shopOf('m'); const N = await shopOf('n'); const C = await business('c');
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/books', require(path.join(API, 'routes', 'books-paper.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-events-batch.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', 'Customer', 'manual')", [M.id, C.id]));
    await call(ownerOf(M), 'POST', '/api/books/enable', {});
    await call(ownerOf(N), 'POST', '/api/books/enable', {});
    const send = (body) => call(ownerOf(M), 'POST', '/api/books/events', body);
    const paperOf = (entryId, who) => call(who || ownerOf(M), 'GET', '/api/books/entries/' + entryId + '/paper');
    const line = (name, qty, price) => ({ name, qty, unit_price: price, gst_rate: 10 });
    const invoice = (ref, lines, extra) => Object.assign({ kind: 'sale_invoice', customer: C.id, client_ref: ref, date: day, price_includes_tax: 'false', lines }, extra);

    const body = invoice(RUN + '-1', [line('Tea', 2, 50)], { doc_no: 'P-1' });
    const first = await send(body);
    ok('the save answers the paper: a tax invoice, kept', first.status === 200 && first.body.paper && first.body.paper.title === 'Tax invoice' && first.body.paper.kept === true, [first.status, first.body]);
    const again = await send(body);
    ok('the same save twice: one entry, one paper', again.body.duplicate === true && again.body.entry_id === first.body.entry_id && (await countOf(M, 'books_document')) === 1, again.body);
    const read = await paperOf(first.body.entry_id);
    const kept = read.body.invoice || {};
    ok('the paper reads back: number P-1, one line of 2, 100.00 + 10.00 = 110.00', read.status === 200 && read.body.kept === true && kept.DocDtls.No === 'P-1' && kept.ItemList.length === 1 && kept.ItemList[0].Qty === 2 && kept.ValDtls.AssVal === 100 && kept.ValDtls.TotInvVal === 110, read.body);
    await query('UPDATE identities SET display_name = $2 WHERE identity_id = $1', [M.id, 'Renamed ' + RUN]);
    const later = await paperOf(first.body.entry_id);
    ok('a changed shop name does not change the old paper', later.body.invoice.SellerDtls.LglNm === M.name, later.body.invoice.SellerDtls);
    for (const [what, sql] of [['updated', "UPDATE books_document SET number = 'X' WHERE entity_id = $1"], ['deleted', 'DELETE FROM books_document WHERE entity_id = $1']]) {
      const refused = await withEntity(M.id, (h) => h.query(sql, [M.id])).then(() => null, (failure) => failure.message);
      ok('a kept paper cannot be ' + what, !!refused, refused);
    }
    const other = await paperOf(first.body.entry_id, ownerOf(N));
    ok('another shop gets 404', other.status === 404, other);

    const credit = await send({ kind: 'sale_credit_note', party_id: C.id, against_ref: 'P-1', amount: 55, date: day, client_ref: RUN + '-cn', reason: 'returned' });
    const note = credit.body.entry_id ? (await paperOf(credit.body.entry_id)).body : {};
    ok('a credit note keeps its own paper: one line naming the invoice, 50.00 + 5.00 = 55.00', !!note.invoice && note.title === 'Adjustment note' && note.invoice.ItemList.length === 1 && /P-1/.test(note.invoice.ItemList[0].PrdDesc) && note.invoice.ValDtls.TaxVal === 5 && note.invoice.ValDtls.TotInvVal === 55, [credit.body, note]);
    const unchanged = await paperOf(first.body.entry_id);
    ok('the invoice it credits prints as before', unchanged.body.invoice.ValDtls.TotInvVal === 110 && !unchanged.body.reversed_on, unchanged.body);

    const numbered = await send(invoice(RUN + '-n1', [line('Tea', 1, 10)]));
    const before = await countOf(M, 'journal_entry');
    const many = (n) => Array.from({ length: n }, (_, i) => line('Item ' + i, 1, 1));
    const tooMany = await send(invoice(RUN + '-501', many(501)));
    ok('501 lines are refused in words and nothing is posted', tooMany.status >= 400 && /500 lines/.test(JSON.stringify(tooMany.body)) && (await countOf(M, 'journal_entry')) === before, [tooMany.status, tooMany.body]);
    const full = await send(invoice(RUN + '-500', many(500)));
    ok('500 lines post and are kept', full.status === 200 && full.body.paper.kept === true, [full.status, full.body.paper]);
    const numberOf = async (answer) => (await paperOf(answer.body.entry_id)).body.invoice.DocDtls.No;
    const [one, two] = [await numberOf(numbered), await numberOf(full)];
    ok('the refused invoice used up no number', !!one && !!two && tail(two) === tail(one) + 1, [one, two]);

    const real = schema.hasTable;
    schema.hasTable = async (table) => (table === 'books_document' ? false : real(table));
    const old = await send(invoice(RUN + '-old', [line('Tea', 1, 10)], { doc_no: 'OLD-1' }));
    schema.hasTable = real;
    const oldPaper = (await paperOf(old.body.entry_id)).body;
    ok('saved without the table: the answer says not kept', old.body.paper && old.body.paper.kept === false, old.body.paper);
    ok('and its paper is the entry\'s number, date and total only', oldPaper.kept === false && !oldPaper.invoice && oldPaper.total_minor === 1100 && oldPaper.entry_no === old.body.entry_no, oldPaper);

    const rows = await countOf(M, 'journal_entry');
    schema.hasTable = async (table) => (table === 'books_document' ? true : real(table));
    await query('SELECT 1');
    const realQuery = require(path.join(API, 'lib', 'books-paper.js'));
    const store = realQuery.store;
    realQuery.store = async (handle) => handle.query('INSERT INTO books_document (entity_id) VALUES (NULL)');
    const broken = await send(invoice(RUN + '-broken', [line('Tea', 1, 10)]));
    realQuery.store = store;
    schema.hasTable = real;
    ok('when the paper cannot be written, nothing is posted', broken.status >= 400 && (await countOf(M, 'journal_entry')) === rows, [broken.status, broken.body]);

    const had = await countOf(M, 'books_document');
    const events = [invoice(RUN + '-b1', [line('Tea', 1, 10)]), invoice(RUN + '-b2', many(501)), invoice(RUN + '-b3', [line('Tea', 1, 10)])];
    const batch = await call(ownerOf(M), 'POST', '/api/books/events/batch', { events });
    const rowsBack = batch.body.results || [];
    ok('a batch: the line whose paper cannot be kept is refused by its index, the others post with their papers', batch.body.posted === 2 && batch.body.failed === 1 && rowsBack[1] && rowsBack[1].ok === false && (await countOf(M, 'books_document')) === had + 2, batch.body);

    const reversal = await call(ownerOf(M), 'POST', '/api/books/entries/' + first.body.entry_id + '/reverse', { reason: 'test' });
    const gone = (await paperOf(first.body.entry_id)).body;
    ok('reversed: the paper says when and its figures stay', reversal.status === 200 && gone.reversed_on === day && gone.invoice.ValDtls.TotInvVal === 110, [reversal.status, gone.reversed_on]);
  } finally {
    server.close();
  }
}

main().then(() => {
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail || pass < EXPECTED ? 1 : 0);
}).catch((failure) => { console.error(failure); process.exit(2); });
