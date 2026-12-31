/**
 * tests/bank-rules-autopost.test.cjs — rules that post by themselves, the owner's ask of 31 Dec 2026: whole words, one rule with many names, a lower limit per group, money coming in as other income.
 * HAND-COMPUTED, no database. The kept and posted paths are tests/bank-rules-autopost.realstack.cjs.
 */
// @guard
'use strict';
const assert = require('./support/counted-assert.cjs');
delete process.env.BOOKS_BANK_CONDITIONS;
const Conditions = require('../lib/bank-rule-conditions');
const May = require('../lib/bank-rules-may-post');
const Post = require('../lib/bank-rules-post');
const { onlyNarrows } = require('../lib/bank-rule-narrows');

const ID = '11111111-2222-3333-4444-555555555555';
const test_ = (op, value) => Object.assign({ field: 'description', op }, Array.isArray(value) ? { values: value } : { value });
const has = (value) => test_('has', value);
const refused = (make, words) => assert.throws(make, (failure) => words.test(String(failure.message)), String(words));
const save = (when, extra) => Object.assign({ act: 'save', id: ID, side: 'out', when, answer: { type: 'expense', class: 'bank_charges' }, pack: 'AU@1.0.0' }, extra);
const chart = [['6080', 'bank_charges', 'expense'], ['4000', 'sales', 'income'], ['4200', 'interest_received', 'income'], ['4220', 'rent_received', 'income'], ['4240', 'scrap_sales', 'income']].map(([code, role, nature]) => ({ code, role, name: role.replace(/_/g, ' '), nature }));
const rule = (side, type, cls, when) => ({ side, answer: { type, class: cls }, when: Object.assign({ match: 'all', text: [has('paperco')] }, when) });
const out = (when) => rule('out', 'expense', 'bank_charges', when);
const moneyIn = (cls, when) => rule('in', 'other_income', cls, Object.assign({ month_total_to_minor: 50000 }, when));
const why = (one) => May.notSwitchable(one, 10000, chart);

/* which rule may be switched on */
assert.strictEqual(why(out()), null);
assert.strictEqual(why(moneyIn('interest_received')), null);
assert.strictEqual(why(moneyIn('rent_received')), null);
assert.match(why(moneyIn('rent_received', { month_total_to_minor: undefined })), /in one month/);
assert.match(why(moneyIn('sales')), /does not post to that account/);
assert.match(why(moneyIn('scrap_sales')), /does not post to that account/);
assert.match(why(rule('in', 'income', 'rent_received', { month_total_to_minor: 50000 })), /Only money out/);
assert.match(why(rule('out', 'other_income', 'rent_received')), /Only money out/);

/* a bank's own word names nobody; with several names each must */
assert.match(why(out({ text: [has('payment')] })), /3 letters/);
assert.match(why(out({ text: [has('CARD PAYMENT')] })), /3 letters/);
assert.strictEqual(why(out({ text: [has('card paperco')] })), null);
assert.match(why(out({ text: [has(['paperco', 'eftpos'])] })), /3 letters/);
assert.strictEqual(why(out({ text: [test_('word', ['paperco', 'acme'])] })), null);
assert.match(why(out({ any_of: [{ text: [has('transfer')] }] })), /3 letters/);

/* what the words or an open paper hold back, on the side of the line */
const words = ['ATO'];
const line = (side, description) => ({ side, description, reference: '', amount_minor: 4500 });
assert.strictEqual(Post.wordsWait(line('in', 'PAPERCO REFUND'), words), 'RULE_WAIT_NOT_INCOME');
assert.strictEqual(Post.wordsWait(line('in', 'PAPERCO LOAN 3'), words), 'RULE_WAIT_NOT_INCOME');
assert.strictEqual(Post.wordsWait(line('out', 'PAPERCO REFUND'), words), null);
assert.strictEqual(Post.wordsWait(line('in', 'PAPERCO RENT'), words), null);
const book = { bills: [], invoices: [{ open_minor: 4500, party: 'p1' }], parties: [{ id: 'p1', name: 'Acme Trading' }] }; /* as bookOf fills it: a paper names its party by id */
assert.strictEqual(Post.fitsOpenBill(line('in', 'X'), book), true);
assert.strictEqual(Post.fitsOpenBill(Object.assign(line('in', 'ACME DEPOSIT'), { amount_minor: 1 }), book), true);
assert.strictEqual(Post.fitsOpenBill(line('out', 'ACME'), book), false);

