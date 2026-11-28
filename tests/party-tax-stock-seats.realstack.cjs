'use strict';
/**
 * tests/party-tax-stock-seats.realstack.cjs - DRIFT R7 (28 Nov 2026): party_tax_id + stock_balance on REAL Postgres as cb_app (RLS on), through the real routes (harness of tests/books-balance-carry-seats.realstack.cjs).
 * ACCESS (per seat): the same question asked by the owner, a manager (editor actor), staff (commenter), a cashier (viewer) and an outsider (another business) answers the OWNER's figure, or the seat is refused (403, no figure);
 * the outsider's own answer holds nothing of this shop (RLS). A per-seat differential proves ACCESS only; the FIGURE RULES below are proved where the readers differ.
 * FIGURE RULE 1 (party_tax_id, IN-F-01 option A, coordinator 28 Nov): the party's own row (what the editor saves) is the buyer tax id, the identity's own value (the add-customer door) only the fallback.
 *   HAND  shop state 29 sells one pump 1000.00 at 18%. Buyer door GSTIN state 29, then the editor saves state 27: the till row must read the state-27 number and the invoice must be IGST 180.00
 *   (on the door number it was CGST 90.00 + SGST 90.00). AU twin: door ABN 51824753556, editor ABN 51824750770.
 *   buyerTaxIdSql (the SQL twin) must equal buyerTaxId (the JS decision) on real rows: identity only, party only, both and different, both and equal, empty identity.
 * FIGURE RULE 2 (stock_balance): receipt 10 @ 5.00 then receipt 10 @ 7.00 then a sale of 4: on hand 16, avg cost 6.00 (value 96.00); a cost-blind seat gets the quantity and no avg_cost.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/party-tax-stock-seats.realstack.cjs   (CI: the integration job)   CARD 11-crm-and-marketing/crm-parties
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'driftr7_test_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
fakeAuth.requireScope = () => (req, res, next) => next();
fakeAuth.forgetKey = () => {};
fakeAuth.keyAlive = () => true;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const ident = require(path.join(API, 'lib', 'local-identity.js'));
const partyFields = require(path.join(API, 'lib', 'party-fields.js'));
const stockStore = require(path.join(API, 'lib', 'stock-store.js'));
const taxLines = require(path.join(API, 'lib', 'tax-lines.js'));
const taxShelf = require(path.join(API, 'lib', 'tax-shelf.js'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'r7' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function kase(id, title, fn) { try { await fn(); ok(id + ' ' + title, true); } catch (e) { ok(id + ' ' + title, false, e.stack || e.message); } }
const expect = (c, said) => { if (!c) throw new Error(said); };

async function business(tag, country, currency) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', $3, $4, $5) RETURNING identity_id, display_name", [bridgeId, 'Drift r7 ' + tag + ' ' + RUN, country, currency, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
const seatOf = (biz, level, costs) => ({ identity_id: crypto.randomUUID(), identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: level, access_level: level, whole_entity: true, can_see_costs: costs });
let base = '';
async function call(who, method, route, body) {
  const res = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'r7-' + crypto.randomUUID() }, body: body === undefined ? undefined : JSON.stringify(body) });
  let b = null;
  try { b = await res.json(); } catch (_) { b = null; }
  return { status: res.status, body: b };
}
const D36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const gstin = (state) => { const b = state + 'AAAAA0000A1Z'; let s = 0; for (let i = 0; i < 14; i++) { const v = D36.indexOf(b[i]) * (i % 2 ? 2 : 1); s += Math.floor(v / 36) + (v % 36); } return b + D36[(36 - (s % 36)) % 36]; };
const addCustomer = async (M, name, taxId) => {
  const added = await withEntity(M.id, (h) => ident.addCustomer(h, M.id, { name: name + ' ' + RUN, phone: '', gstin: taxId || '', via: 'manual' }));
  if (!added || added.refused || !added.local) throw new Error('seed customer refused: ' + JSON.stringify(added));
  return added.local.identity_id;
};
const customerOf = (snap, id) => ((snap.body && snap.body.customers) || []).find((c) => String(c.identity_id || c.id) === String(id));
const listIdOf = async (M, identityId) => (await withEntity(M.id, (h) => h.query('SELECT customer_list_id FROM customer_list WHERE owner_entity_id = $1 AND customer_identity_id = $2', [M.id, identityId]))).rows[0].customer_list_id;
const snapshot = (who) => call(who, 'GET', '/api/till/snapshot');

async function main() {
  const IN = await business('i', 'IN', 'INR'); const AU = await business('a', 'AU', 'AUD'); const X = await business('x', 'IN', 'INR');
  const app = express();
  app.use(express.json());
  app.use('/api/till', require(path.join(API, 'routes', 'till.js')));
  app.use('/api/relationships', require(path.join(API, 'routes', 'relationships.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const words = taxShelf.taxIdWordsOfPacks();
    const A = gstin('29'), B = gstin('27'), ABN_A = '51824753556', ABN_B = '51824750770';
    const seats = (M) => [['owner', ownerOf(M), true], ['manager (editor actor)', seatOf(M, 'editor', true), true], ['staff (commenter)', seatOf(M, 'commenter', false), false], ['cashier (viewer)', seatOf(M, 'viewer', false), false], ['outsider (another business)', ownerOf(X), 'other']];

    /* ---- party_tax_id: the SQL twin equals the JS decision on real rows ---- */
    const cases = {};
    await kase('R7-01', 'buyerTaxIdSql equals buyerTaxId on real rows (identity only, party only, both differ, both equal, empty identity)', async () => {
      cases.idOnly = await addCustomer(IN, 'Id only', A);
      cases.partyOnly = await addCustomer(IN, 'Party only', '');
      cases.differ = await addCustomer(IN, 'Differ', A);
      cases.equal = await addCustomer(IN, 'Equal', A);
      cases.empty = await addCustomer(IN, 'Empty', '');
      await withEntity(IN.id, async (h) => {
        await partyFields.saveTaxIds(h, IN.id, cases.partyOnly, [{ scheme: 'GSTIN', value: gstin('07') }]);
        await partyFields.saveTaxIds(h, IN.id, cases.differ, [{ scheme: 'GSTIN', value: gstin('19') }]);
        await partyFields.saveTaxIds(h, IN.id, cases.equal, [{ scheme: 'GSTIN', value: A }]);
      });
      const got = await withEntity(IN.id, async (h) => {
        const twin = (await h.query(`SELECT i.identity_id, i.gstn, ${partyFields.buyerTaxIdSql('$1', '$2', 'i.identity_id', 'i.gstn')} AS v FROM customer_list c JOIN identities i ON i.identity_id = c.customer_identity_id WHERE c.owner_entity_id = $1`, [IN.id, words])).rows;
        const out = [];
        for (const r of twin) out.push({ id: r.identity_id, twin: r.v, js: partyFields.buyerTaxId(r.gstn, await partyFields.taxIdsOf(h, IN.id, { partyId: r.identity_id }), words) });
        return out;
      });
      const by = Object.fromEntries(got.map((r) => [r.id, r]));
      for (const r of got) expect((r.twin || null) === (r.js || null), 'twin ' + r.twin + ' js ' + r.js);
      expect(by[cases.idOnly].twin === A && by[cases.partyOnly].twin === gstin('07') && by[cases.differ].twin === gstin('19') && by[cases.equal].twin === A && !by[cases.empty].twin, JSON.stringify(got));
    });
    await kase('R7-02', 'RLS backstop: another business reads none of this shop tax-id rows', async () => {
      const rows = await withEntity(X.id, (h) => partyFields.taxIdsOf(h, X.id, { partyId: cases.differ }));
      const rows2 = await withEntity(X.id, (h) => h.query('SELECT count(*)::int AS n FROM party_tax_id WHERE owner_entity_id = $1', [IN.id]));
      expect(rows.length === 0 && rows2.rows[0].n === 0, 'rows ' + rows.length + ' / ' + rows2.rows[0].n);
    });

    /* ---- the drift: the door says A, the editor then says B, the till and the invoice must say B ---- */
    const idIn = await addCustomer(IN, 'Buyer', A);
    const beforeEdit = await snapshot(ownerOf(IN));
    await kase('R7-03', 'before the edit the till row carries the door GSTIN (the owner reads the snapshot)', async () => {
      expect(beforeEdit.status === 200, 'snapshot ' + beforeEdit.status + ' ' + JSON.stringify(beforeEdit.body).slice(0, 300));
      const c = customerOf(beforeEdit, idIn); expect(c && c.gstin === A, 'row ' + JSON.stringify(c));
    });
    await kase('R7-04', 'the party editor saves the state-27 GSTIN (route PATCH /api/relationships/customers/:id)', async () => {
      const r = await call(ownerOf(IN), 'PATCH', '/api/relationships/customers/' + (await listIdOf(IN, idIn)), { tax_ids: [{ scheme: 'GSTIN', value: B }] });
      expect(r.status === 200, 'patch ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 300));
    });
    const owner = await snapshot(ownerOf(IN));
    await kase('R7-05', 'FIGURE RULE 1: after the edit the till row carries the editor value (before the fix it kept the door value: the drift)', async () => {
      const c = customerOf(owner, idIn); expect(c && c.gstin === B, 'row ' + JSON.stringify(c));
    });
    await kase('R7-06', 'HAND invoice: shop state 29, 1000.00 at 18%: door GSTIN (state 29) = CGST 90 + SGST 90; editor GSTIN (state 27) = IGST 180', async () => {
      const S = { Gstin: gstin('29'), State: '29', RegType: 'regular', Country: 'IN' };
      const inv = (g) => taxLines.invoiceFor({ lines: [{ name: 'Pump', quantity: 1, price: 1000, gst_rate: 18, hsn: '8413', unit: 'pcs' }], seller: S, buyer: { Gstin: g, Pos: taxLines.stateUnder(g, 'IN'), Country: 'IN' }, chit_id: 'R7', at: '2026-11-10' }).invoice.ValDtls;
      const a = inv(A), b = inv(customerOf(owner, idIn).gstin);
      expect(a.CgstVal === 90 && a.SgstVal === 90 && a.IgstVal === 0, 'A ' + JSON.stringify(a));
      expect(b.CgstVal === 0 && b.SgstVal === 0 && b.IgstVal === 180, 'B ' + JSON.stringify(b));
    });
    await kase('R7-13', 'a bill issued on the door GSTIN is unchanged after the editor saved another: same BuyerDtls.Gstin, CGST 90 + SGST 90, paperOf the same (bill-paper reads only the stored bill)', async () => {
      const billPaper = require(path.join(API, 'lib', 'bill-paper.js'));
      const S = { Gstin: gstin('29'), State: '29', RegType: 'regular', Country: 'IN' };
      const issued = taxLines.invoiceFor({ lines: [{ name: 'Pump', quantity: 1, price: 1000, gst_rate: 18, hsn: '8413', unit: 'pcs' }], seller: S, buyer: { Gstin: A, Pos: '29', Country: 'IN' }, chit_id: 'R7-OLD', at: '2026-11-10' }).invoice;
      const bill = { invoice: issued, customer: { name: 'Buyer', gstin: A }, purpose: 'sale' };
      const stored = JSON.stringify(bill), before = JSON.stringify(billPaper.paperOf({ business_json: bill, country: 'IN', currency: 'INR' }));
      const again = await snapshot(ownerOf(IN)); /* the editor value B is already saved (R7-04) */
      expect(customerOf(again, idIn).gstin === B, 'editor value not in force');
      expect(JSON.stringify(bill) === stored && bill.invoice.BuyerDtls.Gstin === A, 'the stored bill moved');
      expect(bill.invoice.ValDtls.CgstVal === 90 && bill.invoice.ValDtls.SgstVal === 90 && bill.invoice.ValDtls.IgstVal === 0, JSON.stringify(bill.invoice.ValDtls));
      expect(JSON.stringify(billPaper.paperOf({ business_json: bill, country: 'IN', currency: 'INR' })) === before, 'paperOf changed');
    });
    for (const [name, who, kind] of seats(IN)) {
      await kase('R7-07 ' + name, 'the till snapshot: the owner figure, or refused with no figure', async () => {
        const r = await snapshot(who);
        if (kind === true) { const c = customerOf(r, idIn); expect(r.status === 200 && c && c.gstin === B, name + ' ' + r.status + ' ' + JSON.stringify(c)); }
        else if (kind === 'other') { expect(r.status !== 200 || !customerOf(r, idIn), 'outsider saw the customer'); expect(!JSON.stringify(r.body || {}).includes(B), 'outsider saw the GSTIN'); }
        else expect(r.status === 403 && !JSON.stringify(r.body || {}).includes(B), name + ' ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 200));
      });
    }
    await kase('R7-08', 'AU twin: door ABN, then editor ABN, the till row carries the editor ABN', async () => {
      const id = await addCustomer(AU, 'AU buyer', ABN_A);
      const r = await call(ownerOf(AU), 'PATCH', '/api/relationships/customers/' + (await listIdOf(AU, id)), { tax_ids: [{ scheme: 'ABN', value: ABN_B }] });
      expect(r.status === 200, 'patch ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 300));
      const s = await snapshot(ownerOf(AU)); const c = customerOf(s, id);
      expect(c && c.gstin === ABN_B, 'row ' + JSON.stringify(c));
    });
    await kase('R7-09', 'the one reader has a scheme filter (Udyam flag) and an all-rows form (move-in export)', async () => {
      const id = await addCustomer(IN, 'Udyam buyer', '');
      await withEntity(IN.id, (h) => partyFields.saveTaxIds(h, IN.id, id, [{ scheme: 'UDYAM', value: 'UDYAM-KA-01-0000001' }]));
      const u = await withEntity(IN.id, (h) => partyFields.taxIdsOf(h, IN.id, { scheme: 'UDYAM' }));
      const all = await withEntity(IN.id, (h) => partyFields.taxIdsOf(h, IN.id, {}));
      expect(u.length === 1 && String(u[0].party_id) === String(id) && all.length > u.length, JSON.stringify([u.length, all.length]));
    });

    /* ---- stock_balance ---- */
    const item = crypto.randomUUID();
    await kase('R7-10', 'seed: receipt 10 @ 5.00, receipt 10 @ 7.00, sale 4 (through stock-store.post, the one writer)', async () => {
      const mv = (reason, qty, rate, n) => ({ item_id: item, reason, qty, rate, unit: 'pcs', ref: RUN + '-' + n, line_ref: '1' });
      for (const m of [mv('purchase', 10, 5, 'r1'), mv('purchase', 10, 7, 'r2'), mv('sale', 4, undefined, 's1')]) { const r = await stockStore.post(IN.id, m, withEntity); expect(r && r.ok !== false, JSON.stringify(r)); }
    });
    for (const [name, who, kind] of seats(IN)) {
      await kase('R7-11 ' + name, 'GET /api/till/stock: on hand 16 and avg cost 6.00 for a seat that may see costs, quantity only for a cost-blind seat, nothing of this shop for the outsider', async () => {
        const r = await call(who, 'GET', '/api/till/stock');
        const b = r.body && r.body.balances && r.body.balances[item];
        if (kind === true) expect(r.status === 200 && b && Number(b.qty) === 16 && Number(b.avg_cost) === 6, name + ' ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 300));
        else if (kind === 'other') expect(!b, 'outsider saw the stock ' + JSON.stringify(b));
        else expect(r.status === 403 || (b && Number(b.qty) === 16 && b.avg_cost === undefined), name + ' ' + r.status + ' ' + JSON.stringify(b));
      });
    }
    await kase('R7-12', 'the sheet agrees: 16 x 6.00 = 96.00, and the cost-blind view hides avg_cost only', async () => {
      const blind = await call(seatOf(IN, 'editor', false), 'GET', '/api/till/stock');
      const b = blind.body && blind.body.balances && blind.body.balances[item];
      expect(blind.status === 200 && b && Number(b.qty) === 16 && b.avg_cost === undefined, 'cost-blind ' + blind.status + ' ' + JSON.stringify(b));
      const row = (await withEntity(IN.id, (h) => h.query('SELECT qty, value, avg_cost FROM stock_balance WHERE entity_id = $1 AND item_id = $2', [IN.id, item]))).rows[0];
      expect(row && Number(row.qty) === 16 && Number(row.value) === 96 && Number(row.avg_cost) === 6, JSON.stringify(row));
    });
  } finally { await new Promise((r) => server.close(r)); }
  console.log(pass + ' ok, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('FAIL ' + e.stack); process.exit(1); });
