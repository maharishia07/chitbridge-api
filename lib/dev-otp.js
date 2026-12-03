'use strict';
/**
 * dev-otp.js — THE ONE PLACE that decides whether a fixed test OTP exists and whether it may ever leave the server.
 * OWNS      the sealed-environment test, the fixed local codes, the tester code + TESTER_NAMES door, the boot preflight list
 * CALLED BY server.js (boot) · lib/otp.js (verify) · routes that echo a code
 * FLOW      env → isSealed() → bootPreflightErrors() → server.js logs ONE line and exits · else testerNotices() WARNs
 * CARD      platform/dev-otp
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════════════════════════
 *  WHAT TO CHANGE AT CUTOVER  (this is the whole checklist — there is nothing else to hunt for)
 *    1. Railway → Variables → set  NODE_ENV = production   (or uat | staging | live)
 *    2. Railway → Variables → DELETE  DEV_OTP
 *    3. Railway → Variables → set  OTP_EMAIL_ENABLED = true   (real delivery must work first)
 *    4. BEFORE REAL USERS — REMOVE  TESTER_CODE · TESTER_NAMES · TESTER_CODE_TZ  (Railway) and  E2E_TESTER_CODE  (web GitHub secret).
 *       The tester code (and its daily {yymmdd} form, SEC1b) is a TEMPORARY testing-phase arrangement; every boot warns while it is set.
 *       Also REMOVE  TESTER_ALL_UNTIL  (Railway) — the dated "tester code opens EVERY account" window (Athi, 28 Oct); it lapses by itself, but delete it.
 *  The server REFUSES TO BOOT if 1 is done without 2 or 3 — you cannot half-seal it. See assertOtpPosture().
 * ════════════════════════════════════════════════════════════════════════════════════════════════════════════════
 *
 * TWO KINDS OF TEST CODE, and where each one may work (SEC1, Athi 2026-10-14: *"do not keep the code in the logic, i can share
 * the password to the testers"*):
 *
 *    THE TESTER CODE   env TESTER_CODE (8+ characters), set by Athi in the host's variables and shared with testers privately.
 *                      Never in the code, never issued, never stored, never e-mailed, never logged, never echoed. It is checked
 *                      on the VERIFY side only (testerCodeOk, asked by lib/otp.js verifyOtp — the one verify every door uses),
 *                      against SHA-256 digests with crypto.timingSafeEqual. Unset (or shorter than 8) → no tester code works.
 *                      Optional env TESTER_NAMES (comma list; exact names or `*` patterns like `*@test.chitbridge`) limits it
 *                      to those sign-in names; unset → any name. Change either any time — no deploy.
 *    THE FIXED CODES   one per flow (entity · customer · connector), armed by DEV_OTP — LOCAL STACK ONLY: the database host is
 *                      127.0.0.1 / localhost / ::1 AND NODE_ENV (trimmed) is development. Anywhere else fixedOtp() is null, a
 *                      random code is issued, and a fixed code is refused like any wrong code. The values live in the LOCAL
 *                      STACK block below and in the LOCAL-STACK docs, nowhere else (tests/tester-code.test.cjs guards it).
 *
 * ⚠️ WHY THIS FILE EXISTS (security review, 2026-07-29 — the finding was live on production):
 *   `POST /api/catalogue/:shop/order/start` returned `{"dev_otp":"<the customer code>"}` in the response body to an
 *   unauthenticated caller, for ANY email address — unauthenticated takeover of any storefront customer.
 *   Two separate defects made it possible:
 *     (a) `lib/notify.js` defined production as `NODE_ENV === 'production'` while `server.js` used
 *         ['production','uat','staging','live']. Setting NODE_ENV=uat at cutover would have blocked DEV_OTP at boot
 *         while notify.js kept leaking the code — a half-seal that LOOKS sealed.
 *     (b) `routes/actors.js` gated exposure on `process.env.DEV_OTP` alone, with no environment check at all.
 *   Both are now impossible: there is one definition of "sealed", and one `mayExposeOtp()`.
 */

