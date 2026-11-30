/**
 * inesc1-invoice-date-one-reader.test.cjs — INESC1 (IN-R49A / IN-R43A): a carried rail invoice is stored with no DocDtls, so the evidence test never found its date.
 * ONE enforcer: tax-lines.withDocDtls (the date of issue = the stored Dt, else the day of the bill's billed_at). This test (1) proves the behaviour and (2) FAILS if any lib/ file
 * reads DocDtls.Dt of a stored invoice outside the enforcer and the named allowlist. Pure and offline. Run: node tests/inesc1-invoice-date-one-reader.test.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
const Evidence = require(path.join(API, 'lib', 'books-evidence'));
const packs = require(path.join(API, 'lib', 'country'));
let fail = 0, total = 0;
const ok = (name, cond) => { total++; if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name); };

/* (1) behaviour: the carried IN shape (no DocDtls, CGST+SGST only, TaxVal 0) with a registered seller */
const IN = packs.packFor('IN');
const carried = { SellerDtls: { Gstin: '29AZXFW5032R1ZJ', LglNm: 'Seller Pvt' }, ItemList: [{ PrdDesc: 'x', Qty: 1 }], ValDtls: { TotInvVal: 10900, CgstVal: 450, SgstVal: 450, TaxVal: 0 } };
const sent = '2026-11-05T05:00:00Z';
const held = (row) => Evidence.railTaxInvoice(Object.assign({ sent_at: sent }, row), IN);
ok('a carried invoice with no DocDtls but a billed_at IS a tax invoice', held({ invoice: carried, billed_at: '2026-11-05T04:30:00Z' }) === true);
ok('the same with no billed_at has no date: still flagged', held({ invoice: carried }) === false);
ok('an unparsable billed_at is no date: still flagged', held({ invoice: carried, billed_at: 'not-a-date' }) === false);
ok('a stored Dt stands (no billed_at needed)', held({ invoice: Object.assign({}, carried, { DocDtls: { Dt: '2026-11-04' } }) }) === true);
ok('an empty DocDtls and no billed_at: flagged', held({ invoice: Object.assign({}, carried, { DocDtls: {} }) }) === false);
ok('still needs the seller id (billed_at does not rescue it)', held({ invoice: Object.assign({}, carried, { SellerDtls: { LglNm: 'x' } }), billed_at: '2026-11-05T04:30:00Z' }) === false);
const before = JSON.stringify(carried); held({ invoice: carried, billed_at: '2026-11-05T04:30:00Z' });
ok('the stored invoice is not changed (a read)', JSON.stringify(carried) === before);
ok('the evidence reader goes through the enforcer', /tax-lines'\)\.withDocDtls/.test(fs.readFileSync(path.join(API, 'lib', 'books-evidence.js'), 'utf8')));

/* (2) guard: no other lib/ file reads a stored invoice's DocDtls.Dt (JS or SQL). Each allowlisted file names why it is safe. */
const ALLOW = {
  'tax-lines.js': 'the enforcer itself',
  'books-evidence.js': 'invoiceHoldsItemsAndTax reads an invoice railTaxInvoice has already passed through withDocDtls',
  'price-note.js': 'issuedAtOf falls back to the chit billed_at',
  'credit-original.js': 'the SQL COALESCEs DocDtls.Dt with billed_at, then created_at'
};
const READS = /DocDtls[^\n]{0,60}\bDt\b/; /* JS (inv.DocDtls && inv.DocDtls.Dt) and SQL (->'DocDtls'->>'Dt') */
const codeOf = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n");
const dir = path.join(API, 'lib');
const offenders = fs.readdirSync(dir).filter((f) => /\.js$/.test(f) && f !== 'tax-engine.browser.js' && !ALLOW[f])
  .filter((f) => READS.test(codeOf(fs.readFileSync(path.join(dir, f), 'utf8'))));
ok('no lib file reads DocDtls.Dt outside the enforcer and the allowlist' + (offenders.length ? ' (' + offenders.join(', ') + ')' : ''), offenders.length === 0);
ok('the allowlist is live (each file still reads it, else remove it)', Object.keys(ALLOW).every((f) => READS.test(codeOf(fs.readFileSync(path.join(dir, f), 'utf8')))));
console.log(fail ? fail + ' FAILED' : total + ' checks');
process.exitCode = fail ? 1 : 0;
