// @guard
'use strict';
/**
 * tests/connector-fakes.test.cjs — pins the three stand-in servers the connector proofs run against (tools/tally-connector/fake-tally.js, fake-zoho.js, fake-gofrugal.js), started on free ports:
 *   · Tally: the stock Export answers the 3 items, an unknown request is a 400, an Import Data voucher is remembered with its reference and /_reset clears it
 *   · Zoho: no oauth token is a 401 (code 57), the items list answers with one, a bad URL is a 404 (code 5)
 *   · GoFrugal: a wrong X-Auth-Token is a 401, the right one lists 3 items, an unknown path is a 404
 * No database, no network beyond localhost. Run: node tests/connector-fakes.test.cjs
 */
const assert = require('assert');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');
const DIR = path.join(__dirname, '..', 'tools', 'tally-connector');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  PASS  ' + name); } catch (e) { fail++; console.error('  FAIL  ' + name + '\n        ' + (e && e.message)); } };

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
function call(port, method, url, body, headers) {
  return new Promise((ok, no) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: headers || {} }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => ok({ status: res.statusCode, body: d })); });
    r.on('error', no); r.end(body || undefined);
  });
}
async function start(file, extraArgs) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(DIR, file), String(port)].concat(extraArgs || []), { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, no) => { child.stdout.once('data', ok); child.once('error', no); child.once('exit', () => no(new Error(file + ' exited'))); });
  return { port, stop: () => child.kill() };
}

(async () => {
  const tally = await start('fake-tally.js'), zoho = await start('fake-zoho.js'), gofr = await start('fake-gofrugal.js');
  try {
    await t('Tally: the stock Export lists the 3 items', async () => {
      const r = await call(tally.port, 'POST', '/', '<ENVELOPE><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE></ENVELOPE>');
      assert.strictEqual(r.status, 200);
      assert.strictEqual((r.body.match(/<STOCKITEM /g) || []).length, 3);
    });
    await t('Tally: an unknown request is a 400', async () => assert.strictEqual((await call(tally.port, 'POST', '/', '<x/>')).status, 400));
    await t('Tally: an Import Data voucher is remembered with its reference, and /_reset clears it', async () => {
      const r = await call(tally.port, 'POST', '/', '<ENVELOPE><TALLYREQUEST>Import Data</TALLYREQUEST><REFERENCE>INV-7</REFERENCE><VOUCHER VCHTYPE="Sales"></VOUCHER></ENVELOPE>');
      assert.ok(/<CREATED>1<\/CREATED>/.test(r.body));
      const list = JSON.parse((await call(tally.port, 'GET', '/_vouchers')).body);
      assert.deepStrictEqual([list.length, list[0].ref, list[0].vtype], [1, 'INV-7', 'Sales']);
      await call(tally.port, 'GET', '/_reset');
      assert.strictEqual(JSON.parse((await call(tally.port, 'GET', '/_vouchers')).body).length, 0);
    });
    await t('Zoho: no oauth token is a 401 with code 57', async () => {
      const r = await call(zoho.port, 'GET', '/books/v3/items');
      assert.strictEqual(r.status, 401); assert.strictEqual(JSON.parse(r.body).code, 57);
    });
    await t('Zoho: with a token the items list answers, a bad URL is a 404 with code 5', async () => {
      const h = { Authorization: 'Zoho-oauthtoken t' };
      const r = await call(zoho.port, 'GET', '/books/v3/items', null, h);
      const j = JSON.parse(r.body);
      assert.ok(r.status === 200 && j.code === 0 && j.items.length >= 1 && j.items[0].item_id === 'z1');
      const n = await call(zoho.port, 'GET', '/books/v3/nothing', null, h);
      assert.deepStrictEqual([n.status, JSON.parse(n.body).code], [404, 5]);
    });
    await t('GoFrugal: a wrong token is a 401, the right one lists 3 items, an unknown path is a 404', async () => {
      assert.strictEqual((await call(gofr.port, 'GET', '/WebReporter/api/v1/items', null, { 'x-auth-token': 'bad' })).status, 401);
      const ok = await call(gofr.port, 'GET', '/WebReporter/api/v1/items', null, { 'x-auth-token': 'k' });
      assert.strictEqual(JSON.parse(ok.body).items.length, 3);
      assert.strictEqual((await call(gofr.port, 'GET', '/nope', null, { 'x-auth-token': 'k' })).status, 404);
    });
  } finally { tally.stop(); zoho.stop(); gofr.stop(); }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})();