// ── ONE definition of a sealed environment. server.js imports this; nothing may redefine it. ──
// NODE_ENV is trimmed because production has been observed carrying a leading space (" development"), which silently
// defeated every `=== 'production'` comparison in the codebase.
const SEALED_ENVS = ['production', 'uat', 'staging', 'live', 'prod'];
const env = () =>
  String(process.env.NODE_ENV || '')
    .trim()
    .toLowerCase();
/* N6: sealed on POSITIVE proof of an open stack. A word that is not on the open list (a typo such as 'prd') is sealed, not open; an unset NODE_ENV stays open as before (local runs). */
const OPEN_ENVS = ['development', 'dev', 'test', 'local'];
const isSealed = () => SEALED_ENVS.includes(env()) || (env() !== '' && !OPEN_ENVS.includes(env()));
/** a test run (NODE_ENV trimmed is 'test') — NOT the opposite of sealed: background timers stay off and the shop clock may move. */
const isTestRun = () => env() === 'test';

// The single arming flag. Fixed OTPs exist only while this is set.
const armed = () => !!String(process.env.DEV_OTP || '').trim();

const LOCAL_DB_HOSTS = ['127.0.0.1', 'localhost', '::1'];
/**
 * SEC1 · a LOCAL stack: the database is on this machine AND NODE_ENV says development. Both, because production carried
 * NODE_ENV=" development" for months (above) — the environment word alone never proved a machine was a developer's.
 * A docker service name or a test spin's host is NOT local here (sim-load's localOnly is a loader rule, wider on purpose).
 */
