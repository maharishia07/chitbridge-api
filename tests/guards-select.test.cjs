/**
 * tests/guards-select.test.cjs — A PR RUNS THE GUARDS ITS CHANGE REACHES, AND THE FULL LIST WHEN THE CHANGE IS CORE OR NOT UNDERSTOOD
 * OWNS      scripts/guards-select.cjs pick(): the narrowing, the invariants, and every reason it gives up and runs all.
 * CALLED BY scripts/guards.cjs (the offline list)
 * FLOW      a fake trace map and list ──▶ pick() for a mapped route, prose, a test, a core file, an unmapped file ──▶ subset or full
 * OWNER     cb-qa
 * CARD      qa/offline-guards
 */
'use strict';
const { pick, INVARIANTS } = require('../scripts/guards-select.cjs');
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
console.log(checks + ' checks' + (bad ? ', ' + bad + ' FAILED' : ''));
process.exitCode = bad ? 1 : 0;
