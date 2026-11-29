'use strict';
/**
 * tests/books-gst-reads.realstack.cjs — SPD-60: taxOfEntriesWith and statedExportLines (the two window-first reads) on a REAL Postgres, figures HAND-COMPUTED below, as cb_app with RLS on.
 * Fixture (one throwaway entity, Q3 = 2026-07-01..2026-09-30): a plant purchase with tax; a plant purchase with TWO tax lines and its reversal; a purchase with tax but no plant; an OPENING entry; one past the window;
 * sales on chits that STATED an export (no tax line), one reversed, one with a tax line, one on a chit that did not state it, one on a chit with no invoice, one past the window.
 * Run on a throwaway migrated database: DATABASE_URL=postgres://cb_app:x@127.0.0.1/db node tests/books-gst-reads.realstack.cjs (without DATABASE_URL it says so and exits 0).
 */
if (!process.env.DATABASE_URL) { console.log('skipped: needs DATABASE_URL (cb_app on a throwaway migrated database)'); process.exit(0); }
process.env.NODE_ENV = 'test';
const crypto = require('crypto'), { Client } = require('pg');
const { taxOfEntriesWith, statedExportLines } = require('../lib/books-store-gstclass');
const uuid = () => crypto.randomUUID();
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  const E = uuid(), A = {}; let n = 0;
  try {
    await c.query("SELECT set_config('app.current_entity', $1, false)", [E]);
    for (const [key, code, role, nature] of [['cash', 'C1', 'cash', 'asset'], ['debtors', 'D1', 'debtors', 'asset'], ['sales', 'S1', 'sales', 'income'], ['gstc', 'G1', 'gst_collected', 'liability'], ['gstp', 'G2', 'gst_paid', 'asset'], ['ppe', 'P1', 'ppe_plant', 'asset']]) {
      A[key] = uuid(); await c.query('INSERT INTO ledger_account (account_id, entity_id, code, name, nature, role) VALUES ($1,$2,$3,$3,$4,$5)', [A[key], E, code, nature, role]);
    }
    const chit = async (exportWord) => { const id = uuid(); await c.query(`INSERT INTO chit_header (chit_id, entity_id, direction, sender_entity_id, sender_entity_bridge_id, sender_entity_display_name, business_json) VALUES ($1,$2,'received',$2,'CBGST','gst',$3::jsonb)`, [id, E, exportWord === null ? null : JSON.stringify({ invoice: { _cb: { export: exportWord } } })]); return id; };
    const entry = async (day, kind, lines, o = {}) => {
      const id = uuid(); n++;
      await c.query('BEGIN'); /* an entry balances at COMMIT: header and lines in one transaction */
      await c.query('INSERT INTO journal_entry (entry_id, entity_id, entry_no, posting_date, fiscal_year, period, event_type, currency, total_minor, reverses_entry_id, is_opening, source_chit_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [id, E, 'G' + n, day, 2027, 1, kind, 'AUD', lines.reduce((t, l) => t + l[1], 0), o.reverses || null, !!o.opening, o.chit || null]);
      let i = 0;
      for (const [acct, dr, cr] of lines) await c.query('INSERT INTO journal_line (entry_id, entity_id, line_no, account_id, dr_minor, cr_minor, currency) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, E, ++i, A[acct], dr, cr, 'AUD']);
      await c.query('COMMIT');
      return id;
    };
    /* tax reads */
    await entry('2026-07-10', 'purchase_bill', [['ppe', 1000, 0], ['gstp', 100, 0], ['cash', 0, 1100]]);
    const two = await entry('2026-07-15', 'purchase_bill', [['ppe', 2000, 0], ['gstp', 150, 0], ['gstp', 50, 0], ['cash', 0, 2200]]);
    await entry('2026-08-01', 'purchase_bill', [['cash', 2200, 0], ['ppe', 0, 2000], ['gstp', 0, 150], ['gstp', 0, 50]], { reverses: two });
    await entry('2026-08-05', 'purchase_bill', [['debtors', 500, 0], ['gstp', 50, 0], ['cash', 0, 550]]);
    await entry('2026-07-20', 'opening', [['ppe', 999, 0], ['gstp', 99, 0], ['cash', 0, 1098]], { opening: true });
    await entry('2026-10-05', 'purchase_bill', [['ppe', 3000, 0], ['gstp', 300, 0], ['cash', 0, 3300]]);
    /* stated-export reads */
    const stated1 = await chit('stated'), stated2 = await chit('stated'), stated3 = await chit('stated'), stated4 = await chit('stated'), no = await chit('no'), bare = await chit(null);
    const sale1 = await entry('2026-08-10', 'sale_bill', [['debtors', 1000, 0], ['sales', 0, 1000]], { chit: stated1 });
    await entry('2026-08-20', 'sale_bill', [['sales', 1000, 0], ['debtors', 0, 1000]], { chit: stated1, reverses: sale1 });
    await entry('2026-08-25', 'sale_bill', [['debtors', 400, 0], ['sales', 0, 400]], { chit: stated2 });
    await entry('2026-08-12', 'sale_bill', [['debtors', 1100, 0], ['sales', 0, 1000], ['gstc', 0, 100]], { chit: stated3 });
    await entry('2026-08-11', 'sale_bill', [['debtors', 700, 0], ['sales', 0, 700]], { chit: no });
    await entry('2026-08-26', 'sale_bill', [['debtors', 50, 0], ['sales', 0, 50]], { chit: bare });
    await entry('2026-10-02', 'sale_bill', [['debtors', 80, 0], ['sales', 0, 80]], { chit: stated4 });
    const Q3 = ['2026-07-01', '2026-09-30'], WIDE = ['2026-07-01', '2026-10-31'], NONE = ['2027-01-01', '2027-01-31'];
    const tax = async (w, roles) => (await taxOfEntriesWith(c, E, w[0], w[1], 'gst_paid', roles)).net_minor;
    ok('by hand: Q3 plant tax = 100 + (150 + 50) - (150 + 50 reversed) = 100 (a no-plant purchase, the opening entry and October are out)', await tax(Q3, ['ppe_plant']) === 100, await tax(Q3, ['ppe_plant']));
    ok('by hand: to 31 Oct the October plant purchase adds 300 = 400', await tax(WIDE, ['ppe_plant']) === 400, await tax(WIDE, ['ppe_plant']));
    ok('by hand: an entry on the debtors role instead = the 50 of the 5 Aug purchase', await tax(Q3, ['debtors']) === 50, await tax(Q3, ['debtors']));
    ok('an empty window is 0 and a role nobody holds is 0', (await tax(NONE, ['ppe_plant'])) === 0 && (await tax(Q3, ['nope'])) === 0);
    const sum = (rows) => rows.map((r) => r.code + ':' + r.dr_minor + '/' + r.cr_minor).join();
    const sx = async (w) => sum(await statedExportLines(c, E, w[0], w[1], ['gst_collected', 'gst_paid'], 'sales'));
    ok('by hand: Q3 stated sales with no tax line = Cr 1000 + 400, Dr 1000 (the reversal on the same chit); the taxed, the not-stated and the no-invoice chits are out', await sx(Q3) === 'S1:1000/1400', await sx(Q3));
    ok('by hand: to 31 Oct the October stated sale adds Cr 80', await sx(WIDE) === 'S1:1000/1480', await sx(WIDE));
    ok('an empty window reads no rows', (await sx(NONE)) === '');
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    await c.query('UPDATE journal_entry SET reverses_entry_id = NULL WHERE entity_id = $1', [E]).catch(() => {});
    await c.query('DELETE FROM journal_line WHERE entity_id = $1', [E]).catch(() => {});
    await c.query('DELETE FROM journal_entry WHERE entity_id = $1', [E]).catch(() => {});
    await c.query('DELETE FROM chit_header WHERE entity_id = $1', [E]).catch(() => {});
    await c.query('DELETE FROM ledger_account WHERE entity_id = $1', [E]).catch(() => {});
    await c.end();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
