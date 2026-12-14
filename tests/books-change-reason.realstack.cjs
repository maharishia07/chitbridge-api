'use strict';
/**
 * tests/books-change-reason.realstack.cjs — ACC-210 on a REAL Postgres: a reopen keeps its reason once, never cut, read once (docs/critique/L1-ACC-210.md). No migration is needed or touched.
 *
 * THE SHOP IS MADE THE WAY REAL FILES THAT PASS MAKE IT: tests/set86-country-setup-merge.realstack.cjs (the cb_app seed and the real Country-setup door CS.save) and
 * tests/books-tb-compare.realstack.cjs (saveSetting, then the real Books.enable door on the shop's own clock): an identities row, Country setup said (India, INR, April year, NOT tax registered: the
 * no-tax shop, so no return gate), the books_setting row, Books.enable. Then every month is locked through the real Books.setPeriod and the year is CLOSED for real with Books.closeYear.
 * What the close and the reopen need, read from the code (lib/books.js yearState · closeYear · lib/books-year-waits.js · lib/period.js yearClose · lib/books-year-reopen.js):
 *   · the country, money and year start known (else NO_COUNTRY 422): Country setup and the books_setting row, both said above
 *   · the shop's day PAST the year's last day (year_not_ended, lib/books-year-waits.js): the year closed here is 2024-25 and the shop clock (lib/shop-clock) is set to 10 May 2025. 2026-27 cannot be
 *     closed today (14 Dec 2026): it ends on 31 Mar 2027, and the rule that decides is year_not_ended
 *   · every month locked (months_open) · Suspense nil · trial balance balanced (an empty ledger is both) · no earlier year open (previous_year_open: the books hold none)
 *   · no depreciation owed and no asset without a method (none seeded) · no tax return gate (India's returns are not read from the books: returnGateApplies is false)
 *   · for the reopen: the year closed, the newest closed year (no later hard-locked year), a reason of 1 to 500 characters
 * What it proves:
 *   0 the shop is made through the real doors and the year really closes (the named refusals are printed when it does not)
 *   1 a closed year reopened with a 400-character reason: the change-log row and every month hold all 400 (the month copy used to cut at 300).
 *   2 a reason of 501 characters is REFUSED (BOOKS_BAD_REQUEST, both numbers in the words): no month row changed, no change-log row, the year still closed (a second shop); exactly 500 is kept whole.
 *   3 CLOSE, REOPEN WITH A REASON, CLOSE AGAIN through Books.closeYear: the first close row stays word for word; the second says "closed again" and the reopen's reason.
 *   4 a second reopen of the already-open year is refused ("is not closed"), so two reopens never stand between two closes.
 *   5 the lock trail (store.lockTrail → lockTrailOf) returns a reason that itself holds " — " whole.
 * The last line fails when fewer checks than EXPECTED ran: a run where nothing ran cannot say "0 failed".
 * Written red first on the laptop, NOT RUN there. Run: DATABASE_URL=postgres://cb_app:...@db:5432/<scratch> node tests/books-change-reason.realstack.cjs
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
const path = require('path');
const API = path.join(__dirname, '..');
const { query, withEntity } = require(path.join(API, 'db'));
const store = require(path.join(API, 'lib', 'books-store'));
const Books = require(path.join(API, 'lib', 'books'));
const CS = require(path.join(API, 'lib', 'country-setup'));
const CLOCK = require(path.join(API, 'lib', 'shop-clock'));
const Reason = require(path.join(API, 'lib', 'books-reason'));
const yearPast = require(path.join(API, 'lib', 'books-year-past'));
const advice = require(path.join(API, 'lib', 'books-month-advice'));

const EXPECTED = 21; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 500) : '')); } };
const RUN = 'cr' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const FY = '2024-25'; /* ended on 31 Mar 2025: closable once the shop clock stands after it */
const made = [];

