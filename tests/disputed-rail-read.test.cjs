/**
 * disputed-rail-read.test.cjs — an OPEN rail dispute flags the bill on MY copy, read-only (DESIGN-DISPUTED-RAIL-READ s4, slice 1; REQ-DISPUTED 3b G2).
 * Hand figures (AU shop, Australia/Sydney): customer A owes INV-A 1,000.00 (due 1 Oct), INV-B 500.00 (due 15 Oct), INV-C 800.00 (due 10 Dec) = 2,300.00 (230000 minor).
 *   H1  A's dispute on INV-A raised 10 Nov Sydney: as at 30 Nov INV-A is flagged, INV-B and INV-C are not, owed stays 230000, the disputed part is 100000.
 *   H2  resolved 20 Nov Sydney: flagged as at 15 Nov, NOT as at 20 Nov (it ends on its own day), history kept.
 *   H3  raised after the as-at: not flagged as at 5 Nov, flagged as at 10 Nov.
 *   Zone  raised 2026-11-09T23:30:00Z = 10 Nov Sydney (a UTC slice says 9 Nov); created exactly 2026-11-10T13:00:00.000Z = 11 Nov 00:00 Sydney; resolved 2026-11-20T13:05:00Z = 21 Nov 00:05 Sydney.
 *   Hostile ties: a stored `undisputed` dated AFTER the as-at, and on the same day, never hides an open rail dispute (the derived row is dated last and latest); a stored `disputed` stays disputed.
 *   Access: the SQL names only the state columns of MY copy; an unreadable dispute table gives the books flag only (never an exception, never a derived row); nothing is written.
 * Each check fails with lib/books-rail-held.js (or the seam in books-side-items.js) removed. Run it with the api test runner (CI).
 */
// @guard
'use strict';
process.env.DATABASE_URL = '';
const path = require('path');
const API = path.join(__dirname, '..');
const E = require(path.join(API, 'lib', 'books-engines.js'));
const HELD = require(path.join(API, 'lib', 'books-rail-held.js'));
const STATE = require(path.join(API, 'lib', 'dispute-state.js'));
const MAY = require(path.join(API, 'lib', 'dispute-may.js'));

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const ME = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222', PARTY = '33333333-3333-4333-8333-333333333333', ACC = '44444444-4444-4444-8444-444444444444';
const ENTRY = { A: 'a0000000-0000-4000-8000-00000000000a', B: 'b0000000-0000-4000-8000-00000000000b', C: 'c0000000-0000-4000-8000-00000000000c' };
const CHIT = { A: 'd0000000-0000-4000-8000-00000000000a', B: 'd0000000-0000-4000-8000-00000000000b', C: 'd0000000-0000-4000-8000-00000000000c' };
const SETTINGS = { timezone: 'Australia/Sydney' };

let n = 0;
const bill = (key, minor, date, due) => ({ item_id: ++n, party_id: PARTY, account_id: ACC, side: 'receivable', ref: 'INV-' + key, against_ref: 'INV-' + key, ref_kind: 'bill', kind: 'invoice', amount_minor: minor, pending_minor: null, currency: 'AUD', due_date: due, doc_date: date, status: null, entry_id: ENTRY[key], created_at: new Date(date + 'T00:00:00Z') });
const statusRow = (key, status, date) => ({ item_id: ++n, party_id: PARTY, account_id: ACC, side: 'receivable', ref: 'INV-' + key, against_ref: 'INV-' + key, ref_kind: 'status', kind: null, amount_minor: 0, pending_minor: null, currency: 'AUD', due_date: null, doc_date: date, status, entry_id: null, created_at: new Date(date + 'T00:00:00Z') });
const ROWS = () => [bill('A', 100000, '2026-10-01', '2026-10-01'), bill('B', 50000, '2026-10-01', '2026-10-15'), bill('C', 80000, '2026-11-01', '2026-12-10')];

