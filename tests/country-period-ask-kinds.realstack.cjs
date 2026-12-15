'use strict';
/**
 * tests/country-period-ask-kinds.realstack.cjs — the filing-period question and the shops that never answer it, through the REAL doors of a running api (real Postgres, cb_app).
 *
 * WHY IT EXISTS: the harness (tests/lib/truth-harness.cjs j + freshShop) ANSWERS every required setup question with its first option, so a green run hides a shop that is stuck on a question.
 * This file never answers: it asks for the door and reads the refusal. It needs the api to run the engine pack that states returns.periodChoices and returns.periodNotAskedFor for India
 * (engines IN 1.1.4). On an api that does not, the profile has no `period` ask and every case SKIPS as needed (red), never green.
 *   KA-1  a REGULAR India shop is asked the period (required; monthly, quarterly)
 *   KA-2  …and the books refuse to switch on without it: POST /api/books/enable → 422 COUNTRY_SETUP_PENDING naming the return period; the books stay off
 *   KB-1  a COMPOSITION shop is not asked, and switches its books on with nothing answered (200, enabled)
 *   KB-2  a composition shop that SENDS a period is refused 400 in words; nothing is kept
 *   KB-3  the same shop, saved as regular, is asked from then on (the kind is read each time); saving it is not blocked by the unanswered question
 *   KC-1  a regular shop whose books are ALREADY ON and never answered (it answered once to switch on, then cleared it): POST /enable again is 200, not locked out
 *   KC-2  …it keeps posting (POST /events journal 200), closes a month (POST /gst/close 200) and reads its setup (GET /country-setup 200, the period still asked, not answered)
 *   KC-3  …and saves its setup without the answer (PUT /country-setup 200)
 * Every shop it makes is fresh (register + verify). It writes only through the doors; the one direct read is the ledger codes (SELECT).
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 * Run: API_BASE=http://127.0.0.1:<port> node tests/country-period-ask-kinds.realstack.cjs   ⚠️ LOCAL OR A NAMED SIT BOX ONLY (the harness refuses anything else)
 */
const crypto = require('crypto');
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, API, j, raw, ok, kase, skip, expect, finish, ENTITY_OTP, TARGET } = H;

