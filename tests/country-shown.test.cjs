// @type: unit
// @guard
/**
 * country-shown.test.cjs — REQ-COUNTRY-FIRST 5.1 + 5.4 (the owner, 30 Nov 2026): the registration list shows ONLY the countries that are ready, from ONE register.
 * OWNS      govresolve.COUNTRY_SHOWN / countryShown (the one frozen register, beside SETUP_READY) · country-setup.atSignup's list = registered ∩ SHOWN ∩ envelope ·
 *           refusalAtRegister (422 NO_COUNTRY_PACK for junk or no pack, 422 COUNTRY_NOT_OFFERED for a real pack that is hidden) · registerNew refuses before anything is created.
 *           THE GUARD: no api file builds a country list from the packs outside the readers (country-setup.js, country-shown.js, tax-shelf.js), and the fixture that does turns it red.
 * CALLED BY scripts/guards-list-3.cjs (GUARDS) · CI guards job.
 * FLOW      stand-in db ──▶ the real registerNew + country-setup ──▶ the list, the refusals, the stored row (or none).
 * CARD      19-onboarding-and-shop-setup/register-a-business-and-verify
 * Run: CI (guards job). Not run on the laptop.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const INSTALLATIONS = {
  'platform-0': { installation_key: 'platform-0', label: 'Main', region: 'IN', currency: 'INR', timezone: 'Asia/Kolkata', languages: ['en'], vertical_key: 'base', country: null },
  'au-test': { installation_key: 'au-test', label: 'Australia (test spin)', region: 'AU', currency: 'AUD', timezone: 'Australia/Sydney', languages: ['en-AU'], vertical_key: 'base', country: 'AU' }
};
const CONSTITUTIONS = { base: { constitution_key: 'base', version: 'v1', capabilities: [], governance: {} } };
let SQL = [];
const h = { query: async (sql, params) => { SQL.push({ sql: String(sql), params, scoped: true }); return { rows: [], rowCount: 1 }; } };
const dbPath = require.resolve(path.join(API, 'db'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {
  query: async (sql, params) => {
    const t = String(sql); SQL.push({ sql: t, params });
    if (/information_schema/.test(t)) return { rows: [{ ok: true, '?column?': 1 }], rowCount: 1 };
    if (/FROM installation\b/.test(t)) return { rows: INSTALLATIONS[params[0]] ? [INSTALLATIONS[params[0]]] : [] };
    if (/FROM constitution\b/.test(t)) return { rows: CONSTITUTIONS[params[0]] ? [CONSTITUTIONS[params[0]]] : [] };
    return { rows: [], rowCount: 0 };
  },
  withEntity: async (e, fn) => fn(h), withTransaction: async (fn) => fn(h), onEntity: async (e, fn) => fn(h), readBatch: async () => [],
  trySavepoint: async (db, fn, fb) => { try { return await fn(db); } catch (_) { return fb; } }
} };
const signin = require(path.join(API, 'routes', 'signin'));
require(path.join(API, 'lib', 'signin-step1')).registered = async (res, who) => res.json({ ok: true, email: who.email }); /* W3-03 P2: registerNew answers through lib/signin-step1 */
const { registerNew } = require(path.join(API, 'routes', 'entities'));
const SHOWN = require(path.join(API, 'lib', 'country-shown')); /* the one list and its gates */
const { countryGate } = SHOWN;
const CS = require(path.join(API, 'lib', 'country-setup'));
const G = require(path.join(API, 'lib', 'govresolve'));
const regulation = require(path.join(API, 'lib', 'regulation'));

const run = (body) => new Promise((done) => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { done({ status: this.statusCode, body: b }); } };
  const req = { body, headers: {}, id: 'r1' };
  /* the route's own order: the country gate, then (ask hands over to) registerNew */
  countryGate(req, res, () => registerNew(req, res));
});
const insertOf = () => SQL.find((q) => /^INSERT INTO identities/.test(q.sql.trim()));
const colsOf = (q) => (/\(([^)]*)\) VALUES/.exec(q.sql) || [])[1].split(',').map((s) => s.trim());
const valOf = (q, col) => { const v = (/VALUES \(([^)]*)\)/.exec(q.sql) || [])[1].split(',').map((x) => x.trim())[colsOf(q).indexOf(col)] || '';
  return /^\$\d+$/.test(v) ? q.params[Number(v.slice(1)) - 1] : v; };
const sentenceOf = (body) => String((body && (body.message || body.detail)) || '');

