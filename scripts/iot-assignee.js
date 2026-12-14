/**
 * iot-assignee.js — a hand-run script against ONE api, named by CB_API (PLT-101: no default target, production refused without CB_ALLOW_PROD=1).
 * OWNS      the script below: what it proves or seeds is described under this header; the target comes only from tests/lib/run-target.cjs apiBase().
 * CALLED BY by hand: CB_API=<local or SIT api> node scripts/iot-assignee.js (never in CI; tests/scripts-target.test.cjs checks its target rule).
 * FLOW      apiBase() refuses before any request ──▶ the script runs its steps against CB_API.
 * CARD      28-platform-and-operations/hosting-and-deploy
 */
// iot-assignee.js — proves the RESOLUTION SEAM + default-assignee for IoT signals (the visibility fix):
// a device with a per-device default_assignee → the emitted signal chit is ASSIGNED to that co-assist.
// Also exercises the cascade (a device with none falls back to the entity default). Run: node scripts/iot-assignee.js
const BASE = require('../tests/lib/run-target.cjs').apiBase('iot-assignee.js');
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
  const o = reply.json && reply.json.dev_otp;
  const v = await api('POST', '/api/entities/verify', { body: { email: reply.json.email, otp: o } });
  return v.json.token;
}
async function bridgeOf(token, connId, ref) {
  const reply = await api('GET', '/api/connectors/' + connId + '/connections', { token });
  const d = ((reply.json && reply.json.connections) || []).find((x) => x.ref === ref);
  return d && d.bridge_id;
}
(async () => {
  console.log('== IoT default-assignee (resolution seam) ==\n');
  const alphaSession = await login('Alpha Timbers');
  const reply = await api('POST', '/api/connectors', {
    token: alphaSession,
    body: { display_name: 'ASG ' + Date.now().toString().slice(-5), type: 'iot', config: { mode: 'push' } }
  });
  const connId = reply.json && reply.json.connector && reply.json.connector.identity_id;
  const key = reply.json && reply.json.provision_key;
  check('connector created', !!connId && !!key);
  if (!connId) return done();

  // an actor to be the assignee
  const handlerName = 'Handler ' + Date.now().toString().slice(-4);
  const actorReply = await api('POST', '/api/actors', { token: alphaSession, body: { display_name: handlerName, actor_key: 'h' + Date.now().toString().slice(-5), hat: 'act' } });
  const assigneeId = actorReply.json && ((actorReply.json.actor && actorReply.json.actor.identity_id) || actorReply.json.identity_id || (actorReply.json.actor && actorReply.json.actor.id) || actorReply.json.id);
  check('assignee co-assist created', !!assigneeId, assigneeId);
  if (!assigneeId) return done();

  // device WITH a per-device default_assignee
  await api('POST', '/api/connectors/' + connId + '/connections', {
    token: alphaSession,
    body: { ref: 'Gate A', direction: 'in', config: { folder: 'Gate log', device_id: 'gw-asg', default_assignee: assigneeId } }
  });
  const bridge = await bridgeOf(alphaSession, connId, 'Gate A');
  check('device added (bridge_id)', !!bridge, bridge);
  if (!bridge) return done();

  const ingestReply = await api('POST', '/api/connectors/ingest', { key, body: { bridge_id: bridge, signal: 'vehicle', value: '1' } });
  check('signal ingested → chit', ingestReply.status === 200 && !!(ingestReply.json && ingestReply.json.chit_id), 'status ' + ingestReply.status);
  check('signal filed into the folder', !!(ingestReply.json && ingestReply.json.filed));
  check(
    'signal ASSIGNED to the per-device assignee (seam resolved it)',
    ingestReply.json && ingestReply.json.assigned === assigneeId,
    'assigned=' + (ingestReply.json && ingestReply.json.assigned)
  );

  // verify the chit carries the MINTED blueprint reference in its governed audit stamp (proves b70 + the seam read it)
  const chitDetail = await api('GET', '/api/chits/' + (ingestReply.json && ingestReply.json.chit_id), { token: alphaSession });
  const blob = JSON.stringify(chitDetail.json || {});
  check(
    'chit stamped with MINTED blueprint iot-signal@v1 (from work_pattern)',
    blob.indexOf('iot-signal@v1') >= 0,
    blob.indexOf('iot-signal@v1') >= 0 ? 'governed.pattern' : 'not found (fallback? migration applied?)'
  );
  check(
    'chit records its parent CAPABILITY connector@v1 (middle rung)',
    blob.indexOf('connector@v1') >= 0,
    blob.indexOf('connector@v1') >= 0 ? 'governed.capability' : 'not found (b71 applied?)'
  );
  check(
    'chit records the governing CONSTITUTION base@v1 (top rung)',
    blob.indexOf('base@v1') >= 0,
    blob.indexOf('base@v1') >= 0 ? 'governed.constitution' : 'not found (b72 applied?)'
  );

  // device WITHOUT a per-device assignee → cascade falls through (entity default, or none)
  await api('POST', '/api/connectors/' + connId + '/connections', {
    token: alphaSession,
    body: { ref: 'Gate B', direction: 'in', config: { folder: 'Gate log B', device_id: 'gw-noasg' } }
  });
  const bridge2 = await bridgeOf(alphaSession, connId, 'Gate B');
  const ing2 = await api('POST', '/api/connectors/ingest', { key, body: { bridge_id: bridge2, signal: 'vehicle', value: '2' } });
  check(
    'device without a per-device assignee still ingests (cascade to entity default / none)',
    ing2.status === 200,
    'assigned=' + (ing2.json && ing2.json.assigned)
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
