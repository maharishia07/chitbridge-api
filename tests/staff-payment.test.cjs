// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money
 * tests/staff-payment.test.cjs — PPL-54 part 2: lib/books-staff-payment.js judges a bank line that pays net wages or super against what is owed. No DB, no network.
 *  HAND FIGURES (HAND-FIGURES-PAYROLL-AU.md, minor units): case 1 net 99800 · super 14400; case 10 net 595523 · super 90135, paid as three transfers 258723 + 166800 + 170000.
 *  · equal posts · above owed refused · below owed ASKED (never silent) and posts only with part: true · nothing owed, an overpaid (negative) ledger and a chart without the ledger are refused
 *  · the three case-10 transfers settle the run to 0: the first two are asked, the third equals what is left and posts
 *  · the journal is Dr the payable role (from wages-owed ROLES) · Cr the paid-from ledger; the guard runs in the posting transaction under a lock, after a replay; a mutant with the gate removed fails these tests
 */
const path = require('path');
const fs = require('fs');
const Module = require('module');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '   ' + extra : '')); } };
const FILE = path.join(API, 'lib', 'books-staff-payment.js');

/** the module loaded from source text (so a mutant can be loaded the same way) */
function load(source) {
  const m = new Module(FILE, null);
  m.filename = FILE;
  m.paths = Module._nodeModulePaths(path.dirname(FILE));
  m._compile(source, FILE);
  return m.exports;
}
const SRC = fs.readFileSync(FILE, 'utf8');
const real = load(SRC);
const note = (pays, minor, part) => ({ pays, minor, part: part === true, day: '2026-07-10', cur: 'AUD' });
const verdict = (lib, owed, n) => { try { lib.judge(owed, n); return 'posts'; } catch (e) { return e.code + (e.needs ? ':' + e.needs : '') + ':' + e.owed_minor; } };

t('case 1: the net 998.00 paid in full posts', verdict(real, 99800, note('net_wages', 99800)) === 'posts');
t('case 1: the super 144.00 paid in full posts', verdict(real, 14400, note('super', 14400)) === 'posts');
t('case 1: 999.00 against 998.00 owed is refused, owed beside it', verdict(real, 99800, note('net_wages', 99900)) === 'STAFF_PAYMENT_ABOVE_OWED:99800');
t('case 1: 500.00 against 998.00 owed is ASKED, never settled silently', verdict(real, 99800, note('net_wages', 50000)) === 'STAFF_PAYMENT_NEEDS_PART:part_payment:99800');
t('case 1: the same 500.00 with part: true posts', verdict(real, 99800, note('net_wages', 50000, true)) === 'posts');
t('part: true never lets an amount above owed through', verdict(real, 99800, note('net_wages', 99900, true)).indexOf('STAFF_PAYMENT_ABOVE_OWED') === 0);
t('nothing owed (0) is refused', verdict(real, 0, note('net_wages', 100)).indexOf('STAFF_PAYMENT_NOTHING_OWED') === 0);
t('an overpaid ledger (negative) is refused and its figure is shown, not clamped', verdict(real, -1250, note('net_wages', 100)) === 'STAFF_PAYMENT_NOTHING_OWED:-1250');
t('a chart without the ledger is refused (not 0)', verdict(real, null, note('super', 100)).indexOf('STAFF_PAYMENT_NOT_APPLICABLE') === 0);

/* case 10: owed 595523, three staff paid by one transfer each: 2,587.23 + 1,668.00 + 1,700.00 */
let left = 595523;
const steps = [[258723, true], [166800, true], [170000, false]].map(([minor, part]) => {
  const first = verdict(real, left, note('net_wages', minor, false)), second = verdict(real, left, note('net_wages', minor, part));
  left -= minor;
  return first + '|' + second + '|' + left;
});
t('case 10: transfer 1 is asked, then posts as a part; left 336800', steps[0] === 'STAFF_PAYMENT_NEEDS_PART:part_payment:' + 595523 + '|posts|336800', steps[0]);
t('case 10: transfer 2 is asked, then posts as a part; left 170000', steps[1] === 'STAFF_PAYMENT_NEEDS_PART:part_payment:' + 336800 + '|posts|170000', steps[1]);
t('case 10: transfer 3 equals what is left, posts with no flag; left 0', steps[2] === 'posts|posts|0', steps[2]);
t('case 10: the super fund 901.35 in full posts', verdict(real, 90135, note('super', 90135)) === 'posts');

