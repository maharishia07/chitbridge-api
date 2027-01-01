#!/usr/bin/env node
// @type: contract
// @guard
/**
 * api-problem-books-correct.test.cjs - the API-4 proof for the three doors of routes/books-correct.js: POST /entries/:id/correct, POST /accounts/:id/rename and POST /party/:id/bills/both-real.
 *
 * OWNS      every refusal of the two doors is a Problem body; no 5xx says its cause; their success answers hold only the keys their closed schemas list; another
 *           shop's id is answered as an unknown id; and these two routes' rows of docs/contracts/api-error-tests.json and api-hardening-evidence-areas.json.
 * CALLED BY scripts/guards.cjs - CI. No database, no network: the real route file and its gates over a stand-in sign-in and database; the two writers answer from a
 *           stand-in per scene (their own rules are proved on a real database by tests/books-entry-correct.realstack.cjs and books-account-rename.realstack.cjs).
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 *
 *   node tests/api-problem-books-correct.test.cjs            check
 *   node tests/api-problem-books-correct.test.cjs --write    rewrite these routes' rows of the two proof files
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { harness, OWNER, STAFF, SHOP, sameValue, answering, SECRET_SQL } = require('./lib/problem-world.cjs');
const allowlistWorld = require('./lib/allowlist-world.cjs');
const FOREIGN = require('./lib/foreign-id-world.cjs');

const HERE = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const MOUNT = '/api/books';
const FILE = 'routes/books-correct.js';
const TESTED_FILE = path.join(HERE, 'docs', 'contracts', 'api-error-tests.json');
const EVIDENCE_FILE = path.join(HERE, 'docs', 'contracts', 'api-hardening-evidence-areas.json');
const ID = '66666666-6666-4666-8666-666666666666';
const CORRECT = 'POST ' + MOUNT + '/entries/:id/correct';
const RENAME = 'POST ' + MOUNT + '/accounts/:id/rename';
const BOTH = 'POST ' + MOUNT + '/party/:id/bills/both-real';
const URL_OF = { [CORRECT]: MOUNT + '/entries/' + ID + '/correct', [RENAME]: MOUNT + '/accounts/' + ID + '/rename', [BOTH]: MOUNT + '/party/' + ID + '/bills/both-real' };
const LINES = [{ account: '5000', dr_minor: 100 }, { account: '1000', cr_minor: 100 }];
const BODY = { [CORRECT]: { reason: 'wrong amount', client_ref: 'press-1', lines: LINES }, [RENAME]: { name: 'Rent' }, [BOTH]: { against_ref: 'INV-1', reason: 'a paper is lost' } };

/* the grant front is a stand-in put in the require cache before the route loads (the real front has its own tests) */
const front = require.resolve(path.join(HERE, 'middleware', 'books-grant'));
require.cache[front] = { id: front, filename: front, loaded: true, exports: (req, res, next) => next() };

const lab = harness({
  here: HERE,
  mounts: [MOUNT],
  routeFiles: { [MOUNT]: FILE },
  owns: (route) => route === CORRECT || route === RENAME || route === BOTH,
  inherited: (scenario, answer) => answer.status === 401 && scenario.id === 'signed-out',
  added: () => true, /* two new doors: nothing was answered before them, so nothing is frozen */
  before: () => require(path.join(HERE, 'lib', 'country-setup.js')).forget(SHOP)
});
const { check } = lab;

