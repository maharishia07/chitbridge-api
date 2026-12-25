/**
 * books-invoice-number.test.cjs - INVNO-1223 (the owner, 23 Dec 2026; finance review): a keyed sale invoice is numbered from the seller's own invoice series, after the replay check, and a number taken for a post that did not write goes back.
 * HAND: no typed number + a verified country (docnumber.rules IN) + a client_ref -> numbered; a typed doc_no -> never numbered (it wins); an unverified country (AU) -> never numbered (its entry number is the one number); no client_ref -> never;
 * the post step takes ONE number (series 7 -> the number of sequence 7, written as doc_ref, the default narration names it, a narration the person typed stays); a replay that raced (an entry already under the ref) takes NONE;
 * the number goes back when the post threw or answered duplicate, and stays when it wrote; a keyed ref with no number of its own is shown as its entry number, never as the client key ("web-...").
 * CNFOLLOW-1224 (the India limit of api #2087): the series hands out 3, 4, 5; 3 is on a keyed bill (books-store.saleNumberHeld) and 4 on a rail invoice (rail-invoice-number.duplicateIn) -> both are passed over, 5 is written and 5 is
 * the number that would go back; the rail is not asked about a number the books already hold. Every next number held -> refused INVOICE_NUMBER_NONE_FREE (422) after price-note.ASSIGN_TRIES takes, nothing written, nothing to give back.
 * numberOf THROWS (the country rule refuses the number of sequence 31) -> the post step throws, no number is written, and giveBackIf gives 31 back: red when "taken" is noted after numberOf instead of before it.
 * Run: the api test runner on a SIT box or CI. Real Postgres (two parallel saves, the series, the tabs): tests/au-invoice-number.realstack.cjs.
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-invoice-number.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const { counter } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

const Number_ = require('../lib/books-invoice-number');
const lock = require('../lib/xact-lock');
const store = require('../lib/books-store');
const series = require('../lib/price-note');
const rail = require('../lib/rail-invoice-number');
const billRef = require('../lib/books-bill-ref');
const SHOP_IN = { s: { country: 'IN' } };

(async () => {
  const real = { lockKeys: lock.lockKeys, entryBySource: store.entryBySource, nextSequence: series.nextSequence, numberOf: series.numberOf, giveBackNumber: series.giveBackNumber, saleNumberHeld: store.saleNumberHeld, duplicateIn: rail.duplicateIn };
  try {
    /* who is numbered */
    ok('IN, no typed number, a client_ref: numbered', !!Number_.numberingOf(SHOP_IN, '', 'ev:sale_invoice:k1'));
    eq('a typed number wins: not numbered', Number_.numberingOf(SHOP_IN, 'INV-9', 'ev:sale_invoice:k1'), null);
    eq('a country whose number rule is not verified (AU) is not numbered', Number_.numberingOf({ s: { country: 'AU' } }, '', 'ev:sale_invoice:k1'), null);
    eq('no client_ref: not numbered', Number_.numberingOf(SHOP_IN, '', ''), null);

    /* the post step takes one number */
    const calls = { locked: [], taken: 0, back: [] };
    lock.lockKeys = async (handle, entity, keys) => { calls.locked.push(keys[0]); };
    store.entryBySource = async () => null;
    store.saleNumberHeld = async () => false;
    rail.duplicateIn = async () => null;
    series.nextSequence = async () => { calls.taken += 1; return 7; };
    series.numberOf = (given) => 'N' + given.sequence + '/' + given.country;
    series.giveBackNumber = async (entity, prefix, sequence) => { calls.back.push(sequence); };
    const built = { ev: { date: '2026-10-05', narration: 'Invoice to customer' }, numbering: Number_.numberingOf(SHOP_IN, '', 'ev:sale_invoice:k1') };
    await Number_.beforePost('e1', built)({});
    ok('one lock on the client_ref, one number taken, written as doc_ref', calls.locked.length === 1 && calls.locked[0] === 'invoice_no|ev:sale_invoice:k1' && calls.taken === 1 && built.ev.doc_ref === 'N7/IN', JSON.stringify([calls, built.ev]));
    eq('the default narration names the number', built.ev.narration, 'Invoice N7/IN');
    const typedWords = { ev: { date: '2026-10-05', narration: 'Goods for the fair' }, numbering: Number_.numberingOf(SHOP_IN, '', 'ev:sale_invoice:k2') };
    await Number_.beforePost('e1', typedWords)({});
    eq('a narration the person typed stays', typedWords.ev.narration, 'Goods for the fair');

    /* a replay that raced takes nothing */
    store.entryBySource = async () => ({ entry_id: 'x' });
    const before = calls.taken, replay = { ev: { date: '2026-10-05' }, numbering: Number_.numberingOf(SHOP_IN, '', 'ev:sale_invoice:k3') };
    await Number_.beforePost('e1', replay)({});
    ok('an entry already under the ref: no number is taken and none is written', calls.taken === before && replay.ev.doc_ref === undefined && replay.numbering.taken === null);

    /* a number goes back only when the post did not write */
    await Number_.giveBackIf('e1', built, { ok: true });
    eq('the post wrote: the number stays', calls.back, []);
    await Number_.giveBackIf('e1', built, { ok: true, duplicate: true });
    eq('a lost race answered duplicate: the number goes back', calls.back, [7]);
    await Number_.giveBackIf('e1', built, null);
    eq('the post threw: the number goes back', calls.back, [7, 7]);
    await Number_.giveBackIf('e1', replay, null);
    eq('nothing was taken: nothing goes back', calls.back, [7, 7]);

    /* CNFOLLOW-1224: a number a document of the seller already carries is passed over, the next is taken */
    const handedOut = [3, 4, 5, 6], asked = [];
    store.entryBySource = async () => null;
    series.nextSequence = async () => handedOut.shift();
    store.saleNumberHeld = async (handle, entity, number) => { asked.push('books ' + number); return number === 'N3/IN'; };
    rail.duplicateIn = async (entity, purpose, number, sinceDay, clientRef) => { asked.push('rail ' + purpose + ' ' + number + ' ' + sinceDay + ' ' + clientRef); return number === 'N4/IN' ? { chit_id: 'earlier' } : null; };
    const passedOver = { ev: { date: '2026-10-05', narration: 'Invoice to customer' }, numbering: Number_.numberingOf(SHOP_IN, '', 'ev:sale_invoice:k4') };
    await Number_.beforePost('e1', passedOver)({});
    eq('3 is on a keyed bill and 4 on a rail invoice: both are passed over and 5 is written', passedOver.ev.doc_ref, 'N5/IN');
    eq('the number that would go back is the one written (5), never one passed over', passedOver.numbering.taken, { sequence: 5 });
    eq('the books are asked first; the rail only about a number the books do not hold, as an invoice, since the India year of the invoice day began, under this save\'s own ref',
      asked, ['books N3/IN', 'books N4/IN', 'rail invoice N4/IN 2026-04-01 ev:sale_invoice:k4', 'books N5/IN', 'rail invoice N5/IN 2026-04-01 ev:sale_invoice:k4']);
    eq('the series was asked three times, no more', handedOut, [6]);

    /* every next number is held: refused in words, nothing written, nothing to give back */
    let takes = 0;
    series.nextSequence = async () => { takes += 1; return 20 + takes; };
    store.saleNumberHeld = async () => true;
    const noneFree = { ev: { date: '2026-10-05' }, numbering: Number_.numberingOf(SHOP_IN, '', 'ev:sale_invoice:k5') };
    let refusal = null;
    try { await Number_.beforePost('e1', noneFree)({}); } catch (error) { refusal = error; }
    ok('every next number is on a document: refused INVOICE_NUMBER_NONE_FREE (422) after ASSIGN_TRIES takes, no number written', !!refusal && refusal.code === 'INVOICE_NUMBER_NONE_FREE' && refusal.status === 422 && refusal.refused === true && takes === series.ASSIGN_TRIES && noneFree.ev.doc_ref === undefined, JSON.stringify([refusal && refusal.code, takes, noneFree.ev]));
    const backBefore = calls.back.length;
    await Number_.giveBackIf('e1', noneFree, null);
    ok('the numbers passed over are on documents: none goes back', calls.back.length === backBefore && noneFree.numbering.taken === null, JSON.stringify([calls.back, noneFree.numbering]));

    /* the country rule refuses the number (numberOf throws): the number taken still goes back (critic, api #2087: "taken" is noted BEFORE numberOf) */
    store.saleNumberHeld = async () => false;
    rail.duplicateIn = async () => null;
    series.nextSequence = async () => 31;
    series.numberOf = () => { throw Object.assign(new Error('the country rule refuses this number'), { status: 409, code: 'NOTE_NUMBER_INVALID', refused: true }); };
    const ruleRefuses = { ev: { date: '2026-10-05' }, numbering: Number_.numberingOf(SHOP_IN, '', 'ev:sale_invoice:k6') };
    let thrown = null;
    try { await Number_.beforePost('e1', ruleRefuses)({}); } catch (error) { thrown = error; }
    ok('numberOf throws: the post step throws its refusal and writes no number', !!thrown && thrown.code === 'NOTE_NUMBER_INVALID' && ruleRefuses.ev.doc_ref === undefined, JSON.stringify([thrown && thrown.code, ruleRefuses.ev]));
    const backAt = calls.back.length;
    await Number_.giveBackIf('e1', ruleRefuses, null); /* what books-event-guard.postedOrGiveBack does when the post threw */
    eq('numberOf throws: the number taken (31) goes back, so the series keeps no gap', calls.back.slice(backAt), [31]);

    /* the number people read for a keyed ref with no number of its own */
    const handle = { query: async () => ({ rows: [{ source_ref: 'ev:sale_invoice:web-abc123', entry_id: '11111111-1111-4111-8111-111111111111', entry_no: 'MJ/2026-27/000001' }] }) };
    const items = [{ ref: 'ev:sale_invoice:web-abc123', amount_minor: 220000, entry_id: '11111111-1111-4111-8111-111111111111' }, { ref: 'INV-77', amount_minor: 100, entry_id: null }];
    const said = await billRef.shownRefs(handle, 'e1', items, ['ev:sale_invoice:web-abc123', 'INV-77']);
    eq('a keyed ref shows its entry number, never the client key', said['ev:sale_invoice:web-abc123'], 'MJ/2026-27/000001');
    eq('a typed number reads as itself', said['INV-77'], 'INV-77');
    const none = await billRef.shownRefs({ query: async () => ({ rows: [] }) }, 'e1', [{ ref: 'ev:sale_invoice:web-zzz', amount_minor: 5, entry_id: null }], ['ev:sale_invoice:web-zzz']);
    eq('a keyed ref whose entry is unknown says nothing (null), not the key', none['ev:sale_invoice:web-zzz'], null);
  } finally {
    lock.lockKeys = real.lockKeys; store.entryBySource = real.entryBySource; series.nextSequence = real.nextSequence; series.numberOf = real.numberOf; series.giveBackNumber = real.giveBackNumber; store.saleNumberHeld = real.saleNumberHeld; rail.duplicateIn = real.duplicateIn;
  }
  done();
})();
