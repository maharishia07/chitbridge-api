'use strict';
/**
 * cors-headers.test.cjs — EVERY HEADER THE CLIENT SENDS IS ONE THE SERVER ALLOWS.
 *
 * The owner, 2026-08-22, testing the product lifecycle with someone: *"I couldn't create or sign in a store, and it
 * says Sign-in failed: You're offline — this needs a connection."* He was online, and the API was up.
 *
 * ⚠️⚠️ THE WHOLE APP WAS DOWN IN THE BROWSER AND THE ONLY SYMPTOM WAS THE WORD "OFFLINE". `X-Request-Id` had
 * been added to core.js hours earlier for log correlation; it is not a CORS-safelisted header, so it turned
 * every request — GETs included — into a preflighted one, and the preflight was refused because server.js did
 * not list it. A refused preflight fails `fetch()` with a bare TypeError carrying no reason, and the offline
 * layer cannot tell that apart from a dead network. Correct handling of an unknowable error, reporting a cause
 * that was not true.
 *
 * ⭐⭐ THE BUG CLASS IS THE COUPLING: adding a header in the WEB repo silently changes what the API repo must
 * allow, and nothing connected the two. Two repos, one contract, no link — so the only thing that could catch
 * it was a person using the product. That is the most expensive detector available, and the owner was it.
 *
 * ⚠️ This test reads the web repo from a sibling path. When that checkout is absent (CI on the API alone), it
 * SKIPS rather than fails — a cross-repo test that breaks a single-repo build gets deleted, and then it guards
 * nothing.
 */
const fs = require('fs');
const path = require('path');

const API = path.join(__dirname, '..');
const WEB = path.join(API, '..', 'chitbridge-web');
const CORE = path.join(WEB, 'public', 'app', 'core.js');
/**
 * ⚠️ EVERY BROWSER CLIENT, NOT JUST THE FIRST ONE. The counter (till.html) is a second client of this API and signs with X-Api-Key;
 * on its first live run it failed with the same bare "Failed to fetch" described above, because nothing had told the server about that
 * header. Anything we ship that runs in a browser and calls the API belongs in this list.
 */
const CLIENTS = [CORE, path.join(WEB, 'public', 'till.html')];

let pass = 0;
const fails = [];

const server = fs.readFileSync(path.join(API, 'server.js'), 'utf8');
const m = server.match(/allowedHeaders:\s*\[([^\]]*)\]/);
if (!m) { console.error('  x could not find allowedHeaders in server.js'); process.exit(1); }
const allowed = new Set([...m[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map((x) => (x[1] || x[2]).toLowerCase()));

/** The headers a browser sends without a preflight. Anything outside this set MUST be declared server-side. */
const SAFELISTED = new Set(['accept', 'accept-language', 'content-language', 'content-type', 'range']);

if (!fs.existsSync(CORE)) {
  console.log('\n── cors headers ──\n  skipped: ../chitbridge-web not checked out\n');
  process.exit(0);
}

const core = CLIENTS.filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');

/**
 * Every literal header key in a fetch headers object. Deliberately broad — a false positive costs one line in
 * server.js, and a false negative costs the whole application.
 */
const sent = new Set();
for (const h of core.matchAll(/["']([A-Za-z][A-Za-z0-9-]{2,})["']\s*:\s*(?!\s*\{)/g)) {
  const k = h[1].toLowerCase();
  if (/^(x-|authorization$|idempotency)/.test(k)) sent.add(k);
}

console.log('\n── every header our browser clients send is allowed by server.js ──');
console.log('  client sends: ' + [...sent].sort().join(', '));
console.log('  server allows: ' + [...allowed].sort().join(', '));

for (const h of sent) {
  if (SAFELISTED.has(h)) { pass++; continue; }
  if (allowed.has(h)) { pass++; continue; }
  fails.push(`a browser client sends "${h}" and server.js does not allow it — every request will fail preflight, ` +
    'and the app will report "You\'re offline" on a working connection');
}

/**
 * ── A REFUSED ORIGIN ANSWERS AS A DECISION, NOT AS A FAULT ──────────────────────────────────
 *
 * ⚠ Found 2026-09-12 walking the counter through a dev proxy: OPTIONS /api/till/snapshot answered 500 from an
 * origin the allowlist correctly does not contain. The allowlist was right; the ANSWER was wrong, and it cost
 * time looking for a broken server. Same family as the bug above — a true refusal reported as something else.
 *
 * ⭐ THE RISK THIS GUARDS IS THE PAIRING, which is why both halves are asserted together: a code set in the
 * origin callback that no handler branches on is a 500 again, silently, and nothing would say so.
 */
const CODE = 'ORIGIN_NOT_ALLOWED';
const originCb = server.slice(server.indexOf('const corsOptions'), server.indexOf('allowedHeaders:'));
const handler = server.slice(server.indexOf('app.use((err, req, res, next)'));

/** ⚠ Plain string checks, not regexes: what is asserted here IS the literal text of a contract between two
    places in one file, and a regex would only add a way to be wrong about it. */
const wants = [
  [originCb, "code = '" + CODE + "'",
    'the CORS origin callback rejects without ' + CODE + ' - a bare Error falls through to the catch-all '
    + 'handler, which answers 500 and logs it as unhandled'],
  [handler, "err.code === '" + CODE + "'",
    'the error handler does not branch on ' + CODE + ' - the code is set and nobody reads it, so a refused '
    + 'origin still answers 500'],
  /* problem(req, res, { status: 403, code }) is how the handler answers since API-1: the status is a field, not a status(403) call */
  [handler, "status: 403, code: '" + CODE + "'",
    'the ' + CODE + ' branch does not answer 403 - an allowlist decision must not read as a server fault'],
  [handler, "log.warn('origin refused'",
    "a refused origin is not logged as 'origin refused' - filed under log.error('unhandled') it teaches you "
    + 'to skim past the line that answers the question'],
];
for (const [where, want, why] of wants) {
  if (where.includes(want)) pass++; else fails.push(why);
}
if (!fails.length) console.log('  OK - a refused origin answers 403, named, and is logged as a decision');

fails.forEach((f) => console.error('  x ' + f));
if (!fails.length) console.log(`  OK — headers declared on both sides (${pass} checks)\n`);
process.exitCode = fails.length ? 1 : 0;
