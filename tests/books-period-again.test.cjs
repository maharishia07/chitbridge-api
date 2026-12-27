'use strict';
/**
 * tests/books-period-again.test.cjs — ACC-656: the rules of lib/books-period-again.js on a fake database handle (the figures themselves: acc-656-close-again.realstack.cjs).
 * Rules: never closed again → the carried figures stay the first entry's · the newest record wins · closing again only after an amendment · a held surplus refuses and writes nothing ·
 * nothing to set off → one change-log row, the utilised lines of both closes kept · a books without the carried-figure column closes nothing again (fail closed).
 */
// @guard
const assert = require('assert');
const path = require('path');
const store = require(path.join(__dirname, '..', 'lib', 'books-store'));
const again = require(path.join(__dirname, '..', 'lib', 'books-period-again'));

const SHOP = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney' };
const SPAN = { key: 'BAS:2026-Q1', start: '2026-07-01', end: '2026-09-30', label: 'Jul-Sep 2026', fields: {} };
const first = { ref: 'gstclose:BAS:2026-Q1', entry_id: 'e1', entry_no: 'JV-1', at: '2026-10-05T00:00:00Z', carry: { answer: { utilised: [{ amount_minor: 50000 }], still_to_pay_total_minor: 82000 } } };
const second = { ref:'gstclose:BAS:2026-Q1:again1', at: '2026-10-20T00:00:00Z', new: JSON.stringify({ answer: { utilised: [{ amount_minor: 50000 }], still_to_pay_total_minor: 92000 } }) };
const written = [];
let ready = true;
store.taxColumnsReady = async () => ({ close: ready, period: ready });
store.periods = async () => [];
store.logChange = async (handle, entity, change) => written.push(change);

/* every period asked about here has its first set-off entry */
store.entryBySource = async () => ({ entry_id: 'e1' });
/** a handle that answers each of the store's tagged reads (lib/books-store-again) from `have` */
const handle = (have) => ({
  query: async (sql) => {
    if (/close-again:entries/.test(sql)) return { rows: have.entries || [] };
    if (/close-again:marks/.test(sql)) return { rows: have.marks || [] };
    if (/close-again:opened/.test(sql)) return { rows: have.opened ? [1] : [] };
    return { rows: [] };
  }
});
const steps = (out) => ({
  headsOf: () => [{ head: 'gst', input: 'gst_paid', advance: 'gst_advance' }],
  lockHeads: async () => {},
  refuse: (words) => Object.assign(new Error(words), { refused: true }),
  closeFigures: async () => ({ named: { ok: true, entries: [], rcm: {} }, setOff: { utilised: [], event: {} }, out, position: null }),
  surplusOf: () => ({ surplus: {}, hasSurplus: false }),
  closeCarryOf: (currency, pack, named, answer) => ({ v: 1, answer }),
  recordClaims: async () => {},
  lockCovered: async () => [{ period: 3 }],
  postOwn: async () => {
    throw new Error('nothing was to be posted');
  },
  holdSurplus: async () => {
    throw new Error('no surplus was to be held');
  }
});

(async () => {
  assert.strictEqual(await again.replayRow(handle({ entries: [Object.assign({}, first)] }), 'shop', first.ref), null, 'closed once: the first entry is still what is read');
  const newest = await again.replayRow(handle({ entries: [Object.assign({}, first)], marks: [second] }), 'shop', first.ref);
  assert.strictEqual(newest.tax_close.answer.still_to_pay_total_minor, 92000);
  assert.strictEqual(newest.entry_no, 'JV-1');
  assert.ok(/Nothing new to set off/.test(newest.words.closed_note));

  assert.strictEqual(await again.closeIfAmended(handle({ entries: [Object.assign({}, first)] }), 'shop', SHOP, SPAN, 'owner', steps({})), null, 'no month opened as an amendment: nothing is closed again');

  const paidOver = Object.assign({}, first, { carry: { answer: Object.assign({ excess_paid_minor: { gst_minor: 18000 } }, first.carry.answer) } });
  await assert.rejects(() => again.closeIfAmended(handle({ entries: [paidOver], opened: true }), 'shop', SHOP, SPAN, 'owner', steps({})), /180\.00 paid in advance.*tax agent/);
  assert.strictEqual(written.length, 0, 'a refusal writes nothing');

  const twoHeads = Object.assign(steps({}), { headsOf: () => [{ head: 'cgst', advance: 'tax_advance_cgst' }, { head: 'sgst', advance: 'tax_advance_sgst' }, { head: 'igst', advance: 'tax_advance_igst' }] });
  const overOnTwo = Object.assign({}, first, { carry: { answer: Object.assign({ excess_paid_minor: { cgst_minor: 5000, sgst_minor: 5000, igst_minor: 0 } }, first.carry.answer) } });
  await assert.rejects(() => again.closeIfAmended(handle({ entries: [overOnTwo], opened: true }), 'shop', SHOP, SPAN, 'owner', twoHeads), /CGST [^ ]*50\.00 and SGST [^ ]*50\.00 paid in advance/, 'each head with its own figure, never one total; a head holding nothing is not named');
  assert.strictEqual(written.length, 0, 'a refusal writes nothing');

  const answer = await again.closeIfAmended(handle({ entries: [Object.assign({}, first)], opened: true }), 'shop', SHOP, SPAN, 'owner', steps({ utilised: [] }));
  assert.strictEqual(written.length, 1);
  assert.strictEqual(written[0].row_id, 'gstclose:BAS:2026-Q1:again1');
  assert.deepStrictEqual(answer.utilised, [{ amount_minor: 50000 }], 'what the whole period has set off');
  assert.ok(answer.closed_note && answer.locked.length === 1);

  const unread = Object.assign(steps({ utilised: [] }), { closeFigures: async () => ({ named: { ok: false, note: 'x' }, setOff: { utilised: [], event: {} }, out: {}, position: null }) });
  await assert.rejects(() => again.closeIfAmended(handle({ entries: [Object.assign({}, first)], opened: true }), 'shop', SHOP, SPAN, 'owner', unread), /could not be read.*Try again/);
  assert.strictEqual(written.length, 1, 'payments unread: nothing written');

  ready = false;
  assert.strictEqual(await again.closeIfAmended(handle({ entries: [Object.assign({}, first)], opened: true }), 'shop', SHOP, SPAN, 'owner', steps({})), null, 'no carried-figure column: nothing is closed again');

  let asked = '';
  await require(path.join(__dirname, '..', 'lib', 'books-store-again')).closeDaysAfter({ query: async (sql) => ((asked = sql), { rows: [] }) }, 'shop', SPAN.end);
  assert.ok(/IS DISTINCT FROM 'tax_advance'/.test(asked), "an earlier period's advance entry is dated by its payment: not a later close");
  console.log('books-period-again: ok (15 checks)');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
