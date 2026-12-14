/**
 * country-period-ask-kinds.test.cjs - the filing-period question skips the registration kinds a pack names in returns.periodNotAskedFor (India's engine pack 1.1.4: composition),
 * through ONE reader (country-asks.periodSkipped): the setup question (asksForShop), the save (mergeAsked) and the switch-on gate (country-setup-missing, which reads the asks).
 * A STUB of the engine's India pack is used (this repo adopts nothing of 1.1.4 yet): the real India pack with the returns member the engine PR adds.
 * Cases: a regular shop is asked · a composition shop is not asked and the switch-on gate does not block it · a kind not said yet is asked (until the kind is known) ·
 *        an unregistered shop is not asked (as before) · a shop that changes from composition to regular is asked then · a composition shop SENDING a period is refused in words and nothing is kept ·
 *        a pack without the key (AU, NZ, AE, today's India) is unchanged for every kind · an already-on shop that never answered is not blocked at POST /enable.
 * Run: node tests/country-period-ask-kinds.test.cjs
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 * UNIT      lib/country-asks.js (asksForShop · mergeAsked · periodSkipped) · lib/country-setup-missing.js (missingOf · requireAnswers)
 */
// @guard
'use strict';
const path = require('path');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const regulation = require(path.join(API, 'lib', 'regulation'));
const asks = require(path.join(API, 'lib', 'country-asks'));
const CHOICES = [{ value: 'monthly', label: 'Every month', frequency: 'monthly' }, { value: 'quarterly', label: 'Every three months (quarterly)', frequency: 'quarterly' }];
const IN_NEW = Object.assign({}, regulation.packFor('IN'), { returns: { periodChoices: CHOICES, periodNotAskedFor: ['composition'] } }); /* the engine's 1.1.4 returns member, in a stub */
const IN_TODAY = Object.assign({}, regulation.packFor('IN'), { returns: { periodChoices: CHOICES } }); /* the same choices with no skip list: nothing may change */
const keys = (list) => list.map((a) => a.key);

