'use strict';
// @guard
/**
 * tests/books-remit-heads-w32.test.cjs — W-32: one ATO payment clears GST and PAYG withholding by ONE lodged BAS; one reader of what a BAS owes (lib/books-remit-heads.js).
 * Hand figures (A$, minor units): lodged Q1 owes GST 110000 + W2 100000 = 210000; Q2 (a pay run, W2 50000) is not lodged. One payment of 210000 clears Q1 exactly and leaves Q2 untouched.
 * MUTATION: split by a ledger balance, or match a period by anything but its still-to-pay total, and these FAIL.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = require('../lib/books-remit-heads');
let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const AU108 = { currency: 'AUD', payHeads: ['gst'], remitHeads: ['payg_withholding'], taxLedgers: { gst: { output: 'gst_collected' }, payg_withholding: { output: 'payg_withholding_payable', input: null, rcm: null } } };
const AU107 = { currency: 'AUD', payHeads: ['gst'], taxLedgers: { gst: { output: 'gst_collected' } } };
const words = (v) => 'A$' + (v / 100).toFixed(2);
const NAMES = { form: 'BAS', tax: 'GST' };
const form = (gst, payg) => ({ payable_minor: gst, payg_payable_minor: payg, total_payable_minor: gst + payg });
const due = (label, gst, payg, paid) => Object.assign({ label, key: 'BAS:' + label }, R.basDue(form(gst, payg), paid, 'AUD'));

it('remitHeadsOf: AU 1.0.8 names PAYG with its ledger; a pack without remitHeads (1.0.7, NZ, IN, AE) answers none', () => {
  assert.deepStrictEqual(R.remitHeadsOf(AU108), [{ head: 'payg_withholding', output: 'payg_withholding_payable' }]);
  assert.deepStrictEqual(R.remitHeadsOf(AU107), []);
  assert.deepStrictEqual(R.remitHeadsOf(null), []);
});
it('withRemitOwed: the ledger credit on the remit head joins the cash position figure; no remit head, or nothing owed, leaves the answer as it was', () => {
  const owed = (net) => ({ byRole: { payg_withholding_payable: { net_minor: net } } });
  assert.deepStrictEqual(R.withRemitOwed({ payable_minor: 10000 }, AU108, owed(-100000), 'AUD'), { payable_minor: 110000, remit_minor: { payg_withholding: 100000 } });
  assert.deepStrictEqual(R.withRemitOwed({ payable_minor: 10000 }, AU108, owed(5000), 'AUD'), { payable_minor: 10000 });
  assert.deepStrictEqual(R.withRemitOwed({ payable_minor: 10000 }, AU107, owed(-100000), 'AUD'), { payable_minor: 10000 });
});
it('withRemitOwed: a missing currency is refused, never defaulted (MSC hand sweep 16 Dec)', () => {
  assert.throws(() => R.withRemitOwed({ payable_minor: 10000 }, AU108, { byRole: { payg_withholding_payable: { net_minor: -100000 } } }), (error) => /CURRENCY/.test(error.code || error.message));
});
it('paidRemitOf reads the PAYG debit of a stored payment; none for a pack without the head', () => {
  const rows = [{ role: 'gst_collected', dr_minor: 110000 }, { role: 'payg_withholding_payable', dr_minor: 100000 }];
  assert.deepStrictEqual(R.paidRemitOf(AU108, rows), { payg_withholding: 100000 });
  assert.deepStrictEqual(R.paidRemitOf(AU107, rows), {});
});
it('basDue (unit per rule, fail-closed on an unreadable form): GST stays payable_minor, PAYG and the total come from the form; each head less what was paid naming the period; an old form owes GST only', () => {
  assert.deepStrictEqual(R.basDue(form(110000, 100000), undefined, 'AUD'), { gst_minor: 110000, payg_minor: 100000, total_minor: 210000, paid_gst_minor: 0, paid_payg_minor: 0, still_gst_minor: 110000, still_payg_minor: 100000, still_total_minor: 210000 });
  const part = R.basDue(form(110000, 100000), { gst_minor: 110000, payg_minor: 40000 }, 'AUD');
  assert.strictEqual(part.still_gst_minor, 0);
  assert.strictEqual(part.still_payg_minor, 60000);
  assert.strictEqual(part.still_total_minor, 60000);
  assert.strictEqual(R.basDue({ payable_minor: 10000 }, undefined, 'AUD').total_minor, 10000);
  assert.strictEqual(R.basDue({ payable_minor: 10000 }, undefined, 'AUD').still_payg_minor, 0);
  assert.strictEqual(R.basDue(null, undefined, 'AUD').still_total_minor, 0);
  assert.strictEqual(R.basDue(form(100, 100), { gst_minor: 500, payg_minor: 500 }, 'AUD').still_total_minor, 0, 'overpaid is never a negative still-to-pay');
});
it('matchLodged: Q1 lodged (GST 110000 + W2 100000) and a Q2 pay run: the payment 210000 matches Q1 only, by Q1 own figures', () => {
  const q1 = due('Q1', 110000, 100000);
  const found = R.matchLodged([q1], 210000, words, NAMES, 'AUD');
  assert.strictEqual(found.match, q1);
  assert.strictEqual(found.match.still_gst_minor, 110000);
  assert.strictEqual(found.match.still_payg_minor, 100000);
});
it('matchLodged refusal path: the amount equal to two periods still-to-pay totals is asked, with both listed', () => {
  const found = R.matchLodged([due('Q1', 110000, 100000), due('Q2', 100000, 110000)], 210000, words, NAMES, 'AUD');
  assert.match(found.why, /More than one lodged BAS comes to A\$2100\.00/);
  assert.match(found.why, /Q1/);
  assert.match(found.why, /Q2/);
});
it('matchLodged refusal path, fail-closed: the amount equal to none is asked with the candidates; a part of one period is asked too; nothing lodged says so', () => {
  const q1 = due('Q1', 110000, 100000);
  assert.match(R.matchLodged([q1], 150000, words, NAMES, 'AUD').why, /No lodged BAS comes to exactly A\$1500\.00.*Q1: A\$1100\.00 GST \+ A\$1000\.00 PAYG withheld = A\$2100\.00/);
  assert.match(R.matchLodged([], 150000, words, NAMES, 'AUD').why, /No lodged BAS has anything still to pay/);
  assert.match(R.matchLodged([q1], 110000, words, NAMES, 'AUD').why, /Pay one period in full/);
});
it('money-std 1218b: a figure that is not a number REFUSES (MONEY_AMOUNT_INVALID) in basDue and matchLodged, never reads as NaN', () => {
  assert.throws(() => R.basDue(form(100, 100), { gst_minor: 'abc', payg_minor: 0 }, 'AUD'), (e) => e.code === 'MONEY_AMOUNT_INVALID');
  assert.throws(() => R.matchLodged([{ still_total_minor: 'abc' }], 100, words, NAMES, 'AUD'), (e) => e.code === 'MONEY_AMOUNT_INVALID');
});
it('matchLodged: an earlier named payment is taken off first (Q1 GST paid already: only W2 is still to pay)', () => {
  const q1 = due('Q1', 110000, 100000, { gst_minor: 110000, payg_minor: 0 });
  assert.strictEqual(R.matchLodged([q1], 100000, words, NAMES, 'AUD').match, q1);
  assert.strictEqual(R.matchLodged([q1], 210000, words, NAMES, 'AUD').match, undefined);
});
it('one definition: the BAS line of the cash position reads basDue; the box rows copy the engine fields; no api file spells W2 or the PAYG head', () => {
  const lib = path.join(__dirname, '..', 'lib');
  const cash = fs.readFileSync(path.join(lib, 'books-cashflow-return.js'), 'utf8');
  assert.match(cash, /basDue\(form, undefined, .*\)\.total_minor/);
  assert.match(fs.readFileSync(path.join(lib, 'books-box-rows.js'), 'utf8'), /total_payable_minor: filed\.total_payable_minor/);
  ['books-remit-heads.js', 'books-period.js', 'books-manual.js', 'books-cashflow-return.js'].forEach((name) => {
    const code = fs.readFileSync(path.join(lib, name), 'utf8').split('\n').filter((line) => !/^\s*(\*|\/\*|\/\/)/.test(line)).join('\n').replace(/\/\*.*?\*\//g, '');
    assert.ok(!/payg_withholding|\bW2\b/.test(code), name + ' names no country head: it reads pack.remitHeads');
  });
});

it('taxLedgersOf: AU 1.0.8 leaves PAYG out of the tax ledgers, a pack without remitHeads answers its own object', () => {
  const au = { taxLedgers: { gst: { output: 'gst_collected', input: 'gst_paid' }, payg_withholding: { output: 'payg_withholding_payable' } }, remitHeads: ['payg_withholding'] };
  assert.deepStrictEqual(Object.keys(R.taxLedgersOf(au)), ['gst']);
  const nz = { taxLedgers: { gst: { output: 'a' } } };
  assert.strictEqual(R.taxLedgersOf(nz), nz.taxLedgers);
});
it('no lib or routes file enumerates pack.taxLedgers raw (source pin: the PAYG ledger must not become a tax role)', () => {
  const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
  const hits = [];
  ['lib', 'routes'].forEach((dir) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.js') && !/^(reg-|tax-engine\.browser|posting\.js|regulation\.js|gst-returns\.js|country\.js|books-remit-heads\.js)/.test(f)).forEach((f) => {
    if (/Object\.(values|keys|entries)\([^)]*taxLedgers/.test(fs.readFileSync(path.join(root, dir, f), 'utf8'))) hits.push(dir + '/' + f);
  }));
  assert.deepStrictEqual(hits, []);
});

/* F1 (SIT run 2026-12-06): a MONTHLY-BAS shop's due is read under its HELD frequency, never the quarterly table. MUTATION: drop the held query from periodDue and `asked.frequency` is undefined, this fails. */
(async () => {
  const periods = require('../lib/books-period'), cashflow = require('../lib/books-cashflow-return'), books = require('../lib/books');
  const saved = { c: periods.closeSpan, t: periods.taxReturn, n: periods.namedPayments, h: cashflow.heldQuery, p: books.packOf };
  const seen = [];
  try {
    books.packOf = () => AU108;
    periods.closeSpan = (shop, asked) => { seen.push(['span', asked]); return { key: 'BAS:' + asked.period, label: asked.period }; };
    periods.taxReturn = async (entity, shop, asked) => { seen.push(['return', asked]); return form(10000, 100000); };
    periods.namedPayments = async () => ({ ok: true, output: {} });
    for (const held of [{ frequency: 'monthly' }, {}]) {
      cashflow.heldQuery = async () => held; seen.length = 0;
      const owing = await R.periodDue({}, 'e', 's', '2026-03');
      assert.strictEqual(owing.still_total_minor, 110000);
      assert.ok(seen.length === 2 && seen.every(([, asked]) => asked.frequency === held.frequency && asked.period === '2026-03'));
    }
    pass++; console.log('  ok  periodDue reads the held frequency for the span and the return (monthly shop; a shop with none unchanged)');
  } catch (e) { console.log('  FAIL periodDue held frequency\n      ' + e.message); process.exitCode = 1; } finally {
    periods.closeSpan = saved.c; periods.taxReturn = saved.t; periods.namedPayments = saved.n; cashflow.heldQuery = saved.h; books.packOf = saved.p;
  }
  it('the BAS answer carries payg_payable_minor and total_payable_minor through the shape allow-list (GET /returns)', () => {
    const shape = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'contracts', 'api-output-shapes.json'), 'utf8')).routes['GET /api/books/returns'].schema.properties;
    assert.ok(shape.payg_payable_minor && shape.total_payable_minor);
  });
  console.log(pass + ' passed');
})();

