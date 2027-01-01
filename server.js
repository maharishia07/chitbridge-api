// server.js — Chit and Bridge MVP — Main Server (Version 1.0 — June 2026).   CARD 28-platform-and-operations/api-server
// OWNS the process: the boot preflight, the middleware order, the route mounts, the DB-role check and the listener · CALLED BY node (npm start), tests/server-boot.test.cjs.
// FLOW  preflight (sealed-environment errors → exit 1) → middleware (helmet · cors · limiters · auth-first) → routes → checkDbRole → startServing (listen · nightly jobs)
require('dotenv').config(); require('./lib/log-redact').installConsole() /* SEC-206: first, so no later module logs unredacted */; require('./lib/async-routes').install(); /* a rejected async handler reaches the final error handler instead of hanging the request */

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('./lib/rate-limit');
const { intFromEnv } = require('./lib/limits');
const log = require('./lib/logger'); const { isBadAddress, BAD_ADDRESS_WORDS } = require('./lib/knownerr'); // column 17: a % the address cannot decode is a 400
const { problem, fromError } = require('./lib/problem'); // API-STANDARD S3: the one error writer

const app = express();
const PORT = process.env.PORT || 3000;

// Boot preflight (INT7c): in a sealed environment EVERY missing/invalid setting (JWT_SECRET, DATABASE_URL, the OTP posture, the mailer) is listed
// in ONE log line and the process exits once — never one crash per setting. railway.json's healthcheck keeps a failing deploy from replacing the
// healthy one. NODE_ENV is trimmed inside isSealed() (production has carried ' development'); the one definition of sealed is lib/dev-otp.js.
{
  const preflight = require('./lib/dev-otp').bootPreflightErrors();
  if (preflight.length) {
    log.critical('boot aborted: ' + preflight.length + ' setting(s) to fix — ' + preflight.join(' · '), { reasons: preflight });
    process.exit(1);
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
    log.warn('weak JWT_SECRET', { reason: 'JWT_SECRET is missing or shorter than 32 chars — set a strong JWT_SECRET before any real deploy' });
}

// Fixed test OTP guard. DEV_OTP pins every OTP to a constant for testing — a critical auth hole if
// it ever reaches a real environment. KNOWN + DEFERRED decision: allowed in dev/test ONLY during exploration (the
// team uses the fixed code to avoid needing a real inbox per test entity); the registration/login rework + real OTP delivery
// lands at the UAT cutover, so DEV_OTP is HARD-BLOCKED (fail-closed) in uat/staging/live — it cannot silently ship.
// The whole OTP posture is decided in ONE place now (lib/dev-otp.js) — the sealed-env list, the fixed codes (LOCAL stack only, SEC1), the tester code,
// and whether a code may ever be echoed in an HTTP response. This guard refuses to boot in a state that LOOKS sealed
// but leaks, so the cutover cannot be half-done: naming a sealed env without unsetting DEV_OTP *and* proving real
// delivery (OTP_EMAIL_ENABLED=true) is fatal, not a warning.
{
  const devOtp = require('./lib/dev-otp');
  /* SEC2: the warning says what is TRUE — fixed codes work only on a local stack (fixedOtp), and are echoed only when that
     stack also opted in (mayExposeOtp). DEV_OTP on any other host does nothing, and says so. */
  if (devOtp.armed()) {
    const local = !!devOtp.fixedOtp('entity');
    log.warn(local ? 'fixed test OTPs active' : 'DEV_OTP ignored', {
      reason: local
        ? 'DEV_OTP is set on a local stack — entity/customer/connector OTPs are FIXED' +
          (devOtp.mayExposeOtp() ? ' and echoed in API responses (DEV_OTP_IN_RESPONSE).' : ', never echoed.') +
          ' Dev/test ONLY. To seal: see the checklist at the top of lib/dev-otp.js.'
        : 'DEV_OTP is set but this is not a local stack — every code is random. Testers use TESTER_CODE (lib/dev-otp.js). Delete DEV_OTP here.'
    });
  }
  devOtp.testerNotices().forEach((item) => log[item.level](item.msg, { reason: item.reason })); // SEC1b: TEMPORARY tester code — never its value
  [require('./lib/safe-url').allowPrivateNotice()].filter(Boolean).concat(require('./lib/fault-switch').faultNotices()) /* QA-199: the fault switch is said at boot, every boot */.forEach((item) => log[item.level](item.msg, { reason: item.reason })); // S13
  require('./lib/signin-provider').logBootNotice(log); /* SEC-112: a stand-in provider (test issuer) is said at boot, every boot, never silent */
}

// Trust Railway's proxy
app.set('trust proxy', 1);
// ── CORS — locked to known origins ───────────────────────────
// Extend/override the allowlist via ALLOWED_ORIGINS (comma-separated) on the host.
// Requests with no Origin header (server-to-server, curl, PowerShell smoke tests) are allowed.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://chitbridge-web.vercel.app,http://localhost:5173,http://localhost:3000')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);
/**
 * ⚠ A REFUSED ORIGIN IS A DECISION THIS API MADE, NOT A FAULT IT SUFFERED. Found 2026-09-12 walking the
 * counter through a dev proxy: OPTIONS /api/till/snapshot came back 500, which sent me looking for a broken
 * server. The allowlist was working exactly as written — localhost:4173 is correctly not on it — but a bare
 * Error falls through to the catch-all handler, which answers 500 and logs 'unhandled'.
 * ⭐ The log entry is the worse half: a policy refusal filed as an unhandled error teaches you to skim past
 * the one line that would have told you the answer.
 */
const corsOptions = {
  origin(origin, cb) {
    if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
    const err = new Error(`Origin ${origin} not allowed by CORS`);
    err.status = 403;
    err.code = 'ORIGIN_NOT_ALLOWED';
    return cb(err);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  /**
   * ── ⭐⭐⭐ THE MEASUREMENTS WERE ALREADY BEING TAKEN AND NOBODY COULD READ THEM ─────────────────────────
   *
   * `lib/trips` has counted the database round trips of every request since 2026-09-07 and put the answer on
   * `X-DB-Trips` and `X-DB-Ms`. ⚠️⚠️ BUT A CROSS-ORIGIN BROWSER CANNOT SEE A RESPONSE HEADER UNLESS IT IS
   * NAMED HERE. The header was on the wire, DevTools showed it, and `res.headers.get()` returned null — so
   * the tester panel could only ever report the total round trip and never say WHERE the time went.
   *
   * ⭐ With these three exposed, a slow call splits into three honest parts: time in the database, time in
   * our code, and time on the wire. Athi, 2026-09-13: *"we need to know the name of the API or where
   * exactly it takes… can we check in runtime, each call?"* — yes, and this is the line that allows it.
   *
   * ⚠️ EXPOSING IS NOT ENABLING. `lib/trips` still does nothing unless CB_TRIPS=1 is set in the
   * environment, deliberately: an AsyncLocalStorage per request is not free, and a permanent header
   * describing the shape of the inside is something to switch on for a week of work, not to ship on.
   */
  exposedHeaders: ['X-DB-Trips', 'X-DB-Ms', 'X-Request-Id', 'Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'RateLimit'], /* SEC-84: a browser client must be able to read how long to wait */
  /**
   * ⚠️⚠️ EVERY HEADER THE BROWSER SENDS MUST BE LISTED HERE OR NOTHING WORKS AT ALL — and the failure does not
   * look like a CORS failure. Athi, 2026-08-22, mid-test: *"I couldn't create or sign in a store, it says
   * Sign-in failed: You're offline — this needs a connection."* He was online. The API was up (health 200).
   *
   * `X-Request-Id` was added to core.js earlier the same day for log correlation. It is not a CORS-safelisted
   * header, so adding it turned EVERY request — including GETs — into a preflighted one, and the preflight
   * refused it because this list did not mention it. The browser then fails `fetch()` with a bare TypeError
   * that carries no reason, which the offline layer correctly cannot distinguish from a dead network. So one
   * missing word here presented to the user as "you are offline", on a working connection, for the whole app.
   *
   * ⭐ The lesson is the coupling, not the typo: a header added on the client is a change to the SERVER's
   * contract. `tests/cors-headers.test.cjs` now fails when the two lists disagree.
   */
  /* ⭐ X-Api-Key (2026-09-07): the counter page runs in a browser on the web origin and signs its calls with a till key, not a
     session. The very failure this comment block describes happened again on [TILL-01]'s first run — a bare 'Failed to fetch'. */
  allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id', 'X-Api-Key', 'X-Device-Id', 'X-Books-For', 'X-Books-Role', 'X-Books-Store', 'X-Counter-Now'].concat(require('./lib/fault-switch').mayFault() ? ['X-Cb-Fault', 'X-Cb-Fault-Key'] : []), // QA-199: the two fault headers only while the SIT switch is on; Idempotency-Key: offline-outbox mutations (edit/delete/status/dispute/…) send it → CORS must allow it or the browser blocks the whole request
  credentials: true
};
/* ⭐ MEASURE BEFORE CHANGING (Athi, 2026-09-07: "look at each of the API for round trips and enhance"). Off unless CB_TRIPS=1. */
// Request id for traceability — propagate an incoming id or mint one; echo it back; expose as req.id. FIRST of all the middleware, so a refusal made by cors, the preflight or an address that cannot be decoded carries it too.
app.use((req, res, next) => {
  /* E07: a uuid when we mint it; a caller's id is kept only if it is a plain token (≤ 64 of [A-Za-z0-9._:-]) — it goes into every log line */
  const given = String(req.headers['x-request-id'] || '');
  req.id = /^[A-Za-z0-9._:-]{1,64}$/.test(given) ? given : require('crypto').randomUUID();
  res.setHeader('X-Request-Id', req.id); next();
});
/**
 * ── ⭐⭐⭐ LET THE BROWSER SHOW WHERE THE TIME WENT ──────────────────────────────────────────────────────────
 *
 * Athi, 2026-09-13: *"do we know why it takes more time — for example network speed, wifi speed, encryption
 * and so on? All the layers?"*
 *
 * ⭐⭐ THE BROWSER ALREADY TIMES ALL OF IT and hands it to the page through Resource Timing: the DNS lookup,
 * the TCP connection, the TLS handshake (which IS the encryption cost), the wait for the first byte, and the
 * download. Nothing has to be built to measure it.
 *
 * ⚠️⚠️ EXCEPT THAT CROSS-ORIGIN IT IS ALL ZEROED unless the SERVER allows it. The web page is on Vercel and
 * the API is on Railway, so without `Timing-Allow-Origin` every one of those fields reads 0 — and a zero
 * looks exactly like "no time spent there", which is the same trap `X-DB-Ms` was in this morning.
 *
 * ⚠️ NAMED ORIGINS ONLY, never `*`. This says "that page may read how long my responses took", and the list
 * of pages allowed to know is the list already allowed to ask.
 */
app.use((req, res, next) => {
  const o = req.headers.origin;
  if (o && ALLOWED_ORIGINS.includes(o)) res.setHeader('Timing-Allow-Origin', o);
  next();
});
app.use(require('./lib/trips').middleware());
/**
 * ⭐⭐ NOTHING WAS COMPRESSED, EVER (found 2026-09-08, when a 10,000-product shop hung on a second PC). Every answer this API has
 * given — a catalogue, a snapshot, a chit list — went over the wire as raw JSON, and JSON is the most compressible thing there is:
 * ten times smaller is ordinary. On a shop's line that is the difference between a screen and a wait.
 *
 * ⚠️ NEVER THE EVENT STREAM. Compression buffers, and a buffered Server-Sent Event is an event that arrives when the connection
 * closes — which would silently kill the mailbox bell rather than slow it. text/event-stream is excluded by name, and anything a
 * caller marks `no-transform` is left exactly as it is.
 */
const compression = require('compression');
app.use(
  compression({
    threshold: 1024,
    filter: (req, res) => {
      const type = String(res.getHeader('Content-Type') || '');
      if (type.indexOf('text/event-stream') >= 0) return false;
      if (String(res.getHeader('Cache-Control') || '').indexOf('no-transform') >= 0) return false;
      return compression.filter(req, res);
    }
  })
);
/* Security middleware. SEC-H16 (19 Nov): the security headers are set BEFORE cors, so the 403 a refused Origin gets (cors hands it to the error handler) carries nosniff and the CSP too; before, it left X-Powered-By: Express and no headers. */
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: false
  })
);
/**
 * ⭐ K-SEC PR A (SEC-68, critic C11): A STRICT CSP ON EVERYTHING THIS API ANSWERS. JSON, /.well-known and media need no
 * script, style or frame, so they get `default-src 'none'; frame-ancestors 'none'` — a response that is ever rendered as a
 * page can run nothing and cannot be framed. The 5 old pages in public/ (chit · connections · inbox · register · send .html)
 * carried inline script and were the only exception; they were RETIRED (SEC-77, 22 Oct, Athi) and public/ is gone, so
 * there is no exception left. tests/api-csp.test.cjs proves /chit.html now 404s under the strict policy and that
 * /.well-known/ctp.json is still served as JSON.
 */
