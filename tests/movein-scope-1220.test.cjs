// @guard
'use strict';
/**
 * tests/movein-scope-1220.test.cjs — AN IMPORT PLANS ONLY THE CONTACTS ITS FILE TOUCHED (lane movein-timeout-1220; PM/verify/BOOKS-RERUN-2026-12-19.md P1: the world read grew with the book, measured 2 s at 28.7k rows and up to the 15 s cap under load on sit-grund).
 * Made-up figures; the database is a fake that FILTERS by the contact list it is given, as the real one does.
 *   A  worldOf with a list reads those contacts only (both reads); no list = the whole book; an empty list reads nothing; a list holding a non-uuid is NOT trimmed: it reads the whole book (never less)
 *   B  planning is per contact: the plan of the whole book equals the plans of its contacts one by one (same links, same on-account), incl. a contact with a refused-looking leftover and a reversal pair
 *   C  scopeFor: no list = whole book; a book with NO assumed link yet = whole book (cash switch / older book repair); a book with one = the touched list
 *   D  partiesOf names the line contacts and the document contact; snapshotOf keeps `latest` over the whole book and scopes only the refs
 *   E  the ledger-side EXISTS are asked only of the rows whose kind reads them (the SELECT text)
 * It goes red when: worldOf ignores its list (A) · a non-uuid list is trimmed (A) · scopeFor always scopes (C) · `latest` is scoped (D) · the EXISTS go back to every row (E).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Assumed = require('../lib/move-in-assumed-links');
const Ledger = require('../lib/move-in-ledger');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const P1 = '11111111-1111-1111-1111-111111111111', P2 = '22222222-2222-2222-2222-222222222222', P3 = '33333333-3333-3333-3333-333333333333';
const chart = [{ role: 'debtors', account_id: 'AR' }];
const row = (party, ref, ref_kind, day, minor, extra) => Object.assign({ party_id: party, ref, against_ref: ref, ref_kind, amount_minor: minor, day, kind: null, dr_asset: ref_kind === 'on_account' ? true : false, cr_asset: false, has_other: false, reverses: null }, extra || {});
const ROWS = [
  row(P1, 'movein-gl:xero:1', 'bill', '2026-01-02', 10000), row(P1, 'movein-gl:xero:2', 'advance', '2026-01-10', -10000),
  row(P2, 'movein-gl:xero:3', 'bill', '2026-01-03', 20000), row(P2, 'movein-gl:xero:4', 'bill', '2026-01-04', 5000), row(P2, 'movein-gl:xero:5', 'advance', '2026-01-12', -22000),
  row(P3, 'movein-gl:xero:6', 'bill', '2026-01-05', 7000), row(P3, 'movein-gl:xero:7', 'advance', '2026-01-15', -7000), row(P3, 'movein-gl:xero:8', 'unpay', '2026-01-20', 7000, { reverses: null })
];
const seen = [];
/** answers worldOf's reads from ROWS, keeping only the contacts in the list it was given (null = all) */
function fakeDb() {
  return { query: async (sql, args) => {
    seen.push({ sql, args });
    if (/FROM party_item p JOIN journal_entry/.test(sql)) { const list = args[3]; return { rows: ROWS.filter((r) => !list || list.includes(r.party_id)) }; }
    return { rows: ROWS.filter((r) => !(args[1] && Array.isArray(args[1])) || args[1].includes(r.party_id)).map((r, i) => Object.assign({}, r, { item_id: i + 1 })) };
  } };
}
const linksOf = (events) => { const p = Assumed.planAssumed(events, 'AUD'); return [p.links.map((l) => [l.credit_ref, l.against_ref, l.amount_minor, l.rule]), p.onAccount.map((o) => [o.ref, o.amount])]; };