/** a database that models MY copy only: journal_entry (entry to chit) and chit_disputes rows with their owner; records every statement */
function fakeDb(disputes, opts) {
  const o = opts || {}, seen = [];
  const keyOf = (id) => Object.keys(ENTRY).find((k) => ENTRY[k] === id);
  return {
    seen,
    async query(sql, params) {
      seen.push(String(sql));
      if (/^(SAVEPOINT|RELEASE|ROLLBACK)/.test(sql)) return { rows: [] };
      if (/FROM journal_entry j JOIN chit_disputes/.test(sql)) {
        if (o.unreadable) throw new Error('relation "chit_disputes" does not exist');
        const out = [];
        params[1].filter((id) => keyOf(id)).forEach((id) => disputes.filter((d) => d.entity_id === params[0] && d.chit_id === CHIT[keyOf(id)]).forEach((d) => out.push({ entry_id: id, chit_id: d.chit_id, dispute_id: d.dispute_id, role: d.role, raised_by_entity_id: d.raised_by_entity_id, status: d.status, created_at: d.created_at, resolved_at: d.resolved_at || null })));
        return { rows: out };
      }
      throw new Error('unexpected statement: ' + sql);
    }
  };
}
const dispute = (key, created, resolved, entity) => ({ dispute_id: 'e' + key, entity_id: entity || ME, role: 'raiser', raised_by_entity_id: ME, chit_id: CHIT[key], status: resolved ? 'resolved' : 'open', created_at: new Date(created), resolved_at: resolved ? new Date(resolved) : null, reason: 'SECRET REASON', category: 'SECRET CATEGORY' });

const flagsAt = async (rows, disputes, asOf, opts) => {
  const out = await HELD.railHeldRows(fakeDb(disputes, opts), ME, rows, asOf, SETTINGS);
  const read = E.receivables().outstanding(out.map(E.itemOf));
  return { rows: out, by_ref: read.by_ref, total: read.total_minor !== undefined ? read.total_minor : read.total };
};
const flagged = (r) => Object.keys(r.by_ref).filter((k) => r.by_ref[k].disputed).sort().join(',');

