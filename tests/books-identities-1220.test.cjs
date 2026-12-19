// @guard
/**
 * books-identities-1220.test.cjs — BOOKS-TAX rows 44 (T6) and 76 (PF-8): two identities that no stored test pinned.
 *  (1) the trial balance's total Dr = total Cr on EVERY day of a book that holds a reversal, a year start and a part-month: month ends (balance rows), mid-month days (balance rows + lines),
 *      the day before and the day of the reversal, the last day of the old year and the first day of the new (the retained-earnings roll).
 *  (2) ONE profit, read three ways on the same day: P&L profit_minor (GET /pl) = balance sheet profit_to_date_minor (GET /bs) = minus the trial balance's income and expense rows
 *      (the sum of debit less credit over nature income + expense) = the hand figure. Carried totals compared, never a second sum of the lines.
 * Same fixture as books-tb-series.test.cjs (AU shop, year from 1 Jul, books begin 2 Jul 2025; whole dollars, minor = x100):
 *   T1 2025-08-10 sale 10,000 + GST 1,000 · T4 2026-07-01 sale 2,000 + GST 200 · T2 2026-08-10 sale 15,000 + GST 1,500, REVERSED 2026-09-10 · T3 2026-09-05 sale 500 + GST 50.
 * HAND (sales exclude GST): profit of FY 2025-26 at 2026-06-30 = 1,000,000 · FY 2026-27 at 2026-08-31 = T4 200,000 + T2 1,500,000 = 1,700,000 · at 2026-09-20 = T4 200,000 + T3 50,000 = 250,000 (T2 and its reversal cancel).
 * It goes red when: a reversal posts one side only (Dr != Cr from 2026-09-10) · the year roll drops the old year's profit from retained earnings (Dr != Cr from 2026-07-01) · the P&L, the balance sheet
 *   or the TB rows read profit another way (the three disagree, or differ from the hand figure).
 * Run: node tests/books-identities-1220.test.cjs   (CI or a SIT box; never the laptop)
 * OWNER cb-accounting · CALLS routes/books GET /pl, GET /bs, GET /trial-balance · lib/books trialBalance
 */
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));
const AU = 'aaaaaaaa-8888-4111-8111-111111111111';
const authStub = Object.assign((req, res, next) => { req.identity = { identity_id: AU, identity_type: 'entity', display_name: 'Bondi Grocer' }; next(); }, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id });
const call = (port, p) => new Promise((done) => { http.get({ host: '127.0.0.1', port, path: p }, (res) => { let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) { j = { raw }; } done({ status: res.statusCode, body: j }); }); }); });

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

  /* (1) Dr = Cr on every kind of day: old year, last day of it, first day of the new, a month end, mid-month, the day before and the day of the reversal, after it */
  const days = ['2025-08-31', '2026-03-15', '2026-06-30', '2026-07-01', '2026-07-31', '2026-08-20', '2026-08-31', '2026-09-09', '2026-09-10', '2026-09-20'];
  for (const day of days) {
    setDay('2026-09-20');
    const answer = await call(port, '/api/books/trial-balance?compare=none&asOf=' + day), tb = answer.body;
    ok(day + ': trial balance totals agree (Dr = Cr) and the answer says balanced', answer.status === 200 && Number.isFinite(tb.total_dr_minor) && tb.total_dr_minor > 0 && tb.total_dr_minor === tb.total_cr_minor && tb.balanced === true, JSON.stringify([answer.status, tb.total_dr_minor, tb.total_cr_minor, tb.balanced]));
  }

  /* (2) one profit, three readers, against the hand figure */
  const profitThree = async (day, from) => {
    setDay(day);
    const pl = (await call(port, '/api/books/pl?from=' + from + '&to=' + day)).body;
    const bs = (await call(port, '/api/books/bs?asOf=' + day)).body;
    const tb = await X.B.trialBalance(X.db, AU, day);
    const fromRows = -tb.rows.filter((r) => r.nature === 'income' || r.nature === 'expense').reduce((sum, r) => sum + (r.debit_minor - r.credit_minor), 0);
    return [pl.profit_minor, bs.profit_to_date_minor, fromRows];
  };
  eq('2026-09-20: P&L profit = balance sheet profit to date = minus the TB income+expense rows = hand 250,000 (T2 and its reversal cancel)', await profitThree('2026-09-20', '2026-07-01'), [250000, 250000, 250000]);
  eq('2026-08-31 (before the reversal): the same three = hand 1,700,000 (T4 200,000 + T2 1,500,000)', await profitThree('2026-08-31', '2026-07-01'), [1700000, 1700000, 1700000]);
  eq('2026-06-30 (last day of the old year): the same three = hand 1,000,000 (T1)', await profitThree('2026-06-30', '2025-07-01'), [1000000, 1000000, 1000000]);

  srv.close();
  console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exit(fail ? 1 : 0);
})();
