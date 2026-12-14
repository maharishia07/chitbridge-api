'use strict';
/**
 * tests/books-change-reason.realstack.cjs — ACC-210 stage 2 on a REAL Postgres: a reopen keeps its reason once, never cut, read once (docs/critique/L1-ACC-210.md). No migration is needed or touched.
 *   1 a closed year reopened with a 400-character reason: the change-log row and every month hold all 400 (the month copy used to cut at 300).
 *   2 a reason of 501 characters is REFUSED (BOOKS_BAD_REQUEST, both numbers in the words): no month row changed, no change-log row, the year still closed (a second shop); exactly 500 is kept whole.
 *   3 the year's latest event reads back the reopen's reason through the one reader (reopenReasonOf over store.yearLastEvent); a close written through closeWords carries it; after it nothing more is carried.
 *   4 a second reopen of the already-open year is refused ("is not closed"), so two reopens never stand between two closes.
 *   5 the lock trail (store.lockTrail → lockTrailOf) returns a reason that itself holds " — " whole.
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
const Reason = require(path.join(API, 'lib', 'books-reason'));
const yearPast = require(path.join(API, 'lib', 'books-year-past'));
const advice = require(path.join(API, 'lib', 'books-month-advice'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 500) : '')); } };
const RUN = 'cr' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const FY = '2026-27';

/** a shop whose year 2026-27 stands closed: twelve months and the brought-forward row, as a year close leaves them */
async function closedShop(tag) {
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id`, ['CB' + RUN + tag, 'Reason shop ' + tag + ' ' + RUN, ('cb' + RUN + tag).toLowerCase()]);
  const E = identity.identity_id;
  await withEntity(E, async (db) => {
    for (let period = 0; period <= 12; period++) {
      const start = period === 0 ? '2026-04-01' : new Date(Date.UTC(2026, 3 + period - 1, 1)).toISOString().slice(0, 10);
      const end = period === 0 ? '2026-04-01' : new Date(Date.UTC(2026, 3 + period, 0)).toISOString().slice(0, 10);
      await db.query(`INSERT INTO fiscal_period (entity_id, fiscal_year, period, start_date, end_date, status, locked_by, locked_at, reason) VALUES ($1, $2, $3, $4, $5, 'hard_locked', $1, now(), $6)`, [E, FY, period, start, end, yearPast.yearCloseReason(FY, false)]);
    }
  });
  return E;
}
const lastOf = (E) => withEntity(E, (db) => store.yearLastEvent(db, E, FY));
const monthsOf = (E) => withEntity(E, (db) => db.query(`SELECT reason FROM fiscal_period WHERE entity_id = $1 AND fiscal_year = $2 ORDER BY period`, [E, FY])).then((res) => res.rows);

async function main() {
  console.log('\n══ ACC-210 stage 2 · real Postgres ══');
  const E = await closedShop('a');

  const first = await Books.reopenYear(null, E, FY, E, 'z'.repeat(400));
  ok('1 a 400-character reason: answered ok, not cut', first.ok === true && first.reason_cut === undefined, JSON.stringify(first));
  ok('1 the change-log row holds all 400', (await lastOf(E)).new === 'open — ' + 'z'.repeat(400));
  ok('1 every month holds all 400', (await monthsOf(E)).every((row) => row.reason === 'Reopened — ' + 'z'.repeat(400)));

  const again = await Books.reopenYear(null, E, FY, E, 'a second reopen').then(() => null, (e) => e);
  ok('4 a second reopen of the open year is refused in words', !!again && /not closed/.test(again.message), again && again.message);

  const reopenReason = Reason.reopenReasonOf(await lastOf(E));
  ok('3 the one reader gives the reopen\'s reason back whole', reopenReason === 'z'.repeat(400));
  await withEntity(E, (db) => store.logChange(db, E, { by: E, table_name: 'fiscal_period', row_id: FY, field: 'year_closed', old: 'open', new: Reason.closeWords('closed again — carried to 2027-28', reopenReason) }));
  const closed = (await withEntity(E, (db) => db.query(`SELECT new FROM books_change_log WHERE entity_id = $1 AND field = 'year_closed' ORDER BY id DESC LIMIT 1`, [E]))).rows[0];
  ok('3 the new close row says "closed again" and the reason', closed.new === 'closed again — carried to 2027-28; reopened for: ' + 'z'.repeat(400));
  ok('3 after that close the latest event is a close: nothing more to carry', Reason.reopenReasonOf(await lastOf(E)) === null);

  const B = await closedShop('b');
  const logRows = () => withEntity(B, (db) => db.query(`SELECT count(*)::int AS n FROM books_change_log WHERE entity_id = $1`, [B])).then((res) => res.rows[0].n);
  const rowsBefore = await logRows();
  const refused = await Books.reopenYear(null, B, FY, B, 'y'.repeat(501)).then(() => null, (e) => e);
  ok('2 501 characters: refused with both numbers and the code a blank reason uses', !!refused && refused.code === 'BOOKS_BAD_REQUEST' && refused.message === 'The reason is 501 characters, 500 fit: shorten it.', refused && refused.message);
  ok('2 nothing was written: no change-log row, every month still closed', (await logRows()) === rowsBefore && (await monthsOf(B)).every((row) => row.reason === yearPast.yearCloseReason(FY, false)));
  const whole = await Books.reopenYear(null, B, FY, B, 'y'.repeat(500));
  ok('2 exactly 500 is kept whole', whole.ok === true && (await lastOf(B)).new === 'open — ' + 'y'.repeat(500), JSON.stringify(whole));

  await withEntity(B, (db) => store.logChange(db, B, { by: B, table_name: 'fiscal_period', row_id: FY + '/4', field: 'status', old: 'hard_locked', new: Reason.joinWords('open', 'bill 7 — the supplier — twice') }));
  const trail = await withEntity(B, (db) => store.lockTrail(db, B, FY));
  const month = advice.lockTrailOf(trail, { fiscal_year: FY, period: 4 }).pop();
  ok('5 the lock trail reason is whole', !!month && month.reason === 'bill 7 — the supplier — twice', JSON.stringify(month));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => setTimeout(() => process.exit(process.exitCode || 0), 100));
