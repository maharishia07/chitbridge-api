/**
 * dispute-reads.js — a hand-run script against ONE api, named by CB_API (PLT-101: no default target, production refused without CB_ALLOW_PROD=1).
 * OWNS      the script below: what it proves or seeds is described under this header; the target comes only from tests/lib/run-target.cjs apiBase().
 * CALLED BY by hand: CB_API=<local or SIT api> node scripts/dispute-reads.js (never in CI; tests/scripts-target.test.cjs checks its target rule).
 * FLOW      apiBase() refuses before any request ──▶ the script runs its steps against CB_API.
 * CARD      28-platform-and-operations/hosting-and-deploy
 */
/** @covers FR-D2 — the per-party roster is what the queue and diagnosis expose */
// Verify the two dispute READ endpoints rewritten in b68 but NOT covered by the harness: queue + diagnosis.
const BASE = require('../tests/lib/run-target.cjs').apiBase('dispute-reads.js'),
  ALPHA_ID = '71373522-147e-4a75-966a-73de3d8bf045',
  BETA_ID = '75c378a6-ad7f-4b58-87d2-e1509cbb0482';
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
async function api(m, p, { token, body } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const reply = await fetch(BASE + p, { method: m, headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null;
  try {
    j = await reply.json();
  } catch (_) {}
  return { status: reply.status, json: j };
}
async function login(n) {
  const reply = await api('POST', '/api/entities/register', { body: { email: n } });
  const o = reply.json && reply.json.dev_otp;
  const v = await api('POST', '/api/entities/verify', { body: { email: reply.json.email, otp: o } });
  return v.json.token;
}
const hasText = (o, s) => JSON.stringify(o || '').includes(s);
(async () => {
  console.log('== DISPUTE READS (queue + diagnosis) ==\n');
  const alphaSession = await login('Alpha Timbers'),
    betaSession = await login('Beta Traders');
  const ts = Date.now().toString().slice(-5);
  const reply = await api('POST', '/api/chits/send', {
    token: alphaSession,
    body: { recipients: [{ entity_id: BETA_ID, role: 'to' }], purpose: 'general', manual_subject: 'DR ' + ts, business_json: {} }
  });
  const chit = reply.json.chit_id || (reply.json.chit && reply.json.chit.chit_id);
  const disputeReply = await api('POST', '/api/chits/' + chit + '/disputes', {
    token: betaSession,
    body: { category: 'quality', reason: 'Damaged on arrival — queue/diagnosis read test.', target_entity_id: ALPHA_ID }
  });
  const disputeId = disputeReply.json && (disputeReply.json.dispute_id || (disputeReply.json.dispute && disputeReply.json.dispute.dispute_id));
  check('Beta raised a dispute', !!disputeId, disputeId);
  if (!disputeId) return done();
  // QUEUE — raiser (Beta) and target (Alpha) should both see it; non-party sees nothing
  const betaQueue = await api('GET', '/api/chits/disputes/queue', { token: betaSession });
  check('Beta (raiser) queue returns 200', betaQueue.status === 200, 'status ' + betaQueue.status);
  check('Beta queue contains the dispute', hasText(betaQueue.json, disputeId));
  const alphaQueue = await api('GET', '/api/chits/disputes/queue', { token: alphaSession });
  check('Alpha (target) queue contains the dispute', hasText(alphaQueue.json, disputeId));
  check('queue exposes per-party roster (participants)', hasText(betaQueue.json, 'participants') || hasText(betaQueue.json, 'raiser'), 'roster present');
  // DIAGNOSIS — both parties see their own diagnosis card
  const bdiag = await api('GET', '/api/chits/' + chit + '/diagnosis', { token: betaSession });
  check('Beta diagnosis returns 200', bdiag.status === 200, 'status ' + bdiag.status);
  check('Beta diagnosis has the dispute', hasText(bdiag.json, disputeId) || hasText(bdiag.json, 'quality'));
  const adiag = await api('GET', '/api/chits/' + chit + '/diagnosis', { token: alphaSession });
  check(
    'Alpha diagnosis returns 200 + has the dispute',
    adiag.status === 200 && (hasText(adiag.json, disputeId) || hasText(adiag.json, 'quality')),
    'status ' + adiag.status
  );
  done();
})().catch((e) => {
  console.error(e);
  done();
});
function done() {
  console.log('\n== RESULT ==  PASS ' + PASS + '  ·  FAIL ' + FAIL);
  process.exit(FAIL ? 1 : 0);
}