/* what a condition may hold */
const forty = Array.from({ length: 40 }, (_, n) => 'name' + String(n + 1).padStart(2, '0'));
assert.strictEqual(Conditions.itemOf(save({ text: [test_('word', forty)] })).when.text[0].values.length, 40);
refused(() => Conditions.itemOf(save({ text: [has(forty.concat('name41'))] })), /at most 40 names in one condition/);
/* 40 names of 60 characters are 2,400 bytes of names alone: over the column's 1,500. 10 Hindi names of 60 characters are 1,800 bytes */
refused(() => Conditions.itemOf(save({ text: [has(forty.map((name) => name.padEnd(60, 'x')))] })), /This rule is full/);
refused(() => Conditions.itemOf(save({ text: [has(forty.slice(0, 10).map((name) => name + 'क'.repeat(54)))] })), /This rule is full/);
assert.strictEqual(Conditions.conditionsOf({ text: [has('paperco')], post_to_minor: 500 }).post_to_minor, 500);
assert.strictEqual(Conditions.conditionsOf({ text: [has('paperco')], any_of: [{ text: [has('acme')], post_to_minor: 700 }] }).any_of[0].post_to_minor, 700);
refused(() => Conditions.conditionsOf({ text: [has('paperco')], post_to_minor: 0 }), /post_to_minor/);
assert.strictEqual(Conditions.itemOf(save({ text: [has('paperco')] }, { post_limit_minor: 900 })).act, 'save');
refused(() => Conditions.itemOf({ act: 'off', id: ID, post_limit_minor: 900 }), /./);

/* "any condition" at the save door */
refused(() => Conditions.itemOf(save({ match: 'any', text: [has('paperco')], day_from: 1, day_to: 5 })), /almost every line/);
refused(() => Conditions.itemOf(save({ match: 'any', text: [has('paperco'), test_('not', 'fee')] })), /almost every line/);
refused(() => Conditions.itemOf(save({ match: 'any', text: [has('paperco')], account: '1500' })), /almost every line/);
refused(() => Conditions.itemOf(save({ match: 'any', text: [has('paperco')], amount_to: 5000 })), /almost every line/);
assert.strictEqual(Conditions.itemOf(save({ match: 'any', text: [has('paperco'), has('acme')] })).when.match, 'any');

/* posting stays on only when the change can take fewer lines */
const held = (when, extra) => Object.assign({ side: 'out', answer: { type: 'expense', class: 'bank_charges' }, when: Object.assign({ match: 'all' }, when) }, extra);
const three = ['paperco', 'acme', 'zenith'], two = ['paperco', 'acme'];
for (const op of ['has', 'is', 'starts', 'word']) assert.strictEqual(onlyNarrows(held({ text: [test_(op, three)] }), held({ text: [test_(op, two)] })), true, op);
assert.strictEqual(onlyNarrows(held({ text: [has(two)] }), held({ text: [has('paperco')] })), true);
assert.strictEqual(onlyNarrows(held({ text: [has('x1'), test_('not', three)] }), held({ text: [has('x1'), test_('not', two)] })), false, 'a name out of "has not" widens');
assert.strictEqual(onlyNarrows(held({ match: 'any', text: [has(three), has('beta')] }), held({ match: 'any', text: [has(two), has('beta')] })), true);
assert.strictEqual(onlyNarrows(held({ match: 'any', text: [has(three), has('beta')] }), held({ match: 'any', text: [has(three)] })), false, 'a whole condition out');
assert.strictEqual(onlyNarrows(held({ text: [has(two)] }), held({ text: [has(three)] })), false, 'a name added');
assert.strictEqual(onlyNarrows(held({ text: [has(three)] }), held({ text: [has(two)], amount_to: 100 })), false);
assert.strictEqual(onlyNarrows(held({ text: [has(three)] }), held({ text: [has(two)] }, { answer: { type: 'expense', class: 'rent' } })), false);
assert.strictEqual(onlyNarrows(held({ text: [has(three)], any_of: [{ text: [has('beta')], post_to_minor: 9000 }] }), held({ text: [has(two)], any_of: [{ text: [has('beta')], post_to_minor: 9000 }] })), false, 'a line could fall to a group with another limit');
assert.strictEqual(onlyNarrows(held({ text: [has(three)], any_of: [{ text: [has('beta')] }] }), held({ text: [has(two)], any_of: [{ text: [has('beta')] }] })), true);
assert.strictEqual(onlyNarrows(null, held({ text: [has(two)] })), false);

/* over the limit, or outside a condition under the limit: two different sentences */
const stored = { id: 'one', side: 'out', has: '', when: { match: 'all', text: [has('paperco')], amount_to: 100 }, event: {}, source: { at: '2026-01-01' }, row: { rule_id: 'one', answer: {}, auto_at: '2026-01-02', auto_max_minor: 500 } };
const at = (amount_minor) => Post.ruleFor({ side: 'out', description: 'PAPERCO', date: '2026-01-10', amount_minor }, [stored], '1500').reason;
assert.strictEqual(at(250), 'RULE_WAIT_AMOUNT');
assert.strictEqual(at(900), 'RULE_WAIT_OVER_LIMIT');

/* a tax kind the country does not name is refused at save */
const au = require('../lib/regulation').resolve({ country: 'AU' });
const kind = (tax_kind) => [save({ text: [has('paperco')] }, { answer: { type: 'expense', class: 'office', tax_kind } })];
assert.strictEqual(May.mustKnowTaxKinds(kind('taxable'), au, '2026-12-31'), undefined);
assert.strictEqual(May.mustKnowTaxKinds(kind('gst_free'), au, '2026-12-31'), undefined);
refused(() => May.mustKnowTaxKinds(kind('gst_10'), au, '2026-12-31'), /no tax kind "gst_10"/);

console.log('bank-rules-autopost: all checks passed');
