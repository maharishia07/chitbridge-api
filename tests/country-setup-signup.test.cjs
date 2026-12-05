'use strict';
// @type: unit
// @guard
/**
 * country-setup-signup.test.cjs - lib/country-setup-signup.js: the sign-up side of country setup (the browser's guess, the offer, the accepted country), pure paths only, no database.
 * OWNS      one case per rule: the guess is refused when nothing usable was sent (fail closed: null, never India), the offer takes the pack's zone by the stated order,
 *           the source words name where each value came from, and a country the installation does not allow is refused before any row is read.
 * CALLED BY scripts/guards.cjs
 * CARD      19-onboarding-and-shop-setup/register-a-business-and-verify
 */
const assert = require('assert');
const S = require('../lib/country-setup-signup');
const CS = require('../lib/country-setup');

let passed = 0;
const t = (name, fn) => { Promise.resolve(fn()).then(() => { passed++; console.log('  ok  ' + name); }); };

t('the guess is refused (fail closed) when nothing usable arrives: no object, no country, no zone', () => {
  assert.strictEqual(S.guessOf(null), null);
  assert.strictEqual(S.guessOf({ country: 'xx1', timezone: 'not a zone' }), null);
});
t('the guess names its sources: the device zone when it names the country, else the language', () => {
  const g = S.guessOf({ country: 'AU', timezone: 'Australia/Sydney' });
  assert.strictEqual(g.country, 'AU');
  assert.strictEqual(g.source.country, 'your time zone');
  assert.strictEqual(g.source.timezone, 'your device clock');
  assert.strictEqual(S.guessOf({ country: 'AU' }).source.country, 'the language your browser reports');
});
t('no installation country: the browser guess stands (by browser), or null', () => {
  assert.strictEqual(S.offerOf(null, { installation: { country: null } }), null);
  assert.strictEqual(S.offerOf({ country: 'AU' }, { installation: {} }).by, 'browser');
});
t('the installation country wins; its pack money; the device zone only when it is one of the pack zones', () => {
  const offer = S.offerOf({ country: 'IN', timezone: 'Australia/Sydney' }, { installation: { country: 'AU' }, timezone: null });
  assert.strictEqual(offer.country, 'AU');
  assert.strictEqual(offer.currency, 'AUD');
  assert.strictEqual(offer.timezone, 'Australia/Sydney');
  assert.strictEqual(offer.by, 'installation');
  const none = S.offerOf({ country: 'IN', timezone: 'Asia/Kolkata' }, { installation: { country: 'AU' }, timezone: null });
  assert.strictEqual(none.timezone, null, 'a several-zone pack with no matching zone asks, never guesses');
});
t('the recorded source is the server\'s call: installation, browser, else chosen', () => {
  const at = { installation: { country: 'AU' } };
  assert.strictEqual(S.sourceOf('AU', at, null), 'installation');
  assert.strictEqual(S.sourceOf('IN', at, 'Asia/Kolkata'), 'browser');
  assert.strictEqual(S.sourceOf('NZ', at, 'Asia/Kolkata'), 'chosen');
});
t('an accepted country the panel sent badly is refused before any row is read', async () => {
  const noDb = { query: () => { throw new Error('no row may be read'); } };
  assert.strictEqual(await S.acceptAtSignup(noDb, 'e1', { country: 'zz', country_source: 'chosen' }, { countries: [] }), null);
  assert.strictEqual(await S.acceptAtSignup(noDb, 'e1', { country: 'AU', country_source: 'made-up' }, { countries: [] }), null);
  assert.strictEqual(await S.acceptAtSignup(noDb, 'e1', null, { countries: [] }), null);
});
t('country-setup still serves the same functions (one way in)', () => {
  for (const name of ['guessOf', 'atSignup', 'offerOf', 'offered', 'sourceOf', 'stampAtSignup', 'acceptAtSignup']) assert.strictEqual(CS[name], S[name]);
});
process.on('beforeExit', () => console.log(passed + ' passed'));
