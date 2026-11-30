// CARD  ux-locale/money-words
/**
 * lib/money-words.js — money in words, one formatter
 * OWNER     cb-ux-locale
 * RISK      money (display only: no figure is computed here, machine fields stay as they are)
 * FLOW      minor units + currency ──▶ currencyStated / decimals ──▶ the adopted locale engine's CBLocale.money ──▶ "A$75.00" (not a number: '')
 * OWNS      the ONE way the api writes an amount of money in words a person reads (a problem-detail `detail`, a warning, a note, a Waiting-list sentence):
 *           the web's own rule, because it IS the web's code - the adopted locale engine's CBLocale.money (lib/locale.browser.js, the file the web's fmtMoney calls).
 *           Symbol per CURRENCY (A$75.00 . ₹1,500.00 . AED 75.00 . S$ . RM), the currency's own minor digits always (75.00, never 75), lakh grouping for the rupee only.
 * NEVER     builds "<ISO code> <number>" by hand (tests/money-words-guard.test.cjs fails if a lib/ or routes/ file does); touches amount_minor or currency (machine fields stay as they are).
 * CALLED BY lib/bill-privacy.js money (the api's line money: ~130 callers read it), books-cashflow, cash-step, move-in, pack-words, routes/relationships offerMoney, routes/offers
 * CARD      ux-locale / money in words (STEERING 3b: one reader per fact; Xero, QuickBooks and MYOB show the symbol and two decimals; CLDR en-AU: A$#,##0.00)
 */
'use strict';
const nodeVm = require('vm'),
  fs = require('fs'),
  path = require('path');

let locale = null;
/** the adopted locale engine, run once in its own context (as the web's page runs it); CBMoney absent -> it coerces the number, which is all a formatter needs */
function engine() {
  if (!locale) {
    const sandbox = {};
    nodeVm.createContext(sandbox);
    nodeVm.runInContext(fs.readFileSync(path.join(__dirname, 'locale.browser.js'), 'utf8'), sandbox);
    locale = sandbox.CBLocale;
  }
  return locale;
}

/** money-words(minor, currency) -> "A$75.00". null / not a number -> ''. No currency stated -> the amount alone, two decimals, no symbol (N1: never India's money for an unstated shop). */
function moneyWords(minor, currency) {
  if (minor == null || minor === '' || !Number.isFinite(Number(minor))) return '';
  const stated = require('./country-setup').currencyStated(currency),
    digits = require('./money').decimals(stated),
    figure = Number(minor) / Math.pow(10, digits),
    plain = figure.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (!stated) return plain;
  const code = String(stated).trim().toUpperCase();
  /* the engine writes a space between sign and figure as a no-break space (AED 75.00): a plain space in text a person reads and a test compares */
  return String(engine().money(figure, code)).replace(/[  ]/g, ' ').replace(/[‎‏؜⁦-⁩]/g, '');
}

/** symbols several currencies share: a bare one cannot name the money, so the code goes beside it ($5.00 USD . ¥500 JPY) */
const SHARED_SYMBOL = /^[-+]?(\$|¥|£|kr|Rs\.?|₨|₩|¢)\s*\d/;
/**
 * moneyNamed(minor, currency) -> the amount with its currency named ONCE: the symbol when it names the currency alone (A$5.00 . ₹5.00 . NZ$ . S$),
 * the code when the symbol is a bare one several currencies share ($5.00 USD . ¥500 JPY), the code already written when the words lead with it (AED 5.00).
 * Never both symbol and code for one unambiguous currency ('A$5.00 AUD' is the doubled form tests/money-words-guard.test.cjs refuses).
 */
function moneyNamed(minor, currency) {
  const words = moneyWords(minor, currency);
  const code = String(currency || '').trim().toUpperCase();
  if (!words || !code || words.includes(code)) return words;
  return SHARED_SYMBOL.test(words.replace(/^-/, '')) ? words + ' ' + code : words;
}

module.exports = { moneyWords, moneyNamed };