const stub = (value) => async () => value;
const fails = (error) => async () => { throw error; };
const coded = (code, status, words) => Object.assign(new Error(words), { code, status, words });
const books = () => require(path.join(HERE, 'lib', 'books.js'));
const refused = (words, code) => async () => { throw books().refuse(words, code); };
const ON = { country: { gate: stub(undefined) }, ledger: { settingOf: stub({ enabled: true, currency: 'AUD', country: 'AU' }) }, lines: { checkedLines: stub(LINES) }, correct: { heldSeat: stub(false) } };
const OFF = Object.assign({}, ON, { ledger: { settingOf: stub({ enabled: false }) } });
const MADE = { ok: true, reversal_no: 'JV-2', reversal_id: ID, entry_no: 'JV-3', entry_id: ID, posting_date: '2026-11-15', reopened: null };
const RENAMED = { ok: true, changed: true, account_id: ID, code: '5000', name: 'Office rent', old_name: 'Rent' };
const writer = (more) => Object.assign({}, ON, { correct: Object.assign({}, ON.correct, more) });
/* correct posts, so it takes one Idempotency-Key per attempt: every scene is its own attempt unless it says otherwise */
let attempts = 0;
const keyed = () => ({ 'idempotency-key': 'attempt-' + ++attempts });
const X = (id, route, status, patch, more) => Object.assign({ id, route, expect: status, url: URL_OF[route], body: BODY[route], setup: {}, headers: keyed(), patch }, more);

/* two look-alike bills of one supplier, held for one shop only: the marks and the party rows the real "both are real" writer reads */
const MARKS = [{ ref: 'INV-1', number_key: 'inv1', ordinal: 1, printed: 'INV1' }, { ref: 'INV-2', number_key: 'inv1', ordinal: 2, printed: 'INV1' }];
const PARTY_ROWS = MARKS.map((mark, at) => ({ item_id: 'item-' + at, entry_id: ID, party_id: ID, account_id: ID, side: 'supplier', ref: mark.ref, against_ref: mark.ref, ref_kind: 'bill', kind: 'bill', amount_minor: 5000, pending_minor: 5000, currency: 'AUD', doc_date: '2026-11-01', status: 'open' }));
const twinRows = (sql, params) => {
  if (String((params || [])[0]) !== SHOP) return null;
  if (/FROM supplier_bill_twin WHERE/.test(sql)) return { rows: MARKS, rowCount: MARKS.length };
  return /FROM party_item/.test(sql) ? { rows: PARTY_ROWS, rowCount: PARTY_ROWS.length } : null;
};
const TWINS = Object.assign({ schema: { hasTable: stub(true) } }, ON);
const WITH_BILLS = { setup: { sqlRows: twinRows } };