(async () => {
  const H1 = dispute('A', '2026-11-09T23:30:00Z');
  const r = await flagsAt(ROWS(), [H1], '2026-11-30');
  ok('H1 INV-A flagged, INV-B and INV-C not', flagged(r) === 'INV-A', flagged(r));
  ok('H1 the owed figure does not move: 230000', Object.keys(r.by_ref).reduce((s, k) => s + r.by_ref[k].outstanding_minor, 0) === 230000);
  ok('H1 the disputed part is 100000', Object.keys(r.by_ref).filter((k) => r.by_ref[k].disputed).reduce((s, k) => s + r.by_ref[k].outstanding_minor, 0) === 100000);
  ok('H1 the flag is ONE derived in-memory row with amount 0, never stored', r.rows.length === 4 && r.rows[3].derived === true && r.rows[3].amount_minor === 0 && r.rows[3].status === 'disputed');

  const H2 = dispute('A', '2026-11-09T23:30:00Z', '2026-11-19T13:10:00Z'); /* 20 Nov 00:10 Sydney */
  ok('H2 resolved 20 Nov: flagged as at 15 Nov', flagged(await flagsAt(ROWS(), [H2], '2026-11-15')) === 'INV-A');
  ok('H2 resolved 20 Nov: NOT flagged as at 20 Nov (ends on its own day), nor 30 Nov', flagged(await flagsAt(ROWS(), [H2], '2026-11-20')) === '' && flagged(await flagsAt(ROWS(), [H2], '2026-11-30')) === '');
  ok('H3 raised 10 Nov: not flagged as at 5 Nov, flagged as at 10 Nov', flagged(await flagsAt(ROWS(), [H1], '2026-11-05')) === '' && flagged(await flagsAt(ROWS(), [H1], '2026-11-10')) === 'INV-A');

  /* the zone: a UTC slice gets each of these wrong */
  ok('T14 raised 2026-11-09T23:30:00Z is 10 Nov Sydney: not flagged as at 9 Nov', flagged(await flagsAt(ROWS(), [H1], '2026-11-09')) === '');
  const T16 = dispute('A', '2026-11-10T13:00:00.000Z');
  ok('T16 created exactly 11 Nov 00:00 Sydney: not flagged as at 10 Nov, flagged as at 11 Nov', flagged(await flagsAt(ROWS(), [T16], '2026-11-10')) === '' && flagged(await flagsAt(ROWS(), [T16], '2026-11-11')) === 'INV-A');
  const T15 = dispute('A', '2026-11-01T00:00:00Z', '2026-11-20T13:05:00Z');
  ok('T15 resolved 21 Nov 00:05 Sydney: still flagged as at 20 Nov, not as at 21 Nov', flagged(await flagsAt(ROWS(), [T15], '2026-11-20')) === 'INV-A' && flagged(await flagsAt(ROWS(), [T15], '2026-11-21')) === '');
  ok('stateAt is pure: open, then null before it was raised', STATE.stateAt({ created_at: '2026-11-10T00:00:00Z', status: 'open' }, '2026-11-10', 'Australia/Sydney') === 'open' && STATE.stateAt({ created_at: '2026-11-10T00:00:00Z', status: 'open' }, '2026-11-09', 'Australia/Sydney') === null);

  /* hostile ties: the engine reads the latest row by DATE, a tie by position; the derived row is dated max(as-at, latest status of the ref) and appended last */
  ok('a stored `undisputed` dated AFTER the as-at does not hide an open rail dispute', flagged(await flagsAt(ROWS().concat([statusRow('A', 'undisputed', '2026-12-05')]), [H1], '2026-11-30')) === 'INV-A');
  ok('a stored `undisputed` on the same day does not hide it either (T4)', flagged(await flagsAt(ROWS().concat([statusRow('A', 'undisputed', '2026-11-30')]), [H1], '2026-11-30')) === 'INV-A');
  ok('a stored `disputed` stays disputed with no rail dispute (the books flag is kept)', flagged(await flagsAt(ROWS().concat([statusRow('A', 'disputed', '2026-11-30')]), [], '2026-11-30')) === 'INV-A');
  ok('after the rail dispute resolves, the editor\'s earlier stored `undisputed` stands (not flagged)', flagged(await flagsAt(ROWS().concat([statusRow('A', 'undisputed', '2026-11-12')]), [H2], '2026-11-30')) === '');

  /* cases */
  const done = dispute('A', '2026-10-20T00:00:00Z', '2026-10-25T00:00:00Z');
  ok('T11 two disputes on a chit, one resolved: flagged', flagged(await flagsAt(ROWS(), [done, H1], '2026-11-30')) === 'INV-A');
  ok('T13 a dispute row of ANOTHER entity does not flag mine (entity named in the SQL)', flagged(await flagsAt(ROWS(), [dispute('A', '2026-11-09T23:30:00Z', null, OTHER)], '2026-11-30')) === '');

  /* access and failure */
  const probe = fakeDb([H1]);
  await HELD.railHeldRows(probe, ME, ROWS(), '2026-11-30', SETTINGS);
  const sql = probe.seen.find((x) => /JOIN chit_disputes/.test(x)) || '';
  ok('T5 the SQL names MY entity and reads only state columns, never reason, category, scope, roster, evidence or message text', /entity_id = \$1/.test(sql) && !/reason|category|scope|roster|evidence|resolution_note|chit_messages|SELECT \*/.test(sql), sql);
  ok('T5 the derived row carries no reason or category', !/SECRET/.test(JSON.stringify(r.rows[3])));
  const broken = await flagsAt(ROWS().concat([statusRow('A', 'disputed', '2026-11-12')]), [H1], '2026-11-30', { unreadable: true });
  ok('T7 an unreadable dispute table gives the books flag only: no exception, no derived row', broken.rows.length === 4 && flagged(broken) === 'INV-A' && broken.rows.every((x) => !x.derived));
  ok('T8 nothing is written: only SELECT and savepoint statements ran', probe.seen.every((x) => /^(SELECT|SAVEPOINT|RELEASE)/.test(x.trim())));
  ok('disputesOf fails closed: null, never an empty list', (await MAY.disputesOf(fakeDb([], { unreadable: true }), ME, [ENTRY.A])) === null);

  /* the seams */
  const SIDE = require(path.join(API, 'lib', 'books-side-items.js')), store = require(path.join(API, 'lib', 'books-store.js'));
  const keep = [store.openItems, store.items];
  const db = fakeDb([H1]);
  store.openItems = async () => ROWS(); store.items = async () => ROWS();
  try {
    const today = await SIDE.read(db, ME, SETTINGS, '2999-01-01', ACC, false), past = await SIDE.read(db, ME, SETTINGS, '2026-11-30', ACC, true);
    ok('T9 both branches of SideItems.read carry the flag (open-documents path and past-day path)', today.some((x) => x.derived) && past.some((x) => x.derived));
  } finally { store.openItems = keep[0]; store.items = keep[1]; }
  console.log('\n' + (fail ? '  FAIL ' + fail + ' failed' : '  ok ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