const apiCsp = helmet.contentSecurityPolicy({
  useDefaults: false,
  directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] }
});
app.use(apiCsp);
app.use(cors(corsOptions));
app.use('/', require('./routes/preflight').withOptions(corsOptions)); // OPTIONS * — the browser preflight (moved to routes/preflight.js, same options, same place)

/**
 * ⚠️ THE PROVIDER WEBHOOKS NEED THE RAW BODY, AND MUST CLAIM IT BEFORE express.json DOES.
 *
 * An HMAC is computed over the exact bytes the provider sent. Re-serialising a parsed object does not reproduce
 * them (key order, spacing, unicode escapes), so the signature can only be checked against the raw buffer.
 *
 * routes/capture.js already declares `express.raw()` on its webhook handlers — but this global parser runs FIRST
 * and consumes the stream, so by the time the route's parser sees the request the body is a plain object. The
 * effect was silent and total: `createHmac().update({})` threw, the route's own catch swallowed it, and every
 * delivery got a cheerful `200 {ok:true}`. A signature could never be verified, and every real WhatsApp message
 * would have been dropped while Meta was told it had been accepted.
 *
 * Mounting raw for this prefix first fixes it: body-parser sets `req._body`, and each later parser returns early
 * when it sees that flag, so JSON parsing is skipped for these two paths only and unchanged everywhere else.
 *
 * Found by the precondition in scripts/prove-channels.js — a wrong signature must be REJECTED, and it was not.
 * (Mounted a few lines below, after the request id and the logger — E01.)
 */