const EXTRAS = [
  X('both-real', BOTH, 200, TWINS, WITH_BILLS),
  X('not-asked-about', BOTH, 404, TWINS),
  X('paper-missing-no-reason', BOTH, 409, TWINS, Object.assign({ body: { against_ref: 'INV-1' } }, WITH_BILLS)),
  X('no-reference', BOTH, 422, ON, { body: {} }),
  X('writer-fails', BOTH, 500, Object.assign({}, TWINS, { schema: { hasTable: fails(new Error(SECRET_SQL)) } })),
  X('ledger-off', BOTH, 404, OFF),
  X('made', CORRECT, 200, writer({ correct: stub(MADE) })),
  X('pressed-again', CORRECT, 200, writer({ correct: stub(Object.assign({ duplicate: true }, MADE)) })),
  X('blank-reason', CORRECT, 400, writer({ correct: stub(MADE) }), { body: Object.assign({}, BODY[CORRECT], { reason: '   ' }) }),
  X('no-reason', CORRECT, 422, ON, { body: { client_ref: 'press-1', lines: LINES } }),
  X('no-client-ref', CORRECT, 422, ON, { body: { reason: 'wrong amount', lines: LINES } }),
  X('no-lines', CORRECT, 422, ON, { body: { reason: 'wrong amount', client_ref: 'press-1' } }),
  X('unknown-key', CORRECT, 422, ON, { body: Object.assign({ surprise: 1 }, BODY[CORRECT]) }),
  X('owner-approves-here', CORRECT, 403, writer({ heldSeat: stub(true) })),
  X('unknown-entry', CORRECT, 404, writer({ correct: refused('No such entry.', 'BOOKS_NOT_FOUND') })),
  X('corrected-already', CORRECT, 409, writer({ correct: fails(coded('ALREADY_REVERSED', 409, 'This entry was already corrected. Correct that one. Nothing was changed.')) })),
  X('month-signed-off', CORRECT, 409, writer({ correct: fails(coded('ENTRY_MONTH_SIGNED_OFF', 409, 'The bank statement is signed off, so the entry was not changed.')) })),
  X('writer-fails', CORRECT, 500, writer({ correct: fails(new Error(SECRET_SQL)) })),
  X('ledger-off', CORRECT, 404, OFF),
  X('no-key', CORRECT, 422, ON, { headers: {} }),
  X('attempt-still-running', CORRECT, 409, ON, { setup: { sqlRows: answering(/FROM idempotency_key/, [{ state: 'in_progress', req_hash: null, expired: false }]) } }),
  X('renamed', RENAME, 200, Object.assign({}, ON, { rename: { rename: stub(RENAMED) } })),
  X('no-name', RENAME, 422, ON, { body: {} }),
  X('unknown-key', RENAME, 422, ON, { body: { name: 'Rent', code: '1' } }),
  X('name-taken', RENAME, 422, Object.assign({}, ON, { rename: { rename: refused('Ledger 5001 already has the name "Rent". Choose another name. Nothing was changed.') } })),
  X('unknown-ledger', RENAME, 404, Object.assign({}, ON, { rename: { rename: refused('No such ledger.', 'BOOKS_NOT_FOUND') } })),
  X('recorded-meanwhile', RENAME, 409, Object.assign({}, ON, { rename: { rename: fails(Object.assign(new Error('duplicate key'), { code: '23505' })) } })),
  X('writer-fails', RENAME, 500, Object.assign({}, ON, { rename: { rename: fails(new Error(SECRET_SQL)) } })),
  X('ledger-off', RENAME, 404, OFF)
];
const WORLDS = [
  { id: 'signed-out', setup: { realAuth: true } },
  { id: 'a-key-asks', setup: { asKey: true } },
  { id: 'staff-asks', setup: { who: STAFF } },
  { id: 'bad-id', setup: {} },
  { id: 'db-fails', setup: { db: 'fail' } }
];
/* a generic world that passes the sign-in carries a whole body, so what answers is the door itself */
const whole = (scenario) => (scenario.extra ? scenario : Object.assign({}, scenario, { body: BODY[scenario.route], headers: keyed() }, scenario.id === 'db-fails' ? {} : { patch: ON }, scenario.id === 'bad-id' ? { badId: true } : {}));

/* another shop's id (S35): the REAL writers read a stand-in table that holds the row only for the shop that owns it */
const STRANGER = Object.assign({}, OWNER, { identity_id: '12121212-1212-4212-8212-121212121212', display_name: 'Shop B' });
const ROWS = {
  [CORRECT]: [/FROM journal_entry WHERE entity_id = \$1 AND entry_id = \$2/, { entry_id: ID, entry_no: 'OP-1', is_opening: true, posting_date: '2026-11-01' }],
  [RENAME]: [/FROM ledger_account/, { account_id: ID, code: '5000', account_code: '5000', name: 'Rent', active: true, is_group: false, type: 'expense', nature: 'expense' }]
};
const playFor = (port, route, modules) => async (who, planted) => {
  const [pattern, row] = ROWS[route] || [];
  const one = (sql, params) => (String((params || [])[0]) === SHOP && pattern.test(sql) ? { rows: [row], rowCount: 1 } : null);
  const sqlRows = (sql, params) => (planted ? (route === BOTH ? twinRows : one)(sql, params) : null);
  Object.assign(lab.world, { realAuth: false, who: who === 'owner' ? OWNER : STRANGER, asKey: false, db: 'ok', sqlRows, jsonThrows: false });
  const real = { country: ON.country, ledger: ON.ledger, lines: ON.lines, correct: ON.correct, schema: TWINS.schema };
  const undo = Object.keys(real).flatMap((name) => Object.keys(real[name]).map((fn) => { const held = [modules()[name], fn, modules()[name][fn]]; modules()[name][fn] = real[name][fn]; return held; }));
  require(path.join(HERE, 'lib', 'country-setup.js')).forget(SHOP);
  const answer = await lab.send(port, 'POST', URL_OF[route], BODY[route], undefined, keyed());
  undo.forEach(([owner, fn, original]) => (owner[fn] = original));
  return answer;
};

