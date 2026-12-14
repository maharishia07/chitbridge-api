/**
 * entity-vertical.js — a hand-run script against ONE api, named by CB_API (PLT-101: no default target, production refused without CB_ALLOW_PROD=1).
 * OWNS      the script below: what it proves or seeds is described under this header; the target comes only from tests/lib/run-target.cjs apiBase().
 * CALLED BY by hand: CB_API=<local or SIT api> node scripts/entity-vertical.js (never in CI; tests/scripts-target.test.cjs checks its target rule).
 * FLOW      apiBase() refuses before any request ──▶ the script runs its steps against CB_API.
 * CARD      28-platform-and-operations/hosting-and-deploy
 */
// entity-vertical.js — proves PER-ENTITY / VERTICAL minting: each entity's signal chit records the entity's OWN
// minted constitution. Beta Traders is minted onto 'service-desk@v1' (b73); Alpha (unstamped) falls back to 'base@v1'.
// Same rail, same capability, DIFFERENT vertical per entity. Run: node scripts/entity-vertical.js
const BASE = require('../tests/lib/run-target.cjs').apiBase('entity-vertical.js');
let PASS = 0,
  FAIL = 0;
function check(n, ok, d) {
  if (ok) {
    PASS++;
    console.log('  ✓ ' + n + (d ? '  ' + d : ''));
  } else {
    FAIL++;
    console.log('  ✗ ' + n + (d ? '  — ' + d : ''));
  }
}
async function api(method, apiPath, { token, key, body } = {}) {
  const jsonHeaders = { 'Content-Type': 'application/json' };
  if (token) jsonHeaders.Authorization = 'Bearer ' + token;
  if (key) jsonHeaders['X-Bridge-Key'] = key;
  const reply = await fetch(BASE + apiPath, { method: method, headers: jsonHeaders, body: body ? JSON.stringify(body) : undefined });
  let j = null;
  try {
    j = await reply.json();
  } catch (_) {}
  return { status: reply.status, json: j };
}
async function login(name) {
  const reply = await api('POST', '/api/entities/register', { body: { email: name } });
  const v = await api('POST', '/api/entities/verify', { body: { email: reply.json.email, otp: reply.json && reply.json.dev_otp } });
  return v.json.token;
}
// fire one signal for a logged-in entity and return the chit's full detail JSON (as a string blob)
async function fireSignal(token) {
  const reply = await api('POST', '/api/connectors', {
    token,
    body: { display_name: 'VERT ' + Date.now().toString().slice(-5), type: 'iot', config: { mode: 'push' } }
  });
  const connId = reply.json && reply.json.connector && reply.json.connector.identity_id;
  const key = reply.json && reply.json.provision_key;
  await api('POST', '/api/connectors/' + connId + '/connections', {
    token,
    body: { ref: 'Gate', direction: 'in', config: { folder: 'Vert', device_id: 'gw' } }
  });
  const conns = await api('GET', '/api/connectors/' + connId + '/connections', { token });
  const bridge = ((conns.json && conns.json.connections) || [])[0] && ((conns.json && conns.json.connections) || [])[0].bridge_id;
  const ingestReply = await api('POST', '/api/connectors/ingest', { key, body: { bridge_id: bridge, signal: 'vehicle', value: '1' } });
  const chitDetail = await api('GET', '/api/chits/' + (ingestReply.json && ingestReply.json.chit_id), { token });
  return JSON.stringify(chitDetail.json || {});
}
(async () => {
  console.log('== PER-ENTITY / VERTICAL minting ==\n');
  const alphaSession = await login('Alpha Timbers');
  const betaSession = await login('Beta Traders');

  const aBlob = await fireSignal(alphaSession);
  check(
    'Alpha (unstamped) → chit governed by DEFAULT constitution base@v1',
    aBlob.indexOf('base@v1') >= 0,
    aBlob.indexOf('base@v1') >= 0 ? '' : '(b72/b73 applied?)'
  );
  check('Alpha chit is NOT on the service-desk vertical', aBlob.indexOf('service-desk@v1') < 0);

  const bBlob = await fireSignal(betaSession);
  check(
    'Beta (minted) → chit governed by its VERTICAL constitution service-desk@v1',
    bBlob.indexOf('service-desk@v1') >= 0,
    bBlob.indexOf('service-desk@v1') >= 0 ? '' : '(b73 minted Beta?)'
  );
  check(
    'both still carry the same capability + pattern (only the vertical differs)',
    aBlob.indexOf('connector@v1') >= 0 && bBlob.indexOf('connector@v1') >= 0 && bBlob.indexOf('iot-signal@v1') >= 0
  );

  done();
})().catch((e) => {
  console.error(e);
  done();
});
function done() {
  console.log('\n== RESULT ==  PASS ' + PASS + '  ·  FAIL ' + FAIL);
  process.exit(0);
}