/* cb-api review 2026-12-06 (3, 4): POST /gst/pay `amounts` takes the pack's PAYG head key (optional, AU 1.0.8 only); an unknown head key is not a head, so nothing is asked for and the one refusal answers. */
(() => {
  const periods = require('../lib/books-period'), books = require('../lib/books');
  const saved = books.packOf, pack = Object.assign({ taxHeads: ['gst'], chart: { paymentModes: { bank: {} } } }, AU108);
  const ask = (amounts) => { try { return periods.payRequestOf({ country: 'AU', functional_currency: 'AUD' }, pack, {}, { challan_no: 'REF1', bank: 'bank', date: '2026-12-01', amounts }); } catch (e) { return e; } };
  try {
    books.packOf = () => pack;
    it('payRequestOf ACCEPTS the PAYG head key beside GST (amounts: { gst_minor, payg_withholding_minor })', () => {
      const got = ask({ gst_minor: 10000, payg_withholding_minor: 100000 });
      assert.ok(!(got instanceof Error), got && got.message);
      assert.deepStrictEqual(got.paid.minor, { gst: 10000, payg_withholding: 100000 });
    });
    it('payRequestOf REJECTS an unknown head key: nothing is paid, the plain question answers; a pack without remitHeads refuses the PAYG key the same way', () => {
      const unknown = ask({ nothing_minor: 5 });
      assert.ok(unknown instanceof Error && /How much was paid/.test(unknown.message));
      pack.remitHeads = undefined;
      const plain = ask({ payg_withholding_minor: 100000 });
      assert.ok(plain instanceof Error && /How much was paid/.test(plain.message));
    });
  } finally { setImmediate(() => { books.packOf = saved; }); }
})();