(async () => {
  const refsOf = async (list) => (await Assumed.worldOf(fakeDb(), 'E1', chart, 'AUD', list)).map((e) => e.party_id);
  eq([...new Set(await refsOf([P1]))], [P1], 'A: one contact');
  eq([...new Set(await refsOf([P1, P3]))].sort(), [P1, P3], 'A: two contacts');
  seen.length = 0;
  await refsOf([P1]);
  eq(seen.map((s) => (/FROM party_item p JOIN journal_entry/.test(s.sql) ? s.args[3] : s.args[1])), [[P1], [P1]], 'A: BOTH reads (the open amounts and the rows) carry the list');
  eq([...new Set(await refsOf())].sort(), [P1, P2, P3], 'A: no list = the whole book');
  eq(await refsOf([]), [], 'A: an empty list reads nothing');
  seen.length = 0;
  eq([...new Set(await refsOf([P1, 'not-a-uuid']))].sort(), [P1, P2, P3], 'A: a non-uuid in the list reads the whole book, never less');
  eq(seen.every((s) => (s.args[3] === null || s.args[1] === null)), true, 'A: and asks the database for no scope');

  const whole = linksOf(await Assumed.worldOf(fakeDb(), 'E1', chart, 'AUD'));
  const parts = [P1, P2, P3].map(async (p) => linksOf(await Assumed.worldOf(fakeDb(), 'E1', chart, 'AUD', [p])));
  const joined = (await Promise.all(parts)).reduce((a, b) => [a[0].concat(b[0]), a[1].concat(b[1])], [[], []]);
  eq([joined[0].slice().sort(), joined[1].slice().sort()], [whole[0].slice().sort(), whole[1].slice().sort()], 'B: whole-book plan = the contacts planned one by one');
  eq(whole[0].length > 0 && whole[1].length >= 0, true, 'B: the book has links to compare');

  const tell = (has, fresh) => ({ query: async () => ({ rows: [{ has, fresh: fresh || null }] }) });
  eq(await Assumed.scopeFor(tell(true), 'E1', chart, {}), null, 'C: no list = whole book');
  eq(await Assumed.scopeFor(tell(false), 'E1', chart, { touchedParties: new Set([P1]) }), null, 'C: no assumed link yet = whole book');
  eq(await Assumed.scopeFor(tell(true), 'E1', chart, { touchedParties: new Set([P1, P2]) }), [P1, P2], 'C: a book with links = the touched list');
  eq(await Assumed.scopeFor(tell(true, [P3, P1]), 'E1', chart, { touchedParties: new Set([P1, P2]) }), [P1, P2, P3], 'C: plus the contacts with debtors rows newer than the last assumed link (open bills, opening balances), once each');

  eq(Ledger.partiesOf({ lines: [{ party_id: P1 }, { account: 'x' }], document: { party_id: P2 } }).sort(), [P1, P2], 'D: partiesOf');
  eq(Ledger.partiesOf({ lines: [] }), [], 'D: none');
  const snaps = [];
  const db = { query: async (sql, args) => { snaps.push({ sql, args }); return /AS latest/.test(sql) ? { rows: [{ latest: '2026-01-20' }] } : /AS has\b/.test(sql) ? { rows: [{ has: true, fresh: null }] } : fakeDb().query(sql, args); } };
  const snap = await Assumed.snapshotOf(db, 'E1', chart, 'AUD', { touchedParties: new Set([P1]) });
  eq(snap.latest, '2026-01-20', 'D: latest from the whole-book query');
  eq(snaps.find((s) => /AS latest/.test(s.sql)).args.length, 3, 'D: the latest query takes no contact list');
  eq([...snap.refs].sort(), ['movein-gl:xero:1', 'movein-gl:xero:2'], 'D: refs are the touched contact only');

  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'move-in-assumed-links.js'), 'utf8');
  eq(/\(p\.ref_kind = 'on_account' AND EXISTS/.test(src) && (src.match(/p\.ref_kind = 'bill' AND p\.amount_minor > 0 AND EXISTS/g) || []).length === 2, true, 'E: the EXISTS are asked only of the rows that read them');
  console.log('movein-scope-1220: ' + n + ' checks passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