/** the guard: the api files (lib, routes, middleware, server.js; vendored *.browser.js left out) that build a list of countries from the packs, outside the allowed readers */
const READERS = ['lib/country-setup.js', 'lib/country-shown.js', 'lib/tax-shelf.js', 'lib/books-pl-class.js']; /* books-pl-class reads every pack and version for its P&L line labels (a statement-line set, never a country list shown to anyone) */
const BUILDS_A_LIST = /regulation['")\]]*\)?\s*\.list\s*\(|\bCS\.countries\s*\(|country-setup['"]\)\.countries\s*\(/;
function listBuilders(files) {
  return files.filter((f) => !/\.browser\.js$/.test(f.rel) && READERS.indexOf(f.rel) < 0 && BUILDS_A_LIST.test(f.text)).map((f) => f.rel);
}
function apiFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(API, dir), { withFileTypes: true })) {
      const rel = dir + '/' + e.name;
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel); } else if (/\.js$/.test(e.name)) out.push({ rel, text: fs.readFileSync(path.join(API, rel), 'utf8') });
    }
  };
  ['lib', 'routes', 'middleware'].forEach(walk);
  out.push({ rel: 'server.js', text: fs.readFileSync(path.join(API, 'server.js'), 'utf8') });
  return out;
}

(async () => {
  console.log('\n══ REQ-COUNTRY-FIRST 5.1 · the SHOWN register ══\n');
  ok('COUNTRY_SHOWN is frozen', Object.isFrozen(G.COUNTRY_SHOWN));
  ok('AU, IN, AE are shown (Athi 30 Nov: "show AU, IN and AE at launch")', G.countryShown('AU') && G.countryShown('IN') && G.countryShown('AE') && G.countryShown('au'));
  ok('NZ is shown (Athi 5 Dec 2026: open NZ on develop for the AU+NZ walk)', G.countryShown('NZ') === true && G.COUNTRY_SHOWN.NZ === true);
  ok('every other pack and every odd value is hidden: SG MY US JP FR ZZ "" null undefined constructor __proto__ toString',
    ['SG', 'MY', 'US', 'JP', 'FR', 'ZZ', '', null, undefined, 'constructor', '__proto__', 'toString'].every((c) => G.countryShown(c) === false));
  ok('the shown set is exactly AE AU IN NZ', JSON.stringify(Object.keys(G.COUNTRY_SHOWN).filter((c) => G.COUNTRY_SHOWN[c]).sort()) === '["AE","AU","IN","NZ"]');

  console.log('\n══ the one list: registered ∩ shown ∩ envelope ══\n');
  process.env.INSTALLATION_KEY = 'platform-0';
  const at = await CS.atSignup();
  const codes = at.countries.map((c) => c.code).sort();
  ok('atSignup offers exactly AE AU IN NZ', JSON.stringify(codes) === '["AE","AU","IN","NZ"]', JSON.stringify(codes));
  const hiddenPacks = regulation.list().map((p) => p.id).filter((c) => !G.countryShown(c));
  ok('the other registered packs exist and are hidden, not missing (' + hiddenPacks.join(' ') + ')', hiddenPacks.length > 0 && hiddenPacks.every((c) => codes.indexOf(c) < 0));
  ok('GET /constitutions reads the same list: offered(at) rows are atSignup\'s rows', CS.offered(at).map((c) => c.code).sort().join() === codes.join());
  ok('CS.countries() (the setup step\'s own list, a later step) is untouched: still every registered pack', CS.countries().length === regulation.list().length);

  console.log('\n══ 5.4 · the register door refuses what it may not take (422, a sentence, nothing created) ══\n');
  const refused = async (country, wantCode) => {
    SQL = [];
    const r = await run({ user_id: 'shopper-' + String(country).toLowerCase().replace(/\W/g, 'x'), display_name: 'shop', email: 'r@example.com', country });
    const body = r.body || {};
    ok('register with country ' + JSON.stringify(country) + ' → 422 ' + wantCode + ', a sentence, no row created',
      r.status === 422 && body.code === wantCode && sentenceOf(body).length > 10 && !insertOf(), JSON.stringify([r.status, body.code, sentenceOf(body)]));
    return body;
  };
  const sg = await refused('SG', 'COUNTRY_NOT_OFFERED');
  ok('…the sentence names the country and says what to do', /Singapore/.test(sentenceOf(sg)) && /Pick a country/.test(sentenceOf(sg)), sentenceOf(sg));
  await refused('us', 'COUNTRY_NOT_OFFERED');
  await refused('FR', 'NO_COUNTRY_PACK');
  await refused('ZZ', 'NO_COUNTRY_PACK');
  await refused('Narnia', 'NO_COUNTRY_PACK');
  SQL = [];
  const nz = await run({ user_id: 'shopper-nz', display_name: 'shop', email: 'nz@example.com', country: 'NZ' });
  ok('register with NZ → accepted now that NZ is shown (Athi 5 Dec 2026), never the 422 refusal',
    nz.status === 200 && !!insertOf(), JSON.stringify(nz.body));

  console.log('\n══ a shown country registers; the guess is only a suggestion ══\n');
  process.env.INSTALLATION_KEY = 'au-test';
  SQL = [];
  let r = await run({ user_id: 'shopper-ae', display_name: 'shop', email: 'ae@example.com', country: 'AE', context: { country: 'IN', currency_code: 'INR', timezone: 'Asia/Kolkata' } });
  const ins = insertOf();
  ok('register with AE on an AU installation stores the CHOSEN country: AE · AED · Asia/Dubai (not the installation\'s AU, not the browser\'s IN)',
    r.status === 200 && ins && valOf(ins, 'country') === 'AE' && valOf(ins, 'currency_code') === 'AED' && valOf(ins, 'timezone') === 'Asia/Dubai', ins && JSON.stringify(ins.params));
  const words = (SQL.find((q) => q.scoped && /INSERT INTO entity_governance/.test(q.sql)) || { params: [0, '{}'] }).params[1];
  ok('…its source says "you chose it at sign-up", never "this ChitBridge runs in"', /you chose it at sign-up/.test(words) && !/runs in/.test(words), words);
  SQL = [];
  r = await run({ user_id: 'shopper-nochoice', display_name: 'shop', email: 'nc@example.com', context: { country: 'SG', currency_code: 'SGD', timezone: 'Asia/Singapore' } });
  ok('no country chosen (the web step 2 will require one): the guess alone is not refused, so an old client keeps registering', r.status === 200 && !!insertOf());

  console.log('\n== no door stores a country the gate refuses: the guess is judged too (Athi 5 Dec, F5: an SG guess registered an SG shop while SG was closed) ==\n');
  const atNone = { installation: { country: null }, allowed: null, countries: CS.offered(await CS.atSignup()).filter((c) => c.code !== 'AU') };
  const guessSG = { country: 'SG', currency_code: 'SGD', timezone: 'Asia/Singapore' };
  ok('offerAtRegister: a hidden country that arrives only as the browser guess (no installation country) is NOT stored: null, Country setup asks', SHOWN.offerAtRegister(guessSG, undefined, atNone) === null);
  ok('offerAtRegister: a shown guess (AE) still fills the blank', (SHOWN.offerAtRegister({ country: 'AE', timezone: 'Asia/Dubai' }, undefined, { installation: { country: null }, countries: [{ code: 'AE' }] }) || {}).country === 'AE');
  ok('offerAtRegister: an installation country that is itself hidden or outside the envelope is not stored either', SHOWN.offerAtRegister(null, undefined, { installation: { country: 'SG' }, countries: [{ code: 'AU' }] }) === null);
  ok('guessCountryFor (verify): refuses a hidden / pack-less guess, lets a shown one fill a blank', SHOWN.guessCountryFor('SG', atNone) === null && SHOWN.guessCountryFor('zz', atNone) === null && SHOWN.guessCountryFor('ae', { countries: [{ code: 'AE' }] }) === 'AE');
  process.env.INSTALLATION_KEY = 'no-such-installation';
  SQL = [];
  r = await run({ user_id: 'shopper-guess-nz', display_name: 'shop', email: 'gnz@example.com', context: guessSG });
  const gi = insertOf();
  ok('register carrying only an SG guess (hidden) -> no SG shop: country, money and zone are not stored', r.status === 200 && !!gi && !gi.params.includes('SG') && !gi.params.includes('SGD'), gi && JSON.stringify(gi.params));
  process.env.INSTALLATION_KEY = 'au-test';
  const sourceOf = (f) => fs.readFileSync(path.join(API, f), 'utf8');
  const ent = sourceOf('routes/entities.js'), sig = sourceOf('routes/signin.js');
  ok('guard: POST /register runs countryGate before registerNew, and registerNew stores through offerAtRegister', /router\.post\('\/register',[^\n]*countryGate[^\n]*registerNew\);/.test(ent) && /country-shown'\)\.offerAtRegister\(/.test(ent));
  ok('guard: verify fills a blank country only through guessBasics (guessCountryFor)', /country-shown'\)\.guessBasics\(/.test(sourceOf('lib/owner-onboarding.js'))); /* the onboarding verify runs */
  const writers = apiFiles().filter((f) => !/\.browser\.js$/.test(f.rel) && /country\s*=\s*COALESCE\(country,/.test(f.text) && !/country-shown/.test(f.text)).map((f) => f.rel);
  ok('guard: every file that fills identities.country from a request (COALESCE(country, ...)) reads the one gate (lib/country-shown)', writers.length === 0, JSON.stringify(writers));

  console.log('\n══ a shop already registered in a now-hidden country keeps working ══\n');
  ok('the SHOWN register is read by the sign-up list only: resolveEntityGovernance and country-setup status / profile / save never call countryShown (only lib/country-shown.js does, once)',
    (() => {
      const gov = fs.readFileSync(path.join(API, 'lib', 'govresolve.js'), 'utf8');
      const start = gov.indexOf('async function resolveEntityGovernance');
      const resolve = gov.slice(start, start + 6000);
      const shownLib = fs.readFileSync(path.join(API, 'lib', 'country-shown.js'), 'utf8');
      const uses = shownLib.split('\n').filter((l) => /countryShown/.test(l) && !/^\s*(\/\*|\*)/.test(l));
      const setupLib = fs.readFileSync(path.join(API, 'lib', 'country-setup.js'), 'utf8');
      return start > 0 && resolve.indexOf('countryShown') < 0 && setupLib.indexOf('countryShown') < 0 && uses.length === 1 && /const shown = /.test(uses[0]);
    })());
  ok('a hidden pack is still a pack: regulation.packFor(SG) answers, so the books gate (NO_COUNTRY_PACK) does not fire for an existing SG shop', !!regulation.packFor('SG'));
  SQL = [];
  const moved = await CS.acceptAtSignup(h, 'E1', { country: 'SG', country_source: 'chosen' }, await CS.atSignup());
  ok('verify can never MOVE a shop onto a hidden country (acceptAtSignup → null, no UPDATE)', moved === null && !SQL.some((q) => /UPDATE identities/.test(q.sql)));

  console.log('\n══ step 2 · Country setup reads the same list; a stored country is never re-judged ══\n');
  process.env.INSTALLATION_KEY = 'platform-0';
  const listed = (await SHOWN.setupCountries(null, {})).map((c) => c.code).sort();
  ok('the setup step offers exactly AE AU IN NZ for a shop with no country yet', JSON.stringify(listed) === '["AE","AU","IN","NZ"]', JSON.stringify(listed));
  const withOwn = (await SHOWN.setupCountries('SG', {})).map((c) => c.code).sort();
  ok('a shop whose own stored country is hidden (SG) still sees it, besides the shown ones', JSON.stringify(withOwn) === '["AE","AU","IN","NZ","SG"]', JSON.stringify(withOwn));
  ok("the gate's own read (constitution:false) keeps the plain pack list", (await SHOWN.setupCountries(null, { constitution: false })).length === regulation.list().length);
  const atNow = await CS.atSignup();
  const none = { country: { code: null } };
  ok('save refuses a hidden country on a shop with none: 422 COUNTRY_NOT_OFFERED', (SHOWN.offerRefusal('SG', none, atNow) || {}).code === 'COUNTRY_NOT_OFFERED');
  ok('save refuses a pack-less country: 422 NO_COUNTRY_PACK', (SHOWN.offerRefusal('FR', none, atNow) || {}).code === 'NO_COUNTRY_PACK');
  ok("save lets a shown country through, and the shop's OWN stored hidden country (a re-save keeps working)", SHOWN.offerRefusal('AU', none, atNow) === null && SHOWN.offerRefusal('SG', { country: { code: 'SG' } }, atNow) === null);
  ok('but a shop in SG cannot move to another hidden one (US)', (SHOWN.offerRefusal('US', { country: { code: 'SG' } }, atNow) || {}).code === 'COUNTRY_NOT_OFFERED');

  console.log('\n══ the guard: one reader builds the country list ══\n');
  const real = listBuilders(apiFiles());
  ok('no api file outside country-setup.js, country-shown.js and tax-shelf.js builds a country list from the packs', real.length === 0, JSON.stringify(real));
  const fixture = [
    { rel: 'routes/bad-list.js', text: "const list = require('../lib/regulation').list().map((p) => p.id);" },
    { rel: 'routes/bad-list2.js', text: "const regulation = require('../lib/regulation'); const c = regulation\n.list();" },
    { rel: 'routes/bad-list3.js', text: "const c = require('../lib/country-setup').countries();" },
    { rel: 'routes/fine.js', text: "const p = regulation.packFor('AU');" }
  ];
  const caught = JSON.stringify(listBuilders(fixture));
  ok('the fixture that builds a list elsewhere turns the guard red (and a packFor read does not)', caught === '["routes/bad-list.js","routes/bad-list3.js"]' || caught === '["routes/bad-list.js","routes/bad-list2.js","routes/bad-list3.js"]', caught);
  const entitiesText = fs.readFileSync(path.join(API, 'routes', 'entities.js'), 'utf8');
  const spot = entitiesText.indexOf("router.get('/constitutions'");
  ok('GET /entities/constitutions paints CS.offered(CS.atSignup()) and nothing else', spot > 0 && /countries: countrySetup\.offered\(at, req\.query && req\.query\.tz\)/.test(entitiesText.slice(spot, spot + 1500)) && !/\.list\(\)/.test(entitiesText.slice(spot, spot + 1500)));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
