// @guard
'use strict';
/**
 * tests/movein-assumed-links-later-1220.test.cjs — THE SAME FILES IN ANY UPLOAD ORDER GIVE THE SAME ASSUMED LINKS (lane movein-order-1220; PM/verify/BOOKS-RERUN-2026-12-20.md "Open").
 * Made-up figures, a stateful fake book (rows, allocations, recording order) under the REAL applyAssumed/worldOf/scopeFor/planAssumed; only the books' writer (allocateTo) and reads are stubbed.
 *   F1 (Jul): A invoice I1 100.00 (1 Jul) · B invoice J1 50.00 (2 Jul).  F2 (Oct): A invoice I2 100.00 (1 Oct) + receipt R1 100.00 (5 Oct) · B receipt P1 50.00 (6 Oct).
 *   HAND: planned once from both files, in date order: R1 pays I1 (the oldest invoice of exactly that amount), P1 pays J1. Cash by invoice quarter (the surrogate of what the return counts): Q3 150.00, Q4 0.00.
 *   Newest first, planned per file (today's default): R1 pays I2 (the only invoice then): Q3 50.00, Q4 100.00 — the xero1 fault in small.
 *   A  oldest first, no flag = the HAND links · B  newest first, no flag = DIFFERENT (the red case, kept so the default is seen to be order-dependent)
 *   C  newest first with later,last = the HAND links and cash · D  oldest first with later,last = the same · E  a file flagged `later` writes nothing and says one sentence (deferred)
 *   H  ONE file (invoice and receipt together): no flag = a lone `last` (same links; a single-file move-in is unchanged), a lone `later` plans nothing
 *   I  three files, the receipt in a later-loaded file than its invoice, `later,later,last` = the hand link to the OLDEST invoice; the per-file wrong-link direction is case B
 *   K  `last` on a book that already holds an assumed link reads the WHOLE book (no party scope); an unflagged file after that stamp still reads a scope
 *   J  guard (source text): the door hands links_mode to MoveIn.apply · applyAssumed returns on `later` BEFORE it reads the world · applyLedger takes no older-file snapshot on a flagged file
 *   F  an unflagged first file keeps the links it wrote (not repaired), then a last file adds the rest · G  linksModeOf: absent, later, last, a bad value and another kind
 * It goes red when: applyAssumed stops returning early on `later` (C: the first file plans alone) · `last` stops planning every held contact (C) · the flag is ignored by the route helper (G).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Assumed = require('../lib/move-in-assumed-links');
const Ledger = require('../lib/move-in-ledger');
const Tax = require('../lib/books-return-tax-basis');
const Store = require('../lib/books-store');
const { linksModeOf } = require('../lib/books-movein');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const UA = '11111111-1111-1111-1111-111111111111', UB = '22222222-2222-2222-2222-222222222222';
const chart = [{ role: 'debtors', account_id: 'AR' }];
const bill = (no, party, day, minor) => ({ party_id: party, ref: 'movein-gl:xero:' + no, ref_kind: 'bill', kind: 'sale', amount_minor: minor, day, dr_asset: false, cr_asset: false, has_other: true });
const pay = (no, party, day, minor) => ({ party_id: party, ref: 'movein-gl:xero:' + no, ref_kind: 'on_account', kind: 'payment', amount_minor: -minor, day, dr_asset: true, cr_asset: false, has_other: false });
const FILES = { F3: [bill(6, UA, '2026-07-03', 4000), bill(7, UA, '2026-10-02', 4000)], F4: [pay(8, UA, '2026-10-09', 4000)], F5: [bill(3, UA, '2026-10-01', 10000), pay(4, UA, '2026-10-05', 10000)], F1: [bill(1, UA, '2026-07-01', 10000), bill(2, UB, '2026-07-02', 5000)], F2: [bill(3, UA, '2026-10-01', 10000), pay(4, UA, '2026-10-05', 10000), pay(5, UB, '2026-10-06', 5000)] };

/** a fresh fake book; load(file, mode) = what the import does for one file → the answer */
function book() {
  const rows = [], allocs = [], scopes = [], state = { rec: 0, stampRec: -1 };
  const handle = { query: async (sql, args) => {
    if (/array_agg/.test(sql)) return { rows: [{ has: state.stampRec >= 0, fresh: [...new Set(rows.filter((r) => r.rec > state.stampRec).map((r) => r.party_id))] }] };
    scopes.push(args[3] || null);
    return { rows: rows.filter((r) => !args[3] || args[3].includes(r.party_id)).map((r, i) => Object.assign({}, r, { item_id: i + 1 })) };
  } };
  Store.items = async () => rows.map((r) => ({ ref: r.ref, against_ref: r.ref, ref_kind: r.ref_kind, amount_minor: r.amount_minor })).concat(allocs.flatMap((a) => [{ against_ref: a.against_ref, amount_minor: -a.amount_minor, ref_kind: 'allocation' }, { against_ref: a.credit_ref, amount_minor: a.amount_minor, ref_kind: 'allocation' }]));
  Ledger.allocateTo = async (h, e, ctx, mark, link) => { allocs.push({ credit_ref: link.credit_ref, against_ref: link.against_ref, amount_minor: link.amount_minor }); state.stampRec = state.rec; };
  return {
    allocs, scopes,
    async load(file, mode) {
      FILES[file].forEach((r) => rows.push(Object.assign({}, r, { rec: ++state.rec })));
      const out = { notes: [], rows: [] };
      await Assumed.applyAssumed(handle, 'shop', { world: { chart }, currency: 'AUD', touchedParties: new Set(FILES[file].map((r) => r.party_id)), links_mode: mode || null }, out, null);
      return out;
    },
    links: () => allocs.map((a) => a.credit_ref.slice(-1) + '>' + a.against_ref.slice(-1) + ':' + a.amount_minor).sort(),
    cash: () => allocs.reduce((sum, a) => { const inv = Object.values(FILES).flat().find((r) => r.ref === a.against_ref); sum[Number(inv.day.slice(5, 7)) <= 9 ? 'Q3' : 'Q4'] += a.amount_minor; return sum; }, { Q3: 0, Q4: 0 })
  };
}
const realCash = Tax.isCashNow, realItems = Store.items, realAllocate = Ledger.allocateTo;
(async () => {
  Tax.isCashNow = async () => true;
  try {
    const hand = ['4>1:10000', '5>2:5000'];
    const a = book(); await a.load('F1'); await a.load('F2');
    eq(a.links(), hand, 'A: oldest first = the hand links'); eq(a.cash(), { Q3: 15000, Q4: 0 }, 'A: cash by invoice quarter');
    const b = book(); await b.load('F2'); await b.load('F1');
    eq(b.links(), ['4>3:10000', '5>2:5000'], 'B: newest first, no flag, reads the invoice that was in then'); eq(b.cash(), { Q3: 5000, Q4: 10000 }, 'B: and the cash moves a quarter');
    const c = book(); const first = await c.load('F2', 'later'); await c.load('F1', 'last');
    eq(c.links(), hand, 'C: newest first with later,last = the hand links'); eq(c.cash(), { Q3: 15000, Q4: 0 }, 'C: the same cash');
    const d = book(); await d.load('F1', 'later'); await d.load('F2', 'last');
    eq(d.links(), hand, 'D: oldest first with later,last = the same');
    eq(first.assumed, { deferred: true, links: 0, payments: 0, refused: 0, on_account: 0, reversed: 0 }, 'E: a later file is deferred');
    eq(first.notes.length, 1, 'E: one sentence'); assert.ok(/waits for the last file/.test(first.notes[0])); n++;
    const e = book(); await e.load('F2', 'later'); eq(e.allocs.length, 0, 'E: nothing written by a later file');
    const f = book(); await f.load('F2'); eq(f.links(), ['4>3:10000'], 'F: an unflagged first file linked at once'); await f.load('F1', 'last'); eq(f.links().includes('4>3:10000'), true, 'F: and its link stands (not repaired)');
    const one = async (mode) => { const x = book(); await x.load('F5', mode); return x.links(); };
    eq(await one(null), ['4>3:10000'], 'H: one file, no flag: the receipt pays the invoice of its own file'); eq(await one('last'), await one(null), 'H: a lone last = no flag'); eq(await one('later'), [], 'H: a lone later writes nothing');
    const p = book(); await p.load('F4', 'later'); await p.load('F3', 'later'); await p.load('F1', 'last');
    eq(p.links().filter((x) => x.startsWith('8>')), ['8>6:4000'], 'I: plan-once: the receipt pays the oldest invoice of its amount, which sits in a file loaded after it');
    const k = book(); await k.load('F5'); k.scopes.length = 0; await k.load('F1', 'later'); await k.load('F2', 'last');
    eq(k.scopes.length > 0 && k.scopes.every((item) => item === null), true, 'K: last on a stamped book reads the whole book');
    const m = book(); await m.load('F5'); m.scopes.length = 0; await m.load('F1');
    eq(m.scopes.some((item) => item !== null), true, 'K: an unflagged file after a stamp still reads a scope');
    eq(linksModeOf({}, 'general_ledger'), { mode: null }, 'G: absent');
    eq(linksModeOf({ assumed_links: 'later' }, 'general_ledger'), { mode: 'later' }, 'G: later');
    eq(linksModeOf({ assumed_links: 'last' }, 'general_ledger'), { mode: 'last' }, 'G: last');
    eq(Boolean(linksModeOf({ assumed_links: 'soon' }, 'general_ledger').bad), true, 'G: a bad value is refused');
    eq(Boolean(linksModeOf({ assumed_links: 'later' }, 'contacts').bad), true, 'G: another kind is refused');
    const src = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
    const route = src('routes/books.js'), assumed = src('lib/move-in-assumed-links.js'), ledger = src('lib/move-in-ledger.js');
    eq(/MoveIn\.apply\([\s\S]{0,400}?links_mode: links\.mode/.test(route) && /linksModeOf[^;]*require\('\.\.\/lib\/books-movein'\)/.test(route), true, 'J: the import door reads linksModeOf and hands links_mode to MoveIn.apply');
    const body = assumed.slice(assumed.indexOf('async function applyAssumed'));
    eq(body.indexOf("links_mode === 'later'") > 0 && body.indexOf("links_mode === 'later'") < body.indexOf('worldOf('), true, 'J: applyAssumed returns on later before it reads the world');
    eq(/snapshotFor\(handle, entity, ctx\)/.test(ledger) && /ctx\.cashBasis && !ctx\.links_mode \?/.test(assumed), true, 'J: applyLedger takes no older-file snapshot on a flagged file');
  } finally { Tax.isCashNow = realCash; Store.items = realItems; Ledger.allocateTo = realAllocate; }
  console.log('movein-assumed-links-later-1220: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
