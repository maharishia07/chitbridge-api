// @guard
'use strict';
/**
 * tests/w42-held-mark.test.cjs — W-42 (walk 2 Dec 2026): the owner's word "I hold the tax invoice" is KEPT (review_mark 'acc.tax_invoice', who + when) and a line carrying it leaves the "claimed with no tax invoice" flag,
 * so the BAS banner, the Day book chip and the To do (ONE flag: books-evidence.flagOf) agree.
 * OWNS      both directions: held → not flagged; no mark / another adopter's mark / a word taken back / a reversal → still flagged; only the owner on the self door may set it; any fault → the line stays flagged (fails closed).
 * CALLED BY scripts/guards.cjs · CI. Offline: a fake handle that answers the review_mark read like the table does (latest row of a subject, its class).
 * TRACE     docs/one-figure/bas-input-claim.json (the flag is the one reader of the banner's lines)
 * CARD      14-accounting/README
 */
const path = require('path');
const API = path.join(__dirname, '..');
const Evidence = require(path.join(API, 'lib', 'books-evidence')), Core = require(path.join(API, 'lib', 'review-mark')), Adopters = require(path.join(API, 'lib', 'mark-adopters')), Policies = require(path.join(API, 'lib', 'mark-policies'));
const Held = require(path.join(API, 'lib', 'books-tax-invoice-mark')), Schema = require(path.join(API, 'lib', 'schema'));
const pack = require(path.join(API, 'lib', 'country')).packFor('AU');
const fs = require('fs');
let fail = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name); };

const ctx = { pack, cur: 'AUD' };
const entry = { event_type: 'expense', doc_date: '2026-11-05', posting_date: '2026-11-05' };
const lines = [{ account_role: 'gst_paid', dr_minor: 1000 }, { account_role: 'purchases', dr_minor: 10000 }]; /* A$110.00 incl GST: above the pack's tax-invoice rule */
const ADOPTER = 'acc.tax_invoice';

/** a review_mark table: rows in write order; the read the code sends is "the latest row per subject, class clear" for ONE adopter */
const tableOf = (rows) => ({ query: async (sql, params) => {
  const latest = new Map();
  rows.filter((row) => row.adopter === params[0] && params[1].includes(row.subject_id)).forEach((row) => latest.set(row.subject_id, row));
  return { rows: [...latest.values()].filter((row) => row.class === 'clear').map((row) => ({ subject_id: row.subject_id })) };
} });

