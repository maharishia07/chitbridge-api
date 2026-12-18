// routes/simulator.js — public showcase API for the /tour page (SimulatorPage).
//   GET  /api/simulator/content   → all narrative content (public, no auth)
//   POST /api/simulator/lead      → capture a lead, mint a lightweight JWT (gate)
//   POST /api/simulator/feedback  → capture page feedback
// Reads/writes the sim_* tables (migrations/sim01_simulator.sql) — SEPARATE from
// the legacy identities tables and the cb_* network tables.
// OWNS       the three PUBLIC routes of the /tour page (no sign-in): the content it renders, the lead gate, the page feedback.
// CALLED BY  server.js (mounted at /api/simulator, behind publicLimiter: 240 a minute per address) · the /tour page (SimulatorPage).
// FLOW       every route: its schema check (lib/simulator-contract.js) → the handler. A refusal or a fault → problem(req, res, ...), the old { error } kept beside the Problem fields
//            (docs/contracts/api-legacy.json); a 500 says only a fixed sentence. The e-mail to the leads inbox (notify) is best effort and never answers the visitor.
// CARD       qa/offline-guards
const express = require('express');
const router = express.Router();
const { problem } = require('../lib/problem'); // API-STANDARD S1: the one error writer
const { contract, schemaOptions, words, faultOf, writeFaultOf } = require('../lib/simulator-contract'); // the contract (each route's operation), the words of a refusal and of a fault
const jsonwebtoken = require('jsonwebtoken');
const { query } = require('../db');
const devOtp = require('../lib/dev-otp'); // isSealed: the ONE definition of a production-like environment
const { textOf } = require('../lib/input-hygiene');

/**
 * ⭐ SEC-132 (Athi, 12 Nov: gate the simulator; OWASP ASVS V14.3, no test or demo endpoints in production) · simulatorOn() — the tour's routes answer only OFF a sealed environment
 * (production · uat · staging · live · prod), unless SIMULATOR_ENABLED=1 is set on purpose. Sealed and not enabled, the router steps aside and the request meets the app's own
 * "no such route", so a stranger cannot tell the tour from any other missing path.
 */
const simulatorOn = () => !devOtp.isSealed() || /^(1|true)$/i.test(String(process.env.SIMULATOR_ENABLED || '').trim());
router.use((req, res, next) => (simulatorOn() ? next() : next('router')));

// Reuse the existing Resend sender, fully guarded: never throws, no-ops without config.
// (Same pattern as routes/entities.js — notifications are best-effort, never block the request.)
const notify = async (subject, html) => {
  const to = process.env.LEADS_EMAIL || process.env.FROM_EMAIL;
  if (!process.env.RESEND_API_KEY || !to) {
    console.log(`[SIM] notify skipped (no RESEND/LEADS_EMAIL): ${subject}`);
    return;
  }
  try {
    const { Resend } = require('resend');
    const resend = new Resend(process.env.RESEND_API_KEY);
    await resend.emails.send({
      from: process.env.FROM_EMAIL || 'noreply@chitandbridge.com',
      to,
      subject,
      html
    });
  } catch (err) {
    console.error('[SIM] notify failed:', err.message);
  }
};

/** a uuid as Postgres reads one (hex digits, a hyphen after any four, 36 characters): the same lead the form was always attached to */
const PG_UUID = /^(?:[0-9a-f]{4}-?){7}[0-9a-f]{4}$/i;
const INT4_MAX = 2147483647;
/** the lead id the gate gave, or null for anything that is not one (a short text, a list, 36 characters that are no uuid: it was a 500) */
const leadIdOf = (given) => (typeof given === 'string' && given.length === 36 && PG_UUID.test(given) ? given : null);
/** the rating as the integer column holds it: null when none was given or it is not a number ('abc', as before);
 *  undefined when it IS a number the column cannot hold (3.5, 5000000000: they were a 500, 22P02 / 22003), so the route refuses it in words */
const ratingOf = (given) => {
  const asked = +given;
  if (!Number.isFinite(asked)) return null; /* as main: "abc" and a missing rating are none; "" and null are +value 0 */
  return Number.isSafeInteger(asked) && Math.abs(asked) <= INT4_MAX ? asked : undefined;
};

const escapeHtml = (s) => String(s == null ? '' : s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);

