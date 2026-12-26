'use strict';
/**
 * acc-331-currency-cells.test.cjs — CUR-1 (ACC-331, ACC-332): the one check that a money cell names the document's currency or none (lib/currency-cells), offline.
 * Unit per rule: payment / refund / part / line cells are found; a cell naming nothing is the document's own; case and spaces do not matter.
 * Refusal path: another currency throws 409 CURRENCY_MISMATCH naming the FIRST wrong field, both codes read; the journal reader givenLines refuses the same way.
 * Fail closed: a malformed code ('US', 'U$D') is a mismatch, never a pass; no document currency (a draft before Country setup) claims nothing.
 * Wiring: POST /chits/send runs sendPartCurrency right after sendMoney, and the ledger maps the code to 409 (lib/books-contract refusalOf).
 * Hand figures: shop INR, a part 'USD' → words "payment.parts[1].currency says USD, but this shop's money is INR."
 * CUR-1 step 2: a round that changes the order's currency says so and prices every line anew (409 CURRENCY_CHANGE_NEEDS_PRICES), never after an invoice, a payment or a posting; asked at the round, at its arrival and at the accept.
 * Run: node tests/acc-331-currency-cells.test.cjs
 */
const assert = require('assert');
const path = require('path');
const cells = require('../lib/currency-cells');
const manual = require('../lib/books-manual');
const { refusalOf } = require('../lib/books-contract');

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('   ok   ' + name); };
const refused = (fn) => { try { fn(); } catch (e) { return e; } return null; };

t('the bill cells: payment, its parts, refund parts and lines that name a currency are found with their path', () => {
  const found = cells.billCellsOf({ payment: { currency: 'USD', parts: [{ how: 'cash', amount: 1 }, { how: 'upi', currency: 'usd' }] }, refund: { parts: [{ currency: 'EUR' }] } }, [{ price: 1 }, { currency: 'GBP' }]);
  assert.deepStrictEqual(found.map((c) => c.field + '=' + c.currency), ['payment.currency=USD', 'payment.parts[1].currency=USD', 'refund.parts[0].currency=EUR', 'line_items[1].currency=GBP']);
});
t('a cell that names no currency is the document\'s own: nothing found, nothing refused', () => {
  assert.deepStrictEqual(cells.billCellsOf({ payment: { mode: 'cash', parts: [{ how: 'cash', amount: 1, currency: '' }, { how: 'upi', currency: null }] } }, [{ price: 1 }]), []);
  assert.strictEqual(cells.assertSame([], 'INR'), true);
});
t('a money value in price carries its code', () => {
  assert.deepStrictEqual(cells.billCellsOf({}, [{ price: { amount: 5, currency: 'USD' } }]).map((c) => c.field), ['line_items[0].currency']);
});
t('the same currency passes, whatever the case or spaces', () => {
  assert.strictEqual(cells.assertSame(cells.billCellsOf({ payment: { currency: ' inr ', parts: [{ currency: 'INR' }] } }, []), 'inr'), true);
});
t('another currency is refused: 409 CURRENCY_MISMATCH, the FIRST wrong field named, both codes read', () => {
  const e = refused(() => cells.assertSame(cells.billCellsOf({ payment: { parts: [{ currency: 'INR' }, { currency: 'USD' }] } }, [{ currency: 'EUR' }]), 'INR'));
  assert.ok(e, 'must refuse');
  assert.strictEqual(e.status, 409); assert.strictEqual(e.code, 'CURRENCY_MISMATCH'); assert.strictEqual(e.field, 'payment.parts[1].currency');
  assert.strictEqual(e.claimed, 'USD'); assert.strictEqual(e.governed, 'INR');
  assert.ok(e.message.startsWith('payment.parts[1].currency says USD, but this shop'), e.message);
});
t('fail closed: a malformed code is a mismatch, and no document currency claims nothing', () => {
  assert.ok(refused(() => cells.assertSame([{ field: 'payment.currency', currency: 'US' }], 'INR')));
  assert.ok(refused(() => cells.assertSame([{ field: 'payment.currency', currency: 'U$D' }], 'INR')));
  assert.strictEqual(cells.assertSame([{ field: 'payment.currency', currency: 'USD' }], null), true);
});
t('the journal reader refuses a line in another currency (ACC-332) and keeps the minor figures of a clean one', () => {
  const e = refused(() => manual.givenLines([{ code: '1000', dr_minor: 100, currency: 'USD' }, { code: '4000', cr_minor: 100, currency: 'USD' }], 'INR'));
  assert.ok(e && e.code === 'CURRENCY_MISMATCH' && e.field === 'lines[0].currency', 'refused on lines[0]');
  const rows = manual.givenLines([{ code: '1000', dr_minor: 100, currency: 'INR' }, { code: '4000', cr_minor: 100 }], 'INR');
  assert.deepStrictEqual(rows.map((r) => [r.dr, r.cr]), [[1, 0], [0, 1]]);
});
t('the ledger answers the refusal 409 with its code and the field (one problem shape), not a 500', () => {
  const e = refused(() => manual.givenLines([{ code: '1000', dr_minor: 100, currency: 'USD' }], 'INR'));
  const answer = refusalOf(e, { id: 'x' });
  assert.strictEqual(answer.status, 409); assert.strictEqual(answer.code, 'CURRENCY_MISMATCH'); assert.strictEqual(answer.legacy.field, 'lines[0].currency');
});
t('POST /chits/send runs the check after the money is settled and before the invoice is issued', () => {
  const source = require('../tools/chits-files.cjs').read(path.join(__dirname, '..'));
  const steps = source.slice(source.indexOf('const SEND_STEPS = ['), source.indexOf('];', source.indexOf('const SEND_STEPS = [')));
  assert.ok(steps.indexOf('sendMoney,') > 0 && steps.indexOf('sendMoney,') < steps.indexOf('sendPartCurrency,') && steps.indexOf('sendPartCurrency,') < steps.indexOf('sendIssued,'));
});

