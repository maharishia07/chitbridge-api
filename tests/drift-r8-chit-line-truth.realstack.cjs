'use strict';
/**
 * tests/drift-r8-chit-line-truth.realstack.cjs - DRIFT R8 (29 Nov 2026), chit_line: the chit's live line is ONE figure on every seat, read through GET /api/chits/:id (the one-shot CTE).
 * HAND-COMPUTED  S sends R an order: line 1 rice 10 kg @ 100 (1000), line 2 salt 5 kg @ 40 (200). S amends line 1 to 8 kg @ 120 (live 960). S delivers 3 kg of rice.
 *   D-1  S detail: live set line 1 = 8 @ 120 and line_delivery[rice].ordered 8, .delivered 3, .price 120 (the AMENDED price, ORD-FIX O3). Before this PR the one-shot CTE left price out: null.
 *   D-2  the same price equals chit_line.price read as the owner of the table (SELECT), the figure the screen is meant to show.
 *   D-3  R detail: R's own copy is not amended (b143: a copy is private): line 1 = 10 kg @ 100, delivered 0; S's amendment never leaks into R's answer.
 *   D-4  an outsider shop reads the same refusal as a chit that does not exist (no existence leak).
 * CI: picked up by the T2 loop over tests/*-truth.realstack.cjs.   Run: API_BASE=... TRUTH_DB=... node tests/drift-r8-chit-line-truth.realstack.cjs   CARD 01-rail-core-the-chit/chits-routes
 */
const H = require('./lib/truth-harness.cjs');
const { Client } = require('pg');
const { j, kase, expect, freshShop, finish, DB } = H;
const RUN = 'dr8' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const asOwner = async (sql, args) => { const c = new Client({ connectionString: DB }); await c.connect(); try { return (await c.query(sql, args)).rows; } finally { await c.end(); } };
(async () => {
  const au = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
  const S = await freshShop(RUN + 's', 'Seller', au), R = await freshShop(RUN + 'r', 'Receiver', au), X = await freshShop(RUN + 'x', 'Outsider', au);
  const no = 'D' + RUN;
  const sent = await j('/api/chits/send', { method: 'POST', token: S.token, body: { recipients: [{ bridge_id: R.bridge, display_name: R.name, kind: 'to' }], purpose: 'order', subject: no, manual_subject: no, client_ref: no, business_json: { order_no: no }, line_items: [{ particulars: 'Rice sack', quantity: 10, unit: 'kg', price: 100, total: 1000 }, { particulars: 'Salt', quantity: 5, unit: 'kg', price: 40, total: 200 }] } });
  expect(sent.status === 200, 'order did not send: ' + sent.status);
  const chit = sent.b.chit_id || (sent.b.chit && sent.b.chit.chit_id);
  const lineOf = async (shop, seq) => (await asOwner('SELECT line_id::text AS id, quantity::float AS q, price::float AS p FROM chit_line WHERE entity_id = $1 AND chit_id = $2 ORDER BY seq, line_id', [shop.entity, chit]))[seq];
  const sRice = await lineOf(S, 0);
  const am = await j('/api/chits/' + chit + '/amend', { method: 'POST', token: S.token, body: { edits: [{ line_index: 0, line: { particulars: 'Rice sack', quantity: 8, unit: 'kg', price: 120 }, reason_code: 'other', reason: 'drift r8 hand case' }] } });
  expect(am.status === 200 || am.status === 201, 'amend: ' + am.status + ' ' + JSON.stringify(am.b).slice(0, 200));
  const dv = await j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: S.token, body: { rows: [{ line_id: sRice.id, quantity: 3, unit: 'kg' }] } });
  expect(dv.status === 200, 'deliver: ' + dv.status);
  await kase('D-1', 'S detail: line_delivery of the amended line = 8 ordered, 3 delivered, price 120', async () => {
    const d = await j('/api/chits/' + chit, { token: S.token });
    expect(d.status === 200, 'detail ' + d.status);
    const e = (d.b.line_delivery || {})[sRice.id];
    expect(e && e.ordered === 8 && e.delivered === 3 && e.price === 120, 'line_delivery ' + JSON.stringify(e));
    expect(d.b.lines_from === 'chit_line', 'lines_from ' + d.b.lines_from);
  });
  await kase('D-2', 'the detail price equals chit_line.price read as the table owner', async () => {
    const own = await lineOf(S, 0);
    const d = await j('/api/chits/' + chit, { token: S.token });
    expect(own.p === 120 && own.q === 8 && d.b.line_delivery[sRice.id].price === own.p, 'table ' + JSON.stringify(own));
  });
  await kase('D-3', 'R detail: its own copy, 10 kg @ 100, nothing delivered by R, S amendment not leaked', async () => {
    const rRice = await lineOf(R, 0);
    const d = await j('/api/chits/' + chit, { token: R.token });
    expect(d.status === 200, 'R detail ' + d.status);
    const e = (d.b.line_delivery || {})[rRice.id];
    expect(e && e.ordered === 10 && e.price === 100 && !JSON.stringify(d.b.line_delivery).includes('"price":120'), 'R line_delivery ' + JSON.stringify(e));
  });
  await kase('D-4', 'an outsider reads the same refusal as a chit that does not exist', async () => {
    const real = await j('/api/chits/' + chit, { token: X.token });
    const none = await j('/api/chits/00000000-0000-4000-8000-000000000001', { token: X.token });
    expect(real.status === none.status && real.status >= 400 && (real.b && real.b.code) === (none.b && none.b.code), real.status + ' ' + JSON.stringify(real.b).slice(0, 120) + ' vs ' + none.status + ' ' + JSON.stringify(none.b).slice(0, 120));
  });
  finish('drift-r8-chit-line');
})().catch((e) => { console.error(e); process.exit(1); });