app.use(require('./lib/problem').wwwAuthenticate); // SEC-82 · every 401 carries the challenge

app.use('/api', require('./middleware/no-store-signed-in')); // GOR-09: a signed-in answer is never cached (OWASP ASVS V8.3), set before the routes
// Request logger (leveled — quiet with LOG_LEVEL=warn, verbose with LOG_LEVEL=debug)
app.use((req, res, next) => {
  /* ⭐ 2026-10-06 (MASTER-BUILD M03): the line is written when the answer LEAVES, so it carries the status, the time
     taken and any refusal code (res.locals.code) — a 401/403/409 is now visible in the log, not guessed at. */
  const t0 = Date.now();
  require('./lib/request-log').noteRefusalCode(res); /* ERR-14: an answer's own code reaches the line even when the route did not use lib/problem.js */
  res.on('finish', () => {
    log.info('request', require('./lib/request-log').requestLine(req, res, t0));
  });
  next();
}); app.use(require('./lib/fault-switch').faultMiddleware); /* QA-199: SIT only, off by default; below the logger so the line carries the code */
app.use(require('./middleware/books-grant').refuseElsewhere); // ACC-176b · X-Books-For is read only by the books screens: anywhere else it is refused, nothing done. ERR-14 (3 Dec): this door sits BELOW the logger, so its refusals (BOOKS_FOR_NOT_HERE, BOOKS_FOR_READ_ONLY) get a request line with code and id, like every other refusal

/* E01: the parsers sit BELOW the request id and the logger, so a body refused by the parser (413) still gets an id and a log line */
app.use('/api/capture/webhook', express.raw({ type: () => true, limit: '2mb' }));
// Parse JSON — same parsers and limits (middleware/auth-first.js); an AUTH-FIRST route is parsed only after auth, below
const authFirst = require('./middleware/auth-first');
app.use(authFirst.parsers);