function isLocalStack() {
  if (env() !== 'development') return false;
  let host = '';
  try {
    host = new URL(String(process.env.DATABASE_URL || '')).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch (e) {
    logger.fellBack('dev-otp isLocalStack: did not parse — answered no', e, 'debug');
    return false; /* no URL → not local; nothing to log */
  }
  return LOCAL_DB_HOSTS.includes(host);
}

// ── LOCAL STACK ONLY — the fixed codes. Nothing outside this block may name them (tests/tester-code.test.cjs). ──
const DEFAULTS = { entity: '123456', customer: '123123', connector: '654321' };
const ENV_KEY = { entity: 'DEV_OTP', customer: 'DEV_OTP_CUSTOMER', connector: 'DEV_OTP_CONNECTOR' };
// ── end LOCAL STACK ──

/**
 * The fixed OTP for a flow, or null (caller must then use a CSPRNG code) unless armed AND on a local stack (SEC1).
 * A sealed environment NEVER returns a fixed OTP, even if DEV_OTP somehow survived — defence in depth behind the
 * boot guard, so a mis-set variable degrades to a real random code rather than a known one.
 */
function fixedOtp(kind) {
  if (!armed() || isSealed() || !isLocalStack()) return null;
  const k = Object.prototype.hasOwnProperty.call(DEFAULTS, kind) ? kind : 'entity';
  const override = String(process.env[ENV_KEY[k]] || '').trim();
  // DEV_OTP doubles as the arming flag AND the entity code, so honour it as a value only if it looks like one.
  if (k === 'entity') return /^[0-9]{4,8}$/.test(override) ? override : DEFAULTS.entity;
  return /^[0-9]{4,8}$/.test(override) ? override : DEFAULTS[k];
}
/**
 * ⭐ TOP-CORRECT (2026-10-14): is `code` one of the fixed test codes (a default, or an env override)? A sealed environment must never
 * leave one usable — lib/identity-auth heldOtp re-issues such a code instead of keeping it; everywhere else the admin's code is kept.
 */
function isFixedCode(code) {
  const c = String(code == null ? '' : code).trim();
  if (!c) return false;
  return Object.values(DEFAULTS).includes(c) || Object.values(ENV_KEY).some((item) => String(process.env[item] || '').trim() === c);
}

/**
 * ── ⭐⭐⭐ EXISTING AND BEING ECHOED BACK ARE TWO DIFFERENT DECISIONS ─────────────────────────────────────────
 *
 * Athi, 2026-09-14: *"we still use the hardcoded OTP, but any leakages should be addressed."* Exactly right,
 * and the two halves were welded together: `armed() && !isSealed()` meant that arming the fixed code — which
 * is the only way anyone can sign in while OTP_EMAIL_ENABLED is false — ALSO published it in the response
 * body of `/register`, `/login` and the storefront's `order/start`, to an unauthenticated caller, for ANY
 * email address.
 *
 * ⚠️⚠️ THAT IS THE EXACT SHAPE THE 2026-07-29 REVIEW FOUND AND THIS FILE WAS WRITTEN TO PREVENT — see the
 * header: *"returned {"dev_otp":"…"} … for ANY email address — unauthenticated takeover"*. It was fixed
 * for the case where the environment is SEALED. It was never fixed for the case we are actually in, which is
 * armed-and-unsealed, and that is where the product has lived every day since.
 *
 * ⭐ NOTHING NEEDS THE ECHO. The fixed codes are CONSTANTS a local caller already knows (the LOCAL STACK block
 * above), the server logs them for a human, and every e2e fixture hardcodes them.
 * The response body is the one consumer that gains nothing and is reachable by everyone.
 *
 * ⚠️ SO IT IS OFF UNLESS SOMEBODY ASKS FOR IT, IN WRITING, PER ENVIRONMENT. Arming the OTP no longer implies
 * publishing it. This changes nothing about who can sign in. [[feedback-silence-is-the-bug]]
 */
const echoOptIn = () =>
  String(process.env.DEV_OTP_IN_RESPONSE || '')
    .trim()
    .toLowerCase() === 'true';

/**
 * May a code be echoed back in an HTTP response? Only while armed, only in an explicitly non-sealed
 * environment, and only when someone has deliberately opted in. Every route that returns `dev_otp` MUST gate
 * on this — never on `process.env.DEV_OTP`, and never on a mailer's `sent.dev` flag, which says the mail was
 * not delivered and says nothing at all about who may read the code.
 */
const mayExposeOtp = () => armed() && !isSealed() && isLocalStack() && echoOptIn();

/**
 * AW-11 · RESERVED TEST TAX IDS (docs/critique/TEST-TAXID-PLAN.md §4): may THIS install accept a reserved test ABN / GSTIN / TRN / NZBN?
 * Three things at once, never fewer: the explicit flag TEST_TAXID_OK=1 (Athi sets it on SIT/local only, never on Railway) · NODE_ENV (trimmed) is a POSITIVE open word (OPEN_ENVS; unset, '' and ' production' are NOT) ·
 * the database host parses and is not a managed host (production carried NODE_ENV=" development" for months, so the word alone never proved a test box; an unset or unparseable DATABASE_URL fails closed).
 * TESTER_NAMES is a sign-in variable and proves nothing about test-ness: not read here.
 */
const MANAGED_DB_HOST = /supabase|pooler|railway|rlwy|amazonaws|azure|neon\.tech|render\.com|digitalocean|cockroach/i;
const taxIdFlag = () => String(process.env.TEST_TAXID_OK || '').trim() === '1';
function dbHostIsUnmanaged() {
  try {
    const host = new URL(String(process.env.DATABASE_URL || '')).hostname;
    return host !== '' && !MANAGED_DB_HOST.test(host);
  } catch (e) {
    logger.fellBack('dev-otp dbHostIsUnmanaged: did not parse — answered no', e, 'debug');
    return false; /* no URL → not a proven test box; nothing to log */
  }
}
const mayAcceptTestTaxId = () => taxIdFlag() && OPEN_ENVS.includes(env()) && dbHostIsUnmanaged();
/** boot: the flag is set where it can never be right (a sealed env, or an env word that is not open) — refuse to start; empty when the flag is unset */
function testTaxIdPostureErrors() {
  if (!taxIdFlag() || OPEN_ENVS.includes(env())) return [];
  return ['TEST_TAXID_OK is set but NODE_ENV (' + (env() || 'unset') + ') is not an open word (' + OPEN_ENVS.join(', ') + ') — reserved test tax IDs must not be enabled here; remove TEST_TAXID_OK'];
}
/** boot WARN while the flag is set, like the tester code */
function testTaxIdNotices() {
  if (!taxIdFlag()) return [];
  const here = mayAcceptTestTaxId() ? '' : ' (but NOT here: the database host is managed or unknown)';
  return [{ level: 'warn', msg: 'TEMPORARY: reserved TEST tax IDs are accepted' + here, reason: 'TEST_TAXID_OK=1 is for SIT and local stacks only (docs/critique/TEST-TAXID-PLAN.md); never set it on a host with real users' }];
}

/* ── SEC1 · THE TESTER CODE — Athi's secret, read from the environment on every call (change it any time, no deploy) ── */
const TESTER_MIN = 8;
const digest = (v) => require('crypto').createHash('sha256').update(String(v), 'utf8').digest();
const logger = require('./logger');
/** TESTER_NAMES as a trimmed list (empty = not set) */
const testerNameList = () =>
  String(process.env.TESTER_NAMES || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
/** a TESTER_NAMES entry → a test: exact (case-insensitive) or `*` as "any run of characters" */
function nameRule(entry) {
  const e = String(entry).trim().toLowerCase();
  if (!e.includes('*')) return (n) => n === e;
  const namePattern = new RegExp(
    '^' +
      e
        .split('*')
        .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*') +
      '$'
  );
  return (n) => namePattern.test(n);
}
/** the bare `*` is honoured only on a LOCAL stack or a test run — an absent, odd or mislabelled NODE_ENV ("", " development", "preview") never opens it */
const everyAccountAllowed = () => isLocalStack() || isTestRun();
/**
 * may `names` (the sign-in name typed, and the identity's own stored names) use the tester code?
 * ⭐ FAILS CLOSED (SEC, outside review 2026-10-23, finding 3). An EMPTY TESTER_NAMES means the tester code works for NOBODY (INT7c once
 * kept it open "until the owner sets it" — that made a leaked code a key to every account). `*` alone ("every account") is honoured only
 * on a local stack or a test run (isLocalStack / isTestRun); everywhere else (production, staging, an unset or odd NODE_ENV) the bare `*` entry counts for nothing
 * and the other entries still apply. A pattern like `qa-*` is a named list and works everywhere.
 * The ONE dated exception: TESTER_ALL_UNTIL (allAccountsWindowOpen, below) opens every account until that day, at most 62 days ahead.
 */
function testerNameAllowed(names) {
  return allAccountsWindowOpen() || (testerNameList().includes('*') && everyAccountAllowed()) || namedAllowed(names);
}
/** is one of the names on the NAMED part of TESTER_NAMES (exact or `qa-*` patterns; the bare * never counts here)? */
function namedAllowed(names) {
  const list = testerNameList();
  const rules = list.filter((entry) => entry !== '*').map(nameRule);
  if (!rules.length) return false;
  return []
    .concat(names || [])
    .map((item) =>
      String(item == null ? '' : item)
        .trim()
        .toLowerCase()
    )
    .filter(Boolean)
    .some((item) => rules.some((r) => r(item)));
}
/**
 * W1 (18 Oct, P1): may this person see the web's Build preview strip (dev tools)? The local stack: yes. Elsewhere only a name on an
 * EXPLICIT TESTER_NAMES list — empty or `*` means the tester CODE is open to every account (INT7c), and that must not put build chrome
 * in front of every shop. GET /entities/me answers it as `dev_tools`; the browser never decides it.
 */
function mayShowDevTools(names) {
  if (isLocalStack()) return true;
  const list = testerNameList();
  return list.length > 0 && !list.includes('*') && namedAllowed(names); // the all-accounts window (TESTER_ALL_UNTIL) never shows build chrome
}
/**
 * testerCodeOk(submitted, names) — true only when TESTER_CODE is set (8+ characters), `submitted` equals it (or, for a daily
 * template, today's / before 06:00 yesterday's filling — SEC1b, testerCodesNow below), and the name is allowed. Equal-length SHA-256 digests through crypto.timingSafeEqual, so neither the length nor the first wrong character
 * shows in the time taken. ⚠️ It returns a boolean and nothing else: no log, no reason — a refusal must look exactly like a
 * wrong code, so nobody can learn from an answer or a log line whether a tester code exists.
 */
function testerCodeOk(submitted, names) {
  const wants = testerCodesNow();
  const got = String(submitted == null ? '' : submitted).trim();
  if (!wants.length || !got) return false;
  let same = false;
  for (const want of wants) same = require('crypto').timingSafeEqual(digest(got), digest(want)) || same; // every candidate compared, always
  return same && testerNameAllowed(names);
}

/* ── SEC (2026-10-23, finding 3) · TESTER-CODE GUESSES HAVE THEIR OWN SMALL LIMIT. The door-wide limiter counts every sign-in attempt per IP
   and the account lock counts wrong codes per account; neither caps a guess at the tester code specifically. Here a named tester's account
   gets TESTER_GUESS_MAX misses per window; past it the tester door is shut to that account until the window ends (the stored code and the
   account lock are untouched, and the answer is the same refusal sentence — no new tell). The counter is express-rate-limit's own store. ── */
const { MemoryStore } = require('express-rate-limit');
const TESTER_GUESS_WINDOW_MS = 15 * 60 * 1000;
const TESTER_GUESS_MAX = 5;
const TESTER_IP_MAX = 15; /* S1: one caller address may miss this many times per window across ALL accounts (a throwaway registration brings a fresh account budget each) */
const guesses = new MemoryStore();
guesses.init({ windowMs: TESTER_GUESS_WINDOW_MS });
/** is the tester door open for these names at all (a code is set and shaped right, and the name is on the list)? */
const testerDoorOpenFor = (names) => testerCodesNow().length > 0 && testerNameAllowed(names);
/**
 * testerGuess(submitted, names, account) → true when the tester code signs this account in. A miss on an account the door is open for
 * is counted; past TESTER_GUESS_MAX misses in the window the door answers no, even to the right code, until the window ends.
 * An account the door is not open for is never counted (no tester path exists there, so nothing is guessed).
 */
async function testerGuess(submitted, names, account) {
  if (!testerDoorOpenFor(names)) return false;
  const key = 'tester:' + String(account);
  const callerIp = require('./reqctx').currentIp();
  const ipKey = callerIp ? 'tester-ip:' + callerIp : null;
  const held = await guesses.get(key);
  if (held && held.totalHits >= TESTER_GUESS_MAX) return false;
  const ipHeld = ipKey ? await guesses.get(ipKey) : null;
  if (ipHeld && ipHeld.totalHits >= TESTER_IP_MAX) return false; /* S1: this address has spent its budget: shut even to the right code */
  if (testerCodeOk(submitted, names)) {
    await guesses.resetKey(key);
    return true; /* the per-IP count is NOT cleared by a success: one account of his own buys a guesser nothing */
  }
  await guesses.increment(key);
  if (ipKey) await guesses.increment(ipKey);
  return false;
}

/**
 * ACC-234 · ASVS V2.2.1: a listed business with N actors would give the tester code N separate guess budgets. The same cap is also kept per PARENT business:
 * parentGuessShut(parent) is true once the business has had TESTER_GUESS_MAX misses in the window; parentGuessMiss(parent) counts one; parentGuessReset(parent) clears it on a good sign-in.
 */
const parentGuessShut = async (parent) => {
  const held = await guesses.get('tester-parent:' + String(parent));
  return !!held && held.totalHits >= TESTER_GUESS_MAX;
};
const parentGuessMiss = (parent) => guesses.increment('tester-parent:' + String(parent));
const parentGuessReset = (parent) => guesses.resetKey('tester-parent:' + String(parent));
/** SEC-143: one budget for a CONTACT that is on several accounts (a wrong secret there counts once here, never on each account); same cap and window */
const contactGuessShut = async (contact) => {
  const held = await guesses.get('contact:' + String(contact));
  return !!held && held.totalHits >= TESTER_GUESS_MAX;
};
const contactGuessMiss = (contact) => guesses.increment('contact:' + String(contact));
/**
 * a proven secret pays back ONE miss, and only the FIRST proven secret of a window (floor 0): later sign-ins pay nothing, so whatever the rhythm
 * guesses at another account's code are capped at budget + 1 per window. The "refund taken" mark is taken SYNCHRONOUSLY (no await between the check
 * and the set), so ten sign-ins at once still refund once; an expired mark is dropped on read.
 */
const refundTaken = new Map();
/** pays back one miss of the contact, once per window (see the block above) */
const contactGuessRefund = async (contact) => {
  const key = String(contact);
  const now = Date.now();
  if ((refundTaken.get(key) || 0) > now) return;
  refundTaken.set(key, now + TESTER_GUESS_WINDOW_MS);
  const held = await guesses.get('contact:' + key);
  if (!held || held.totalHits < 1) {
    refundTaken.delete(key); /* nothing was on the books: the refund is still to come */
    return;
  }
  await guesses.decrement('contact:' + key);
};
/** clears a contact's misses and its refund mark (a test helper and the start of a clean window) */
const contactGuessReset = async (contact) => {
  refundTaken.delete(String(contact));
  await guesses.resetKey('contact:' + String(contact));
};

/* ── SEC1b · THE DAILY TESTER CODE — ⚠️ TEMPORARY, testing phase only (Athi, 14 Oct: "this is a temp arrangement and that should be
   changed before releasing to prod"). TESTER_CODE may carry ONE date placeholder, {yymmdd} or {yyyymmdd}, filled with TODAY in the
   testers' zone (TESTER_CODE_TZ, default Asia/Kolkata — an IANA zone or a country, books-hooks.zoneOf). Yesterday's code is also
   taken until 06:00 that morning, so someone who signed in near midnight is not locked out. The day comes from the shop clock
   (lib/shop-clock.js) and books-hooks.dayOf / dayBounds — never a raw Date. Neither the template nor its expansion is ever logged. ── */
const DAY_SLOT = /\{(yymmdd|yyyymmdd)\}/g;
const YESTERDAY_UNTIL_MS = 6 * 3600e3;
const testerZone = () => String(process.env.TESTER_CODE_TZ || '').trim() || 'Asia/Kolkata';
/* ── TESTER_ALL_UNTIL · ⚠️ TEMPORARY, time-boxed (Athi, 28 Oct: "for any of the user id … we need to login using ab date value, otherwise it will be
   difficult to test login to different accounts"). env TESTER_ALL_UNTIL = YYYY-MM-DD: while TODAY in the testers' zone is on or before that
   day, the (valid, daily) tester code opens EVERY account. Unset, unparsable, past, or more than ALL_WINDOW_MAX_DAYS ahead → shut (fail closed;
   the 23 Oct fix stands). Needs a valid TESTER_CODE; the guess limit and the account lock are untouched. Today comes from lib/shop-clock bizDay. ── */
const ALL_WINDOW_MAX_DAYS = 62;
const ALL_DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
/** TESTER_ALL_UNTIL as { typedDay, until, reason } — until is a real calendar day or null; reason says why a set value is not honoured */
function allWindow() {
  const typedDay = String(process.env.TESTER_ALL_UNTIL || '').trim();
  if (!typedDay) return { typedDay, until: null, reason: null };
  const real = ALL_DAY.test(typedDay) && require('./shop-clock').bizDay(Date.parse(typedDay + 'T12:00:00Z'), 'UTC') === typedDay;
  if (!real) return { typedDay, until: null, reason: 'TESTER_ALL_UNTIL is not a date (use YYYY-MM-DD) — the all-accounts window stays shut' };
  const clock = require('./shop-clock');
  const farthest = clock.bizDay(clock.nowMs() + ALL_WINDOW_MAX_DAYS * 86400e3, testerZone());
  if (typedDay > farthest) return { typedDay, until: null, reason: 'TESTER_ALL_UNTIL is more than ' + ALL_WINDOW_MAX_DAYS + ' days ahead — refused, the all-accounts window stays shut' };
  return { typedDay, until: typedDay, reason: null };
}
/** is the dated all-accounts window open right now (a valid tester code is set, and today in the tester zone is on or before TESTER_ALL_UNTIL)? */
function allAccountsWindowOpen() {
  const { until } = allWindow();
  if (!until || !testerTemplate().template || testerRefusal()) return false;
  const clock = require('./shop-clock');
  return clock.bizDay(clock.nowMs(), testerZone()) <= until;
}
/** the template's shape: { template, slots } — slots = how many placeholders it carries */
function testerTemplate() {
  const template = String(process.env.TESTER_CODE || '').trim();
  return { template, slots: (template.match(DAY_SLOT) || []).length };
}
/** the template filled for a day (YYYY-MM-DD) */
const fill = (template, day) => template.replace(DAY_SLOT, (_, f) => (f === 'yymmdd' ? day.slice(2) : day).replace(/-/g, ''));
/** why the tester door is shut, or null — the expansion's length is fixed by the template (6 or 8 digits), so this is a boot fact */
function testerRefusal() {
  const { template, slots } = testerTemplate();
  if (!template) return null;
  if (slots > 1) return 'TESTER_CODE carries more than one date placeholder — use ONE of {yymmdd} or {yyyymmdd}; no tester code works';
  /* S1 (VERIFY-EL-SECURITY): the date is public, so only the characters OUTSIDE the placeholder are secret; they alone must reach the floor */
  if (template.replace(DAY_SLOT, '').length < TESTER_MIN)
    return 'TESTER_CODE has fewer than ' + TESTER_MIN + ' secret characters outside the date placeholder — no tester code works';
  return null;
}
/** the codes that sign a tester in at this moment: [] (door shut) · [static] · [today] · [today, yesterday] before 06:00 */
function testerCodesNow() {
  const { template, slots } = testerTemplate();
  if (!template || testerRefusal()) return [];
  if (!slots) return [template];
  const clock = require('./shop-clock'),
    hooks = require('./books-hooks');
  const zone = testerZone(),
    now = clock.nowMs(),
    today = clock.bizDay(now, zone);
  const start = Date.parse(hooks.dayBounds(today, zone).from);
  const codes = [fill(template, today)];
  if (now - start < YESTERDAY_UNTIL_MS) codes.push(fill(template, clock.bizDay(start - 1, zone)));
  return codes;
}
/** the boot line about TESTER_ALL_UNTIL, or null: a refused value is named; an open window WARNs on every boot (never the code) */
function allWindowNotice() {
  const win = allWindow();
  if (win.reason) return { level: 'warn', msg: 'tester all-accounts window refused', reason: win.reason };
  if (!allAccountsWindowOpen()) return null;
  return {
    level: 'warn',
    msg: 'tester code opens EVERY account until ' + win.until,
    reason: 'TESTER_ALL_UNTIL is set (testing phase): a leaked tester code opens any account until that day — remove TESTER_ALL_UNTIL at cutover'
  };
}
/** the boot line when TESTER_CODE_TZ names no real time zone (the daily code then follows India's day), or null */
function testerZoneNotice() {
  const zone = String(process.env.TESTER_CODE_TZ || '').trim();
  if (zone.indexOf('/') <= 0 || zoneKnown(zone)) return null;
  return { level: 'warn', msg: 'TESTER_CODE_TZ is not a time zone', reason: "the daily tester code follows India's day (Asia/Kolkata) instead" };
}
/** does the runtime know this IANA time zone name? */
function zoneKnown(zone) {
  try {
    return !!new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch (err) {
    return !(err instanceof RangeError); // a bad zone name throws RangeError
  }
}
/**
 * What server.js logs at boot about the tester code: [{ level, msg, reason }]. Never the value, its length or its expansion.
 * ⚠️ The TEMPORARY warning is the point: while TESTER_CODE is set, every boot says it must go before real users.
 */
function testerNotices() {
  if (!testerTemplate().template) return testTaxIdNotices();
  const notes = testTaxIdNotices().concat([
    {
      level: 'warn',
      msg: 'TEMPORARY: a tester sign-in code is active (testing phase). Remove TESTER_CODE before real users.',
      reason: 'see docs/HOSTING.md "Testers\' sign-in code" and the cutover checklist at the top of lib/dev-otp.js'
    }
  ]);
  const names = testerNameList();
  if (!names.length && !allAccountsWindowOpen())
    notes.push({
      level: 'warn',
      msg: 'tester sign-in door SHUT to every account: set TESTER_NAMES',
      reason: 'TESTER_NAMES is empty, so the tester code works for nobody — set it on the host to the names or patterns allowed to use it'
    });
  if (names.includes('*') && !everyAccountAllowed())
    notes.push({
      level: 'warn',
      msg: 'TESTER_NAMES * is refused here',
      reason: 'the bare * (every account) works only on a local stack or a test run — list the names or patterns allowed instead of *'
    });
  else if (names.includes('*'))
    notes.push({
      level: 'warn',
      msg: 'tester sign-in door open to EVERY account: TESTER_NAMES is *',
      reason: 'the tester code works for every account here (local stack or test run) — list the names or patterns allowed instead of *'
    });
  const windowNote = allWindowNotice();
  if (windowNote) notes.push(windowNote);
  const refused = testerRefusal();
  if (refused) notes.push({ level: 'warn', msg: 'tester sign-in code refused', reason: refused });
  const zoneNote = testerZoneNotice();
  if (zoneNote) notes.push(zoneNote);
  return notes;
}

/**
 * Boot guard — refuse to start in a state that LOOKS sealed but leaks. Called from server.js.
 * Returns a list of fatal reasons (empty = fine).
 */
function otpPostureErrors() {
  const errs = [];
  if (!isSealed()) return errs; // dev/test: nothing to enforce
  if (armed()) errs.push('DEV_OTP is set in a sealed environment (' + env() + ') — fixed test OTPs must not exist here');
  if (String(process.env.OTP_EMAIL_ENABLED || '').trim() !== 'true')
    errs.push(
      'OTP_EMAIL_ENABLED is not "true" in a sealed environment (' +
        env() +
        ') — real OTP delivery must be ' +
        'proven working before sealing, or codes silently fall back to the dev branch'
    );
  // M02: an employee's first code is e-mailed, never shown, so a sealed environment needs a real sender.
  if (!String(process.env.RESEND_API_KEY || '').trim() || !String(process.env.FROM_EMAIL || '').trim())
    errs.push(
      'RESEND_API_KEY and FROM_EMAIL must both be set in a sealed environment (' +
        env() +
        ') — employees get their ' +
        'first code by e-mail and a sealed environment never shows one on screen'
    );
  return errs;
}

const JWT_SECRET_MIN = 32;
/**
 * INT7c boot preflight — EVERY missing/invalid setting of a sealed environment in one list, so the host log shows one line and the owner fixes
 * them all in one go (15 Oct outage: NODE_ENV=production crashed on OTP_EMAIL_ENABLED, then on the next setting, one restart at a time).
 * Empty outside a sealed environment (there the weak secret is a warning, see server.js).
 */
function bootPreflightErrors() {
  if (!isSealed()) return testTaxIdPostureErrors();
  const errs = testTaxIdPostureErrors();
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < JWT_SECRET_MIN)
    errs.push('JWT_SECRET is missing or shorter than ' + JWT_SECRET_MIN + ' chars');
  if (!String(process.env.DATABASE_URL || '').trim()) errs.push('DATABASE_URL is missing in a sealed environment (' + env() + ')');
  return errs.concat(otpPostureErrors());
}

module.exports = {
  bootPreflightErrors,
  SEALED_ENVS,
  isSealed,
  isTestRun,
  armed,
  isLocalStack,
  fixedOtp,
  isFixedCode,
  mayExposeOtp,
  mayAcceptTestTaxId,
  testTaxIdPostureErrors,
  testTaxIdNotices,
  testerCodeOk,
  testerGuess,
  testerDoorOpenFor,
  parentGuessShut,
  parentGuessMiss,
  parentGuessReset,
  contactGuessShut,
  contactGuessMiss,
  contactGuessReset,
  contactGuessRefund,
  TESTER_GUESS_MAX,
  testerNameAllowed,
  allAccountsWindowOpen,
  mayShowDevTools,
  testerNotices,
  otpPostureErrors,
  DEFAULTS,
  ENV_KEY
};
