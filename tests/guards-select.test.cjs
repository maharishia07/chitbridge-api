/**
 * tests/guards-select.test.cjs — A PR RUNS THE GUARDS ITS CHANGE REACHES, AND THE FULL LIST WHEN THE CHANGE IS CORE OR NOT UNDERSTOOD
 * OWNS      scripts/guards-select.cjs pick(): the narrowing, the invariants, and every reason it gives up and runs all.
 * CALLED BY scripts/guards.cjs (the offline list)
 * FLOW      a fake trace map and list ──▶ pick() for a mapped route, prose, a test, a core file, an unmapped file ──▶ subset or full
 * OWNER     cb-qa
 * CARD      qa/offline-guards
 */
'use strict';
const { pick, INVARIANTS, sharedGuards } = require('../scripts/guards-select.cjs');
const { GUARDS } = require('../scripts/guards-list.cjs');
let checks = 0, bad = 0;
const check = (name, ok) => { checks++; if (!ok) { bad++; console.log('FAIL ' + name); } };
const listed = ['a.test.cjs', 'b.test.cjs', 'c.test.cjs', 'd.test.cjs'].concat(INVARIANTS);
const trace = { modules: { 'routes/x.js': { tests: [{ repo: 'api', file: 'tests/a.test.cjs' }, { repo: 'web', file: 'e2e/w.cjs' }] }, 'lib/y.js': { tests: [] } } };
const names = (changed) => pick({ listed, changed, trace }).files.sort().join();
check('a mapped route runs its test and the invariants only', names(['routes/x.js']) === ['a.test.cjs'].concat(INVARIANTS).sort().join());
check('prose only runs the invariants', names(['README.md', 'docs/x.md']) === INVARIANTS.slice().sort().join());
check('a changed test runs itself', names(['tests/c.test.cjs']).split(',').indexOf('c.test.cjs') >= 0 && names(['tests/c.test.cjs']).indexOf('b.test.cjs') < 0);
check('a core file runs the full list', pick({ listed, changed: ['lib/books-dues.js'], trace }).files === listed && pick({ listed, changed: ['server.js'], trace }).files === listed);
check('the guards themselves run the full list', pick({ listed, changed: ['scripts/guards-run.cjs'], trace }).files === listed);
check('a module missing from the map runs the full list', pick({ listed, changed: ['lib/new.js'], trace }).files === listed);
check('a file outside the source folders runs the full list', pick({ listed, changed: ['public/x.js'], trace }).files === listed);
check('no changed file found runs the full list', pick({ listed, changed: [], trace }).files === listed);
check('a mix with one core file is full', pick({ listed, changed: ['routes/x.js', 'lib/ledger.js'], trace }).files === listed);
// QA-249 (26 Dec 2026): data that lives under docs/ is not prose; #2186 changed the register's words and the recorded books answers were not run
const isFull = (changed) => pick({ listed, changed, trace }).files === listed;
check('the error register runs the full list, as json and as its table', isFull(['docs/error-codes.json']) && isFull(['docs/ERROR-CODES.md']));
check('a recorded contract runs the full list', isFull(['docs/contracts/api-legacy.json']) && isFull(['docs/contracts/web-api.json']));
check('recorded answers under tests/fixtures run the full list', isFull(['tests/fixtures/books-routes-golden.json']));
check('the register beside a mapped route is full, whichever comes first', isFull(['routes/x.js', 'docs/error-codes.json']) && isFull(['docs/error-codes.json', 'routes/x.js']));
check('other pages under docs stay prose', !isFull(['docs/API-CHANGELOG.md', 'docs/error-codes-history.md', 'docs/SEAMS.md']));
// 1 Dec 2026 (platform): scan and ratchet guards run on EVERY PR. Real list, real tests/, prose-only change (the narrowest selection there is).
const prose = pick({ listed: GUARDS, changed: ['README.md'], trace }).files;
const shared = sharedGuards(GUARDS);
check('the scan/ratchet classifier finds a real set (>= 100 of the list; a broken pattern finds none)', shared.length >= 100);
check('no-bare-exit (a repo-wide scan) runs on a prose-only PR', prose.indexOf('no-bare-exit.test.cjs') >= 0);
check('realstack-shop-day (a shared baseline) runs on a prose-only PR', prose.indexOf('realstack-shop-day.test.cjs') >= 0);
check('every scan/ratchet guard runs on a prose-only PR', shared.every((name) => prose.indexOf(name) >= 0));
check('the prose-only set is still a small fraction of the list (the narrowing is not undone)', prose.length < GUARDS.length / 3);
const tmp = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'gsel-'));
const put = (name, text) => require('fs').writeFileSync(require('path').join(tmp, name), text);
put('scan.test.cjs', "const fs = require('fs'); fs.readdirSync(__dirname).forEach((f) => fs.readFileSync(f));");
put('ratchet.test.cjs', 'const PRODUCT_UTC_BASELINE = { a: 1 };');
put('plain.test.cjs', "const x = require('../lib/x.js'); x.run();");
check('a new scan and a new ratchet are classified, a plain test is not (no list edit needed)', sharedGuards(['scan.test.cjs', 'ratchet.test.cjs', 'plain.test.cjs'], tmp).join() === 'scan.test.cjs,ratchet.test.cjs');
console.log(checks + ' checks' + (bad ? ', ' + bad + ' FAILED' : ''));
process.exitCode = bad ? 1 : 0;