/* the journal */
const calls = [];
const helpers = {
  askQuestion: (words) => new Error(words), narr: (body, dflt) => dflt, sourceRef: (kind, body) => 'ev:' + kind + ':' + body.client_ref, modeOf: () => 'bank', modeAcct: () => 'bank_account',
  manual: (x, o) => { calls.push(o); return { type: 'manual', lines: o.lines, source_ref: o.source_ref, date: o.date }; }
};
const x = { cur: 'AUD', s: { country: 'AU' }, by: 'owner' }; /* the payable is the country pack's own, so the shop names its country as every real request does */
const built = real.build(x, { pays: 'net_wages', amount_minor: 99800, date: '2026-07-10', client_ref: 'bank:f-1' }, helpers);
t('the journal is Dr wages_payable 998.00 · Cr the paid-from ledger', calls[0].lines[0].account === 'wages_payable' && calls[0].lines[0].dr === 998 && calls[0].lines[1].account === 'bank_account' && calls[0].lines[1].cr === 998);
t('the super payment is Dr super_payable', (() => { calls.length = 0; real.build(x, { pays: 'super', amount_minor: 14400, date: '2026-07-10' }, helpers); return calls[0].lines[0].account === 'super_payable' && calls[0].lines[0].dr === 144; })());
t('the note the guard judges carries the pays word, the minor amount, the day and part', built.staff_payment.pays === 'net_wages' && built.staff_payment.minor === 99800 && built.staff_payment.day === '2026-07-10' && built.staff_payment.part === false);
t('fail closed: an unknown payee word and a non-boolean part are asked, nothing built', (() => {
  const bad = (b) => { try { real.build(x, Object.assign({ amount_minor: 100, date: '2026-07-10' }, b), helpers); return 'built'; } catch (e) { return 'asked'; } };
  return bad({ pays: 'tax' }) === 'asked' && bad({}) === 'asked' && bad({ pays: 'super', part: 'yes' }) === 'asked' && bad({ pays: 'super', amount_minor: 0 }) === 'asked';
})());
t('the role names come from wages-owed ROLES: this file spells neither payable role', !/'wages_payable'|'super_payable'|"wages_payable"|"super_payable"/.test(SRC));
t('the amounts are compared with the money operators, never ===', /diffMinor/.test(SRC) && /isZeroMinor/.test(SRC) && !/minor === note\.minor|owedMinor === note/.test(SRC));

/* the wiring: the guard runs inside the posting transaction, after a replay, under a lock, at the entry's own day */
const guard = fs.readFileSync(path.join(API, 'lib', 'books-event-guard.js'), 'utf8');
const bsRead = fs.readFileSync(path.join(API, 'lib', 'books-bs-read.js'), 'utf8');
t('posted() hands the staff payment to opts.before (inside the posting transaction)', /built\.staff_payment \? require\('\.\/books-staff-payment'\)\.steps\(entity, built\.staff_payment\)/.test(guard) && /const owedFirst = beforePost\(entity, note\);\s*if \(!note\.named\) return \{ before: owedFirst \};/.test(SRC)); /* the hand-off moved into steps(), which hands the same beforePost */
t('the guard takes a lock per payable before it reads what is owed (checkOwed: owedAt then judge)', /lockKeys\(handle, entity, \['staff_payment\|' \+ note\.pays\]\)\s*;\s*await checkOwed\(handle, entity, note\)/.test(SRC) && /async function checkOwed[\s\S]*owedAt\(handle, entity, note\.settings, note\.cur, note\.day\)[\s\S]*judge\(/.test(SRC));
t('what is owed is read at the entry day through the one sheet reader GET /bs uses', /async function owedAt/.test(bsRead) && /wagesOwedOf\(chart\.accounts, sheet\.liabilities, BooksLib\.packOf\(settings\)\)/.test(bsRead) && /\.\.\.wagesOwedKey\(chart\.accounts, liabilities, BooksLib\.packOf\(scope\.req\.books\)\)/.test(bsRead));
const manualSrc = fs.readFileSync(path.join(API, 'lib', 'books-manual.js'), 'utf8');
t('the kind is on POST /events and hidden from the typed-kind prompt', /staff_payment: \(x, body\) => require\('\.\/books-staff-payment'\)\.build/.test(manualSrc) && /'pay_run', 'staff_payment'\]/.test(fs.readFileSync(path.join(API, 'lib', 'books-bank-return.js'), 'utf8')));

/* the mutant: the gate removed (judge lets everything through) must fail the same verdicts */
const mutant = load(SRC.replace(/function judge\([^)]*\) \{/, 'function judge() { return;'));
t('MUTANT (gate removed): above owed is no longer refused', verdict(mutant, 99800, note('net_wages', 99900)) === 'posts');
t('MUTANT (gate removed): a part payment is no longer asked', verdict(mutant, 99800, note('net_wages', 50000)) === 'posts');
t('the real gate and the mutant differ (the tests above fail when the gate is undone)', verdict(real, 99800, note('net_wages', 99900)) !== verdict(mutant, 99800, note('net_wages', 99900)));

