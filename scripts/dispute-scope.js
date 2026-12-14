/**
 * dispute-scope.js — a hand-run script against ONE api, named by CB_API (PLT-101: no default target, production refused without CB_ALLOW_PROD=1).
 * OWNS      the script below: what it proves or seeds is described under this header; the target comes only from tests/lib/run-target.cjs apiBase().
 * CALLED BY by hand: CB_API=<local or SIT api> node scripts/dispute-scope.js (never in CI; tests/scripts-target.test.cjs checks its target rule).
 * FLOW      apiBase() refuses before any request ──▶ the script runs its steps against CB_API.
 * CARD      28-platform-and-operations/hosting-and-deploy
 */
/** @covers FR-D2 — a chit participant outside the dispute must not see its messages */
// Prove dispute-message scoping: a chit participant who is NOT in the dispute must NOT see dispute messages.
const BASE = require('../tests/lib/run-target.cjs').apiBase('dispute-scope.js');
const ALPHA = 'Alpha Timbers',
  BETA = 'Beta Traders',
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
  if (!o) return {};
  const v = await api('POST', '/api/entities/verify', { body: { email: reply.json.email, otp: o } });
  return { token: v.json && v.json.token };
}
const entityIdOf = (text) => {
  try {
    return JSON.parse(Buffer.from(text.split('.')[1], 'base64').toString()).identity_id;
  } catch (_) {
    return null;
  }
};
const hasText = (o, s) => JSON.stringify(o || '').includes(s);
(async () => {
  console.log('== DISPUTE MESSAGE SCOPING ==\n');
  const alphaSession = await login(ALPHA),
    betaSession = await login(BETA),
    gammaSession = await login('gamma-reg@test.com');
  check('Alpha/Beta/Gamma logged in', alphaSession.token && betaSession.token && gammaSession.token);
  if (!(alphaSession.token && betaSession.token && gammaSession.token)) return done();
  const gammaEntityId = entityIdOf(gammaSession.token);
  const ts = Date.now().toString().slice(-5);
  // Alpha -> Beta(to) + Gamma(cc): all three are CHIT participants
  const reply = await api('POST', '/api/chits/send', {
    token: alphaSession.token,
    body: {
      recipients: [
        { entity_id: BETA_ID, role: 'to' },
        { entity_id: gammaEntityId, role: 'cc' }
      ],
      purpose: 'general',
      manual_subject: 'DSCOPE ' + ts,
      business_json: {}
    }
  });
  const chit = reply.json && (reply.json.chit_id || (reply.json.chit && reply.json.chit.chit_id));
  check('3-party chit created (Beta TO, Gamma CC)', !!chit, chit);
  if (!chit) return done();
  check('Gamma is a chit participant', hasText((await api('GET', '/api/chits/inbox', { token: gammaSession.token })).json, chit));
  // Beta raises a TARGETED dispute against Alpha only (Gamma is NOT a dispute party)
  const disp = await api('POST', '/api/chits/' + chit + '/disputes', {
    token: betaSession.token,
    body: { category: 'quality', reason: 'Targeted dispute against Alpha only for scope test.', target_entity_id: ALPHA_ID, chit_wide: false }
  });
  const disputeId = disp.json && (disp.json.dispute_id || (disp.json.dispute && disp.json.dispute.dispute_id));
  check('Beta raised a targeted dispute vs Alpha', !!disputeId, disputeId || JSON.stringify(disp.json).slice(0, 160));
  if (!disputeId) return done();
  // Beta posts a dispute message
  const disputeMessage = await api('POST', '/api/chits/' + chit + '/messages', {
    token: betaSession.token,
    body: { message_text: 'DISPUTE-SECRET-' + ts, thread_type: 'external', is_dispute: true, dispute_id: disputeId }
  });
  check('Beta posted a dispute message', disputeMessage.status === 200 || disputeMessage.status === 201, 'status ' + disputeMessage.status);
  // Alpha (dispute party) SEES it
  const aMsgs = await api('GET', '/api/chits/' + chit + '/messages', { token: alphaSession.token });
  check('Alpha (dispute party) SEES the dispute message', hasText(aMsgs.json, 'DISPUTE-SECRET-' + ts));
  // Gamma (chit participant, NOT dispute party) must NOT see it
  const gMsgs = await api('GET', '/api/chits/' + chit + '/messages', { token: gammaSession.token });
  check(
    'Gamma (chit party, NOT dispute party) does NOT see it',
    !hasText(gMsgs.json, 'DISPUTE-SECRET-' + ts),
    'Gamma msg payload len ' + JSON.stringify(gMsgs.json || '').length
  );
  done();
})().catch((e) => {
  console.error('ERR', e);
  done();
});
function done() {
  console.log('\n== RESULT ==  PASS ' + PASS + '  ·  FAIL ' + FAIL);
  process.exit(FAIL ? 1 : 0);
}