(async () => {
  Schema.hasTable = async () => true; /* the table exists in this run */
  console.log('— the flag: held leaves it, everything else keeps it —');
  ok('a claimed line with no file and no word is flagged (the starting point)', !!Evidence.flagOf(entry, lines, [], ctx, false, false));
  ok('with the owner\'s held word it is NOT flagged', Evidence.flagOf(entry, lines, [], ctx, false, true) === null);
  ok('the word does not touch a line that was not flagged for another reason (a reversal stays out of the flag either way)', Evidence.flagOf(Object.assign({}, entry, { reverses_entry_id: 'x' }), lines, [], ctx, false, false) === null);

  console.log('— the reader: person-free, latest word wins —');
  const rows = [
    { adopter: ADOPTER, subject_id: 'e1', class: 'clear' },
    { adopter: ADOPTER, subject_id: 'e2', class: 'clear' }, { adopter: ADOPTER, subject_id: 'e2', class: 'removed' }, /* the word taken back re-flags */
    { adopter: 'acc.audit', subject_id: 'e3', class: 'clear' } /* the auditor's Checked is not the owner's word */
  ];
  const set = await Core.heldAmong(tableOf(rows), ADOPTER, ['e1', 'e2', 'e3', 'e4']);
  ok('e1 (held) is exempt', set.has('e1'));
  ok('e2 (held, then taken back) is flagged again', !set.has('e2'));
  ok('e3 (another adopter\'s mark) is not the owner\'s word', !set.has('e3'));
  ok('e4 (no mark) is flagged', !set.has('e4'));
  ok('marks not switched on (no table): nobody is exempt, no fault', (await (async () => { Schema.hasTable = async () => false; const s = await Core.heldAmong(tableOf(rows), ADOPTER, ['e1']); Schema.hasTable = async () => true; return s; })()).size === 0);
  ok('an unreadable table fails closed (flagged, not exempt)', (await Core.heldAmong({ query: async () => { throw new Error('boom'); } }, ADOPTER, ['e1'])).size === 0);

  console.log('— who may say it: the owner on the self door only —');
  const adopter = Adopters.adopterOf(ADOPTER);
  const stub = { hasTable: async () => true, hasColumn: async () => true };
  ok('the adopter is on the registry and the registry check finds no fault', !!adopter && (await Adopters.checkAdopters({ [ADOPTER]: adopter }, stub)).length === 0);
  const owner = { owner: true, via: { kind: 'self', id: null, preset: null } };
  ok('the owner on the self door is admitted', Policies.answer(adopter.set, owner).ok === true);
  ok('an auditor grant is refused', Policies.answer(adopter.set, { owner: false, via: { kind: 'grant', id: 'g', preset: 'auditor' } }).ok === false);
  ok('an adviser grant is refused', Policies.answer(adopter.set, { owner: false, via: { kind: 'grant', id: 'g', preset: 'adviser' } }).ok === false);
  ok('a seat that is neither the owner nor the in-house accountant is refused', Policies.answer(adopter.set, { owner: false, inHouse: false, via: { kind: 'self', id: null, preset: null } }).ok === false);
  ok('FW4-01: the in-house accountant at the answer door is admitted', Policies.answer(adopter.set, { owner: false, inHouse: true, answerDoor: true, via: { kind: 'self', id: null, preset: null } }).ok === true);
  ok('FW4-01: the same person on a grant door is refused', Policies.answer(adopter.set, { owner: false, inHouse: true, via: { kind: 'grant', id: 'g', preset: 'adviser' } }).ok === false);
  ok('FW4-01: recordHeld asks the one policy answer, never its own owner test', /mark-policies'\)\.answer/.test(fs.readFileSync(path.join(API, 'lib', 'books-tax-invoice-mark.js'), 'utf8')) && !/ctx\.owner|ctx\.inHouse/.test(fs.readFileSync(path.join(API, 'lib', 'books-tax-invoice-mark.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));

  console.log('— the writer: a seat that is not the owner posts as before, no mark, and says so; a fault never fails the post —');
  const seat = { identity: { identity_id: 'i1', parent_entity_id: 'p1' }, body: {} };
  const said = await Held.recordHeld(seat, [{ word: 'held', out: { ok: true, entry_id: 'e9' } }]);
  ok('a seat that is not the owner: not kept, the words say the line stays flagged', said.recorded === false && /still shows as having no tax invoice/.test(said.said));
  const none = await Held.recordHeld(seat, [{ word: undefined, out: { ok: true, entry_id: 'e9' } }, { word: 'none', out: { ok: true, entry_id: 'e8' } }, { word: 'held', out: { ok: false, entry_id: 'e7' } }, { word: 'held', out: { ok: true, held: true, entry_id: 'e6' } }]);
  ok('no word, "none", a refused post and a held-for-approval post write nothing and say nothing', none.recorded === false && none.said === null);
  const ownerReq = { identity: { identity_id: 'i1' }, body: {} };
  const faulted = await Held.recordHeld(ownerReq, [{ word: 'held', out: { ok: true, entry_id: 'e9' } }]);
  ok('the owner with the store unreachable: the post stands (no throw), the line stays flagged, the words say so', faulted.recorded === false && /could not be kept/.test(faulted.said));

  console.log('— one rule at both doors (single and batch) —');
  const read = (file) => fs.readFileSync(path.join(API, file), 'utf8');
  ok('POST /events keeps the word through the one helper', /books-tax-invoice-mark'\)\.recordHeld\(req, \[\{ word: \(req\.body \|\| \{\}\)\.tax_invoice, out \}\]\)/.test(read('routes/books.js')));
  ok('POST /events/batch keeps the word through the same helper', /books-tax-invoice-mark'\)\.recordHeld/.test(read('routes/books-events-batch.js')));
  ok('the flag reads the held set once per page, in attach (no SQL in books-evidence)', /heldAmong\(handle, TAX_INVOICE_ADOPTER, entryIds\)/.test(read('lib/books-evidence.js')) && !/review_mark/.test(read('lib/books-evidence.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')));
  console.log(fail ? 'FAILED ' + fail : 'all passed');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('   FAIL ' + (err && err.stack)); process.exitCode = 1; });