const RUN = 'ka' + (Date.now() % 1e10).toString(36).padStart(7, '0');
const REGULAR = { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular' };
const COMPOSITION = { registered: true, number: '33AAAAA0000A1Z9', scheme: 'composition' };
const FY = '2026-27', OCTOBER = 7; /* April is 1 */
const SETUP = '/api/governance/country-setup';
const base = (tax, extra) => Object.assign({ country: 'IN', currency: 'INR', fy_start_month: 4, tax }, extra || {});

/** a door that does NOT answer anything on the shop's behalf (the harness j() answers the setup questions on a refused switch-on; this one does not) */
async function door(path, token, method, body) {
  const headers = { 'content-type': 'application/json' };
  if (method !== 'GET') headers['idempotency-key'] = crypto.randomUUID();
  const reply = await raw(path, token, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let b = null; try { b = await reply.json(); } catch (_) { /* no body */ }
  return { status: reply.status, b: b || {} };
}
/** a fresh India shop that has only said its country (no setup answer beyond the tax kind it is given) */
async function shopOf(tag, tax) {
  const user = RUN + tag, email = user + '@' + TARGET.emailDomain;
  ok(await j('/api/entities/register', { method: 'POST', body: { email, display_name: 'Period ask ' + user, user_id: user } }), 'register');
  const v = ok(await j('/api/entities/verify', { method: 'POST', body: { email, otp: ENTITY_OTP, device_id: process.env.CB_TEST_DEVICE } }), 'verify').b;
  const shop = { token: v.token, entity: (v.entity && (v.entity.identity_id || v.entity.entity_id)) || (v.identity && v.identity.identity_id) };
  shop.first = ok(await door(SETUP, shop.token, 'PUT', base(tax)), 'country').b;
  return shop;
}
const askOf = (profile, key) => (profile.asks || []).find((a) => a.key === key) || null;
const missingNames = (reply) => ((reply.b && reply.b.missing) || []).map((m) => m.field);
const status = async (shop) => (await door('/api/books/status', shop.token, 'GET')).b;
const said = (reply) => JSON.stringify([reply.status, reply.b]).slice(0, 300);

(async () => {
  console.log('\n══ the filing period is asked of a regular shop and never blocks the others · ' + RUN + ' ══\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const regular = await shopOf('r', REGULAR);
    const asksPeriod = !!askOf(regular.first, 'period');
    if (!asksPeriod) {
      skip('KA-1', 'the api\'s India pack asks the return period', 'this api runs an India pack with no returns.periodChoices (engines IN 1.1.4 is not adopted here): nothing below can be proved', { needed: true });
      return;
    }
    await kase('KA-1', 'a REGULAR India shop is asked the return period (required; monthly and quarterly)', async () => {
      const ask = askOf(regular.first, 'period');
      expect(ask.required === true && ask.options.map((o) => o.value).join() === 'monthly,quarterly', 'ask ' + JSON.stringify(ask));
      expect(!(regular.first.asked || {}).period, 'nothing was answered for it: ' + JSON.stringify(regular.first.asked));
      return JSON.stringify(ask.options);
    });
    await kase('KA-2', 'the books refuse to switch on until it is answered: 422 COUNTRY_SETUP_PENDING naming the return period; they stay off', async () => {
      const refused = await door('/api/books/enable', regular.token, 'POST', {});
      expect(refused.status === 422 && refused.b.code === 'COUNTRY_SETUP_PENDING' && missingNames(refused).indexOf('period') >= 0, 'answer ' + said(refused));
      expect(/return period/i.test(JSON.stringify(refused.b)), 'the sentence names the question: ' + said(refused));
      expect((await status(regular)).enabled === false, 'the books switched on: ' + JSON.stringify(await status(regular)));
      return said(refused);
    });

    const compo = await shopOf('c', COMPOSITION);
    await kase('KB-1', 'a COMPOSITION shop is not asked, and switches its books on with nothing answered', async () => {
      expect(!askOf(compo.first, 'period'), 'it was asked: ' + JSON.stringify(compo.first.asks));
      const on = await door('/api/books/enable', compo.token, 'POST', {});
      expect(on.status === 200 && on.b.ok !== false, 'enable ' + said(on));
      expect((await status(compo)).enabled === true && !(((await door(SETUP, compo.token, 'GET')).b.asked) || {}).period, 'status ' + JSON.stringify(await status(compo)));
      return said(on);
    });
    await kase('KB-2', 'a composition shop that SENDS a period is refused 400 in words; nothing is kept', async () => {
      const sent = await door(SETUP, compo.token, 'PUT', base(COMPOSITION, { particulars: { period: 'quarterly' } }));
      expect(sent.status === 400 && /composition shop is not asked how often it files/.test(JSON.stringify(sent.b)), 'answer ' + said(sent));
      expect(!(((await door(SETUP, compo.token, 'GET')).b.asked) || {}).period, 'a period was kept');
      return said(sent);
    });
    await kase('KB-3', 'the same shop saved as regular is asked from then on; saving it is not blocked by the unanswered question', async () => {
      const saved = await door(SETUP, compo.token, 'PUT', base(REGULAR));
      expect(saved.status === 200 && !!askOf(saved.b, 'period') && !(saved.b.asked || {}).period, 'save ' + said(saved));
      expect((await status(compo)).enabled === true, 'the books are still on');
      return said(saved);
    });

    const on = await shopOf('o', REGULAR);
    ok(await door(SETUP, on.token, 'PUT', base(REGULAR, { particulars: { period: 'monthly' } })), 'answered once, to switch on');
    ok(await door('/api/books/enable', on.token, 'POST', {}), 'books on');
    ok(await door(SETUP, on.token, 'PUT', base(REGULAR, { particulars: { period: '' } })), 'the answer cleared: the books are on and the question is unanswered');
    await kase('KC-1', 'books already ON and the period unanswered: POST /enable again is 200 (not locked out)', async () => {
      const again = await door('/api/books/enable', on.token, 'POST', {});
      expect(again.status === 200, 'answer ' + said(again));
      return said(again);
    });
    await kase('KC-2', '…it keeps posting, closes a month and reads its setup', async () => {
      const code = {};
      (await pg.query("SELECT role, code FROM ledger_account WHERE entity_id = $1 AND role IN ('cash','output_cgst')", [on.entity])).rows.forEach((r) => (code[r.role] = r.code));
      const lines = [{ code: code.cash, dr_minor: 10000 }, { code: code.output_cgst, cr_minor: 10000 }];
      const posted = await door('/api/books/events', on.token, 'POST', { event: { kind: 'journal', narration: 'KA', date: '2026-10-10', lines, client_ref: RUN + 'j' } });
      expect(posted.status === 200, 'post ' + said(posted));
      const closed = await door('/api/books/gst/close', on.token, 'POST', { fy: FY, period: OCTOBER });
      expect(closed.status === 200, 'close ' + said(closed));
      const profile = await door(SETUP, on.token, 'GET');
      expect(profile.status === 200 && !!askOf(profile.b, 'period') && !(profile.b.asked || {}).period, 'setup ' + said(profile));
      return said(closed);
    });
    await kase('KC-3', '…and saves its setup without the answer', async () => {
      const saved = await door(SETUP, on.token, 'PUT', base(REGULAR));
      expect(saved.status === 200, 'save ' + said(saved));
      return said(saved);
    });
  } finally {
    await pg.end().catch(() => {});
    finish('country-period-ask-kinds');
  }
  void API;
})();