(async () => {
  lab.installStubs();
  const router = require(path.join(HERE, FILE));
  const modules = () => ({
    country: require(path.join(HERE, 'lib', 'country-setup.js')),
    ledger: books(),
    lines: require(path.join(HERE, 'lib', 'books-manual-tax-ledger.js')),
    correct: require(path.join(HERE, 'lib', 'books-correct.js')),
    rename: require(path.join(HERE, 'lib', 'books-account-rename.js')),
    schema: require(path.join(HERE, 'lib', 'schema.js'))
  });
  const routes = lab.routesOf(router, MOUNT);
  check('the router holds the three doors and no other', sameValue(Object.keys(routes).sort(), [RENAME, CORRECT, 'POST ' + MOUNT + '/party/:id/bills/both-real'].sort()), Object.keys(routes));
  const server = lab.appOf([{ mount: MOUNT, router }]).listen(0);
  const contract = require(path.join(HERE, 'lib', 'books-contract.js'));
  const mine = Object.fromEntries([CORRECT, RENAME, BOTH].map((key) => [key, contract.OPERATIONS[key]]));
  const allowed = contract.allowedStatuses();
  const recording = {};
  const scenarios = lab.scenariosOf(routes, WORLDS, EXTRAS, { id: ID }).map(whole);
  const tested = await lab.checkRoutes(server.address().port, scenarios, recording, allowed, modules);

  const foreign = FOREIGN.recorder();
  const failures = await FOREIGN.runCases([CORRECT, RENAME, BOTH].map((route) => ({ route, play: playFor(server.address().port, route, modules) })), foreign.record);
  check("another shop's entry or ledger id is answered exactly as an unknown one, a 404", failures.length === 0, failures);
  check('a caller who is not signed in is refused with 401 on both doors', Object.keys(recording).filter((key) => key.endsWith('|signed-out')).every((key) => recording[key].status === 401));

  const proved = allowlistWorld.checkAllowList(recording, mine, check);
  const coverage = lab.coverageOf(tested);
  const onDisk = JSON.parse(fs.readFileSync(TESTED_FILE, 'utf8'));
  const own = Object.fromEntries(Object.keys(onDisk).filter(lab.mine).sort().map((route) => [route, onDisk[route]]));
  if (lab.argv.includes('--write')) {
    const merged = Object.assign({}, onDisk, coverage);
    fs.writeFileSync(TESTED_FILE, JSON.stringify(Object.fromEntries(Object.keys(merged).sort().map((route) => [route, merged[route]])), null, 1) + '\n');
    allowlistWorld.writeEvidence(EVIDENCE_FILE, lab.mine, proved);
    FOREIGN.writeEvidence(EVIDENCE_FILE, lab.mine, foreign.proved());
  } else {
    check('docs/contracts/api-error-tests.json lists exactly the statuses these scenes cover for the three doors', sameValue(own, coverage), { onDisk: own, covered: coverage });
    check('docs/contracts/api-hardening-evidence-areas.json says foreign_id_404 for exactly the doors that held here', sameValue(FOREIGN.evidenceOf(EVIDENCE_FILE, lab.mine), foreign.proved()), foreign.proved());
    check('docs/contracts/api-hardening-evidence-areas.json says output_allowlist for exactly the doors whose success answers held here', sameValue(allowlistWorld.evidenceOf(EVIDENCE_FILE, lab.mine), proved), proved);
  }
  console.log('\n  ' + lab.count.passed + ' checks, ' + lab.count.failed + ' failed');
  server.close();
  process.exitCode = lab.count.failed ? 1 : 0;
})().catch((failure) => {
  console.log('  FAIL  the test itself failed: ' + (failure && failure.stack ? failure.stack.split('\n').slice(0, 3).join(' | ') : failure));
  process.exitCode = 1;
});