t('CUR-1: a correction is read on the replacement line and on the edit itself, a money value in price too; the words are the order\'s, 409 CURRENCY_MISMATCH', () => {
  const named = cells.lineCellsOf([{ line: null }, { line: { price: 5 } }, { line: { price: 5, currency: 'usd' } }, { line: { price: { amount: 5, currency: 'EUR' } } }, { price: 5, currency: 'GBP' }, null]);
  assert.deepStrictEqual(named.map((cell) => cell.field + '=' + cell.currency), ['lines[2].currency=USD', 'lines[3].currency=EUR', 'lines[4].currency=GBP']);
  const e = refused(() => cells.assertSame(named, 'INR', 'order'));
  assert.strictEqual(e.status, 409); assert.strictEqual(e.code, 'CURRENCY_MISMATCH');
  assert.strictEqual(e.message, 'This order is in INR, and one price says USD. A correction cannot change the currency. Leave the currency out, or send a new order.');
  assert.strictEqual(cells.assertSame(cells.lineCellsOf([{ line: { price: 5, currency: 'INR' } }]), 'INR', 'order'), true);
});
t('CUR-1: a priced round refuses a line in another currency as a refusal the proposals door says (refused), and takes its own', () => {
  const e = refused(() => cells.assertRound([{ price: 5 }, { price: 6, line: { currency: 'USD' } }], 'INR'));
  assert.strictEqual(e.refused, true); assert.strictEqual(e.status, 409); assert.strictEqual(e.code, 'CURRENCY_MISMATCH'); assert.strictEqual(e.field, 'lines[1].currency');
  assert.strictEqual(cells.assertRound([{ price: 5, currency: 'inr' }], 'INR'), true);
});
t('CUR-1: the amend door asks before a correction can become a round, and hands the order\'s own currency to that round', () => {
  const source = require('../tools/chits-files.cjs').read(path.join(__dirname, '..'));
  const door = source.slice(source.indexOf("router.post('/:chit_id/amend'"));
  assert.ok(door.indexOf('refuseOtherMoney(') > 0 && door.indexOf('refuseOtherMoney(') < door.indexOf('answeredAsProposal('));
  const round = source.slice(source.indexOf('async function proposeAmendment('), source.indexOf('async function answeredAsProposal('));
  assert.ok(/currency_code: await currencyCells\.currencyOfChit\(entity_id, chit_id\)/.test(round));
});