/* PPL-54c: POST /preview runs the SAME gate read-only: its refusal is the post's refusal (same code, same owed_minor); the owed figure comes from the one owedAt reader */
const stub = (file, exported) => { const id = path.join(API, 'lib', file); require.cache[id] = { id, filename: id, loaded: true, exports: exported }; };
let owedNow = null, locks = 0;
stub('../db/index.js', { withEntity: async (entity, work) => work({}) });
stub('books-bs-read.js', { owedAt: async () => owedNow });
stub('xact-lock.js', { lockKeys: async () => { locks++; } });
const previewVerdict = async (lib, owed, n, composed) => {
  owedNow = owed === null ? null : { wages_payable_minor: owed, super_payable_minor: owed };
  const out = { refusals: [], code: null, needs: null };
  const refused = (e) => { out.refusals.push(e.message); out.needs = e.needs || null; out.code = e.code; };
  await lib.previewGate('e', { staff_payment: n }, composed || {}, out, refused);
  return out.code ? out.code + (out.needs ? ':' + out.needs : '') + ':' + out.owed_minor : 'ok';
};
const postVerdict = async (lib, owed, n) => {
  owedNow = owed === null ? null : { wages_payable_minor: owed, super_payable_minor: owed };
  try { await lib.beforePost('e', n)({}); return 'posts'; } catch (e) { return e.code + (e.needs ? ':' + e.needs : '') + ':' + e.owed_minor; }
};
(async () => {
  const same = async (name, owed, n) => {
    const seen = await previewVerdict(real, owed, n), posted = await postVerdict(real, owed, n);
    t('PPL-54c preview = post: ' + name + ' (' + seen + ')', (seen === 'ok' ? 'posts' : seen) === posted, seen + ' vs ' + posted);
    return seen;
  };
  t('PPL-54c over owed: preview refuses, owed_minor beside it', (await same('over', 99800, note('net_wages', 99900))) === 'STAFF_PAYMENT_ABOVE_OWED:99800');
  t('PPL-54c under without part: preview asks (needs part_payment)', (await same('under, no part', 99800, note('net_wages', 50000))) === 'STAFF_PAYMENT_NEEDS_PART:part_payment:99800');
  t('PPL-54c nothing owed: preview refuses', (await same('nothing owed', 0, note('net_wages', 100))) === 'STAFF_PAYMENT_NOTHING_OWED:0');
  t('PPL-54c equal: preview ok', (await same('equal', 99800, note('net_wages', 99800))) === 'ok');
  t('PPL-54c under with part: true: preview ok', (await same('under with part', 99800, note('net_wages', 50000, true))) === 'ok');
  t('PPL-54c no payroll ledger: refused as the post does', (await same('no ledger', null, note('super', 100))).indexOf('STAFF_PAYMENT_NOT_APPLICABLE') === 0);
  t('PPL-54c a replay (composed.duplicate) is not refused by the preview', (await previewVerdict(real, 0, note('net_wages', 100), { duplicate: { entry_id: 1 } })) === 'ok');
  const plain = { refusals: [] };
  await real.previewGate('e', {}, {}, plain, () => plain.refusals.push('x'));
  t('PPL-54c a non-staff event is untouched', plain.refusals.length === 0);
  const before = locks;
  await previewVerdict(real, 0, note('net_wages', 100));
  t('PPL-54c the preview takes no lock (the post does)', locks === before && before === 6, 'locks ' + locks);
  const gone = load(SRC.replace(/function judge\([^)]*\) \{/, 'function judge() { return;'));
  t('MUTANT (gate removed): the preview lets an over-owed payment through', (await previewVerdict(gone, 99800, note('net_wages', 99900))) === 'ok');
  const callSite = fs.readFileSync(path.join(API, 'lib', 'books-manual.js'), 'utf8');
  t('POST /preview calls previewGate after the journal composed and before it is filled', /async function judgeComposed\([^\n]*\n(?:(?!\n\})[\s\S])*previewGate\(entity, built, composed, out, refused\);[^\n]*\n\}/.test(callSite) && /previewEntry\(null, entity, built\.ev\)[\s\S]*await judgeComposed\([^\n]*\n\s*return fillPreview/.test(callSite)); /* the gate moved into judgeComposed: the last judgement before the preview is filled */
  const callers = require('child_process').execSync('git grep -l "owedAt(" -- lib routes', { cwd: API, encoding: 'utf8', windowsHide: true }).split('\n').filter(Boolean).sort();
  t('owedAt is read only by books-staff-payment.js (defined in books-bs-read.js): one judge, one reader', callers.join() === 'lib/books-bs-read.js,lib/books-staff-payment.js', callers.join());
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
