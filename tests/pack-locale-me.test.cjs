// @guard
/**
 * tests/pack-locale-me.test.cjs - every registered pack names its locale, and GET /me carries it (Athi, 2 Dec 2026: the NZ date read en-US).
 * PROVES: (1) EVERY registered pack has locale.format, a BCP 47 tag Intl accepts, so a new country cannot ship without the tag its dates and money are written in;
 *         (2) packLocaleOf(country) is the pack's own locale { format, langs, cur } - NZ is en-NZ - and null for no country, an unknown country, never a guess;
 *         (3) routes/entities.js GET /me puts it on the entity as `locale`.
 * Run: node tests/pack-locale-me.test.cjs
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const regulation = require('../lib/regulation');
const { packLocaleOf } = require('../lib/entities-me');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (e) { console.error('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; } };

t('every registered pack carries locale.format (a tag Intl accepts)', () => {
  const list = regulation.list();
  assert.ok(list.length >= 4, 'the packs are registered');
  const gaps = list.filter((p) => !(p.locale && p.locale.format)).map((p) => p.id);
  assert.deepStrictEqual(gaps, [], 'packs with no locale.format: ' + gaps.join(' '));
  list.forEach((p) => assert.doesNotThrow(() => new Intl.DateTimeFormat(p.locale.format), p.id + ' locale.format ' + p.locale.format));
});
t('packLocaleOf is the pack\'s own locale; NZ writes en-NZ', () => {
  const nz = packLocaleOf('nz');
  assert.strictEqual(nz.format, 'en-NZ');
  assert.ok(nz.cur.indexOf('NZD') >= 0);
  assert.strictEqual(packLocaleOf('AU').format, 'en-AU');
  assert.strictEqual(packLocaleOf('IN').format, 'en-IN');
  regulation.list().forEach((p) => assert.strictEqual(packLocaleOf(p.id).format, p.locale.format, p.id));
});
t('no country, an unknown country: null, never a guess', () => {
  assert.strictEqual(packLocaleOf(null), null);
  assert.strictEqual(packLocaleOf(''), null);
  assert.strictEqual(packLocaleOf('ZZ'), null);
});
t('GET /me puts it on the entity as `locale`', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'entities.js'), 'utf8');
  assert.ok(/locale: packLocaleOf\(result\.rows\[0\]\.country\)/.test(route));
});
console.log(pass + ' checks');
