// @guard
'use strict';
/**
 * tests/move-in-links-waiting-1222.test.cjs — A CASH-BASIS RETURN SAYS SO WHILE THE LAST MOVE-IN FILE HAS NOT COME (PLAN-ONCE-1222; cb-api, 23 Dec).
 * An import sent assumed_links `later` writes no links, so the sales read as unpaid until a `last` file plans them: the return must say it in words and carry links_waiting, never show unpaid-looking figures as ready.
 *   A  build(): a file whose out.assumed.deferred is true stores links_waiting true; a normal file false
 *   B  linksWaiting reads the NEWEST general ledger import only: later → true · later then last → false · last then later → true · no import → false · other kinds ignored
 *   C  flagLinksWaiting puts "Waiting for the last move-in file: sales not yet linked to payments" FIRST among the notes and sets links_waiting; nothing waiting → {} (notes untouched)
 *   E  fail-closed: before b765 (no import table) the reader answers false, never an error, and the return carries no flag
 *   D  source: addBasisKeys asks only when the return is read on cash (basis.opts)
 * It goes red when: build drops the flag (A) · the reader looks at an older import (B) · the sentence is not first or the flag is missing (C) · an accrual return is flagged (D).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const schema = require('../lib/schema');
const Proof = require('../lib/move-in-proof');
const Waiting = require('../lib/books-return-waiting');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
/** a fake import table: rows newest LAST as sent; the reader's own SQL (newest general ledger first) is answered from it */
const conn = (rows) => ({ query: async (sql, args) => {
  assert.ok(/kind = 'general_ledger'/.test(sql) && /ORDER BY created_at DESC/.test(sql)); n++;
  const mine = rows.filter((row) => row.kind === 'general_ledger' && row.entity === args[0]).reverse();
  return { rows: mine.slice(0, 1).map((row) => ({ waiting: row.waiting == null ? null : String(row.waiting) })) };
} });
const gl = (waiting) => ({ entity: 'e1', kind: 'general_ledger', waiting });
const realHas = schema.hasTable;
(async () => {
  schema.hasTable = async () => true;
  try {
    const plan = { kind: 'general_ledger', rows: [], counts: {} };
    eq(Proof.build(plan, { assumed: { deferred: true, links: 0 } }, {}).links_waiting, true, 'A: a later file stores links_waiting');
    eq(Proof.build(plan, { assumed: { links: 3 } }, {}).links_waiting, false, 'A: a normal file stores false');
    eq(Proof.build(plan, {}, {}).links_waiting, false, 'A: an accrual file (no assumed) stores false');
    eq(await Proof.linksWaiting(conn([gl(true)]), 'e1'), true, 'B: later');
    eq(await Proof.linksWaiting(conn([gl(true), gl(true), gl(false)]), 'e1'), false, 'B: later, later, last = not waiting');
    eq(await Proof.linksWaiting(conn([gl(false), gl(true)]), 'e1'), true, 'B: an older last does not clear a newer later');
    eq(await Proof.linksWaiting(conn([]), 'e1'), false, 'B: no import');
    eq(await Proof.linksWaiting(conn([{ entity: 'e1', kind: 'contacts', waiting: true }]), 'e1'), false, 'B: other kinds are ignored');
    const out = { notes: ['The basis line.'] };
    const flag = await Waiting.flagLinksWaiting(conn([gl(true)]), 'e1', out);
    eq(flag.links_waiting, true, 'C: the flag is set');
    eq(flag.notes[0], 'Waiting for the last move-in file: sales not yet linked to payments. Until it comes these sales read as unpaid, so the figures are not ready to lodge.', 'C: the sentence is first');
    eq(flag.notes[1], 'The basis line.', 'C: the other notes follow');
    eq(await Waiting.flagLinksWaiting(conn([gl(false)]), 'e1', out), {}, 'C: nothing waits = nothing added');
    schema.hasTable = async () => false;
    eq(await Proof.linksWaiting({ query: async () => { throw new Error('read the table'); } }, 'e1'), false, 'E: fail-closed: no table, not waiting');
    schema.hasTable = async () => true;
    const basis = fs.readFileSync(path.join(__dirname, '..', 'lib/books-return-tax-basis.js'), 'utf8');
    eq(/if \(basis\.opts\) Object\.assign\(out, await require\('\.\/books-return-waiting'\)\.flagLinksWaiting/.test(basis), true, 'D: asked only on a cash-basis return');
    const reply = require('../lib/books-box-rows').returnReply({ links_waiting: true, notes: ['x'] });
    eq(reply.links_waiting, true, 'D: the route reply (the output allow-list) carries links_waiting');
    eq(require('../lib/books-box-rows').returnReply({}).links_waiting, undefined, 'D: absent when nothing waits');
  } finally { schema.hasTable = realHas; }
  console.log('move-in-links-waiting-1222: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
