/**
 * tests/books-paper-seats.test.cjs - ACC-598: what a firm's seat reads of a kept invoice paper. Offline.
 * HAND: the buyer's name, tax number and address stay (the invoice is the evidence); the buyer's phone and e-mail do not come with it; the door is a read
 * only (no route sends a paper); it is asked through the money reader's gate and is on the grant's READ list, so a seat with no live grant or no sight of money reads none.
 * Run: node tests/books-paper-seats.test.cjs
 * @guard
 */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const paper = require('../lib/books-paper');

const kept = { kept: true, title: 'Tax invoice', invoice: { SellerDtls: { LglNm: 'Shop', Ph: '0000 000 001' }, BuyerDtls: { LglNm: 'Buyer', Gstin: '11111111111', Addr1: '2 Test Street', Ph: '0000 000 002', Em: 'buyer@example.com' } } };
const seen = paper.forGrantSeat(kept);
assert.deepStrictEqual(seen.invoice.BuyerDtls, { LglNm: 'Buyer', Gstin: '11111111111', Addr1: '2 Test Street' }, 'name, tax number and address only');
assert.strictEqual(seen.invoice.SellerDtls.Ph, '0000 000 001', 'the shop\'s own phone is on its invoice');
assert.strictEqual(kept.invoice.BuyerDtls.Ph, '0000 000 002', 'the kept paper itself is not changed');
const older = { kept: false, customer: 'Buyer', total_minor: 11000 };
assert.strictEqual(paper.forGrantSeat(older), older, 'an older record holds a name only');

const route = read('routes/books-paper.js');
assert.deepStrictEqual(route.match(/router\.\w+\(/g), ['router.get('], 'the paper has one door and it reads');
assert(/router\.get\('\/entries\/:id\/paper', auth, moneyReader, on,/.test(route), 'a seat that may not see money reads no invoice');
assert(route.includes('req.acting_for_grant ? require(\'../lib/books-paper\').forGrantSeat(paper) : paper'), 'a firm seat is answered through the cut');
assert(/GRANT_READS[\s\S]*?'\/entries\/:id\/paper'/.test(read('middleware/books-grant.js')), 'a firm seat reaches it as a READ of an active grant');

console.log('books-paper-seats: all hand cases pass');
