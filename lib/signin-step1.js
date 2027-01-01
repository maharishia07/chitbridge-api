// @stage tested
// @stage-note W3-03 follow-up (P2): registration step 1 answers a new and an existing e-mail with the same words and the same time.
'use strict';
/**
 * lib/signin-step1.js — REGISTRATION STEP 1 TELLS NOTHING ABOUT WHO HAS A SIGN-IN (OWASP Authentication Cheat Sheet, "Authentication Responses"; ASVS 2.2; WSTG-IDNT-04).
 * OWNS      registered (a new shop's code: stored, mailed WITHOUT holding the answer, the one ask answer) · floor (the fixed time floor of a 200 answer at the register door) · userIdGate (the User ID's 400/409 for EVERY
 *           registration request, before the ask door splits on whether the e-mail has a sign-in) · userIdVerdict (the User ID asked for, judged)
 * CALLED BY routes/entities.js (registerNew, the held-by-no-account answer, the /register route)
 * FLOW      the register door → floor starts the clock → ask answers an existing e-mail / registerNew makes a shop → both say signin.askAnswerOf() → floor holds the 200 to REGISTER_STEP1_FLOOR_MS
 * CARD      18-identity-sign-in-and-access/sign-in
 * OWNER     cb-security
 * RISK      enumeration: a new e-mail used to answer "Verification code sent…" in ~390 ms and an existing one "If that sign-in exists…" in ~150 ms (measured 3 Dec 2026, 20 tries each)
 */
const devOtp = require('./dev-otp');
const { storeCode } = require('./signin-code');
const { CODE_MS, CODE_MAIL } = require('./registration-hold');
const { sendOtpEmail } = require('./notify');
const handleLib = require('./handle'); // slug + check — the same rules the network root uses
const signinLookup = require('./signin-lookup'); // the one pre-binding reader of identities (ops.signin_candidates)
const contract = require('./entities-contract');
const { problem } = require('./problem');
const { query } = require('../db');
const { textOf } = require('./input-hygiene');
const { sanitise } = require('../middleware/validate');

/**
 * the floor in ms. SEALED FIRST: unless NODE_ENV (dev-otp env(): trimmed, lower-cased) is a POSITIVE open word (dev-otp OPEN_ENVS), the floor is
 * always 700 and REGISTER_STEP1_FLOOR_MS is ignored: production, uat, staging, live, prod, a typo such as 'prd' and an unset NODE_ENV all hold.
 * On an open stack the override wins when it is a non-empty finite number 0..5000; with none, test gives 0 (the other doors' suites do not wait), else 700.
 * 700 is above both measured medians and their tail.
 */
const FLOOR_MS = 700;
const FLOOR_MAX_MS = 5000;
const floorMs = () => {
  if (!devOtp.OPEN_ENVS.includes(devOtp.env())) return FLOOR_MS;
  const raw = String(process.env.REGISTER_STEP1_FLOOR_MS == null ? '' : process.env.REGISTER_STEP1_FLOOR_MS).trim();
  const set = Number(raw);
  if (raw !== '' && Number.isFinite(set) && set >= 0 && set <= FLOOR_MAX_MS) return set;
  return devOtp.env() === 'test' ? 0 : FLOOR_MS;
};

/**
 * floor() → middleware: the answer of a 200 at the register door (not the owner's login mode, which has its own hash parity) is held until `floorMs()` after the request began, whichever branch made it;
 * a refusal (400 · 409 · 429) goes at once, as before. A fixed floor, never a random jitter (an average defeats jitter).
 */
function floor() {
  return (req, res, next) => {
    if ((req.body || {}).mode === 'login') return next();
    const started = Date.now();
    const send = res.json.bind(res);
    res.json = (body) => {
      const wait = res.statusCode === 200 ? floorMs() - (Date.now() - started) : 0;
      if (wait <= 0 && res.statusCode === 200 && floorMs() > 0) console.warn('register step 1: the work took longer than the floor (' + (Date.now() - started) + ' ms > ' + floorMs() + ' ms): a timing gap is possible for this request'); /* logged, never answered: the count is the alert */
      if (wait <= 0) return send(body);
      setTimeout(() => send(body), wait);
      return res;
    };
    return next();
  };
}

/** a new shop's first code: written, mailed after the answer starts (a failure is logged, never told), and the SAME answer an existing e-mail gets (`answer` = signin.askAnswerOf()) */
async function registered(res, { identity_id, email, display_name }, answer) {
  const otp = await storeCode(identity_id, CODE_MS);
  Promise.resolve(sendOtpEmail(email, display_name, otp, CODE_MAIL)).catch((err) => console.error('register mail not sent:', err.message));
  return res.json(devOtp.mayExposeOtp() ? { ...answer, dev_otp: otp } : answer); /* dev_otp: the explicit local-stack opt-in only (lib/dev-otp.js), never sealed */
}

/** a NUL byte is no User ID and no name: answered as an empty one is */
const holdsNul = (value) => String(value == null ? '' : value).includes('\u0000');

/** the User ID asked for, judged, and the one to suggest instead. K-1: a NUL byte in the id or the name is no User ID: answered as an empty one is (no suggestion), before any lookup or insert. */
function userIdVerdict(wanted, display_name) {
  if (holdsNul(display_name) || holdsNul(wanted)) return { verdict: handleLib.checkRoot(''), suggestion: null };
  const suggestion = handleLib.checkRoot(handleLib.slug(display_name)).ok ? handleLib.slug(display_name) : null;
  return { verdict: handleLib.checkRoot(wanted), suggestion };
}

/** what the register door was typed: the first of e-mail, user id, id */
const typedOf = (body) => String(body.email || body.user_id || body.id || '').trim();

/** a registration to judge: not the owner's login mode, a typed e-mail, and no NUL byte in it (that names no account: the ask door answers it as an unknown value, K-1) */
const isRegistration = (body, input) => body.mode !== 'login' && input.includes('@') && !holdsNul(input);

/** the User ID refusal of a registration (problem words, 400 invalid · 409 taken) or null; an id held by THIS e-mail's own account is no refusal (asking again for the code of a registration already started) */
async function userIdRefusal(body, input) {
  const display_name = sanitise(body.display_name || input);
  const { verdict, suggestion } = userIdVerdict(textOf(body.user_id) || handleLib.slug(display_name), display_name);
  if (!verdict.ok) return { status: 400, ...contract.words.userIdInvalid(verdict.reason, { suggestion }) };
  const holders = await signinLookup.candidates(query, 'handle', verdict.value);
  const holdsItself = holders.length > 0 && holders.every((row) => String(row.email || '').toLowerCase() === input.toLowerCase());
  return holders.length && !holdsItself ? { status: 409, ...contract.words.userIdTaken(verdict.value) } : null;
}

/**
 * userIdGate — the register door's User ID refusals (400 invalid · 409 taken) are decided for EVERY registration request, BEFORE ask() splits on "this e-mail already has a sign-in": otherwise a
 * new e-mail with a taken id said 409 while an existing one said 200, and a prober who knows any taken id learned which e-mails exist. The owner's login mode and a body with no e-mail pass untouched.
 */
async function userIdGate(req, res, next) {
  try {
    const body = req.body || {};
    const input = typedOf(body);
    const refusal = isRegistration(body, input) ? await userIdRefusal(body, input) : null;
    return refusal ? problem(req, res, refusal) : next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { floor, floorMs, registered, userIdGate, userIdVerdict };
