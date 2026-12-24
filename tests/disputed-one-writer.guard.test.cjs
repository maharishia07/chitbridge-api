/**
 * disputed-one-writer.guard.test.cjs — the GUARD of DESIGN-DISPUTED-RAIL-READ (s10, slice 1): the rail's dispute is READ by the books, never written into them, and the
 * read never reaches a write path.
 *   G1  lib/books-rail-held.js is required ONLY by the read seam (books-side-items.js: dues, the cash view, the party's bill list). So books.js (partyItems, lockedItems,
 *       proposeFor, paymentOutcome, confirmItems, writeAllocation, cheques, write-off, reversal), books-payment-advice.js, books-store.js, books-replay.js, books-hooks.js and every
 *       route never see a derived item: no money outcome moves, no allocation freeze (coordinator's ruling, 2 Dec 2026).
 *   G2  the readers of the seam (books-dues.js, books-cashflow.js, and since 24 Dec 2026 books-party-bills.js: the party's bill list) never write; no file may set `derived: true` except books-rail-held.js.
 *   G3  dispute-may.disputesOf (the batch statement) is called only by books-rail-held.js.
 *   G4  the readers of chit_disputes are a NAME LIST (taken from `git grep -l chit_disputes -- lib routes` on 2 Dec 2026). It may only SHRINK: a new file that reads the table fails here;
 *       the owner decides (cb-rail) and adds it with a reason, or reuses dispute-may.
 * ⭐ G1 AMENDED (Athi, 24 Dec 2026, PM/ATHI-DECISIONS.md "A dispute on a bill we owe HOLDS it from payment until resolved"; Fable review FW24-D01). This SUPERSEDES the 2 Dec ruling quoted in G1
 *   above ("no money outcome moves, no allocation freeze") for bills WE OWE: raising a dispute and "Hold this bill" are one act. The rule now: books-rail-held.js is required by the read seam AND by
 *   the ONE row reader of the payment path (lib/books-payment-advice.js partyItems, through heldPayableRows: the payable side only), and by nothing else. books.js (lockedItems, proposeFor,
 *   writeAllocation, planItems), bank-open.js and the routes get the hold only by reading partyItems and the engine's one flag; none of them may ask the rail itself (a second check).
 *   Still true: the dispute is READ, never written into the books (G2: nobody else sets `derived: true`), and disputesOf has ONE caller (G3).
 * Red first: add `require('./books-rail-held')` to lib/books.js, or `derived: true` to routes/chits.js, or a new reader of chit_disputes: each fails this guard.
 */
// @guard
'use strict';
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const sources = [];
['lib', 'routes', 'middleware'].forEach((dir) => {
  const root = path.join(API, dir);
  if (!fs.existsSync(root)) return;
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const full = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full); } else if (/\.(js|cjs)$/.test(e.name)) sources.push({ file: path.relative(API, full).replace(/\\/g, '/'), text: fs.readFileSync(full, 'utf8') });
  });
  walk(root);
});
const filesWith = (re) => sources.filter((s) => re.test(s.text)).map((s) => s.file).sort();

