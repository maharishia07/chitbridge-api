// @guard
/**
 * books-tb-series.test.cjs — ACC-471: GET /trial-balance ?compare= none · month_before · last_year · trend12 · side12 · quarters, and rise_good per line.
 * Through real Express over the in-memory ledger (an AU shop, books begin 2 Jul 2025, year from 1 Jul). The sale helper takes whole dollars, so A$10,000 + GST 1,000 = cash 1,100,000 minor:
 *   T1 2025-08-10 sale 10,000 + GST 1,000   T4 2026-07-01 sale 2,000 + GST 200 (the first day of the new year)   T2 2026-08-10 sale 15,000 + GST 1,500, REVERSED 2026-09-10   T3 2026-09-05 sale 500 + GST 50
 * Hand (net = debit less credit; the year's sales close to equity at 1 July, so a P&L line starts the new year at nil):
 *   cash  at 2026-06-30 +1,100,000 · at 2026-07-31 +1,320,000 · at 2026-09-20 +1,375,000 (T2 and its reversal cancel)     sales at 2026-06-30 -1,000,000 · at 2026-07-31 -200,000 (the year start)
 * The proof that matters: every series entry (totals and each account's net) equals the trial balance of THAT day read alone — two carried figures compared, never recomputed.
 * Run: node tests/books-tb-series.test.cjs   (CI or a SIT box; never the laptop)
 */
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const H = require('./support/books-harness.cjs');
const Tb = require('../lib/books-tb-series');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));
const AU = 'aaaaaaaa-8888-4111-8111-111111111111';
const authStub = Object.assign((req, res, next) => { req.identity = { identity_id: AU, identity_type: 'entity', display_name: 'Bondi Grocer' }; next(); }, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id });
const call = (port, p) => new Promise((done) => { http.get({ host: '127.0.0.1', port, path: p }, (res) => { let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) { j = { raw }; } done({ status: res.statusCode, body: j }); }); }); });

/* the rise_good table: a pure guard — every nature the chart can hold has an answer, and the sign is pinned (income up = good, a cost up = bad) */
eq('rise_good by nature on its normal side: asset +1, income +1, expense -1, liability -1, equity 0', [['asset', 5000], ['income', -5000], ['expense', 5000], ['liability', -5000], ['equity', -5000]].map(([nature, net]) => Tb.riseGoodOf(nature, net)), [1, 1, -1, -1, 0]);
eq('a contra is neutral: sales returns (a debit balance in income) 0, accumulated depreciation (a credit balance in assets) 0, a debit balance in a liability 0', [Tb.riseGoodOf('income', 232273), Tb.riseGoodOf('asset', -90000), Tb.riseGoodOf('liability', 100)], [0, 0, 0]);
eq('a cost with a credit balance (a refund) is neutral too; a nil balance takes its nature', [Tb.riseGoodOf('expense', -100), Tb.riseGoodOf('income', 0), Tb.riseGoodOf('expense', 0)], [0, 1, -1]);
eq('a nature the table does not hold is neutral, never guessed', [Tb.riseGoodOf('mystery', 5), Tb.riseGoodOf(undefined, 5), Tb.riseGoodOf('constructor', 5)], [0, 0, 0]);
/* 13 Dec: each line says its own side (direction) and whether it moved (moved), once, on the server (sideKeysOf); the web's tb-change.js sideOf was the first reader. A nil balance takes the side it sat on at the earlier day. */
eq('sideKeysOf: debit side +1, credit side -1, a nil balance takes the earlier day side (prior -500 -> -1, +5 -> +1), nothing at all -> 0', [{ debit_minor: 900, credit_minor: 100 }, { debit_minor: 100, credit_minor: 900 }, { debit_minor: 0, credit_minor: 0, prior_net_minor: -500 }, { debit_minor: 70, credit_minor: 70, prior_net_minor: 5 }, { debit_minor: 0, credit_minor: 0 }].map((item) => Tb.sideKeysOf(item).direction), [1, -1, -1, 1, 0]);
eq('sideKeysOf: moved is change_minor not nil; absent, null and 0 are not moved', [{ change_minor: -1595000 }, { change_minor: 1 }, { change_minor: 0 }, { change_minor: null }, {}].map((item) => Tb.sideKeysOf(item).moved), [true, true, false, false, false]);
eq('compare kinds: absent = last_year; a word not listed = null', [Tb.compareKindOf(undefined), Tb.compareKindOf('none'), Tb.compareKindOf('trend12'), Tb.compareKindOf('weekly')], ['last_year', 'none', 'trend12', null]);

