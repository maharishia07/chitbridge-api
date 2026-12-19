// @guard
/**
 * books-balance-one-reader.test.cjs — SPECBAL G1/G2 (the owner 29 Nov 2026, TASK-17): ONE account on ONE day reads the SAME balance on every screen.
 * Four carried figures compared: the trial balance row (GET /trial-balance, the engine's own total) · the ledger's closing_minor (unpaged and paged) · the bank sign-off's books figure
 * (books-closing.closingAsAt, the figure a sign-off is checked against, what the TB's bank line calls books_now) · the practice's cash_minor (lib/books-practice statement, which
 * reads books-store-sql.roleNetSql AS AT THE SHOP'S DAY: the month rows of every year less the lines posted after the day). Nobody sums a second time.
 * HAND (INR paise; FY from 1 Apr; the shop's day 2026-10-10): opening JV 2026-10-01 Dr 1400 Cash 1,000,000 / Cr 3000 1,000,000 (period 0) · rent 2026-10-05 Cr Cash 16,500 · rent 2026-10-08 Cr Cash 4,000
 *   → Cash on 10 Oct = 1,000,000 - 16,500 - 4,000 = 979,500 · on 6 Oct = 983,500 · on 30 Sep = 1,000,000: the opening is PERIOD 0 of the year that began 1 Apr, a balance brought forward, so a day inside that year carries it whatever date its journal bears (books-closing: "period 0 inside the opening"); the 5 and 8 Oct rents are not yet posted.
 * The practice's cash is SQL on real Postgres (it cannot run in this in-memory rig): here its text is held to the ONE reader (roleNetSql with the day bound, no hand-typed cash sum), and
 * tests/practice-sums-differential.realstack.cjs runs that same text on real Postgres (CI: old = new on every valid shop, cash 137000 by hand).
 * It must go red when a reader is bypassed: (1) the ONE closing swapped for a sentinel moves the ledger and the sign-off off the TB; (2) the practice statement with its own cash sum fails `readsTheOne`;
 * (3) roleNetSql without the day bound fails `readsTheOne` too (the all-years sum of SPECBAL G2 comes back).
 * Run: node tests/books-balance-one-reader.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * OWNER cb-accounting · CALLS lib/books-closing · lib/books-store-sql roleNetSql · lib/books-practice statement · routes/books.js GET /ledger/:account, GET /trial-balance
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { rig, counter } = require('./support/books-manual-rig.cjs');
const H = require('./support/books-harness.cjs');
const { ok, eq, done } = counter();

(async () => {
  console.log('\n══ SPECBAL — one account, one day: the trial balance, the ledger, the sign-off figure and the practice cash read ONE balance ══\n');
  const R = await rig(); if (!R) return;
  const { q, X, SHOP } = R;
  const API = H.API;
  const Closing = require(path.join(API, 'lib', 'books-closing'));
  const Sql = require(path.join(API, 'lib', 'books-store-sql'));
  const Practice = require(path.join(API, 'lib', 'books-practice'));
  const { POSITION_ROLES } = require(path.join(API, 'lib', 'cash-roles'));
  const post = async (name, p, b) => ok('(set-up) ' + name, (await q('POST', p, b)).status === 200);
  await post('opening 1 Oct', '/opening', { date: '2026-10-01', rows: [{ code: '1400', dr_minor: 1000000 }, { code: '3000', cr_minor: 1000000 }], client_ref: 'one-open' });
  await post('rent 5 Oct', '/entries', { narration: 'Rent', date: '2026-10-05', client_ref: 'one-rent', lines: [{ code: '6010', dr_minor: 16500 }, { code: '1400', cr_minor: 16500 }] });
  await post('rent 8 Oct', '/entries', { narration: 'Rent 2', date: '2026-10-08', client_ref: 'one-rent2', lines: [{ code: '6010', dr_minor: 4000 }, { code: '1400', cr_minor: 4000 }] });
  const acct = ((await q('GET', '/accounts')).body.accounts || []).find((a) => String(a.code) === '1400');
  const tb = async (day) => { const r = ((await q('GET', '/trial-balance?asOf=' + day)).body.rows || []).find((x) => String(x.code) === '1400') || {}; return (Number(r.dr_minor) || 0) - (Number(r.cr_minor) || 0); };
  const figures = async (day) => ({
    tb: await tb(day),
    ledger: (await q('GET', '/ledger/1400?from=2026-04-01&to=' + day)).body.closing_minor,
    ledgerPaged: (await q('GET', '/ledger/1400?from=2026-04-01&to=' + day + '&limit=1')).body.closing_minor,
    signoff: await Closing.closingAsAt(X.db, SHOP, acct, day, 'INR')
  });
  for (const [day, hand] of [['2026-10-10', 979500], ['2026-10-06', 983500], ['2026-09-30', 1000000]]) {
    const f = await figures(day);
    eq(day + ': trial balance row · ledger closing (unpaged, paged) · sign-off books figure = hand ' + hand, [f.tb, f.ledger, f.ledgerPaged, f.signoff], [hand, hand, hand, hand]);
  }
  /* ── the practice statement reads the ONE sum, as at the CLIENT's own shop day ($4) ─────────── */
  const NOW = '$4::date';
  const ONE = Sql.roleNetSql('$1::uuid', POSITION_ROLES, NOW);
  const cashOf = (text) => { const at = text.indexOf(') AS cash_minor'); return at < 0 ? '' : text.slice(0, at); };
  /** the statement's cash term is the shared reader's own text, bound to the day (a hand-typed cash sum, or the all-years text, is a bypass) */
  const readsTheOne = (text) => cashOf(text).endsWith('(' + ONE) && ONE.includes('h.posting_date > ' + NOW) && ONE.includes('h.period <> 0');
  const real = Practice.statement(POSITION_ROLES, false);
  ok('the practice statement\'s cash_minor is roleNetSql(roles, the CLIENT day $4), nothing else', readsTheOne(real), cashOf(real).slice(-260));
  ok('the same with the bank log on (the other statement shape)', readsTheOne(Practice.statement(POSITION_ROLES, 'end')));
  const own = real.replace(ONE, "SELECT COALESCE(sum(ab.dr_minor - ab.cr_minor), 0)::bigint FROM account_balance ab JOIN ledger_account la ON la.account_id = ab.account_id WHERE ab.entity_id = $1::uuid");
  ok('MUTATION: a practice cash with its own sum is caught', own !== real && !readsTheOne(own));
  const allYears = real.replace(ONE, Sql.roleNetSql('$1::uuid', POSITION_ROLES));
  ok('MUTATION: the all-years cash (no day bound, SPECBAL G2 as it was) is caught', allYears !== real && !readsTheOne(allYears));
  ok('no day, no clause: roleNetSql without a day is the plain month-row sum (the old text) and names no journal_line', !/journal_line/.test(Sql.roleNetSql('$1::uuid', ['cash'])) && /journal_line/.test(Sql.roleNetSql('$1::uuid', ['cash'], '$4::date')) && /fp.start_date > \$4::date/.test(Sql.roleNetSql('$1::uuid', ['cash'], '$4::date')));
  ok('the statement takes the client day, never the viewer day, for cash (no $2 inside the cash term)', !/\$2/.test(cashOf(real).slice(cashOf(real).lastIndexOf('SELECT ('))));
  ok('the roles are quoted in ALL THREE sums (a quote in a role is doubled)', (Sql.roleNetSql('$1', ["o'x"], '$2').match(/IN \('o''x'\)/g) || []).length === 6); /* 16 Dec (walk row 32): each of the three sums names the roles twice, the role ledger itself and its group's role-less ledgers (inRolesSql) */
  const src = (f) => fs.readFileSync(path.join(API, f), 'utf8');
  ok('books-practice spells no cash sum of its own (no account_balance, no sum(dr - cr) of the cash roles)', !/FROM account_balance/.test(src('lib/books-practice.js')));

  /* ── a bypassed reader moves the ledger and the sign-off off the trial balance ───────────────── */
  const realClosing = Closing.closingOf;
  Closing.closingOf = async (...a) => (await realClosing(...a)) + 1;
  const bent = await figures('2026-10-10');
  Closing.closingOf = realClosing;
  ok('MUTATION: the ONE closing off by 1 → the ledger and the sign-off figure leave the trial balance', bent.ledger !== bent.tb && bent.ledgerPaged !== bent.tb && bent.signoff !== bent.tb, JSON.stringify(bent));
  const back = await figures('2026-10-10');
  eq('restored: all four agree again at 979500', [back.tb, back.ledger, back.ledgerPaged, back.signoff], [979500, 979500, 979500, 979500]);
  R.close();
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
