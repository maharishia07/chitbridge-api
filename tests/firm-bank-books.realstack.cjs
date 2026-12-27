'use strict';
/**
 * tests/firm-bank-books.realstack.cjs — ACC-675 on a REAL Postgres as cb_app (RLS on):
 *   1. books-closing.closingSql (the set form) says what books-closing.closingAsAt says, account by account and day by day: opening on the first day of a year, opening in mid year, two years, an entry after the day.
 *   2. the bank statement of 150 clients, each under its own walls, in the slices the firm list uses; the time is printed.
 * HAND figures, shop A bank ledger (minor units): opening 1,000,000 on 2025-07-01; +220,000 (2025-08-05); -110,000 (2026-07-10); +50,000 (2026-12-20, after the statement) → on 2026-11-30: 1,110,000.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/firm-bank-books.realstack.cjs
 * CARD 04-network/ACC-176-AUDITOR-GRANT
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
const assert = require('assert');
const crypto = require('crypto');
const { query, withEntity } = require('../db');
const Books = require('../lib/books');
const closing = require('../lib/books-closing');
const Bank = require('../lib/books-practice-bank');
const Practice = require('../lib/books-practice');
const country = require('../lib/country-setup');

const RUN = 'fb' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const TODAY = '2026-12-10';
const CLIENTS = 150;

async function shop(n) {
  const bridgeId = 'CB' + RUN + n;
  const { rows: [who] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id", [bridgeId, 'Firm bank ' + n + ' ' + RUN, bridgeId.toLowerCase()]);
  const id = who.identity_id;
  await withEntity(id, (h) => country.save(h, id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, source: { tax: 'typed' } }, id));
  await Books.enable(null, id, {});
  const chart = await withEntity(id, (h) => h.query('SELECT account_id, code, role, parent_id, is_group FROM ledger_account WHERE entity_id = $1', [id])).then((r) => r.rows);
  const of = (role) => chart.find((one) => one.role === role);
  return { id, bank: of('bank'), cash: of('cash') };
}
async function post(s, type, date, net) {
  const line = (code, amount) => (amount >= 0 ? { account: code, dr: amount / 100, cr: 0 } : { account: code, dr: 0, cr: -amount / 100 });
  const out = await Books.postEntry(null, s.id, { type, owner: true, date, currency: 'AUD', narration: 'fixture', lines: [line(s.bank.code, net), line(s.cash.code, -net)], source_ref: type + ':' + RUN + ':' + crypto.randomUUID() });
  assert.ok(out && !out.refused && !out.error, 'not posted: ' + JSON.stringify(out).slice(0, 300));
}
async function statement(s, from, to, closingMinor) {
  await withEntity(s.id, (h) => h.query("INSERT INTO bank_statement_file (entity_id, account_id, period_from, period_to, currency, sha256, attachment_id, name, size, mime, source, closing_minor) VALUES ($1,$2,$3,$4,'AUD',$5,$6,'s.csv',10,'text/csv','owner',$7)", [s.id, s.bank.account_id, from, to, crypto.randomBytes(32).toString('hex'), crypto.randomUUID(), closingMinor]));
}
const setForm = (s, day) => withEntity(s.id, (h) => h.query('SELECT (' + closing.closingSql('$1::uuid', '$2::uuid', '$3::date') + ')::text AS net', [s.id, s.bank.account_id, day])).then((r) => Number(r.rows[0].net));
const oneRead = (s, day) => withEntity(s.id, (h) => closing.closingAsAt(h, s.id, s.bank, day, 'AUD'));

(async () => {
  let pass = 0;
  const atStart = await shop('a'), midYear = await shop('b');
  await post(atStart, 'opening', '2025-07-01', 1000000);
  await post(atStart, 'manual', '2025-08-05', 220000);
  await post(atStart, 'manual', '2026-07-10', -110000);
  await post(atStart, 'manual', '2026-12-20', 50000);
  await post(midYear, 'opening', '2025-10-01', 1000000);
  await post(midYear, 'manual', '2025-11-05', -2000000);
  await post(midYear, 'manual', '2026-07-01', 30000);
  const days = ['2025-06-30', '2025-07-01', '2025-08-04', '2025-08-05', '2025-09-30', '2025-10-01', '2026-06-30', '2026-07-01', '2026-11-30', '2026-12-31'];
  for (const [name, s] of [['opening on the first day', atStart], ['opening in mid year', midYear]]) {
    for (const day of days) {
      const one = await oneRead(s, day), set = await setForm(s, day);
      assert.strictEqual(set, one, name + ' on ' + day + ': set form ' + set + ', closingAsAt ' + one);
      pass++;
    }
  }
  assert.strictEqual(await setForm(atStart, '2026-11-30'), 1110000, 'the hand figure');
  pass++;

  await statement(atStart, '2026-11-01', '2026-11-30', 1217800);
  const all = [atStart, midYear];
  for (let n = 2; n < CLIENTS; n++) {
    const s = await shop('c' + n);
    for (let k = 1; k <= 12; k++) await post(s, 'manual', '2026-' + String(k).padStart(2, '0') + '-05', 10000);
    if (n % 5) await statement(s, '2026-11-01', '2026-11-30', n % 3 ? 110000 : 114500);
    all.push(s);
  }
  const grants = all.map((s) => ({ grantor_entity: s.id, can_see_costs: true }));
  const began = Date.now();
  const bank = await Bank.read(grants, TODAY, Practice.eachInSlices, 6);
  const ms = Date.now() - began;
  const first = bank.of(atStart.id);
  assert.deepStrictEqual([first.state, first.accounts[0].bank_minor, first.accounts[0].books_minor, first.accounts[0].bank_minus_books_minor], ['differ', 1217800, 1110000, 107800], JSON.stringify(first).slice(0, 600));
  assert.strictEqual(bank.tiles.clients, CLIENTS);
  assert.ok(bank.tiles.agree + bank.tiles.differ <= CLIENTS && bank.tiles.statement_missing > 0, JSON.stringify(bank.tiles));
  pass += 3;
  console.log(pass + ' passed, 0 failed (set form = closingAsAt on ' + days.length + ' days for 2 shops; bank facts of ' + CLIENTS + ' clients in ' + ms + ' ms; tiles ' + JSON.stringify(bank.tiles) + ')');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.stack || e); process.exit(1); });
