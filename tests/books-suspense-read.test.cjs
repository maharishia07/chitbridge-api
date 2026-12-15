/**
 * books-suspense-read.test.cjs — AN UNCLEARED SUSPENSE NEVER HIDES THE NEXT YEAR (REQ-PROFIT PF-3 = REQ-TRIAL-BALANCE T3).
 *
 * An AU shop (year 1 Jul–30 Jun) has A$5.00 in Suspense (2900) on 30 Jun. From 1 Jul every READ (profit and loss, trial balance, balance sheet, the
 * carried line) must answer, Suspense carried as a balance-sheet line that is still there; only CLOSING the year stays refused while Suspense is not
 * nil (books-year.test.cjs, period.yearClose). The check at the end fails if a read path in lib/books.js goes back to calling the engine's strict
 * carry directly, or to throwing SUSPENSE_NOT_NIL.
 * Run: node tests/books-suspense-read.test.cjs
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 * @guard
 */
// @guard
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));
const SHOP = 'aaaaaaaa-2222-4111-8111-111111111111';

(async () => {
  console.log('\n══ an uncleared Suspense: the next year is read, never refused ══\n');
  const X = H.load();
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
  const { B, T, db } = X;
  T.identities.push({ identity_id: SHOP, gstn: '12345679016', display_name: 'Bondi Grocer', country: 'AU', policy_flags: { gst_registration: 'regular' } });
  await X.store.saveSetting(db, SHOP, { enabled: true, walkin_grain: 'bill', country: 'AU', functional_currency: 'AUD', fy_start_month: 7 });
  await B.enable(db, SHOP, { by: SHOP, today: '2025-12-01' });
  T.setting.get(SHOP).enabled_at = '2025-12-01T00:00:00.000Z'; /* the ledger began in year 1 */
  const cash = T.accounts.find((a) => a.role === 'cash'), sus = T.accounts.find((a) => a.role === 'suspense');
  const opn = await B.postEntry(db, SHOP, { type: 'opening', date: '2025-07-01', currency: 'AUD', narration: 'Opening balances', lines: [{ account: cash.code, dr: 5 }] });
  ok('year 1 opens with cash A$5.00 and the difference A$5.00 in Suspense', opn.ok && T.lines.some((l) => l.entry_id === opn.entry_id && l.account_id === sus.account_id && l.cr_minor === 500), JSON.stringify(opn));
  const july = await B.postEntry(db, SHOP, { type: 'manual', owner: true, narration: 'July', date: '2026-07-05', currency: 'AUD', lines: [{ account: cash.code, dr: 20 }, { account: sus.code, cr: 20 }] });
  ok('an entry in July 2026 makes the new year', july.ok && T.periods.some((p) => p.fiscal_year === '2026-27'), JSON.stringify(july));

  const read = async (name, fn) => { try { return await fn(); } catch (e) { ok(name + ' (refused: ' + (e && e.code) + ' ' + (e && e.message) + ')', false); return null; } };
  const tb = await read('trial balance 31 Jul', () => B.trialBalance(db, SHOP, '2026-07-31'));
  ok('the July trial balance reads and balances', tb && tb.balanced === true, JSON.stringify(tb && [tb.total_dr_minor, tb.total_cr_minor]));
  const susRow = tb && tb.rows.find((r) => r.code === sus.code);
  eq('…Suspense is a row: A$5.00 credit carried plus A$20.00 credit posted in July = 25.00', susRow && [susRow.debit_minor, susRow.credit_minor], [0, 2500]);
  const bs = await read('balance sheet 31 Jul', () => B.balanceSheet(db, SHOP, '2026-07-31'));
  ok('the July balance sheet reads and balances', bs && bs.balanced === true, JSON.stringify(bs && [bs.total_assets_minor, bs.total_liabilities_minor]));
  const pl = await read('profit and loss July', () => B.profitAndLoss(db, SHOP, '2026-07-01', '2026-07-31'));
  ok('the July profit and loss reads', !!pl);
  const line = await read('carried line', () => B.carriedLine(db, SHOP, '2026-07-31'));
  ok('the carried retained line is named (not dropped for Suspense)', line && line.from_year === '2025-26', JSON.stringify(line));

  /* the years strip keeps a word (one existing line), so Suspense is never shown in one place only */
  const yrs = await require(path.join(H.API, 'lib', 'books-opening')).yearsView(db, SHOP);
  const y1 = yrs.years.find((y) => y.fiscal_year === '2025-26');
  ok('the years strip names the Suspense the year carries on (no refusal of figures)', y1 && (y1.refusal || '').includes('Suspense A$5.00 credit is carried') && y1.closing_minor != null, JSON.stringify(y1));

  /* a late entry BACKDATED into year 1 moves the carry key: the read recomputes, the Suspense row is the new closing (5.00 + 3.00 + 20.00 = 28.00 credit) */
  await B.postEntry(db, SHOP, { type: 'manual', owner: true, narration: 'late year-1 entry', date: '2026-06-30', currency: 'AUD', lines: [{ account: cash.code, dr: 3 }, { account: sus.code, cr: 3 }] });
  const tb2 = await read('trial balance 31 Jul after the backdated entry', () => B.trialBalance(db, SHOP, '2026-07-31'));
  const row2 = tb2 && tb2.rows.find((r) => r.code === sus.code);
  ok('…backdated into the previous year: still reads, balances, Suspense row = 28.00 credit', tb2 && tb2.balanced === true && row2 && row2.credit_minor === 2800 && row2.debit_minor === 0, JSON.stringify(row2));

  /* hostile: a party-tagged 2900 row stays ONE account-grain Suspense row in the carry (never split, never dropped) */
  const party = '22222222-2222-4222-8222-222222222222';
  T.parties.push({ owner: SHOP, party_id: party, name: 'Ravi Stores', customer: true, credit_days: 15 });
  let hostile = null; try { hostile = await B.postEntry(db, SHOP, { type: 'manual', owner: true, narration: 'party on suspense', date: '2026-06-29', currency: 'AUD', lines: [{ account: cash.code, dr: 2 }, { account: sus.code, cr: 2, party }] }); } catch (e) { hostile = { refused: String(e.message) }; }
  const tb3 = await read('trial balance 31 Jul with a party-tagged Suspense row', () => B.trialBalance(db, SHOP, '2026-07-31'));
  const susRows = tb3 ? tb3.rows.filter((r) => r.code === sus.code) : [];
  ok('…a party-tagged 2900 line is REFUSED by name at the write (a suspense line carries no party), so the read has exactly ONE Suspense row, 28.00 credit, balanced', !!hostile && !hostile.ok && /only a debtors or creditors line carries one/.test(hostile.refused || '') && tb3 && tb3.balanced === true && susRows.length === 1 && susRows[0].credit_minor === 2800, JSON.stringify([hostile, susRows]));

  /* the one enforcer: the read carry is lib/books-carry-help.carryForRead; books.js neither calls the strict carry for a read nor throws for Suspense */
  const src = fs.readFileSync(path.join(H.API, 'lib', 'books.js'), 'utf8');
  const strict = (src.match(/carryForward\(/g) || []).length;
  ok('guard: lib/books.js has no direct engine carryForward( call (every read goes through carryForRead)', strict === 0, 'direct calls: ' + strict);
  ok('guard: lib/books.js never throws SUSPENSE_NOT_NIL on a read', !/refuse\([^)]*SUSPENSE_NOT_NIL/.test(src));
  ok('guard: the year CLOSE still calls the strict engine carry (lib/period.js)', /L[.]carryForward[(]/.test(fs.readFileSync(path.join(H.API, 'lib', 'period.js'), 'utf8')));
  console.log('\n' + pass + ' passed, ' + fail + ' failed\n');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
