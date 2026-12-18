// @guard
'use strict';
/**
 * tests/bas-excess-note-1218.test.cjs — RULE (e) OPTION A (PM/verify/CASH-BAS-RULE-E-1218.md): the return SAYS the receipts that were more than the contact had open, with their amount; no figure moves.
 * Made-up contact and figures, minor units. Contact X: invoice 100.00 (1 Jul); receipt 250.00 (10 Jul) is MORE than the 100.00 open -> on account, 250.00 said; receipt 100.00 (20 Aug) pays the invoice (rule a) -> not said.
 * HAND: July holds 1 receipt of 250.00 -> "A$250.00 in 1 receipt is more than the customer had open ..."; August holds none -> no sentence (null); two receipts 250.00 + 125.00 in one month -> 375.00 in 2 receipts.
 * It goes red when: the sentence is dropped or says nothing of the amount · the period filter is lost (August says 250.00) · a receipt that pays an invoice is said · a cheap look finding no unlinked receipt still reads the world.
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Assumed = require('../lib/move-in-assumed-links');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const words = (minor) => 'A$' + (minor / 100).toFixed(2);
let seq = 0;
const ev = (kind, party_id, ref, day, amount) => ({ kind, party_id, ref, day, amount, seq: seq++ });
const events = [ev('inv', 'X', 'I1', '2026-07-01', 10000), ev('pay', 'X', 'R1', '2026-07-10', 25000), ev('pay', 'X', 'R2', '2026-08-20', 10000)];
const july = { start: '2026-07-01', end: '2026-07-31' }, august = { start: '2026-08-01', end: '2026-08-31' };

eq(Assumed.excessOf(events, 'AUD', july), { count: 1, minor: 25000 }, 'July: the receipt above what is open, with its amount');
eq(Assumed.excessOf(events, 'AUD', august), null, 'August: the receipt that pays the invoice is not said');
eq(Assumed.excessNote(Assumed.excessOf(events, 'AUD', july), words), 'A$250.00 in 1 receipt is more than the customer had open. It may be payment of invoices from before the books started, which the cash basis does not count. The aged receivables report as at the day before the books start would settle it.', 'the sentence');
eq(Assumed.excessNote(Assumed.excessOf(events, 'AUD', august), words), null, 'no excess, no sentence');
eq(Assumed.excessOf(events.concat([ev('pay', 'X', 'R3', '2026-07-25', 12500)]), 'AUD', july), { count: 2, minor: 37500 }, 'two receipts above what is open add up in the period');
/* the cheap look: a period with no unlinked moved-in receipt never reads the world */
(async () => {
  let reads = 0;
  const handle = { query: async () => { reads++; return { rows: [] }; } };
  eq(await Assumed.excessIn(handle, 'e', [], 'AUD', july), null, 'nothing unlinked in the period: null');
  eq(reads, 1, 'one cheap query, the world is not read');
  console.log(n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