/* G1 */
const SEAMS = ['lib/books-payment-advice.js', 'lib/books-side-items.js']; /* 24 Dec 2026 (Athi): + the payment path's one row reader, partyItems; see G1 AMENDED above */
const users = filesWith(/require\([^)]*books-rail-held/).filter((f) => f !== 'lib/books-rail-held.js');
ok('G1 books-rail-held is required only by the read seam and the payment path\'s one row reader', JSON.stringify(users) === JSON.stringify(SEAMS), 'found: ' + users.join(', '));
['lib/books.js', 'lib/books-store.js', 'lib/books-replay.js', 'lib/books-hooks.js', 'lib/bank-open.js'].forEach((f) => {
  const s = sources.find((x) => x.file === f);
  ok('G1 ' + f + ' never asks the rail itself (it reads partyItems and the engine\'s one flag)', !s || !/require\([^)]*books-rail-held|railHeldRows|heldPayableRows/.test(s.text));
});
{ /* the hold enters the payment path ONCE, for the payable side only: partyItems calls heldPayableRows, and nobody else does */
  const advice = (sources.find((x) => x.file === 'lib/books-payment-advice.js') || { text: '' }).text;
  const body = advice.slice(advice.indexOf('async function partyItems('), advice.indexOf('\n}\n', advice.indexOf('async function partyItems(')));
  ok('G1 partyItems feeds the hold through heldPayableRows (payable side only), once', (advice.match(/heldPayableRows\(/g) || []).length === 1 && /heldPayableRows\(/.test(body) && !/railHeldRows/.test(advice));
  const callers = filesWith(/heldPayableRows\s*\(/).filter((f) => f !== 'lib/books-rail-held.js');
  ok('G1 heldPayableRows is called only by partyItems', JSON.stringify(callers) === JSON.stringify(['lib/books-payment-advice.js']), 'found: ' + callers.join(', '));
  const held = (sources.find((x) => x.file === 'lib/books-rail-held.js') || { text: '' }).text;
  ok('G1 heldPayableRows reads only rows of side payable (a customer\'s bill is not frozen on the payment path)', /row\.side === 'payable'/.test(held.slice(held.indexOf('async function heldPayableRows('))));
}
ok('G1 no route requires it', filesWith(/require\([^)]*books-rail-held|railHeldRows/).every((f) => !f.startsWith('routes/')));

/* G2: the readers of the flagged rows (dues, the cash view, the party's bill list) never write: a derived row cannot be stored by an echo */
const READERS_OF_SEAM = filesWith(/require\([^)]*books-side-items/);
/* bankfix2-1224 (coordinator's ruling, 24 Dec 2026): the party's bill list is the third reader. Its Needs you chip is counted by Dues through this seam, so its list must read the same rows or the chip counts a bill the list cannot show. A widening by ONE pure reader (the no-write check below covers it); G1 is untouched */
ok('G2 the readers of the seam are dues, the cash view and the party bill list only', JSON.stringify(READERS_OF_SEAM) === JSON.stringify(['lib/books-cashflow.js', 'lib/books-dues.js', 'lib/books-party-bills.js']), 'found: ' + READERS_OF_SEAM.join(', '));
READERS_OF_SEAM.forEach((f) => ok('G2 ' + f + ' never writes (no insertItems, itemRow, writeStatus, confirmItems)', !/insertItems|itemRow|writeStatus|confirmItems|writeAllocation/.test(sources.find((x) => x.file === f).text)));
const setters = filesWith(/derived\s*:\s*true/).filter((f) => f !== 'lib/reporting.js'); /* reporting.js: its own unrelated `derived` (a report column) */
ok('G2 only books-rail-held.js sets derived: true', JSON.stringify(setters) === JSON.stringify(['lib/books-rail-held.js']), 'found: ' + setters.join(', '));

/* G3 */
const callers = filesWith(/\bdisputesOf\s*\(/).filter((f) => f !== 'lib/dispute-may.js');
ok('G3 disputesOf is called only by books-rail-held.js', JSON.stringify(callers) === JSON.stringify(['lib/books-rail-held.js']), 'found: ' + callers.join(', '));

/* G4: may only shrink */
const READERS = ['lib/beckn-map.js', 'lib/bill-steps.js', 'lib/books-rail-held.js', 'lib/books-store.js', 'lib/capabilities.js', 'lib/chit-move.js', 'lib/ctpreturn.js', 'lib/dispute-audience.js', 'lib/dispute-may.js', 'lib/home-facts.js', 'lib/reference.js', 'lib/retention.js', 'lib/select.js', 'routes/actors.js', 'routes/chits.js', 'routes/crm.js'];
const readers = filesWith(/chit_disputes/);
const added = readers.filter((f) => !READERS.includes(f));
ok('G4 no new file reads chit_disputes (the list may only shrink)', added.length === 0, 'new: ' + added.join(', '));

console.log('\n' + (fail ? '  FAIL ' + fail + ' failed' : '  ok ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
process.exitCode = fail ? 1 : 0;
