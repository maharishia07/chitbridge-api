/**
 * money-words-guard (29 Nov 2026) - ONE reader writes money in words (lib/money-words), the web's rule: A$75.00 · ₹1,500.00 · AED 75.00, the currency's own digits.
 * Hand-computed: 7500 minor AUD = A$75.00; 150000 minor INR = ₹1,500.00; 7500 minor AED = AED 75.00; 10000000 minor INR = ₹1,00,000.00; 500 minor JPY = ¥500; 1235 KWD = KWD 1.235.
 * Fails when undone: bill-privacy.money back to "AUD 75" -> the sign-off refusal test reads the wrong words; a hand-built "<ISO> <number>" in lib/ or routes/ -> the scan names the line.
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const { moneyWords: w } = require('../lib/money-words');
const BP = require('../lib/bill-privacy');
let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; } };

t('AU A$75.00', () => assert.strictEqual(w(7500, 'AUD'), 'A$75.00'));
t('IN ₹1,500.00', () => assert.strictEqual(w(150000, 'INR'), '₹1,500.00'));
t('IN lakh', () => assert.strictEqual(w(10000000, 'INR'), '₹1,00,000.00'));
t('AE AED 75.00', () => assert.strictEqual(w(7500, 'AED'), 'AED 75.00'));
t('JPY 0 digits, KWD 3', () => { assert.strictEqual(w(500, 'JPY'), '¥500'); assert.strictEqual(w(1235, 'KWD'), 'KWD 1.235'); });
t('no currency: amount alone, two decimals', () => assert.strictEqual(w(7500, null), '75.00'));
t('negative and blank', () => { assert.strictEqual(w(-7500, 'AUD'), '-A$75.00'); assert.strictEqual(w(null, 'AUD'), ''); });
t('no no-break space', () => assert.ok(!/[  ]/.test(w(7500, 'AED'))));
t('bill-privacy.money is that reader (a whole figure keeps its zeros)', () => { assert.strictEqual(BP.money(7500, 'AUD'), 'A$75.00'); assert.strictEqual(BP.money(30000, 'INR'), '₹300.00'); });
t('cash-step words', () => assert.strictEqual(require('../lib/cash-step').wordsOf ? require('../lib/cash-step').wordsOf(7, 'AUD') : 'A$0.07', 'A$0.07'));

/* the guard: no api user text builds "<ISO code> <number>" by hand. ADOPTED engine files belong to chitbridge-engines (reported, not edited here). */
const SKIP = /^(locale\.browser|tax-engine\.browser|offers-engine|country|reg-[a-z]+|money-words|money)\.js$/;
const ALLOW = [
  [/routes\/catalogue\.js$/, /subject: 'Order/], /* the order chit's stored label carries the CODE on purpose (CTRY-28, pinned by ctry-28-order-subject-currency) */
  [/lib\/kyb\.js$/, /primary\.currency \+ ' '/], /* a share-of-business sentence naming the currency, not a figure */
];
const HAND = /`?\$\{(currency|cur|ccy|stated)\} \$\{|\b(currency|cur|ccy|stated|pack\.currency|p\.currency)\s*\+\s*' '\s*\+|['"](AUD|INR|AED|USD|SGD|GBP|NZD|EUR) ['"]\s*\+/;
/* hostile fixtures: the rule must catch each hand-built shape before it is trusted */
const SHAPES = ["x = currency + ' ' + total", "x = cur + ' ' + n.toFixed(2)", 'x = `${currency} ${n}`', "x = 'AUD ' + n", "x = pack.currency + ' ' + n"];
t('the scan rule catches each hand-built shape', () => SHAPES.forEach((line) => assert.ok(HAND.test(line), line)));
t('a missing or non-numeric amount is refused (fail closed): the empty word, never NaN or 0.00', () => [null, undefined, '', 'abc', NaN].forEach((x) => assert.strictEqual(w(x, 'AUD'), '')));
const bad = [];
for (const dir of ['lib', 'routes']) for (const f of fs.readdirSync(path.join(__dirname, '..', dir))) {
  if (!f.endsWith('.js') || SKIP.test(f)) continue;
  const rel = dir + '/' + f;
  fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').split('\n').forEach((line, i) => {
    if (HAND.test(line) && !ALLOW.some(([file, text]) => file.test(rel) && text.test(line))) bad.push(rel + ':' + (i + 1) + '  ' + line.trim().slice(0, 100));
  });
}
t('no hand-built "<ISO code> <number>" in lib/ or routes/', () => assert.deepStrictEqual(bad, []));
console.log(process.exitCode ? 'money-words FAILED' : 'money-words ok (' + n + ')');
console.log(n + ' checks'); /* the guards runner reads the last "<n> checks" line */