/* ── CUR-1 step 2 (lib/chit-proposal-money): a round that changes the order's currency ── */
const roundMoney = require('../lib/chit-proposal-money');
const FILTER = { line_id: 'f1', particulars: 'Filter', quantity: 1, price: 5000, list_price: 5000, total: 5000, currency: 'INR' };
const OIL = { line_id: 'o1', particulars: 'Oil', quantity: 1, price: 5000, list_price: 5000, total: 5000, currency: 'INR' };
/** a copy as readCopy gives it: the sent lines, the corrections kept since, the live set over both */
const copyIn = (currency_code, lines, amendments) => ({ currency_code, lines, live: require('../lib/amend').liveSet(lines, amendments || []) });
const agreedIn = (price) => [0, 1].map((line_index) => ({ line_index, seq: 1, line: { particulars: [FILTER, OIL][line_index].particulars, quantity: 1, price } }));
const settled = { issued: [], paid: [], posted: [], asked: 0 };
require('../lib/invoice-issued').isIssued = async (entity_id) => { settled.asked++; return settled.issued.includes(entity_id); };
require('../lib/chit-paid').tenderOn = async (db, entity_id) => settled.paid.includes(entity_id);
require('../lib/books-evidence').isSourceOf = async (db, entity_id) => settled.posted.includes(entity_id);
require('../lib/schema').hasTable = async () => true;
require('../db').withEntity = async (entity_id, work) => work({});
const unsaid = (copy, lines, currency, stated) => roundMoney.refuseUnsaidChange(copy, 'seller', 'chit', { lines, currency, stated });
const accept = (copy, row) => roundMoney.refuseMixedAccept(['buyer', 'seller'], 'chit', copy, row);
const refusal = (work) => work.then(() => null, (e) => e);
const NEEDS = 'CURRENCY_CHANGE_NEEDS_PRICES';
const BOTH = [{ line_id: 'f1', price: 100 }, { line_id: 'o1', price: 100 }];
const asked = async (name, fn) => { Object.assign(settled, { issued: [], paid: [], posted: [], asked: 0 }); await fn(); pass++; console.log('   ok   ' + name); };

