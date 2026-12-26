/**
 * tests/acc-588-firm-facts.realstack.cjs — ACC-588 on REAL Postgres as cb_app: the firm's one statement reads what "late" and "next" are worked out from (registration, the held
 * monthly answer, the tax closes) out of the client's own rows, under the client's own binding.
 * HAND      AU, an entry in July 2026, nothing locked, today 25 Dec 2026. A monthly shop with July closed by its set-off entry and August by the nothing-to-set-off marker: Sep, Oct, Nov late = 3,
 *           the oldest September (due 21 Oct), 65 days. A shop that said it is not registered: none late, no next date. A quarterly shop: 1 late, next 28 Feb 2027.
 * RUN       toolset/sit-realstack.sh (DATABASE_URL = a throwaway database, user cb_app).
 */
'use strict';
const assert = require('assert');
const { Client } = require('pg');
const { randomUUID: uuid } = require('crypto');
const practice = require('../lib/books-practice');
const { POSITION_ROLES, CASH_ROLES } = require('../lib/books-cashflow');

const TODAY = '2026-12-25';
const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const GRANT = { grantor_name: 'Client', preset: 'accountant', grant_id: 'g1', granted_at: '2026-07-01', expires_at: '2027-07-01', can_see_costs: true };

(async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const bind = (id) => client.query("SELECT set_config('app.current_entity', $1, false)", [id]);
  const lastDay = (month) => new Date(Date.UTC(2026, month, 0)).getUTCDate();

  /** one AU shop with a July entry; asked = the held period answer, registered = what it said */
  async function shop(tag, registration) {
    await bind('');
    const made = await client.query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id", ['CB' + RUN + tag, 'ACC-588 ' + tag + ' ' + RUN, ('CB' + RUN + tag).toLowerCase()]);
    const id = made.rows[0].identity_id;
    await bind(id);
    await client.query("INSERT INTO books_setting (entity_id, enabled, fy_start_month, functional_currency, country) VALUES ($1, true, 7, 'AUD', 'AU')", [id]);
    await client.query("INSERT INTO entity_governance (entity_id, constitution_key, installation_key, fy_start_month, setup_source, tax_registration, country_setup_at) VALUES ($1, 'base', 'platform-0', 7, '{}'::jsonb, $2::jsonb, now()) ON CONFLICT (entity_id) DO UPDATE SET fy_start_month = 7, tax_registration = EXCLUDED.tax_registration", [id, JSON.stringify(registration)]);
    for (let period = 1; period <= 6; period++) {
      const month = period + 6;
      await client.query("INSERT INTO fiscal_period (entity_id, fiscal_year, period, start_date, end_date) VALUES ($1, '2026-27', $2, $3, $4)", [id, period, '2026-' + String(month).padStart(2, '0') + '-01', '2026-' + String(month).padStart(2, '0') + '-' + lastDay(month)]);
    }
    await entry(id, 'manual', null);
    return id;
  }
  let number = 0;
  const entry = (id, kind, sourceRef) => client.query("INSERT INTO journal_entry (entry_id, entity_id, entry_no, posting_date, fiscal_year, period, event_type, currency, total_minor, source_ref) VALUES ($1, $2, $3, '2026-07-15', '2026-27', 1, $4, 'AUD', 1, $5)", [uuid(), id, 'A588-' + RUN + '-' + ++number, kind, sourceRef]);

  /** the statement as the practice list runs it, shaped as the list shapes it */
  async function basOf(id) {
    await bind(id);
    const found = await client.query(practice.statement(CASH_ROLES || POSITION_ROLES, false), [id, TODAY, '2000-01-01T00:00:00Z', TODAY]);
    return practice.shape(found.rows[0], GRANT, null, TODAY, null).bas;
  }

  try {
    const monthly = await shop('m', { registered: true, asked: { period: 'monthly' } });
    const open = await basOf(monthly);
    assert.strictEqual(open.overdue.n, 5, JSON.stringify(open));
    const pack = require('../lib/books').packOf({ country: 'AU' });
    const [july, august] = require('../lib/return-overdue').returnsOwed(pack, TODAY, { rows: ['07-31', '08-31', '09-30', '10-31', '11-30', '12-31'].map((end, at) => ({ fiscal_year: '2026-27', period: at + 1, end_date: '2026-' + end, status: 'open' })), start: '2026-07-01', held: { frequency: 'monthly' } }).overdue.map((item) => item.period);
    assert.ok(july && august, 'the two period codes: ' + july + ' ' + august);
    await entry(monthly, 'manual', 'gstclose:BAS:' + july);
    await client.query("INSERT INTO books_change_log (entity_id, table_name, row_id, field) VALUES ($1, 'tax_close', $2, 'closed_nil')", [monthly, 'gstclose:BAS:' + august]);
    /* ACC-657: August is still open, so its nil-close marker does not count; then locked as the close locks it */
    const reopened = await basOf(monthly);
    assert.strictEqual(reopened.overdue.n, 4, JSON.stringify(reopened));
    await client.query("UPDATE fiscal_period SET status = 'soft_locked', reason = 'Tax period closed — August' WHERE entity_id = $1 AND period = 2", [monthly]);
    const closed = await basOf(monthly);
    assert.strictEqual(closed.overdue.n, 3, JSON.stringify(closed));
    assert.strictEqual(closed.overdue.days_late, 65);
    console.log('   ok   monthly: 5 late, then 3 once July (entry) and August (marker) are closed');

    const none = await basOf(await shop('u', { registered: false }));
    assert.strictEqual(none.overdue, null, JSON.stringify(none));
    assert.strictEqual(none.due_date, null);
    console.log('   ok   not registered: nothing late, no next date');

    const quarterly = await basOf(await shop('q', { registered: true, asked: { period: 'quarterly' } }));
    assert.strictEqual(quarterly.overdue.n, 1, JSON.stringify(quarterly));
    assert.strictEqual(quarterly.due_date, '2027-02-28');
    console.log('   ok   quarterly: 1 late, next 28 Feb 2027');

    await bind(monthly);
    const seen = await client.query(practice.statement(CASH_ROLES || POSITION_ROLES, false), [quarterly && uuid(), TODAY, '2000-01-01T00:00:00Z', TODAY]);
    assert.deepStrictEqual(seen.rows[0].close_refs, []);
    assert.strictEqual(seen.rows[0].gov, null);
    console.log('   ok   bound as one shop, another id reads no close and no registration');
    console.log('4 passed');
  } finally { await client.end(); }
})().catch((err) => { console.error(err.stack || err); process.exit(1); });