(async () => {
  const X = H.load({ auth: authStub });
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
  X.T.identities.push({ identity_id: AU, gstn: '12345679016', display_name: 'Bondi Grocer', country: 'AU', policy_flags: { gst_registration: 'regular' } });
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0); const port = srv.address().port;
  const CLOCK = require(path.join(H.API, 'lib', 'shop-clock')); const setDay = (day) => CLOCK.set(day + 'T02:00:00Z');
  const sale = async (date, taxable, gst, ref) => { setDay(date); const r = await X.B.postEntry(X.db, AU, { type: 'walkin_day', ref, date, currency: 'AUD', modes: { cash: taxable + gst }, by_rate: [{ rate: 10, taxable, gst }] }); if (!r || r.ok === false) throw new Error('post ' + ref + ' ' + JSON.stringify(r)); return r; };
  setDay('2025-07-02');
  await X.store.saveSetting(X.db, AU, { enabled: false, country: 'AU' });
  await new Promise((done) => http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => { res.resume(); res.on('end', done); }).end('{}'));
  X.T.setting.get(AU).enabled_at = '2025-07-02T02:00:00.000Z';
  await sale('2025-08-10', 10000, 1000, 'T1');
  await sale('2026-07-01', 2000, 200, 'T4');
  const t2 = await sale('2026-08-10', 15000, 1500, 'T2');
  await sale('2026-09-05', 500, 50, 'T3');
  setDay('2026-09-10');
  await X.B.reverseEntry(X.db, AU, t2.entry_id || (t2.entry && t2.entry.entry_id), { reason: 'test reversal', date: '2026-09-10' });
  setDay('2026-09-20');
  const by = (body, name) => (body.rows || []).find((r) => new RegExp(name, 'i').test(r.name));

  /* the window crosses the year start (1 Jul 2026), holds a reversal, and ends mid-month */
  const asOf = '2026-09-20';
  const trend = await call(port, '/api/books/trial-balance?compare=trend12&asOf=' + asOf);
  ok('trend12 → 200 with a series of 12 days, oldest first, the last one asOf itself', trend.status === 200 && trend.body.series.length === 12 && trend.body.series[11].as_at === asOf && trend.body.series[0].as_at === '2025-10-31', JSON.stringify(trend.body.series && trend.body.series.map((s) => s.as_at)));
  eq('the days are month ends (the pack\'s months) then asOf', trend.body.series.map((s) => s.as_at), ['2025-10-31', '2025-11-30', '2025-12-31', '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31', asOf]);
  let same = true, why = '';
  for (let at = 0; at < 12; at++) {
    const day = trend.body.series[at].as_at, alone = await X.B.trialBalance(X.db, AU, day);
    const totalsOk = trend.body.series[at].total_dr_minor === alone.total_dr_minor && trend.body.series[at].total_cr_minor === alone.total_cr_minor && trend.body.series[at].balanced === alone.balanced;
    const netsOk = trend.body.rows.every((row) => { const one = alone.rows.find((item) => String(item.code) === String(row.code)); return row.months_minor[at] === (one ? one.debit_minor - one.credit_minor : 0); });
    if (!totalsOk || !netsOk) { same = false; why += ' ' + day; }
  }
  ok('every series entry (totals and each account\'s net) equals the trial balance of that day read alone', same, 'differs at' + why);
  ok('the last entry is the answer\'s own as-at figure: series total = total_dr_minor, each months_minor[11] = net_minor', trend.body.series[11].total_dr_minor === trend.body.total_dr_minor && trend.body.rows.every((r) => r.months_minor[11] === r.net_minor), '');
  const cash = by(trend.body, 'cash'), sales = by(trend.body, 'sales');
  eq('hand: cash at 2026-06-30 / 2026-07-31 / 2026-09-20 = +1,100,000 / +1,320,000 / +1,375,000 (the reversed sale cancels)', cash && [cash.months_minor[8], cash.months_minor[9], cash.months_minor[11]], [1100000, 1320000, 1375000]);
  eq('hand: sales at 2026-06-30 = -1,000,000 and at 2026-07-31 = -200,000 (the new year starts at nil)', sales && [sales.months_minor[8], sales.months_minor[9]], [-1000000, -200000]);
  eq('rise_good: cash +1, sales +1, GST (a liability) -1', [cash.rise_good, sales.rise_good, by(trend.body, 'gst|tax').rise_good], [1, 1, -1]);
  eq('trend12 and side12 are one payload', (await call(port, '/api/books/trial-balance?compare=side12&asOf=' + asOf)).body, trend.body);
  ok('trend12 draws no one-day comparison (no prior keys) and names the months read', trend.body.rows.every((r) => !('prior_net_minor' in r)) && trend.body.compare && trend.body.compare.how === 'months', JSON.stringify(trend.body.compare));

  /* a window that starts before the books: those days are null, never 0 */
  const early = await call(port, '/api/books/trial-balance?compare=trend12&asOf=2025-12-15');
  ok('days before the books began: { before_books: true } and null nets', early.body.series[0].before_books === true && early.body.rows.every((r) => r.months_minor[0] === null && typeof r.months_minor[11] === 'number'), JSON.stringify(early.body.series.slice(0, 2)));

  /* compare absent = last_year = today's answer, plus rise_good only */
  const absent = await call(port, '/api/books/trial-balance?asOf=' + asOf), lastYear = await call(port, '/api/books/trial-balance?compare=last_year&asOf=' + asOf);
  eq('compare absent equals last_year', absent.body, lastYear.body);
  ok('compare absent: how year, prior keys present, no series, no months_minor', absent.body.compare && absent.body.compare.how === 'year' && !('series' in absent.body) && absent.body.rows.every((r) => 'prior_net_minor' in r && !('months_minor' in r) && 'rise_good' in r), JSON.stringify(absent.body.compare));
  const month = await call(port, '/api/books/trial-balance?compare=month_before&asOf=' + asOf);
  const cashMonth = by(month.body, 'cash');
  eq('month_before: compare names 2026-08-20; cash now +1,375,000 vs +1,320,000 + T2 (1,650,000) = +2,970,000', [month.body.compare, cashMonth.net_minor, cashMonth.prior_net_minor], [{ how: 'month', as_at: '2026-08-20' }, 1375000, 2970000]);
  /* hand: cash 1,375,000 now against 2,970,000 a month before -> a debit balance that moved (-1,595,000); sales is a credit balance that moved */
  eq('direction and moved on the month_before rows: cash +1 moved, sales -1 moved', [cashMonth.direction, cashMonth.moved, by(month.body, 'sales').direction, by(month.body, 'sales').moved], [1, true, -1, true]);
  ok('every row: moved = its change_minor is not nil, and direction follows the sign of net_minor when the balance is not nil', month.body.rows.every((r) => r.moved === (Number(r.change_minor || 0) !== 0) && (r.net_minor === 0 || r.direction === Math.sign(r.net_minor))), JSON.stringify(month.body.rows.map((r) => [r.code, r.direction, r.moved, r.net_minor, r.change_minor])));
  const none = await call(port, '/api/books/trial-balance?compare=none&asOf=' + asOf);
  ok('none: no earlier day was read, so no row moved, and every row still says its side', none.body.rows.every((r) => r.moved === false && [1, -1, 0].includes(r.direction)), JSON.stringify(none.body.rows.slice(0, 3)));
  ok('none: no earlier read, compare null, no prior keys', none.body.compare === null && none.body.rows.every((r) => !('prior_net_minor' in r)), JSON.stringify(none.body.compare));
  const bad = await call(port, '/api/books/trial-balance?compare=weekly&asOf=' + asOf);
  ok('an unknown compare is refused in words with its code', bad.status === 400 && bad.body.code === 'COMPARE_UNKNOWN', JSON.stringify([bad.status, bad.body.code]));

  /* W6-26 compare=quarters: the 4 quarter ends of the financial year holding asOf (this AU shop's year runs 1 Jul), same keys as side12.
     Three more sales (posted after every check above, so none of them moves): T5 2025-11-12 3,000 + 300 · T6 2026-02-10 2,000 + 200 · T7 2026-05-20 4,000 + 400.
     Hand (FY 2025-26, cash = sales + GST, sales net is a credit): cash at 2025-09-30 +1,100,000 · 2025-12-31 +1,430,000 · 2026-03-31 +1,650,000 · 2026-06-30 +2,090,000; sales -1,000,000 · -1,300,000 · -1,500,000 · -1,900,000.
     Mid-year (asOf 2026-02-20): quarter 3 holds asOf (read at asOf, to_date), quarter 4 has not begun (future: no figures): cash +1,100,000 · +1,430,000 · +1,650,000 · null. */
  await sale('2025-11-12', 3000, 300, 'T5');
  await sale('2026-02-10', 2000, 200, 'T6');
  await sale('2026-05-20', 4000, 400, 'T7');
  setDay('2026-07-01'); /* the day after the year's last day: the year is over (its last day itself still runs, tests/last-day-running) */
  const quarters = await call(port, '/api/books/trial-balance?compare=quarters&asOf=2026-06-30');
  eq('quarters: 4 series days, the quarter ends of the pack, oldest first', quarters.status === 200 && quarters.body.series.map((s) => s.as_at), ['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30']);
  const qCash = by(quarters.body, 'cash'), qSales = by(quarters.body, 'sales');
  eq('hand: cash at the 4 quarter ends', qCash.months_minor, [1100000, 1430000, 1650000, 2090000]);
  eq('hand: sales at the 4 quarter ends', qSales.months_minor, [-1000000, -1300000, -1500000, -1900000]);
  eq('quarters: compare block names the first quarter end; rise_good as side12', [quarters.body.compare, qCash.rise_good], [{ how: 'quarters', as_at: '2025-09-30' }, 1]);
  let quartersSame = true;
  for (let at = 0; at < 4; at++) { const alone = await X.B.trialBalance(X.db, AU, quarters.body.series[at].as_at); if (quarters.body.series[at].total_dr_minor !== alone.total_dr_minor) quartersSame = false; }
  ok('every quarter entry equals the trial balance of that day read alone', quartersSame);
  const midYear = await call(port, '/api/books/trial-balance?compare=quarters&asOf=2026-02-20');
  eq('mid-year: the quarter holding asOf is read at asOf and flagged to_date; a quarter not begun is future with no figures (never a repeated asOf)', midYear.body.series.map((s) => [s.as_at, !!s.to_date, !!s.future, 'total_dr_minor' in s]), [['2025-09-30', false, false, true], ['2025-12-31', false, false, true], ['2026-02-20', true, false, true], ['2026-06-30', false, true, false]]);
  eq('hand: mid-year cash +1,100,000 · +1,430,000 · +1,650,000 · null (the future quarter), sales -1,000,000 · -1,300,000 · -1,500,000 · null', [by(midYear.body, 'cash').months_minor, by(midYear.body, 'sales').months_minor], [[1100000, 1430000, 1650000, null], [-1000000, -1300000, -1500000, null]]);
  ok('a full year (asOf = the year end) has no to_date and no future entry', quarters.body.series.every((s) => !s.to_date && !s.future));
  const firstQuarter = await call(port, '/api/books/trial-balance?compare=quarters&asOf=2025-08-15');
  eq('asOf in quarter 1: it is to_date, the other three are future (no repeated asOf)', firstQuarter.body.series.map((s) => [s.as_at, !!s.to_date, !!s.future]), [['2025-08-15', true, false], ['2025-12-31', false, true], ['2026-03-31', false, true], ['2026-06-30', false, true]]);
  eq('quarters is a listed kind, and the refusal sentence names it', [Tb.compareKindOf('quarters'), bad.body.message || bad.body.detail || bad.body.shopkeeper || JSON.stringify(bad.body)].map((v, i) => (i ? /quarters/.test(String(v)) : v)), ['quarters', true]);

  /* round trips: the series adds ONE read over compare=none, never 12 */
  /* the in-memory ledger answers lines from the store, never through db.query (that fake counts only the few direct statements, 7 whatever the compare): so a trip here is one ledgerLines read of the store, the read a real Postgres pays for */
  const count = async (query) => { let n = 0; const real = X.store.ledgerLines; X.store.ledgerLines = function () { n++; return real.apply(this, arguments); }; try { await call(port, '/api/books/trial-balance?asOf=' + asOf + query); } finally { X.store.ledgerLines = real; } return n; };
  const tripsNone = await count('&compare=none'), tripsYear = await count('&compare=last_year'), tripsTrend = await count('&compare=trend12');
  console.log('   trips: none ' + tripsNone + ' · last_year ' + tripsYear + ' · trend12 ' + tripsTrend);
  ok('trips: the series costs one lines read more than none (like one earlier day does), never 12', tripsNone >= 1 && tripsTrend === tripsNone + 1 && tripsYear === tripsNone + 1, JSON.stringify([tripsNone, tripsYear, tripsTrend]));
  srv.close();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('   FAIL (threw) ' + (err && err.stack || err)); process.exitCode = 1; });