/** a shop whose books are on and whose year 2024-25 has been CLOSED THROUGH THE REAL DOORS (no hand-inserted fiscal_period row) */
async function closedShop(tag) {
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id`, ['CB' + RUN + tag, 'Reason shop ' + tag + ' ' + RUN, ('cb' + RUN + tag).toLowerCase()]);
  const E = identity.identity_id;
  made.push(E);
  CLOCK.set('2024-04-02T05:00:00Z'); /* the books open in 2024-25 */
  await withEntity(E, (h) => CS.save(h, E, { country: 'IN', currency: 'INR', fy_start_month: 4, tax: { registered: false, number: null, scheme: null } }, E)); /* Country setup, the real door */
  await withEntity(E, (h) => store.saveSetting(h, E, { enabled: false, country: 'IN', fy_start_month: 4, functional_currency: 'INR' }));
  const on = await Books.enable(null, E, { today: '2024-04-02' });
  CLOCK.set('2025-05-10T05:00:00Z'); /* the shop's day is past 31 Mar 2025: the year has ended */
  for (let period = 1; period <= 12; period++) await Books.setPeriod(null, E, FY, period, 'soft_locked', E, 'month ' + period + ' checked');
  const closed = await Books.closeYear(null, E, FY, E, {});
  return { E, on, closed };
}
const logRows = (E) => withEntity(E, (db) => db.query(`SELECT count(*)::int AS n FROM books_change_log WHERE entity_id = $1`, [E])).then((res) => res.rows[0].n);
const closeRows = (E) => withEntity(E, (db) => db.query(`SELECT new FROM books_change_log WHERE entity_id = $1 AND field = 'year_closed' AND row_id = $2 ORDER BY id`, [E, FY])).then((res) => res.rows.map((row) => row.new));
const lastOf = (E) => withEntity(E, (db) => store.yearLastEvent(db, E, FY));
const monthsOf = (E) => withEntity(E, (db) => db.query(`SELECT reason, status FROM fiscal_period WHERE entity_id = $1 AND fiscal_year = $2 ORDER BY period`, [E, FY])).then((res) => res.rows);

async function main() {
  console.log('\n══ ACC-210 · real Postgres · real close, reopen, close again ══');
  const shop = await closedShop('a');
  const E = shop.E;
  ok('0 the books are on (Books.enable answered ok, year ' + FY + ')', shop.on.ok === true && shop.on.fiscal_year === FY, JSON.stringify(shop.on));
  ok('0 the year closes for real: Books.closeYear ok (its named refusals are printed when not)', shop.closed.ok === true && shop.closed.duplicate !== true, JSON.stringify(shop.closed.refusals || shop.closed));
  const firstClose = (await closeRows(E))[0];
  ok('3 the FIRST close row is "closed — carried to 2025-26" (no reopen before it, nothing added)', firstClose === 'closed — carried to 2025-26', firstClose);
  ok('0 every month stands hard_locked after the real close', (await monthsOf(E)).length === 13 && (await monthsOf(E)).every((row) => row.status === 'hard_locked'), JSON.stringify(await monthsOf(E)));

  const first = await Books.reopenYear(null, E, FY, E, 'z'.repeat(400));
  ok('1 a 400-character reason: answered ok with the three keys only (no reason_cut)', first.ok === true && JSON.stringify(Object.keys(first).filter((key) => key !== 'tax_locked')) === JSON.stringify(['ok', 'fiscal_year', 'reopened']), JSON.stringify(first));
  ok('1 the change-log row holds all 400', (await lastOf(E)).new === 'open — ' + 'z'.repeat(400));
  ok('1 every month holds all 400', (await monthsOf(E)).every((row) => row.reason === 'Reopened — ' + 'z'.repeat(400)));

  const again = await Books.reopenYear(null, E, FY, E, 'a second reopen').then(() => null, (e) => e);
  ok('4 a second reopen of the open year is refused in words', !!again && /not closed/.test(again.message), again && again.message);

  ok('3 the one reader gives the reopen\'s reason back whole', Reason.reopenReasonOf(await lastOf(E)) === 'z'.repeat(400));
  const secondClosed = await Books.closeYear(null, E, FY, E, {});
  ok('3 the year closes AGAIN through Books.closeYear (the months re-lock; a reopened year may close with its months open)', secondClosed.ok === true && secondClosed.duplicate !== true, JSON.stringify(secondClosed.refusals || secondClosed));
  const rows = await closeRows(E);
  ok('3 two close rows now stand', rows.length === 2, JSON.stringify(rows));
  ok('3 the first close row stays word for word as it was', rows[0] === firstClose, rows[0]);
  ok('3 the second says "closed again" and the reopen\'s reason', rows[1] === 'closed again — carried to 2025-26; reopened for: ' + 'z'.repeat(400), rows[1]);
  ok('3 after that close the latest event is a close: nothing more to carry', Reason.reopenReasonOf(await lastOf(E)) === null);
  ok('3 every month stands hard_locked again, with the close\'s own words', (await monthsOf(E)).every((row) => row.status === 'hard_locked' && row.reason === yearPast.yearCloseReason(FY, false)), JSON.stringify((await monthsOf(E)).slice(0, 2)));

  const B = (await closedShop('b')).E;
  const rowsBefore = await logRows(B);
  const monthsBefore = JSON.stringify(await monthsOf(B));
  const refused = await Books.reopenYear(null, B, FY, B, 'y'.repeat(501)).then(() => null, (e) => e);
  ok('2 501 characters: refused with both numbers and the code a blank reason uses', !!refused && refused.code === 'BOOKS_BAD_REQUEST' && refused.message === 'The reason is 501 characters, 500 fit: shorten it.', refused && refused.message);
  ok('2 nothing was written: no change-log row', (await logRows(B)) === rowsBefore);
  ok('2 every month row is exactly as it was, still hard_locked: the year stays closed', JSON.stringify(await monthsOf(B)) === monthsBefore && (await monthsOf(B)).every((row) => row.status === 'hard_locked'));
  const spaced = await Books.reopenYear(null, B, FY, B, '  ' + 'y'.repeat(501) + '  ').then(() => null, (e) => e);
  ok('2 501 with spaces around is refused too (counted after the trim), still nothing written', !!spaced && spaced.message === 'The reason is 501 characters, 500 fit: shorten it.' && (await logRows(B)) === rowsBefore);
  const whole = await Books.reopenYear(null, B, FY, B, '  ' + 'y'.repeat(500) + '  ');
  ok('2 exactly 500 (spaces around it do not count) is kept whole', whole.ok === true && (await lastOf(B)).new === 'open — ' + 'y'.repeat(500), JSON.stringify(whole));

  await withEntity(B, (db) => store.logChange(db, B, { by: B, table_name: 'fiscal_period', row_id: FY + '/4', field: 'status', old: 'hard_locked', new: Reason.joinWords('open', 'bill 7 — the supplier — twice') }));
  const trail = await withEntity(B, (db) => store.lockTrail(db, B, FY));
  const month = advice.lockTrailOf(trail, { fiscal_year: FY, period: 4 }).pop();
  ok('5 the lock trail reason is whole', !!month && month.reason === 'bill 7 — the supplier — twice', JSON.stringify(month));

  for (const id of made) { try { await query('DELETE FROM identities WHERE identity_id = $1', [id]); } catch (e) { console.log('  cleanup identity: ' + e.message); } }
  CLOCK.reset();
  console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + EXPECTED + ' expected');
  const short = pass + fail < EXPECTED;
  if (short) console.log('FAIL: only ' + (pass + fail) + ' of ' + EXPECTED + ' checks ran: that is a failure, not a pass');
  process.exitCode = fail || short ? 1 : 0;
}
main().catch((e) => { console.log('  FAIL crashed before the checks finished: ' + ((e && e.stack) || e)); console.log('\n' + pass + ' passed, ' + (fail + 1) + ' failed, ' + EXPECTED + ' expected'); process.exitCode = 1; });
