// @guard
// OWNS: guard (the owner walk 16 Dec row 8) that a deliberate 4xx refusal keeps its own words and a 5xx never shows internals. No DB, no server.
// 1. lib/respond.refusalWords: 4xx + sentence -> the sentence; 5xx, no status, no sentence -> SAFE_SENTENCE (never SQL).
// 2. governance-contract: the PUT /country-setup refusal returns its own words; a 500 returns SAFE_SENTENCE with no internals.
// 3. NO contract swaps a 4xx's words for SAFE_SENTENCE (`detail: SAFE_SENTENCE`) except the two named below, each with its reason; a new one fails here.
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { refusalWords, SAFE_SENTENCE } = require(path.join(ROOT, 'lib', 'respond.js'));
const { thrownAs, countrySetupFault } = require(path.join(ROOT, 'lib', 'governance-contract.js'));
const fails = [];
let checks = 0;
const isBad = (line) => /detail:\s*SAFE_SENTENCE/.test(line);
const SQL = 'relation "identities" does not exist -- SELECT secret FROM vault';
const withStatus = (message, status) => Object.assign(new Error(message), status === undefined ? {} : { status });
const req = { id: 'r1', path: '/api/governance/country-setup' };

checks++; if (refusalWords(withStatus('Pick the time zone.', 400)) !== 'Pick the time zone.') fails.push('a 400 with words must keep them');
checks++; if (refusalWords(withStatus('That is a different country.', 422)) !== 'That is a different country.') fails.push('a 422 with words must keep them');
for (const e of [withStatus(SQL, 500), withStatus(SQL, 503), withStatus(SQL), new Error(SQL), withStatus('', 400), withStatus('x', 'a'), null, undefined]) {
  checks++; if (refusalWords(e) !== SAFE_SENTENCE) fails.push('a 5xx, an unstatused or wordless error must answer SAFE_SENTENCE: ' + String(e && e.message));
}

const hidden = thrownAs(Object.assign(new Error('Because.'), { status: 400, code: 'BAD_THING' }), req, 'Save profile failed');
checks++; if (!(hidden.status === 400 && hidden.detail === 'Because.' && hidden.legacy.message === 'Because.')) fails.push('thrownAs: a 4xx must keep the library\'s words');
const refused = countrySetupFault(Object.assign(new Error("Pick the shop's time zone in Australia."), { status: 400, code: 'COUNTRY_SETUP_ZONE' }), req, 'Country setup could not be saved', 422);
checks++; if (!(refused.status === 400 && refused.detail.startsWith('Pick the shop') && refused.legacy.message === refused.detail)) fails.push('countrySetupFault: a 4xx with words (no .say) must answer its own words');
const said = countrySetupFault(Object.assign(new Error('x'), { say: 'Name the country.', code: 'COUNTRY_NEEDED' }), req, 'Country setup could not be saved', 422);
checks++; if (!(said.status === 422 && said.legacy.message === 'Name the country.')) fails.push('countrySetupFault: a .say still answers its sentence');
for (const [label, spec] of [['countrySetupFault 500', countrySetupFault(new Error(SQL), req, 'Country setup could not be saved', 422)], ['thrownAs 503', thrownAs(withStatus(SQL, 503), req, 'AI draft failed')], ['thrownAs database', thrownAs(Object.assign(new Error(SQL), { code: '42P01' }), req, 'Save profile failed')]]) {
  checks += 2;
  const text = JSON.stringify(spec);
  if (text.includes('SELECT secret') || text.includes('identities')) fails.push(label + ' leaks internals');
  if (spec.legacy.message !== SAFE_SENTENCE) fails.push(label + ' must answer SAFE_SENTENCE');
}

const gov = fs.readFileSync(path.join(ROOT, 'lib', 'governance-contract.js'), 'utf8');
checks++; if (!/refusalWords\(e\)/.test(gov)) fails.push('governance-contract thrownAs must use respond.refusalWords');
checks++; if (/shown && status < 500/.test(gov)) fails.push("thrownAs must not swap a 4xx's words for SAFE_SENTENCE by a per-route flag");
/* a known-bad sample: the scan must flag it, else the scan is blind */
checks++; if (!isBad('  return { status, code, detail: SAFE_SENTENCE };')) fails.push('the scan does not flag a known-bad sample');
const DELIBERATE = {
  'identity-docs-contract.js': 'sign-in/identity refusals answer one fixed sentence on purpose (SEC, closed 11 Nov 2026; cb-security owns it)',
  'kyb-contract.js': 'faultOf reads: pinned by tests/api-problem-kyb.test.cjs (a library message may hold SQL); cb-compliance to settle'
};
const dir = path.join(ROOT, 'lib');
for (const f of fs.readdirSync(dir).filter((n) => /-contract\.js$/.test(n))) {
  if (DELIBERATE[f]) continue;
  fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/).forEach((line, i) => {
    checks++;
    if (isBad(line)) fails.push(f + ':' + (i + 1) + " a refusal's words are swapped for SAFE_SENTENCE: use respond.refusalWords");
  });
}
if (fails.length) { console.error('FAIL api-refusal-words-guard:\n - ' + fails.join('\n - ')); process.exitCode = 1; return; }
console.log('PASS api-refusal-words-guard · ' + checks + ' checks');