(async () => {
  console.log('\n== the filing period is not asked of the kinds the pack names ==\n');
  ok('a REGULAR shop is asked the period (required)', (() => { const a = asks.asksForShop(IN_NEW, true, undefined, 'regular'); const p = a.find((x) => x.key === 'period'); return !!p && p.required === true && p.options.map((o) => o.value).join() === 'monthly,quarterly'; })());
  ok('a COMPOSITION shop is not asked', keys(asks.asksForShop(IN_NEW, true, undefined, 'composition')).indexOf('period') < 0);
  ok('a kind not said yet (unknown, null, undefined) keeps the question: asked until the kind is known', ['unknown', null, undefined].every((k) => keys(asks.asksForShop(IN_NEW, null, undefined, k)).indexOf('period') >= 0));
  ok('an UNREGISTERED shop is not asked (as before: it has no return to file)', keys(asks.asksForShop(IN_NEW, false, undefined, 'unregistered')).indexOf('period') < 0);
  ok('periodSkipped is the one reader: composition yes, regular no, unknown no, a pack with no key no', asks.periodSkipped(IN_NEW, 'composition') === true && asks.periodSkipped(IN_NEW, 'regular') === false && asks.periodSkipped(IN_NEW, 'unknown') === false && asks.periodSkipped(IN_TODAY, 'composition') === false && asks.periodSkipped(null, 'composition') === false);

  console.log('\n== a pack without the key is unchanged (AU, NZ, AE, today\'s India) ==\n');
  for (const [name, pack] of [['IN with no skip list', IN_TODAY], ['AU', regulation.packFor('AU')], ['NZ', regulation.packFor('NZ')], ['AE', regulation.packFor('AE')]]) {
    const same = ['regular', 'composition', 'unknown', undefined].every((k) => JSON.stringify(asks.asksForShop(pack, true, undefined, k)) === JSON.stringify(asks.asksForShop(pack, true)));
    ok(name + ': the asks are the same for every kind', same);
  }

  console.log('\n== the switch-on gate reads the same asks ==\n');
  const missing = require(path.join(API, 'lib', 'country-setup-missing')).missingOf;
  const setupOf = (kind, answered) => ({ tax: { registered: true }, zones: [], asks: asks.asksForShop(IN_NEW, true, undefined, kind), asked: answered || {} });
  ok('a regular shop that has not answered is missing the period', missing(setupOf('regular')).some((m) => m.field === 'period'));
  ok('a regular shop that answered is missing nothing', missing(setupOf('regular', { period: 'monthly' })).length === 0);
  ok('a COMPOSITION shop that never answered is NOT blocked by the period', !missing(setupOf('composition')).some((m) => m.field === 'period'));

  console.log('\n== the change from composition to regular, and an answer sent by a composition shop ==\n');
  const asCompo = asks.asksForShop(IN_NEW, true, undefined, 'composition'), asRegular = asks.asksForShop(IN_NEW, true, undefined, 'regular');
  ok('the same shop is not asked as composition and is asked once it is regular', keys(asCompo).indexOf('period') < 0 && keys(asRegular).indexOf('period') >= 0);
  const sentByCompo = (() => { try { asks.mergeAsked({}, { period: 'quarterly' }, IN_NEW, 'composition'); return null; } catch (e) { return e; } })();
  ok('a composition shop sending a period is refused in words (400, field particulars.period), nothing kept', sentByCompo && sentByCompo.status === 400 && sentByCompo.field === 'particulars.period' && /composition shop is not asked how often it files/.test(sentByCompo.say), sentByCompo && sentByCompo.message);
  ok('a regular shop sending quarterly keeps it; a value outside the two is refused as before', asks.mergeAsked({}, { period: 'quarterly' }, IN_NEW, 'regular').asked.period === 'quarterly' && (() => { try { asks.mergeAsked({}, { period: 'weekly' }, IN_NEW, 'regular'); return false; } catch (e) { return e.status === 400; } })());
  ok('a composition shop may CLEAR a held answer (an empty value), and sending another key is unaffected', asks.mergeAsked({ period: 'monthly' }, { period: '' }, IN_NEW, 'composition').asked.period === undefined);
  ok('a kind not said yet may send the period (the kind is checked once it is known)', asks.mergeAsked({}, { period: 'monthly' }, IN_NEW, 'unknown').asked.period === 'monthly');
  ok('the saved answer of a shop that was regular stays when it becomes composition, and is asked again when it returns to regular', asks.mergeAsked({ period: 'quarterly' }, undefined, IN_NEW, 'composition').asked.period === 'quarterly');

  console.log('\n== an already-on shop that never answered is not blocked at POST /enable ==\n');
  const bookPath = require.resolve(path.join(API, 'lib', 'books')), setupPath = require.resolve(path.join(API, 'lib', 'country-setup')), missPath = require.resolve(path.join(API, 'lib', 'country-setup-missing'));
  const saved = { books: require.cache[bookPath], setup: require.cache[setupPath] };
  const unanswered = { tax: { registered: true }, zones: [], asks: asks.asksForShop(IN_NEW, true, undefined, 'regular'), asked: {} };
  const gate = (enabled) => {
    require.cache[bookPath] = { id: bookPath, filename: bookPath, loaded: true, exports: { settingOf: async () => ({ enabled }) } };
    require.cache[setupPath] = { id: setupPath, filename: setupPath, loaded: true, exports: { profile: async () => unanswered } };
    delete require.cache[missPath];
    return require(missPath).requireAnswers({}, 'e1').then(() => null, (e) => e);
  };
  const offRefusal = await gate(false), onRefusal = await gate(true);
  ok('books OFF and the period never answered: the switch is refused naming the period (as W-28 intends)', offRefusal && offRefusal.code === 'COUNTRY_SETUP_PENDING' && offRefusal.missing.some((m) => m.field === 'period'), offRefusal && offRefusal.message);
  ok('books already ON and never answered: nothing is refused (no lock-out by a question added later)', onRefusal === null, onRefusal && onRefusal.message);
  /* (a) NO answer is given by the harness: a regular shop is refused BY NAME at the switch, a composition shop switches without being asked */
  const compoSetup = { tax: { registered: true }, zones: [], asks: asks.asksForShop(IN_NEW, true, undefined, 'composition'), asked: {} };
  const compoPass = await (async () => {
    require.cache[setupPath] = { id: setupPath, filename: setupPath, loaded: true, exports: { profile: async () => compoSetup } };
    require.cache[bookPath] = { id: bookPath, filename: bookPath, loaded: true, exports: { settingOf: async () => ({ enabled: false }) } };
    delete require.cache[missPath];
    return require(missPath).requireAnswers({}, 'e2').then(() => null, (e) => e);
  })();
  ok('a regular shop with nothing answered is refused BY NAME at switch-on: the sentence says "return period", code COUNTRY_SETUP_PENDING, status 422', offRefusal && offRefusal.status === 422 && /return period/.test(offRefusal.message) && offRefusal.missing.length === 1 && offRefusal.missing[0].field === 'period', offRefusal && offRefusal.message);
  ok('a composition shop with nothing answered switches its books on without being asked (nothing refused)', compoPass === null, compoPass && compoPass.message);
  /* (b) a shop whose books are on keeps posting, closing a month and reading its setup with the question unanswered: those doors never read the setup asks */
  const fsx = require('fs'), askReaders = ['routes', 'lib'].flatMap((dir) => fsx.readdirSync(path.join(API, dir)).filter((f) => f.endsWith('.js')).map((f) => path.join(API, dir, f)).filter((f) => path.basename(f) !== 'country-setup-missing.js' && /\b(requireAnswers|switchOnRefusal)\b/.test(fsx.readFileSync(f, 'utf8')))).map((f) => path.relative(API, f).replace(/\\/g, '/')).sort(); /* who can REFUSE: #1855 made routes/governance.js read missingOf too, which only lists what is open on the setup answer */
  ok('the only file that names a function able to refuse for an open answer is routes/books.js (posting, closing a month and the setup screen never refuse for it): ' + askReaders.join(', '),JSON.stringify(askReaders) === JSON.stringify(['routes/books.js']), JSON.stringify(askReaders));
  const booksSrc = fsx.readFileSync(path.join(API, 'routes', 'books.js'), 'utf8');
  ok('…and in routes/books.js it is called on POST /enable only', (booksSrc.match(/require\([^)]*country-setup-missing/g) || []).length === 1 && /router\.post\('\/enable'[\s\S]{0,900}country-setup-missing/.test(booksSrc));
  if (saved.books) require.cache[bookPath] = saved.books; else delete require.cache[bookPath];
  if (saved.setup) require.cache[setupPath] = saved.setup; else delete require.cache[setupPath];
  delete require.cache[missPath];

  console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
})();