/* SIT W-32 F3: GET /returns names every key of its answer by hand (routes/books.js, S34); every key returnAnswer can carry must be named there, so a new key cannot be dropped silently. MUTATION: take payg_payable_minor out of the route and this FAILS. */
it('GET /returns (returnReply) names every key returnAnswer carries (incl. payg_payable_minor, total_payable_minor)', () => {
  const answer = require('../lib/books-box-rows').returnAnswer({}, { asked: {}, periods: [], period: null, stage: 's', boxes: [], notes: [], filed: { payable_minor: 1, refund_minor: 0, net_minor: 1, cite: {}, payg_payable_minor: 2, total_payable_minor: 3 } });
  const reply = require('../lib/books-box-rows').returnReply(Object.fromEntries(Object.keys(answer).map((key) => [key, 1])));
  const missing = Object.keys(answer).filter((key) => !(key in reply));
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8').includes('.returnReply(form)'), 'the route answers through returnReply');
  assert.deepStrictEqual(missing, []);
});

/* ACC-571: hand figures, the cafe's Oct-Dec (GST 613.00 + PAYG withheld 1,000.00 = 1,613.00) and a shop without a pay run (810.21) */
const sent = (net, payg, extra) => require('../lib/books-box-rows').returnReply(Object.assign({ form: 'BAS', pack: 'AU', net_minor: net, payg_payable_minor: payg, total_payable_minor: payg === undefined ? undefined : Math.max(0, net) + payg, boxes: ['1A', '1B', 'W2', '9'].map((code) => ({ code })) }, extra));
const codes = (reply) => reply.boxes.map((box) => box.code).join(' ');
it('returnReply: with PAYG withheld box 9 is not sent; the total and net_minor are unchanged', () => {
  const cafe = sent(61300, 100000);
  assert.deepStrictEqual([codes(cafe), cafe.total_payable_minor, cafe.net_minor], ['1A 1B W2', 161300, 61300]);
  assert.strictEqual(codes(sent(-61300, 100000)), '1A 1B W2'); /* a GST refund beside PAYG */
});
it('returnReply: without PAYG withheld box 9 is sent (no pay run, a refund, a return with no PAYG member such as VAT201)', () => {
  assert.deepStrictEqual([sent(81021, 0), sent(-3000, 0), sent(81021, undefined, { form: 'VAT201' })].map(codes), Array(3).fill('1A 1B W2 9'));
});
it('returnReply sends the stage, and the output allow-list of GET /returns keeps stage and closed_state', () => {
  const stage = { code: 'part', words: 'So far — this period has not ended', to: '2026-12-25' }, closed = { still_total_minor: 233000 };
  const reply = sent(61300, 100000, { stage, closed_state: closed });
  assert.deepStrictEqual(reply.stage, stage);
  const shape = require('../docs/contracts/api-output-shapes.json').routes['GET /api/books/returns'].schema.properties;
  assert.deepStrictEqual(['stage', 'closed_state'].filter((key) => !shape[key]), []);
});
