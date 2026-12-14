// @guard
'use strict';
/**
 * tests/books.test.cjs — lib/books.js packOf(setting, day) and curOf(setting): the country pack a books setting runs on, and the ledger's money.
 *
 * OWNS      hand-counted cases for the two doors every books file reads its pack and currency through. The rule is the what-lines in lib/books.js:
 *           packOf = the setting's country pack with the setting's own money laid over it ("the setting's functional_currency, else the pack's");
 *           curOf = packOf(setting).currency ("the setting's, else its country pack's; never 'INR' typed"; a books route runs only for a shop with a country).
 *           The year-start month has its own file (tests/acc468-fy-start-one-helper.test.cjs) and is only checked here as "the pack's, untouched by a money override".
 * CALLED BY .github/workflows/ci.yml (the offline @guard set, scripts/guards-discover.cjs)
 * FLOW      a plain settings object ──▶ Books.packOf / Books.curOf (the adopted country packs, no database read) ──▶ compared with the figures worked by hand HERE
 * CARD      14-accounting/README
 *
 * THE HAND COUNT (the money a country keeps its books in, and the month its financial year opens):
 *   AU  AUD, year opens July (7)  ·  AE  AED, January (1)  ·  NZ  NZD, April (4)  ·  IN  INR, April (4)
 *   a setting that states its own money (functional_currency) wins over the pack's: AU + JPY (0 decimals) = JPY, AU + KWD (3 decimals) = KWD; '' or null = the pack's
 *   no country at all is NOT answered with a default money: it refuses (NO_COUNTRY) so a books route cannot run on a typed 'INR'
 * Each case below names the one-line change to lib/books.js that turns it red.
 */
const assert = require('assert');
const Books = require('../lib/books');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };
const codeOf = (fn) => { try { fn(); } catch (error) { return error.code; } return null; };

ok('curOf is the country pack\'s money: AU AUD, AE AED, NZ NZD, IN INR (RED if: curOf returns a typed "INR")', () => {
  assert.strictEqual(Books.curOf({ country: 'AU' }), 'AUD');
  assert.strictEqual(Books.curOf({ country: 'AE' }), 'AED');
  assert.strictEqual(Books.curOf({ country: 'NZ' }), 'NZD');
  assert.strictEqual(Books.curOf({ country: 'IN' }), 'INR');
});
ok('curOf: the setting\'s own money wins, in a 0-decimal (JPY) and a 3-decimal (KWD) currency (RED if: `setting.functional_currency ||` is removed from packOf)', () => {
  assert.strictEqual(Books.curOf({ country: 'AU', functional_currency: 'JPY' }), 'JPY');
  assert.strictEqual(Books.curOf({ country: 'AU', functional_currency: 'KWD' }), 'KWD');
});
ok('curOf: an empty or null functional_currency falls back to the pack\'s money (RED if: `||` becomes `??`, so "" is kept as the money)', () => {
  assert.strictEqual(Books.curOf({ country: 'AU', functional_currency: '' }), 'AUD');
  assert.strictEqual(Books.curOf({ country: 'AU', functional_currency: null }), 'AUD');
});
ok('curOf names the same money packOf holds, for every case (RED if: curOf reads another field than packOf(setting).currency)', () => {
  [{ country: 'NZ' }, { country: 'AE', functional_currency: 'BHD' }].forEach((setting) => assert.strictEqual(Books.curOf(setting), Books.packOf(setting).currency));
});
ok('packOf: a money override changes the money and nothing else - AU keeps its July year and its id (RED if: the override replaces the whole pack)', () => {
  const plain = Books.packOf({ country: 'AU' }), withKwd = Books.packOf({ country: 'AU', functional_currency: 'KWD' });
  assert.strictEqual(plain.fy_start_month, 7);
  assert.strictEqual(withKwd.fy_start_month, 7);
  assert.strictEqual(withKwd.id, plain.id);
  assert.strictEqual(withKwd.currency, 'KWD');
  assert.strictEqual(plain.currency, 'AUD');
});
ok('packOf: the year opens in the pack\'s month (AE 1, NZ 4, IN 4) and the setting\'s own month wins (NZ 7) (RED if: fy_start_month is read from a constant)', () => {
  assert.strictEqual(Books.packOf({ country: 'AE' }).fy_start_month, 1);
  assert.strictEqual(Books.packOf({ country: 'NZ' }).fy_start_month, 4);
  assert.strictEqual(Books.packOf({ country: 'IN' }).fy_start_month, 4);
  assert.strictEqual(Books.packOf({ country: 'NZ', fy_start_month: 7 }).fy_start_month, 7);
});
ok('packOf answers a COPY: changing the answer does not change the next call (RED if: packOf returns the shared pack object itself)', () => {
  const first = Books.packOf({ country: 'AU' });
  first.currency = 'XXX';
  first.fy_start_month = 99;
  const again = Books.packOf({ country: 'AU' });
  assert.strictEqual(again.currency, 'AUD');
  assert.strictEqual(again.fy_start_month, 7);
});
ok('no country is never answered with a default money: packOf and curOf refuse NO_COUNTRY for {} and null, NO_COUNTRY_PACK for a country with no pack (RED if: a missing country falls back to IN)', () => {
  assert.strictEqual(codeOf(() => Books.curOf({})), 'NO_COUNTRY');
  assert.strictEqual(codeOf(() => Books.packOf(null)), 'NO_COUNTRY');
  assert.strictEqual(codeOf(() => Books.curOf({ country: 'ZZ' })), 'NO_COUNTRY_PACK');
});

console.log(n + ' checks');