// GET /api/simulator/content — everything the page renders from.
// @does Nothing in (public) -> we read every layer, item, shape, rule, comparison and selling point the simulator page shows -> the simulator content.
router.get('/content', ...contract.checked('GET /content'), async (req, res) => {
  try {
    const [layers, items, shapes, rules, compare, usps] = await Promise.all([
      query('SELECT * FROM sim_layers  ORDER BY ord'),
      query('SELECT * FROM sim_items   ORDER BY id'),
      query('SELECT * FROM sim_shapes  ORDER BY id'),
      query('SELECT * FROM sim_rules   ORDER BY ord'),
      query('SELECT * FROM sim_compare ORDER BY ord'),
      query('SELECT * FROM sim_usps    ORDER BY ord')
    ]);
    res.json({
      layers: layers.rows,
      items: items.rows,
      shapes: shapes.rows,
      rules: rules.rows,
      compare: compare.rows,
      usps: usps.rows
    });
  } catch (err) {
    console.error('[SIM] content error:', err.message);
    problem(req, res, faultOf(err, req, 'Failed to load content'));
  }
});

/** the secret that signs a tour token: its own, else one derived from the identity secret, else a fixed one in a test or local run only; none is an error (fail closed) */
function simSecretOf() {
  const devOtp = require('../lib/dev-otp'); /* N5: the constant secret is a test/local convenience only; anywhere else a missing secret refuses */
  const secret = process.env.SIM_JWT_SECRET || (process.env.JWT_SECRET ? process.env.JWT_SECRET + '::sim-lead-v1' : (devOtp.isTestRun() || devOtp.isLocalStack()) ? 'sim-lead-dev-only' : '');
  if (!secret) throw new Error('SIM_JWT_SECRET and JWT_SECRET are both unset: no tour token is signed'); /* fail closed: the fault answer, no row written */
  return secret;
}

// POST /api/simulator/lead — the gate. { name, email, org? } → { token, leadId }.
// @does A name, e-mail and optional organisation (public) -> we record the visitor as a lead and let them into the simulator -> a token and lead id.
router.post('/lead', ...contract.checked('POST /lead', schemaOptions), async (req, res) => {
  try {
    const name = textOf(req.body.name);
    const email = textOf(req.body.email)
      .toLowerCase();
    const orgName = textOf(req.body.org) || null;
    if (name.length < 2 || !email.includes('@')) {
      return problem(req, res, { status: 400, ...words.leadFieldsMissing() });
    }
    const SIM_SECRET = simSecretOf();
    const inserted = await query('INSERT INTO sim_leads (name, email, org) VALUES ($1, $2, $3) RETURNING id', [name, email, orgName]);
    const leadId = inserted.rows[0].id;
    // S1 (reviewer 2026-07-13) — a marketing tour lead is NOT a platform credential. NEVER sign it with the identity
    // secret (JWT_SECRET) or it becomes a valid platform token. Use a SEPARATE secret so auth.js can never verify it.
    const token = jsonwebtoken.sign({ kind: 'sim_lead', leadId, email }, SIM_SECRET, { expiresIn: process.env.JWT_TTL || '7d' });
    notify(`New tour lead: ${name}`, `<p><b>${escapeHtml(name)}</b> opened the tour.</p><p>Email: ${escapeHtml(email)}<br>Org: ${escapeHtml(orgName || '—')}</p>`);
    res.json({ token, leadId });
  } catch (err) {
    console.error('[SIM] lead error:', err.message);
    problem(req, res, writeFaultOf(err, req));
  }
});

// POST /api/simulator/feedback — { section, rating, message, leadId? }.
// @does A message, an optional section and rating (public) -> we keep the visitor's feedback against their lead -> a done answer, or a refusal if the message is empty.
router.post('/feedback', ...contract.checked('POST /feedback', schemaOptions), async (req, res) => {
  try {
    const message = textOf(req.body.message);
    if (!message) return problem(req, res, { status: 400, ...words.messageMissing() });
    const section = textOf(req.body.section) || null;
    const rating = ratingOf(req.body.rating);
    if (rating === undefined) return problem(req, res, { status: 400, ...words.ratingNotWhole() });
    // leadId is a uuid from the gate; ignore anything that isn't one.
    const leadId = leadIdOf(req.body.leadId);
    await query('INSERT INTO sim_feedback (lead_id, section, rating, message) VALUES ($1, $2, $3, $4)', [leadId, section, rating, message]);
    notify(
      `Tour feedback (${section || 'page'}${rating ? `, ${rating}★` : ''})`,
      `<p>${escapeHtml(message)}</p><p>Section: ${escapeHtml(section || '—')} · Rating: ${rating || '—'} · Lead: ${escapeHtml(leadId || '—')}</p>`
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[SIM] feedback error:', err.message);
    problem(req, res, writeFaultOf(err, req));
  }
});

router.openapi = { paths: contract.pathsOf(), schemas: {} };

module.exports = router;