// PLT-85 / SPD-45 · over API_MAX_INFLIGHT requests inside the api the answer is 503 SERVER_BUSY + Retry-After at the door, before any claim or write (lib/limits.js admit)
app.use(require('./lib/limits').admit);
// E07 · the request in scope for the database layer (slow-query lines carry its id) — after the parsers, whose stream callbacks drop the context
app.use((req, res, next) => require('./lib/reqctx').runWithRequest(req.id, res.locals, next, require('./lib/client-ip').clientIp(req)));

/* Rate limiting — T-F-02 (OWASP API4:2023; Stripe, Shopify and GitHub key the budget on the signed-in identity and keep a lower per-address one for strangers).
   One Home load is ~30-40 calls (round-trips.budget.json: the home reads), so the old 500 per 15 min per ADDRESS refused an owner after ~15 loads and every
   staff member of a shop behind one NAT address together. Now, all per 15 min and each set from the environment (SIT sets its own):
     RATE_LIMIT_USER_MAX  3000  a SIGNED-IN person, own bucket   = ~60 screen loads x ~40 calls = 2400, plus headroom
     RATE_LIMIT_MAX        500  an UNSIGNED caller, per address  = unchanged; the signed-in budget never applies to a stranger
     RATE_LIMIT_IP_MAX   10000  ceiling per ADDRESS for everyone together = ~3 busy people on a shared shop address; it only stops a flood from one address
   The sign-in, check-login, public, catalogue and assistant limiters below are NOT touched: they stay exactly as strict as before. */
