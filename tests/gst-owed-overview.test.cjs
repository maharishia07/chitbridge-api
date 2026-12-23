'use strict';
// @guard
/**
 * tests/gst-owed-overview.test.cjs — W6-31 (the owner 10 Dec 2026): the Dashboard's GST owed is the RETURN's own figure, read through the one return line (books-cashflow gstLine over books-cashflow-return.nextReturnFigure).
 * lib/books-mis.js (the overview) and lib/home-facts.js (Home) hold NO tax reader of their own; the overview carries the Cash view's gst line as it is (cash.gst); a planted second reader is caught.
 * Pure node: reads source; no database. The word list is wider than docs/one-figure/gst-owed-overview.json (which tests/one-figure.test.cjs enforces over every file).
 */
const fs = require('fs'), path = require('path'), assert = require('assert');
const lib = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', name), 'utf8');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
/** every way a screen's reader could work the tax owed out for itself */
const TAX_READERS = ['gstPayableAt', 'gstStillToPay', 'gstStillOwed', 'gstBalances', 'taxReturn', 'returnPeriodFigure', 'nextReturnFigure', 'basDue', 'total_payable_minor'];
const readersIn = (src) => TAX_READERS.filter((word) => strip(src).split(/[^A-Za-z0-9_]/).includes(word));
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (err) { console.error('  XX  ' + name + '\n' + (err && err.stack)); process.exitCode = 1; } };
t('the overview and Home read no tax figure themselves', () => {
  assert.deepStrictEqual(readersIn(lib('books-mis.js')), [], 'books-mis.js holds a second GST-owed reader');
  assert.deepStrictEqual(readersIn(lib('home-facts.js')), [], 'home-facts.js holds a second GST-owed reader');
});
t('the overview carries the Cash view\'s own gst line (cash.gst), and only for a seat that may see cash (a blind seat returns before the cash block)', () => {
  const mis = strip(lib('books-mis.js'));
  assert.ok(/gst: cash\.gst \|\| null/.test(mis), 'cashBlock carries cash.gst as it is');
  assert.ok(mis.indexOf('if (seat.blind) return out;') < mis.indexOf('out.cash = seat.cash ? await cashBlock'), 'a cost-blind reader is answered before the cash block');
});
t('AU (Athi 10 Dec): the BAS total is the headline and the GST 1A - 1B rides beside it, both from basDue (the one reader); a pack with no total (NZ, AE) carries the single figure only', () => {
  process.env.DATABASE_URL = '';
  const ret = require('../lib/books-cashflow-return'), heads = require('../lib/books-remit-heads');
  const bas = { payable_minor: 5000, total_payable_minor: 7000, payg_payable_minor: 2000 };
  assert.deepStrictEqual([heads.basDue(bas, undefined, 'AUD').total_minor, heads.basGstOf(bas)], [7000, 5000], 'total = GST + PAYG, the GST line = 1A - 1B');
  assert.strictEqual(heads.basGstOf({ payable_minor: 3000 }), undefined, 'a pack with no total (NZ, AE): one figure, no second line');
  const line = ret.gstReturnLine({ form: 'BAS', short: 'BAS', period_gst_minor: 5000 }, { payable: 7000, dueOn: '2026-10-28', counted: true, split: true, owed: 7000 });
  assert.strictEqual(line.gst_minor, 5000, 'the cash line carries the return\'s own GST figure');
  assert.strictEqual('gst_minor' in ret.gstReturnLine({ form: 'GST', short: 'GST' }, { payable: 3000, dueOn: '2026-11-28', counted: true, split: true, owed: 3000 }), false);
});
t('a planted second reader is caught (the guard fails without the rule)', () => {
  assert.deepStrictEqual(readersIn('const owed = await periods.gstPayableAt(db, e, shop, day);'), ['gstPayableAt']);
  assert.deepStrictEqual(readersIn('const form = await periods.taxReturn(e, s, { on: day }, db); // comment'), ['taxReturn']);
  assert.deepStrictEqual(readersIn('/* gstPayableAt is not called here */ const x = 1;'), [], 'a comment is no reader');
});
t('the one-figure record names its owner function and the callers it allows', () => {
  const spec = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'one-figure', 'gst-owed-overview.json'), 'utf8'));
  assert.strictEqual(spec.owner_fn, 'gstLine');
  assert.ok(spec.forbidden.includes('gstPayableAt') && spec.forbidden.includes('nextReturnFigure'));
  assert.ok(spec.allowed_elsewhere.includes('lib/books-todo-return-owed.js'), 'the To do reader (gstStillToPay) is a named, allowed caller');
});
t('the GST line carries the label the PACK names (returns.lineLabel), never one written here; a pack with none sends no label', () => {
  process.env.DATABASE_URL = '';
  const ret = require('../lib/books-cashflow-return'), label = 'GST 1A − 1B';
  const au = ret.returnWords({ id: 'AU', returns: { id: 'BAS', short: 'BAS', lineLabel: label } }), nz = ret.returnWords({ id: 'NZ', returns: { id: 'GST101A', short: 'GST' } });
  assert.strictEqual(au.line_label, label, 'the pack words carry the pack label');
  assert.ok(!('line_label' in nz), 'a pack with no label: none');
  const row = (words) => Object.assign({ payable_minor: 9400, period_gst_minor: 8900, form: 'BAS', short: 'BAS', why: null }, words.line_label ? { line_label: words.line_label } : {});
  const figure = { payable: 9400, dueOn: '2026-12-28', counted: true, split: true, owed: 9400 };
  const line = ret.gstReturnLine(row(au), figure);
  assert.deepStrictEqual([line.gst_minor, line.gst_label], [8900, label], 'gst_minor and its label ride together');
  assert.ok(!('gst_label' in ret.gstReturnLine(row(nz), figure)), 'no label from a pack that names none');
});
t('W-RH1-P1-10: the overview carries the return\'s SIGNED 1A - 1B (net_minor of GET /returns) for an owed, a refund and a nil BAS; a refund is not clamped to 0; PAYG is not netted', () => {
  process.env.DATABASE_URL = '';
  const ret = require('../lib/books-cashflow-return'), heads = require('../lib/books-remit-heads');
  const form = (net, payg) => ({ payable_minor: Math.max(0, net), refund_minor: Math.max(0, -net), net_minor: net, payg_payable_minor: payg, total_payable_minor: Math.max(0, net) + payg });
  const shown = (f) => ret.gstReturnLine({ form: 'BAS', short: 'BAS', period_gst_minor: heads.basGstOf(f), period_net_minor: heads.basNetOf(f) }, { payable: heads.basDue(f, undefined, 'AUD').total_minor, dueOn: '2027-02-28', counted: false, split: true, owed: 0 });
  assert.strictEqual(shown(form(-8300, 0)).net_minor, -8300, 'refund: 1A 90 - 1B 173 = -83.00, the BAS screen Refund due');
  assert.strictEqual(shown(form(-8300, 0)).payable_minor, 0, 'a refund is no cash out: payable stays 0');
  assert.strictEqual(shown(form(5000, 0)).net_minor, 5000, 'owed');
  assert.strictEqual(shown(form(0, 0)).net_minor, 0, 'nil');
  assert.strictEqual(shown(form(-8300, 500)).net_minor, -8300, 'refund with PAYG: the GST net is carried, never netted with PAYG');
  assert.strictEqual(shown(form(-8300, 500)).payable_minor, 500, 'the total stays GST payable + PAYG');
  assert.strictEqual(heads.basNetOf({ payable_minor: 3000, net_minor: 3000 }), undefined, 'a pack with no total (NZ, AE): no net key');
});
console.log('  ' + pass + ' checks');
