// @guard
'use strict';
/**
 * tests/fw5-02-tax-invoice-not-asked.test.cjs - FW5-02 (Fable walk r5, 23 Dec 2026): a remembered or guessed GST purchase was posted with tax_invoice 'held' and nobody was asked.
 * OWNS      both directions of the ONE word list: 'held' writes the owner's mark, 'not_asked' posts the credit line but writes NO mark (so the pack's creditWaits holds it out of the return until it is confirmed, GST Act 1999 s.29-10(3));
 *           a typed bill refuses 'not_asked'; the confirm press goes through recordHeld only, for entries still flagged; the two copies of the adopter name stay the writer's own.
 * CALLED BY scripts/guards.cjs, CI. Offline: door.run and review-mark.set are replaced by recorders.
 * TRACE     docs/one-figure/bas-input-claim.json
 * CARD      14-accounting/README
 * UNIT      routes/books-tax-invoice.js
 * UNIT      lib/books-tax-invoice-mark.js
 * MIN       contract - the route is in the books contract (POST /tax-invoice/confirm) with the owner-or-accountant gate: 403 for every other seat (the seat matrix); a body that names no row is refused in words (404), nothing marked.
 * MIN       idempotent-replay - a second confirm of the same entries marks nothing twice: only entries still flagged are picked, and a confirmed one leaves the flag.
 * MIN       error-never-leaks - a fault answers problem(refusalOf), never e.message.
 */
const path = require('path'), fs = require('fs');
const API = path.join(__dirname, '..');
const Held = require(path.join(API, 'lib', 'books-tax-invoice-mark')), Door = require(path.join(API, 'lib', 'mark-door')), Core = require(path.join(API, 'lib', 'review-mark'));
const BankTax = require(path.join(API, 'lib', 'books-bank-tax'));
let fail = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name); };
const source = (...parts) => fs.readFileSync(path.join(API, ...parts), 'utf8');

const written = [];
Door.run = async (req, work) => work({}, Door.ctxOf(req));
Core.set = async (db, ctx, input) => { written.push(input.subject_id); };
const owner = () => ({ identity: { identity_type: 'entity', identity_id: 'i1', display_name: 'Owner (made-up)' }, body: {} });
const posted = (word, id) => [{ word, out: { ok: true, entry_id: id } }];
const refusedBy = async (work) => { try { await work(); return null; } catch (err) { return err; } };
const shop = { s: { country: 'AU' }, cur: 'AUD' };
const DOOR = ['POST', '/api/books/tax-invoice/confirm']; /* the door the BAS check presses */

(async () => {
  console.log('- the word: held keeps the mark, not_asked keeps none -');
  const before = written.length;
  ok("'held' (someone said it) writes the mark", (await Held.recordHeld(owner(), posted('held', 'h1'))).recorded === true && written.length === before + 1);
  ok("'not_asked' writes no mark", (await Held.recordHeld(owner(), posted('not_asked', 'n1'))).recorded === false && written.length === before + 1);
  ok('the one word list: a bank line takes held, not_asked, none; a typed bill takes held, none only', Held.BANK_LINE_WORDS.join() === 'held,not_asked,none' && Held.BILL_WORDS.join() === 'held,none');

  console.log('- the bank door at the pack threshold (AU, 88.00 incl. GST, over A$82.50) -');
  const need = (word) => BankTax.requireTaxInvoice(shop, word === undefined ? {} : { tax_invoice: word }, [8000, 800]);
  ok("no word: refused", !!(await refusedBy(() => need(undefined))));
  ok("'held': passes", (await refusedBy(() => need('held'))) === null);
  ok("'not_asked': passes (the credit is posted, the return waits for the confirm)", (await refusedBy(() => need('not_asked'))) === null);
  ok("'none': refused (no invoice, no credit)", !!(await refusedBy(() => need('none'))));
  ok('a made-up word is refused', !!(await refusedBy(() => need('maybe'))));

  console.log('- the confirm press: through the one writer, for flagged entries only -');
  const start = written.length;
  const done = await Held.confirmHeld(owner(), ['c1', 'c2']);
  ok('confirm writes a mark per entry through recordHeld', done.confirmed === 2 && written.slice(start).join() === 'c1,c2');
  ok('confirm of nothing writes nothing', (await Held.confirmHeld(owner(), [])).confirmed === 0 && written.length === start + 2);
  const route = source('lib', 'books-tax-invoice-mark.js');
  ok('the route picks flagged entries (flaggedAmong / flaggedIds) and then confirmHeld, nothing else writes the mark', /flaggedIds\(handle[^)]*\) : Evidence\.flaggedAmong/.test(route) && /confirmHeld\(req, flagged\)/.test(route));
  ok('a typed bill still refuses not_asked', /BILL_WORDS\.includes/.test(source('lib', 'books-manual-invoice.js')));

  console.log('- the door: a body that names no row is refused, the contract and the gate are declared -');
  ok('an empty body (no entries, not all) is refused in words, nothing marked', !!(await Held.confirmFor({ books: {} }, 'e1', {})).refused && written.length === start + 2);
  ok('a made-up id is refused in words', !!(await Held.confirmFor({ books: {} }, 'e1', { entry_ids: ['not-an-id'] })).refused);
  ok('the contract names the route ' + DOOR.join(' ') + ' with the owner-or-accountant gate (403 for other seats)', /'POST \/tax-invoice\/confirm'[^\n]*ownerOrAccountant/.test(source('lib', 'books-contract.js')));
  ok('the door answers problem(refusalOf), never the raw message (no leak)', /problem\(req, res, refusalOf\(err, req\)\)/.test(source('routes', 'books-tax-invoice.js')));
  console.log('- one writer, one adopter name -');
  ok('the evidence and credit-waits readers name the writer\'s adopter', source('lib', 'books-evidence.js').includes("TAX_INVOICE_ADOPTER = 'acc.tax_invoice'") && source('lib', 'books-credit-waits.js').includes("TAX_INVOICE_ADOPTER = 'acc.tax_invoice'") && Held.ADOPTER === 'acc.tax_invoice');
  const writers = ['lib', 'routes'].flatMap((dir) => fs.readdirSync(path.join(API, dir)).filter((n) => n.endsWith('.js')).map((n) => path.join(dir, n))).filter((rel) => /adopter:\s*(ADOPTER|TAX_INVOICE_ADOPTER)[^}]*kind:\s*'held'/.test(source(rel)));
  ok('only books-tax-invoice-mark writes the held mark', writers.join() === path.join('lib', 'books-tax-invoice-mark.js'));
  process.exitCode = fail ? 1 : 0;
})();