const generalBucket = require('./lib/limiter-key').generalBucket;
const GENERAL_WINDOW_MS = 15 * 60 * 1000;
const USER_MAX = intFromEnv('RATE_LIMIT_USER_MAX', 3000);
const STRANGER_MAX = intFromEnv('RATE_LIMIT_MAX', 500);
/* the per-address ceiling is mounted FIRST: the person's budget then writes the RateLimit-* headers a client reads; the ceiling's own show only when it refuses */
const ipCeiling = rateLimit({
  name: 'api-ip-ceiling', windowMs: GENERAL_WINDOW_MS,
  max: intFromEnv('RATE_LIMIT_IP_MAX', 10000),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => 'ip:' + String(req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'),
  message: { error: 'Too many requests', message: 'Too many requests from this network — please try again in a few minutes' }
});
const limiter = rateLimit({
  name: 'api-global', windowMs: GENERAL_WINDOW_MS,
  max: USER_MAX /* the budget the register reads */,
  limit: (req) => (generalBucket(req).signedIn ? USER_MAX : STRANGER_MAX),
  keyGenerator: (req) => generalBucket(req).key,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests', message: 'You have asked for a lot in a short time — please try again in a few minutes' }
});
app.use('/api/', ipCeiling);
app.use('/api/', limiter);

// Stricter limit on auth endpoints — blunts OTP / PIN brute force (override via AUTH_RATE_LIMIT_MAX).
const authLimiter = rateLimit({
  name: 'api-auth', windowMs: 15 * 60 * 1000,
  max: intFromEnv('AUTH_RATE_LIMIT_MAX', 30),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts', message: 'Too many login/OTP attempts — please try again in 15 minutes' }
});
/* M06: the new sign-in doors share the same budget (one IP, one 30/15 min) — renew/logout/sessions stay outside it, so a
   busy counter refreshing its session is never refused for it. check-login / pair-claim / storefront join in PR 7. */
app.use(
  [
    '/api/entities/register',
    '/api/entities/verify',
    '/api/actors/login',
    '/api/actors/set-pin',
    '/api/signin/ask',
    '/api/signin/verify',
    '/api/signin/pin', '/api/signin/provider/:key/start', '/api/signin/provider/:key/callback', '/api/signin/provider/handoff', '/api/signin/provider/choose', '/api/signin/provider/link/start', '/api/signin/provider/links/:link_id' /* SEC-112: the provider doors share the sign-in budget (a visit that cannot show JSON still guesses nothing, but starts a row each time) */,
    /* M07: the three doors the note above promised — each takes a code or a name from a caller who holds no credential yet,
            so each guesses against the same strict budget: a counter claiming its pairing code, the key@Name lookup that precedes a
            sign-in, and a storefront customer proving a phone number (the catalogue's 60 per 15 min still applies on top). */
    '/api/till/pair/claim',
    '/api/catalogue/:bridge_id/login/verify',
    '/api/channels/:id/approve', '/api/channels/:id/template-approve', '/api/channels/:id/revoke' /* R2-09: the three platform doors guess one key (x-cb-admin-key), so they share the sign-in budget */
  ],
  authLimiter
);

/* M07 — check-login has its OWN budget: app.html asks it before EVERY sign-in and a shop's staff share one Wi-Fi IP, so it must not
   share (or halve) the 30 that guard code/PIN guessing. 120 per 15 min per IP, same factory. */
const checkLoginLimiter = rateLimit({
  name: 'api-check-login', windowMs: 15 * 60 * 1000,
  max: intFromEnv('CHECK_LOGIN_RATE_LIMIT_MAX', 120),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests', message: 'Too many sign-in checks — please try again in a few minutes' }
});
app.use('/api/actors/check-login', checkLoginLimiter);

/* M07 — the remaining doors that need no sign-in: a looser, per-caller limiter (240 per minute, the services' own style,
   keyed like serviceLimiter() so a signed-in caller counts against its own key, never against the next caller's).
   tests/limiter-paths.test.cjs walks the real app and fails if a public door is ever added without one. */
const publicLimiter = rateLimit({
  name: 'api-public-door', windowMs: 60 * 1000,
  max: 240,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: require('./lib/limiter-key').callerKey /* SEC-79 */
});
app.use(
  [
    '/.well-known',
    '/api/ctp/.well-known',
    '/api/openapi.json',
    '/api/entities/constitutions',
    '/api/events/stream',
    '/api/simulator',
    '/api/testing/vocabulary',
    '/api/connectors/ingest',
    '/api/connectors/erp-ingest',
    '/api/capture/webhook',
    '/api/privacy/facts', '/api/signin/providers'
  ],
  publicLimiter
);

// Customer-facing catalogue / order / OTP — rate-limit to blunt OTP spam + brute force on the no-login surface
// (covers browse + order/start + order/confirm + login/verify; override via CATALOGUE_RATE_LIMIT_MAX).
const catalogueLimiter = rateLimit({
  name: 'api-catalogue-public', windowMs: 15 * 60 * 1000,
  max: intFromEnv('CATALOGUE_RATE_LIMIT_MAX', 60),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests', message: 'Too many attempts — please try again in a few minutes' }
});
app.use('/api/catalogue', catalogueLimiter);

// Assistant LLM proxy — rate-limit the tier-1 seam (blunts cost/abuse on a model-backed endpoint).
// If this is hit too hard, the client simply falls through to its own library floor (no hard failure).
const assistLimiter = rateLimit({
  name: 'api-assist-ai', windowMs: 15 * 60 * 1000,
  max: intFromEnv('ASSIST_RATE_LIMIT_MAX', 40),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests', message: 'Too many assistant requests — please try again shortly.' }
});
app.use('/api/assist', assistLimiter);

require('./lib/own-limiters').mount(app, { rateLimit, intFromEnv }); /* COLUMN 16 (resource_cap): the mail, SMS, WhatsApp and model doors, each with a limiter of its own */
/* ⭐ M04 (IAM §35) — WHO before WHAT: POST /api/chits/send is authenticated here, after the rate limiters and before its body
   is parsed; an unidentified caller is refused without the server reading what it sent. middleware/auth-first.js */
app.use(authFirst.authThenParse);
/* API-15 (BH-3): a NUL byte in the path, query or body is refused 400 here, once — Postgres cannot store it (22021) and each route would answer 500 */
app.use(require('./lib/input-hygiene').refuseNul);
// E01 · every request has a deadline (REQUEST_TIMEOUT_MS, default 30 s) → 503 REQUEST_TIMEOUT; the SSE stream is exempt (lib/limits.js)
// PLT-70 · ⚠️ STARTED AFTER THE BODY IS READ (the global parsers above, authThenParse here): a slow till uploading an 8 MB bill must not spend its 30 s on the upload, or its retry would time out the same way, forever
app.use(require('./lib/limits').requestTimeout);

// ── Idempotency (offline outbox, Phase 2) ─────────────────────
// Opt-in per request (Idempotency-Key header) + self-healing (no-op until b109 is run). Placed before the routers so a
// replayed mutation short-circuits to the recorded response and never re-executes the handler. Non-mutating verbs pass through.
app.use('/api', require('./middleware/idempotency'));

// ── Routes ───────────────────────────────────────────────────
const entitiesRouter = require('./routes/entities');
const connectionsRouter = require('./routes/connections');
const chitsRouter = require('./routes/chits');
const schemasRouter = require('./routes/schemas');
const actorsRouter = require('./routes/actors');
const connectorsRouter = require('./routes/connectors'); // L3.1 connector actors + connections
const foldersRouter = require('./routes/folders'); // b63 folders — per-entity chit-organising tree
const relationshipsRouter = require('./routes/relationships');
const catalogueRouter = require('./routes/catalogue');
const productsRouter = require('./routes/products');
const comboTemplatesRouter = require('./routes/combo-templates'); // b266 [OFFR-06] — saved, reusable combo/modifier group sets
const governanceRouter = require('./routes/governance');
const attachmentsRouter = require('./routes/attachments');

/**
 * ⭐⭐ CTP — the rail between installations (docs/CTP-DESIGN.md).
 *
 * ⚠️ MOUNTED TWICE, DELIBERATELY. The manifest must live at `/.well-known/ctp.json` on the bare domain because
 * that is where a peer looks without being told — the same reason an MX record is where it is. The receiving
 * door sits under /api like everything else. One router, two mounts, so "who answers for CTP" has one home.
 *
 * ⚠️ The manifest path is OUTSIDE /api and therefore outside the /api limiter, so routes/ctp.js carries its own.
 */
const ctpRouter = require('./routes/ctp');
app.use('/', ctpRouter); // GET /.well-known/ctp.json
app.use('/api/ctp', ctpRouter); // POST /api/ctp/deliver

app.use('/api/entities', entitiesRouter);
app.use('/api/connections', connectionsRouter);
app.use(require('./lib/job-read-guard').jobReadGuard); app.use('/api/chits', chitsRouter); /* H-h1-008: a seat reads no client job another person holds, at any by-id read door (chits · work · tax invoice · service · adopt): ONE guard in front of them all */
app.use('/api/events', require('./routes/events')); app.use('/api/test', require('./routes/test-trouble')); /* the trouble maker's server lock: 404 unless a test server and a test shop */
const serviceLimiter = () =>
  rateLimit({
    name: 'api-service', windowMs: 60 * 1000,
    max: 240,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: require('./lib/limiter-key').callerKey /* SEC-79 */
  });
app.use('/api/offers', serviceLimiter(), require('./routes/offers')); // ⭐ THE GOVERNED CAPABILITIES AS SERVICES (rung 2): offers
app.use('/api/pricing', serviceLimiter(), require('./routes/pricing')); //   pricing structure → unit price at a quantity
app.use('/api/invoice', serviceLimiter(), require('./routes/invoice')); //   pricing → offers → tax → INV-01, built not issued
app.use('/api/integrations', serviceLimiter(), require('./routes/integrations'));
app.use('/api/till', serviceLimiter(), require('./routes/till')); //   the counter's whole world in one call (TILL-SPEC-2026-09-07)   //   the home of connectors: catalogue · download · heartbeat · status
app.use('/api', require('./routes/openapi')); //   /api/openapi.json — one contract for all of them
app.use('/api/counters', require('./routes/counters'));
app.use('/api/quick-keys', require('./routes/quick-keys')); // Level 1 quick-key groups, back-office only (b262, 2026-09-18)
app.use('/api/network-offers', require('./routes/network-offers')); // a brand releases offers to its stores; a store takes them or not   // the shop's counters as standing identities — open / close / one PC at a time
app.use('/api/signin', require('./routes/signin-provider')); // SEC-112 P0: GET /providers · /provider/:key/start · /provider/:key/callback (before routes/signin.js: it never answers these paths)
app.use('/api/signin', require('./routes/signin')); // M05: a person's sessions — renew · logout · list · revoke (routes/signin.js)
app.use('/api/session', require('./routes/screen-lock')); // OWNER-LOCK (REQ-OWNER-SCREEN-LOCK): the owner's screen lock PIN: lock facts · set · change · remove · unlock; a lock, never a sign-in
app.use('/api/keys', require('./routes/keys')); // API keys another system uses to call the services (routes/keys.js)   // the mailbox bell — server push (SSE), lib/events.js
app.use('/api/schemas', schemasRouter);
app.use('/api/actors', actorsRouter);
app.use('/api/identity', require('./routes/identity-docs')); // b174 — a person's own documents + verification stamp
app.use('/api/people/attendance', require('./routes/people-attendance')); app.use('/api/people', require('./routes/people')); /* hours worked first (routes/people-attendance.js) */ // P1: the shop's people with may/why per action (routes/people.js)
app.use('/api/connectors', connectorsRouter);
app.use('/api/folders', foldersRouter);
app.use('/api/relationships', relationshipsRouter);
app.use('/api/catalogue', catalogueRouter);
/**
 * ⚠️⚠️ THE ONLY ONE OF ITS SIBLINGS WITHOUT A LIMITER, until [TILL-112]. offers, pricing, invoice,
 * integrations and till all carry serviceLimiter(); products carried only the global 500 per 15 min — on the
 * router that holds the catalogue IMPORT, where one request writes up to 2000 products.
 * ⭐ Keyed by the API key, not the IP, so one shop's counters are not lumped in with the next shop's.
 */
app.use('/api/products', serviceLimiter(), productsRouter);
app.use('/api/governance', governanceRouter);
app.use('/api/attachments', attachmentsRouter);
app.use('/api/network-design', require('./routes/network-design')); // b111 — per-entity design persistence (RLS)
app.use('/api/catalogue-face', require('./routes/catalogue-face')); // b112 — per-entity catalogue face persistence (RLS)
app.use('/api/combo-templates', comboTemplatesRouter); // b266 [OFFR-06] — per-entity saved combo/modifier sets (RLS)

// ── NET (feat/net-full): network + catalogue on /api/network ──
// cb_chit chit-loop RETIRED in consolidation: all chit writes live on /api/chits (chit_header).
// The cb_chit TABLE is kept dormant; src/services/chit still backs network.js's
// disconnect settle-guard (edgeHasOpenChit), so the service stays — only the route is gone.
// (jest uses src/app.js; this exposes the same routers on the live server.js entry)
app.use('/api/network', require('./src/routes/network'));
// ARCHIVED 2026-08-06 — the cb_* catalogue routes. A network aggregates its members' catalogues and holds
// none of its own; these served a third, unread catalogue model. See the former src/routes/catalogue.js (removed MNT-52) and
// SPEC-network-storefront.md §6. cb_entity/cb_edge (the network TREE) stays mounted on the line above.
// app.use('/api/network', require('./src/routes/catalogue'));
// ── Public showcase API for the /tour page (SimulatorPage) ───
app.use('/api/simulator', require('./routes/simulator'));
// ── Derived notification feed (from state_log; no notifications table) ───
app.use('/api/notifications', require('./routes/notifications'));
// ── Assistant tier-1 LLM proxy (STUB — model key stays server-side; client falls through to its library floor) ───
app.use('/api/assist', require('./routes/assist'));
/* ⭐ the test board — cases are `definition`s of kind 'testcase', results are the b219 append-only ledger.
   Accepts JUnit XML at /api/testing/results/junit, so an automated suite and a person write to one board. */
app.use('/api/testing', require('./routes/testing'));

// ── Capture connector — inbound channels (WhatsApp/email/web) → capture → AI structure → confirm → chit (b104) ───
app.use('/api/capture', require('./routes/capture'));
app.use('/api/channels', require('./routes/channels')); // b123 — Settings → Channels: the inbound number/address map

// ── "Know your business" value panel — Yourself/Position/Risk (free, computed from owned data) + Field (metered, b107) ───
app.use('/api/kyb', require('./routes/kyb'));

// ── Authority-forms engine — define → resolve (field×source-precedence + provenance) → issue (freeze) → sign (b108) ───
app.use('/api/forms', require('./routes/forms'));
// b147 — a chit AS A SERVICE REQUEST: the SLA clock, and the PAUSE both parties can dispute.
app.use('/api/service', require('./routes/service'));
/* DEFINITIONS — an entity's own named things (b160). Loose while referenced, FROZEN BY VALUE when stamped. */
app.use('/api/definitions', require('./routes/definitions'));
/* TAX — the invoice a copy is stamped with, the month's ledger, the GSTR shapes. Reads only; we do not file. */
app.use('/api/tax', require('./routes/tax'));
/* ⭐ THE LEDGER (SPEC-books-v2, b272–b274) — a record kept by double-entry principle; every route 404s until a shop's
   switch is on. ⚠️ Never called "accounting" on a screen (Athi). */
app.use('/api/books', require('./routes/books-may')); app.use('/api/books', require('./routes/books')); // REQ-ACTION-GRANT: books-may answers BEFORE the books router so the grant front never logs a look for it
app.use('/api/books', require('./routes/books-opening')); app.use('/api/books', require('./routes/books-correct')); app.use('/api/books', require('./routes/books-events-batch')); app.use('/api/books', require('./routes/books-tax-invoice')); app.use('/api/books', require('./routes/books-suspense')); app.use('/api/books', require('./routes/books-pay-runs')); // l16: the opening balances page (preview · replace · the saved view · the year strip), beside routes/books.js
app.use('/api/books', require('./routes/books-money')); app.use('/api/books', require('./routes/books-statement-count')); app.use('/api/books', require('./routes/books-bank-last4')); app.use('/api/books', require('./routes/books-bank-transfers')); app.use('/api/books', require('./routes/books-evidence')); // FW2-03: a receipt beside an entry (routes/books-evidence.js) · ACC-206 B: closing an overridden sale's open item (the ledger's own gates, its own file)
app.use('/api/flags', require('./routes/flags')); app.use('/api/marks', require('./routes/marks')); /* flags: PRIVATE BOOKMARKS AND NOTES, the callers own organisation only, never the books-grant front, never X-Books-For (b876) · marks: MARK & QUERY, a reviewer's marks and queries on a record (the auditor's marks on journal entries first); the books-grant front, two write doors */
app.use('/api/books-grants', require('./routes/books-grants')); app.use('/api/books-actions', require('./routes/books-actions')); // ACC-176: the member side of read-only access for its network parent (the auditor reads through /api/books with X-Books-For) · ACC-176b: maker-checker for an adviser firm in a store's books (the firm prepares and reviews, the owner accepts; the existing writers post)
app.use('/api/facts', require('./routes/facts')); // N18 — what each Home card says (lib/home-facts.js): counts the server computes, never a cost value
app.use('/api/work', require('./routes/work')); // TO1 — Tasks & Orders, read: the list, the sheet, the counts (lib/work-rows.js; engines `workflow`)
app.use('/api/crm', require('./routes/crm')); // CB CRM — one party record, the log, follow-ups (docs/design/crm/PLAN.md Phases 3–4)
app.use('/api/marketing', require('./routes/marketing')); // MKT first slice — Who came back: the offers a shop sent, matched to the bills that followed (lib/marketing-results.js)
app.use('/api/repeat', require('./routes/repeat-supply')); // RI1 — repeat supply as an AGREEMENT both parties hold: accept · counter · skip · pause · end; each run a normal chit (lib/repeat-supply.js)
app.use('/api/csp-report', require('./routes/csp-report')); // K-SEC PR A — where the web's report-only CSP reports (public, its own limiter, 204)
app.use('/api/privacy', require('./routes/privacy')); // CO1 — public privacy facts: sub-processors + regions, notice, contact (lib/privacy.js)
/* ⭐ what a shop buys to USE — its own list, never products, never priced, and structurally unable to
   reach a storefront because a storefront query would have to JOIN a table it has no reason to know. */
app.use('/api/supplies', require('./routes/supplies'));
/* ⭐ taking a supplier's delivery into your OWN catalogue — offers, never auto-accepts (lib/adopt.js) */
app.use('/api/adopt', require('./routes/adopt'));

// ── Static HTML pages (legacy — React replaces these) ────────

// ── Health check ─────────────────────────────────────────────
app.use('/health', require('./routes/health')); // GET /health — the uptime probe (moved to routes/health.js, byte for byte)

/* API-25 · every router that did not check a uuid path id itself gets the one guard (lib/id-guard.js): a malformed id is a 404, never the database's 22P02 as a 500 */
require('./lib/id-guard').guardRouters(app);

// ── 404 handler ──────────────────────────────────────────────
/* API-STANDARD S3: the one writer (lib/problem.js); the legacy keys are frozen exactly as this route answered before (docs/contracts/api-legacy.json) */
app.use((req, res) => {
  const sentence = `${req.method} ${req.path} does not exist`;
  problem(req, res, { status: 404, code: 'NOT_FOUND', detail: sentence, legacy: { error: 'Not found', message: sentence } });
});

// ── Error handler ─────────────────────────────────────────────
app.use((err, req, res, next) => {
  /**
   * ── ⭐⭐ A RULE THE DATABASE ENFORCES STILL HAS TO READ LIKE A SENTENCE ────────────────────────────────────
   *
   * b247 stops a test entity trading with a production one, and it does so in a trigger precisely so that no
   * route can get around it — including routes nobody has written yet. The cost of guarding the table rather
   * than the door is that the refusal arrives here as a raw postgres error, and an unmapped one answers 500:
   * *"Failed to send"*. That reads as a fault in the product, so the first person to hit it files a bug and
   * the second works around it.
   *
   * ⭐ THE ONLY CORRECT REFUSAL IS ONE THAT SAYS WHAT WAS REFUSED AND WHY. Matched on the trigger's own words
   * rather than on the bare SQLSTATE, because 23514 is every CHECK constraint in the schema and answering
   * "cannot trade" to a tax-slab violation would be worse than saying nothing. [[feedback-write-for-the-shopkeeper]]
   */
  /* ⭐ the translation now lives in lib/knownerr.js, so the routes that CATCH their own errors — which is all of
     them; none calls next(err) — give the same answer (external review §23) */
  /**
   * ⭐ A DECISION THIS API MADE ANSWERS AS A DECISION. Only an error that declares this code reaches this
   * branch — an ordinary throw still gets the generic 500 below, so nothing new leaks. The origin is echoed
   * back because the caller already knows it; what they do not know is that it was refused on purpose.
   */
  if (err && err.code === 'ORIGIN_NOT_ALLOWED') {
    log.warn('origin refused', {
      id: req.id,
      path: req.path,
      origin: req.headers.origin || null,
      reason: 'not in ALLOWED_ORIGINS — add it on the host to permit this caller'
    });
    const sentence = `This API does not accept browser calls from ${req.headers.origin}. It is an allowlist, not a fault.`;
    return problem(req, res, { status: 403, code: 'ORIGIN_NOT_ALLOWED', detail: sentence, legacy: { error: 'Origin not allowed', message: sentence } });
  }
  if (isBadAddress(err)) return problem(req, res, { status: 400, code: 'ADDRESS_NOT_READABLE', detail: BAD_ADDRESS_WORDS, legacy: { error: 'Bad address', message: BAD_ADDRESS_WORDS } }); /* column 17: an address Express cannot decode (a lone %) is the caller's, a 400 in words and never a 500 INTERNAL */
  /* S3: fromError answers a refusal the database makes on purpose (lib/knownerr.js) in its own words, and anything else as a generic 500 with
     the request id (S8) — the full detail stays in the server log. */
  fromError(req, res, err, { error: 'Server error', message: 'Something went wrong' });
});

// ── Start ─────────────────────────────────────────────────────
/* HOST (optional): the address to listen on. Unset = every interface, as in production; the local test stack sets HOST=127.0.0.1 so the api is not reachable from the LAN. */
const HOST = process.env.HOST || undefined;
/* SEC-FIX2 live check 2: read the role the app pool connects as BEFORE serving — a role that bypasses RLS refuses to start (warns on a local stack). */
async function checkDbRole() {
  if (!process.env.DATABASE_URL) return;
  const dbRole = require('./lib/db-role');
  try {
    if (await dbRole.bootCheck((sql, params) => require('./db').query(sql, params), require('./lib/dev-otp').isLocalStack(), log, require('./lib/capabilities').bootSteps((sql, params) => require('./db').query(sql, params), require('./lib/dev-otp').isLocalStack()))) process.exit(1);   /* ERR-2: the capability manifest rides the same check (files, engines, optional tables, trigger bodies) · SEC-185 + SEC-75: the role, the sign-in door, then the two entity_schemas doors: no fallback read exists any more */
  } catch (e) {
    log.warn('database role not checked', { reason: 'the read failed (' + e.message + ') — the pool retries; run npm run db:role by hand' });
  }
}
/* the background sweeps, started once the port is open: [what, lib, switch-off note]; one that will not start is said, never fatal */
const SWEEPS = [
  ['books nightly', () => require('./lib/books-nightly')], /* the ledger's nightly check — every 6 h, only for shops with the ledger on (lib/books-nightly.js) */
  ['books reconciler', () => require('./lib/books-reconcile')], /* ACC-266: the 30-second reconciler — a saved bill with no ledger entry is found and posted (BOOKS_RECONCILE=0 turns it off) */
  ['bank batch loop', () => require('./lib/bank-batch-run')], /* batch upload: works through a kept statement file (BOOKS_BANK_BATCH=1; off otherwise) */
  ['crm sweep', () => require('./lib/crm-followups')] /* the follow-up sweep → the bell, every 6 h, once a day per follow-up (CRM_SWEEP=0 turns it off) */
];
/** open the port, warm the identity view, say where the api answers, then start each background sweep (one that will not start is said, never fatal) */
function startServing() { require('./lib/process-faults').install(log); /* an unhandled rejection or uncaught exception is logged with a code, then the process exits as Node does */
  require('./lib/limits').tuneServer(app.listen(PORT, HOST, () => { /* A0-12: tuneServer keeps an idle connection longer than the proxy does */
    require('./lib/identity-secret').viewReady().catch((err) => log.warn('identity view not warmed', { reason: err.message })); /* warm the b874 answer so no request pays the probe */
    console.log(`Chit and Bridge API running on port ${PORT}${HOST ? ' (' + HOST + ' only)' : ''}`);
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`Health: http://localhost:${PORT}/health`);
    for (const [what, load] of SWEEPS) {
      try {
        load().start();
      } catch (e) {
        console.warn(what + ' not started:', e.message);
      }
    }
  }));
}
checkDbRole().then(startServing);

module.exports = app;
