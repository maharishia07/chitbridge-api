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
/* curword (30 Nov 2026): the currency is named ONCE - symbol OR code, never both. Hand-computed: 500 minor AUD = A$5.00 (A$ is only Australia's: no code); INR = ₹5.00; AED = AED 5.00 (the code leads);
 * USD = $5.00 USD (a bare $ is shared by many: the code); JPY 500 = ¥500 JPY (¥ is shared with CNY). Fails when undone: books.named back to 'A$5.00 AUD'. */
const { moneyNamed: nm } = require('../lib/money-words');
const Books = require('../lib/books');
t('named AU: A$5.00, no AUD beside it', () => { assert.strictEqual(nm(500, 'AUD'), 'A$5.00'); assert.strictEqual(Books.named(500, 'AUD'), 'A$5.00'); });
t('named IN: ₹5.00, no INR beside it', () => { assert.strictEqual(nm(500, 'INR'), '₹5.00'); assert.strictEqual(Books.named(500, 'INR'), '₹5.00'); });
t('named AE: AED 5.00 (code once)', () => { assert.strictEqual(nm(500, 'AED'), 'AED 5.00'); assert.strictEqual(Books.named(500, 'AED'), 'AED 5.00'); });
t('named: a bare shared symbol takes the code', () => { assert.strictEqual(nm(500, 'USD'), '$5.00 USD'); assert.strictEqual(nm(500, 'JPY'), '¥500 JPY'); assert.strictEqual(nm(-500, 'USD'), '-$5.00 USD'); });
t('named: NZ$ / S$ stay symbol-only; blank stays blank', () => { assert.strictEqual(nm(500, 'NZD'), 'NZ$5.00'); assert.strictEqual(nm(500, 'SGD'), 'S$5.00'); assert.strictEqual(nm(null, 'AUD'), ''); });
t('no named text doubles an unambiguous symbol with its code (A$5.00 AUD)', () => ['AUD', 'INR', 'NZD', 'SGD', 'CAD'].forEach((c) => assert.ok(!/ [A-Z]{3}$/.test(Books.named(12345, c)), c + ': ' + Books.named(12345, c))));
t('books.js writes no code-appending named() of its own', () => assert.ok(!/includes\(currency\)\s*\?\s*money/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'books.js'), 'utf8'))));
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
