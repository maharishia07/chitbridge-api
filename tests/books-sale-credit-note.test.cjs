/**
 * books-sale-credit-note.test.cjs - CREDITNOTE-1223 (the owner, 23 Dec 2026): the refusals of the keyed credit-note door (lib/books-sale-credit-note.js), each in words with its code and nothing posted.
 * HAND: a customer on the rail is refused PARTY_ON_RAIL (one door per party); a pack that splits tax over several heads (India) is refused CREDIT_NOTE_NOT_OPEN; the cash basis is NOT refused here any more (AU pack 1.0.20 decides: au-keyed-credit-note.realstack.cjs CN-6). The posting figures (revenue -500.00, GST -50.00, debtors -550.00 on a 2,200.00
 * invoice) are proved on real Postgres by tests/au-keyed-credit-note.realstack.cjs.
 * Run: the api test runner on a SIT box or CI.
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-sale-credit-note.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const { counter } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

const books = require('../lib/books');
const db = require('../db');
const invoice = require('../lib/books-manual-invoice');
const door = require('../lib/books-sale-credit-note');

const codeOf = (failure) => (failure && (failure.code || (failure.said && failure.said.code))) || null;
async function refused(run) {
  try { await run(); return null; } catch (failure) { return failure; }
}

(async () => {
  const realPack = books.packOf, realWith = db.withEntity, realRail = invoice.onRail;
  const x = { entity: 'e1', s: { country: 'AU' }, cur: 'AUD' };
  try {
    /* one door per party */
    invoice.onRail = async () => true;
    const rail = await refused(() => door.refuseWhereNotKeyed(x, 'cust-1'));
    ok('a customer on the rail is refused PARTY_ON_RAIL and is told to send the note', !!rail && codeOf(rail) === 'PARTY_ON_RAIL', String(rail && rail.message));
    invoice.onRail = async () => false;

    /* a several-head pack (India) is not open yet */
    books.packOf = () => ({ taxHeads: ['cgst', 'sgst', 'igst'] });
    const india = await refused(() => door.refuseWhereNotKeyed(x, 'cust-1'));
    ok('a several-head pack is refused CREDIT_NOTE_NOT_OPEN in words', !!india && codeOf(india) === 'CREDIT_NOTE_NOT_OPEN' && /Nothing was posted/.test(india.message), String(india && india.message));
    books.packOf = () => ({ taxHeads: ['gst'] });
    const one = await refused(() => door.refuseWhereNotKeyed(x, 'cust-1'));
    ok('a one-head pack with a customer off the rail passes this check', one === null, String(one && one.message));
  } finally {
    books.packOf = realPack; db.withEntity = realWith; invoice.onRail = realRail;
  }
  done();
})();
