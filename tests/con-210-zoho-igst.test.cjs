// @guard
/**
 * tests/con-210-zoho-igst.test.cjs — CON-210 · a bill from another state goes to Zoho with IGST, never with the CGST+SGST group.
 * OWNS      the proof for tools/tally-connector/adapters/zoho.js pushPurchase (and the missing-IGST refusal on the sales side too)
 * CALLED BY scripts/guards.cjs
 * FLOW      the stand-in Zoho (fake-zoho.js) on a free port → real adapter.pushPurchase / pushOrder → GET /_bills → what Zoho was told
 * CARD      23-connectors-and-integrations/tally-connector
 * Hand-computed: one line, 1 x 1,000.00 before tax, 18%. Inside state 33: CGST 90.00 + SGST 90.00 = 180.00, total 1,180.00, tax gst18.
 * Across 29 to 33: IGST 180.00, total 1,180.00, tax igst18.
 * The bill's own tax wins: seller 29, buyer 33, place of supply 29, CGST 90.00 + SGST 90.00 = gst18, input tax 180.00, destination KA (29).
 * A rate Zoho does not hold (28%, list has 5, 12, 18) is refused inside one state too.
 */
'use strict';
const path = require('path'), http = require('http'), net = require('net');
const { spawn } = require('child_process');
const { ok, done } = require('./lib/cat-proof-kit.cjs');
const DIR = path.join(__dirname, '..', 'tools', 'tally-connector');
const zoho = require(path.join(DIR, 'adapters', 'zoho.js'));

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });
async function start(env) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(DIR, 'fake-zoho.js'), String(port)], { windowsHide: true, env: Object.assign({}, process.env, env), stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res, no) => { child.stdout.once('data', res); child.once('error', no); child.once('exit', () => no(new Error('fake-zoho exited'))); });
  return { port, stop: () => child.kill() };
}
const get = (port, url) => new Promise((res, no) => { http.get({ host: '127.0.0.1', port, path: url, headers: { authorization: 'Zoho-oauthtoken t' } }, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => res(JSON.parse(d))); }).on('error', no); });
const adapter = (port) => zoho({ zoho: { base: 'http://127.0.0.1:' + port, org: '1', token: 't' }, log: () => {} });
const purchase = (sellerState, ref) => {
  const across = sellerState !== '33';
  return { chit_id: ref + '-0000', ref, at: '2026-12-25T10:00:00Z', seller: { name: 'Maker ' + sellerState, gstin: null, state_code: sellerState }, buyer_state: '33',
    items: [{ name: 'Thing', qty: 1, rate: 1000, ass: 1000, gst_rate: 18, unit: 'nos' }], taxes: across ? { cgst: 0, sgst: 0, igst: 180, cess: 0 } : { cgst: 90, sgst: 90, igst: 0, cess: 0 }, total: 1180 };
};
async function bill(env, sellerState, change) {
  const z = await start(env);
  try {
    let result, error;
    try { result = await adapter(z.port).pushPurchase(Object.assign(purchase(sellerState, 'CB-T' + sellerState), change)); } catch (e) { error = e; }
    return { result, error, bills: await get(z.port, '/_bills') };
  } finally { z.stop(); }
}
const taxId = (r) => r.bills[0] && r.bills[0].line_items[0].tax_id;

(async () => {
  console.log('\nCON-210 · Zoho bills: IGST across states');
  let r = await bill({}, '33');
  ok('A inside one state (33 to 33) the bill line carries gst18', taxId(r) === 'gst18', taxId(r) || (r.error && r.error.message));
  ok('A the tax figure is read from Zoho: 180.00', r.result && r.result.input_tax === 180, JSON.stringify(r.result));
  r = await bill({}, '29');
  ok('B across states (29 to 33) the bill line carries igst18', taxId(r) === 'igst18', taxId(r) || (r.error && r.error.message));
  ok('B the tax figure is read from Zoho: 180.00', r.result && r.result.input_tax === 180, JSON.stringify(r.result));
  r = await bill({ FAKE_ZOHO_IGST_FIRST: '1' }, '33');
  ok('C IGST first in the list: inside one state is still gst18', taxId(r) === 'gst18', taxId(r));
  r = await bill({ FAKE_ZOHO_IGST_FIRST: '1' }, '29');
  ok('C IGST first in the list: across states is igst18', taxId(r) === 'igst18', taxId(r));
  r = await bill({ FAKE_ZOHO_NO_IGST: '18' }, '29');
  ok('D no IGST18 in Zoho: the purchase is refused in words and no bill is made', !!r.error && /no IGST 18%/.test(r.error.message) && r.bills.length === 0, r.error ? r.error.message : 'made a bill with ' + taxId(r));

  r = await bill({}, '29', { place_of_supply: '29', taxes: { cgst: 90, sgst: 90, igst: 0, cess: 0 } });
  ok('E CGST + SGST on the bill wins over the two states: gst18', taxId(r) === 'gst18', taxId(r) || (r.error && r.error.message));
  ok('E input tax 180.00 and the destination is the place of supply (29, KA)', r.result && r.result.input_tax === 180 && r.bills[0].destination_of_supply === 'KA', JSON.stringify([r.result, r.bills[0] && r.bills[0].destination_of_supply]));
  r = await bill({}, '33', { items: [{ name: 'Thing', qty: 1, rate: 1000, ass: 1000, gst_rate: 28, unit: 'nos' }], taxes: { cgst: 140, sgst: 140, igst: 0, cess: 0 }, total: 1280 });
  ok('F 28% is not in Zoho: refused in words inside one state, no bill', !!r.error && /no CGST \+ SGST group for 28%/.test(r.error.message) && r.bills.length === 0, r.error ? r.error.message : 'made a bill with ' + taxId(r));
  r = await bill({}, '33', { place_of_supply: '29', taxes: { cgst: 0, sgst: 0, igst: 0, cess: 0 } });
  ok('G a bill with neither tax asks the states, place of supply first: igst18', taxId(r) === 'igst18', taxId(r) || (r.error && r.error.message));

  const z = await start({ FAKE_ZOHO_NO_IGST: '18' });
  try {
    const ad = adapter(z.port);
    ad.ensureParty = async () => ({ customer_id: 'c1' });
    let error;
    try {
      await ad.pushOrder({ chit_id: 'ORD-0000-1', buyer: 'B', at: '2026-12-25', lines: [{ name: 'Thing', qty: 1, price: 1000, total: 1000, gst_rate: 18 }],
        b2b: { buyer: { name: 'B', gstin: '29ABCDE1234F1Z5', state_code: '29' }, place_of_supply: '29', taxes: { igst: 180 }, items: [] } });
    } catch (e) { error = e; }
    const invoices = await get(z.port, '/_invoices');
    ok('D the sales side refuses the same way and makes no invoice', !!error && /no IGST 18%/.test(error.message) && invoices.length === 0, error ? error.message : 'invoice made');
  } finally { z.stop(); }
  done();
})();