async function stepTwo() {
  const inr = copyIn('INR', [FILTER, OIL]);
  await asked('the same currency, or an order that names none: nothing is read and nothing is asked, a quantity alone passes', async () => {
    await unsaid(inr, [{ line_id: 'f1', quantity: 2 }], 'INR', false);
    await unsaid(copyIn(null, [FILTER, OIL]), [{ line_id: 'f1', price: 95 }], 'AUD', false);
    assert.strictEqual(settled.asked, 0);
  });
  await asked('another currency that nobody stated is refused in words, both currencies named', async () => {
    const e = await refusal(unsaid(inr, BOTH, 'AUD', false));
    assert.deepStrictEqual([e.status, e.code, e.refused, e.message], [409, NEEDS, true, 'This order is in INR; you are pricing in AUD. Say so, and enter a price in AUD for every line.']);
  });
  await asked('stated, but a line keeps its old price: the lines are named, a quantity alone is no price, five names at most', async () => {
    const one = await refusal(unsaid(inr, [{ line_id: 'f1', price: 100 }, { line_id: 'o1', quantity: 2 }], 'AUD', true));
    assert.strictEqual(one.message, 'This order is in INR; you are pricing in AUD. Enter a price in AUD for: Oil.');
    const many = copyIn('INR', [1, 2, 3, 4, 5, 6, 7].map((n) => ({ particulars: 'Item ' + n, quantity: 1, price: n })));
    assert.ok((await refusal(unsaid(many, [], 'AUD', true))).message.endsWith('for: Item 1, Item 2, Item 3, Item 4, Item 5 and 2 more.'));
  });
  await asked('stated, and every line priced anew or removed; a line without a price needs none: it passes', async () => {
    await unsaid(inr, BOTH, 'AUD', true);
    await unsaid(inr, [{ line_id: 'f1', price: 0 }, { line_index: 1, line: null }], 'AUD', true);
    await unsaid(inr, [{ line_id: 'f1', line: { price: 100 } }, { line_id: 'o1', remove: true }], 'AUD', true);
    await unsaid(copyIn('INR', [FILTER, { particulars: 'Oil', quantity: 1 }]), [{ line_index: 0, price: 100 }], 'AUD', true);
  });
  await asked('money off a line in the old currency is refused although the line has a new price, also after a correction dropped the key', async () => {
    const off = [Object.assign({}, FILTER, { discount: 50 }), OIL];
    for (const copy of [copyIn('INR', off), copyIn('INR', off, agreedIn(4900))]) assert.ok(/There is a discount in INR on: Filter\./.test((await refusal(unsaid(copy, [{ line_index: 0, price: 100 }, { line_index: 1, price: 100 }], 'AUD', true))).message));
  });
  await asked('an invoice, a payment or an entry in the books: the currency stays, whatever is priced; the same currency still goes', async () => {
    for (const fact of ['issued', 'paid', 'posted']) {
      Object.assign(settled, { issued: [], paid: [], posted: [], [fact]: ['seller'] });
      const e = await refusal(unsaid(inr, BOTH, 'AUD', true));
      assert.ok(e && e.code === NEEDS && /already has an invoice, a payment or an entry in the books, in INR/.test(e.message), fact);
      await unsaid(inr, BOTH, 'INR', true);
    }
  });
  await asked('an accept is asked again: a mixed round kept before this rule is refused, a whole one passes, a payment held only by the seller stops it', async () => {
    const edit = (line_index, price) => ({ line_index, line_id: 'other-installation-' + line_index, line: { particulars: 'x', quantity: 1, price } });
    const round = (edits) => ({ currency_code: 'AUD', summary: { money: { currency_code: 'AUD' } }, edits });
    assert.strictEqual((await refusal(accept(inr, round([edit(0, 100)])))).message, 'This round mixes INR and AUD prices. Ask for a new round.');
    await accept(inr, round([edit(0, 100), edit(1, 100)]));
    await accept(inr, { currency_code: null, summary: null, invoice: null, edits: null });
    settled.paid = ['seller'];
    assert.ok(/a payment/.test((await refusal(accept(inr, round([edit(0, 100), edit(1, 100)])))).message));
  });
  await asked('a round that arrives: money without a currency, or two currencies, is no round (400); a mixed one is refused (409); a request carries no money and passes', async () => {
    const arrived = (more) => refused(() => roundMoney.refusePeerCurrency(Object.assign({ summary: { total_value: 1, money: { currency_code: 'AUD' } }, edits: [{ line_index: 0, line: { price: 1 } }, { line_index: 1, line: null }] }, more), inr));
    assert.strictEqual(arrived({}).status, 400);
    assert.strictEqual(arrived({ currency_code: 'USD' }).status, 400);
    assert.strictEqual(arrived({ currency_code: 'aud' }), null);
    assert.strictEqual(arrived({ currency_code: 'AUD', edits: null }).code, NEEDS);
    assert.strictEqual(arrived({ summary: null }), null);
  });
  await asked('INR 5,000 list 5,000, agreed in AUD 100 each, the next round touches the filter only: the oil goes to the engine at list price 100, no old total, no old currency', async () => {
    const { lines } = roundMoney.priceLines(copyIn('AUD', [FILTER, OIL], agreedIn(100)), [{ line_id: 'f1', price: 90 }]);
    assert.deepStrictEqual(lines.map((line) => [line.price, line.list_price, line.total, line.currency]), [[90, 90, undefined, undefined], [100, 100, undefined, undefined]]);
  });
}
stepTwo().then(() => console.log('\n' + pass + ' checks passed')).catch((e) => { console.error(e); process.exitCode = 1; });
