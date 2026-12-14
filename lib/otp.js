// CARD 10-online-shop-and-storefront-orders/order-start-confirm
// OWNS  OTP generation, the attempt cap, the shopper's one-shot code, and the keyed hash a staff code is kept as (SEC-106).
// CALLED BY  routes/catalogue.js · routes/entities.js · routes/actors.js · routes/connectors.js.
// FLOW  issueShopperOtp → verifyOtp (cap, tester code, compare) → spendShopperOtp / spendOrderCode (compare-and-clear)
// lib/otp.js — per-account OTP attempt cap (defense-in-depth ON TOP of the auth rate limiter).
// Locks an account's CURRENT otp after MAX wrong tries. The lock clears when a fresh OTP is issued (set
// otp_attempts = 0 in the same UPDATE that sets otp_code) or on success (set otp_attempts = 0 when clearing).
const crypto = require('crypto');
const logger = require('./logger');
const vaultcrypto = require('./vaultcrypto');
/** SEC-81: the ONE sentence a sign-in door says for an unknown account, a wrong secret or a locked one (API-STANDARD S6) - never a count, never "locked" */
const SIGNIN_REFUSED_SENTENCE = "That sign-in didn't work. Check the details and try again.";
const { intFromEnv } = require('./limits');
const { boundRead } = require('./bound-read'); // SEC-185: identities rows are written under their own binding
const MAX_OTP_ATTEMPTS = intFromEnv('MAX_OTP_ATTEMPTS', 5);

/**
 * generateOTP — THE OTP generator. Every place that issues one calls this.
 *
 * ⚠️ IT LIVES HERE BECAUSE A DUPLICATE ATE THE SECURITY FIX. `generateOTP` had THREE independent copies —
 * routes/entities.js, routes/actors.js, routes/connectors.js. The S4 reviewer fix (2026-07-13) moved it to a
 * CSPRNG and wrote down exactly why: *"Math.random() — whose V8 state is recoverable, letting an attacker predict
 * a victim's OTP."*
 *
 * That fix reached routes/entities.js. The other two kept `Math.random()` for four weeks: the co-assist login OTP,
 * and the connector OTP that is valid for SEVEN DAYS. Both are credentials. The reviewer was right, the fix was
 * right, and two thirds of the code it was written for never saw it — with nothing anywhere to report that.
 *
 * Verification already lives in this file (otpEqual, the attempt cap). Issuing belongs next to it: one module owns
 * the OTP end to end, so the next fix cannot land on one third of it again.
 *
 * DEV_OTP's fixed code still applies — but only where lib/dev-otp.js fixedOtp() allows it (SEC1: a LOCAL stack, never sealed).
 * It read DEV_OTP raw before SEC1, a second door beside dev-otp; now it asks the one door.
 */
/* SEC2 (widened, additive): `kind` names the flow's fixed code (entity · customer · connector); no kind = entity, as before.
   routes/connectors.js asked this for an ENTITY code and kept a second generator beside it for the connector one. */
function generateOTP(kind) {
  return require('./dev-otp').fixedOtp(kind || 'entity') || crypto.randomInt(100000, 1000000).toString();
}

/**
 * ⭐ SH-OTP1 (14 Oct): THE SHOPPER'S SIGN-IN CODE — issued and spent here, not in each storefront route.
 * routes/catalogue.js carried its own generator (genOTP) and wrote the same issue twice (order/start, support/start) and the
 * same spend four times; connectors.js and network-design.js each kept a private generator too. One door now.
 *
 * issueShopperOtp(queryFn, identity_id, contact) → the code. ⚠️ T3.12: the attempt counter DECAYS with the 15-minute TTL and is
 * NOT zeroed by asking again — "start → 5 guesses → start" looped forever when it was.
 */
const SHOPPER_OTP_TTL_MS = 15 * 60 * 1000;
async function issueShopperOtp(queryFn, identity_id, contact) {
  const customerCode = generateOTP('customer');
  await boundRead(queryFn, identity_id, 
    `UPDATE identities
        SET otp_code = $1, otp_expires_at = $2, otp_contact = $3,
            otp_attempts = CASE WHEN otp_expires_at IS NULL OR otp_expires_at < NOW() THEN 0 ELSE COALESCE(otp_attempts, 0) END
      WHERE identity_id = $4`,
    [customerCode, new Date(Date.now() + SHOPPER_OTP_TTL_MS), contact, identity_id]
  );
  return customerCode;
}

/** spendShopperOtp(queryFn, identity_id, code) — a verified code is used up and the shopper is active (verifyOtp does not clear it,
 *  so without this one code would keep working for the rest of its fifteen minutes).
 *  ⭐ ORD-FIX O7: with `code` the spend is compare-and-clear (WHERE otp_code = code … RETURNING) and answers true only for the caller that
 *  spent it — two confirms racing with one code: one order, the other is told. Without `code` it clears unconditionally, as before. */
async function spendShopperOtp(queryFn, identity_id, code) {
  const sets = `UPDATE identities SET status='active', otp_code=NULL, otp_expires_at=NULL, otp_attempts=0, last_active_at=NOW() WHERE identity_id=$1 AND COALESCE(status, '') NOT IN ('erased', 'closed')`; /* R2-03: a good code never wakes an erased account */
  if (code == null) {
    await boundRead(queryFn, identity_id, sets, [identity_id]);
    return true;
  }
  /* SEC-186: cb_app has no SELECT on otp_code, so the compare happens inside the owner's function (migration b874), bound to this identity */
  if (!(await require('./identity-secret').viewReady())) { /* b874 not run: cb_app can still read the column, the compare-and-clear is the one main runs */
    const old = await boundRead(queryFn, identity_id, sets + ' AND otp_code = $2 RETURNING identity_id', [identity_id, String(code).trim()]);
    return !!(old && old.rowCount);
  }
  const done = await boundRead(queryFn, identity_id, 'SELECT ops.spend_shopper_code($1::uuid, $2) AS spent', [identity_id, String(code).trim()]);
  return !!(done && done.rows && done.rows[0] && done.rows[0].spent === true);
}

/**
 * decoyAttempt(runQuery) — SEC-139 for the shopper doors: a contact that is not an account takes the same database round trip a wrong code on a real one takes
 * (the otp_attempts UPDATE), against an id that matches no row, so the refusal makes the same number of round trips (NOT the same latency: a no-match UPDATE takes no xid and flushes no WAL) and nothing is written for a contact that does not exist.
 */
/** the one statement that counts a wrong code: verifyOtp runs it on the account, decoyAttempt on the nil id */
const COUNT_MISS_SQL = `UPDATE identities SET otp_attempts = COALESCE(otp_attempts, 0) + 1 WHERE identity_id = $1`;
const NO_IDENTITY = '00000000-0000-0000-0000-000000000000';
async function decoyAttempt(runQuery) {
  await boundRead(runQuery, NO_IDENTITY, COUNT_MISS_SQL, [NO_IDENTITY]);
}

/**
 * spendOrderCode(runQuery, row, typed) — ORD-FIX O7: the order's one spend, inside the order's own transaction. A code verifyOtp accepted that is NOT the
 * stored one (the tester code) keeps the unconditional spend; a stored code is spent compare-and-clear, and a second confirm that finds it gone throws
 * `code_already_used` (lib/knownerr answers it as a 409 in words) — so a double tap makes ONE order.
 */
async function spendOrderCode(runQuery, row, typed) {
  const code = String(typed == null ? '' : typed).trim();
  const isStored = row.otp_code != null && String(row.otp_code) === code;
  if (await spendShopperOtp(runQuery, row.identity_id, isStored ? code : undefined)) return;
  throw Object.assign(new Error('This order was already sent — check My orders before sending it again.'), { code: 'code_already_used' });
}

// S6 (reviewer 2026-07-13) — constant-time OTP comparison (no early-exit timing leak). Length-safe.
function otpEqual(left, right) {
  const leftBytes = Buffer.from(String(left == null ? '' : left));
  const rightBytes = Buffer.from(String(right == null ? '' : right));
  if (leftBytes.length !== rightBytes.length) return false;
  try {
    return crypto.timingSafeEqual(leftBytes, rightBytes);
  } catch (e) {
    logger.fellBack('otp otpEqual: did not parse — answered no', e, 'debug');
    return false;
  }
}

/**
 * SEC-186 — the three credential columns of identities (pin_hash, otp_code, otp_code_hash) are NOT readable by cb_app (RUN-2026-11-16-sec-186-revoke-credential-columns.sql). A read of them goes through the owner's
 * view ops.identity_secret (migration b874), bound to the identity or its shop: SECRET_COLS are the select items, WITH_SECRET the join that puts the view next to an UNALIASED `FROM identities`.
 * Every unaliased `FROM identities` read that feeds verifyOtp or a PIN check lists SECRET_COLS and carries WITH_SECRET (guarded by tests/sec-186-identity-credentials.test.cjs).
 */
const SECRET_COLS = 's.pin_hash AS pin_hash, s.otp_code AS otp_code, s.otp_code_hash AS otp_code_hash';
const WITH_SECRET = 'LEFT JOIN ops.identity_secret s ON s.for_identity = identities.identity_id';
const OTP_HASH_COL = 's.otp_code_hash AS otp_code_hash'; /* the hash item alone, for a list that names pin_hash and otp_code itself */

/**
 * codeHash(identityId, code) -> the keyed hash a staff sign-in code is stored as (identities.otp_code_hash), SEC-106. The ONE place it is
 * made: the issuer (lib/employee-code.js) writes it, hashMatches reads it. THROWS 503 VAULT_ENC_UNCONFIGURED without VAULT_ENC_KEY (callers catch it: employee-code storageMode checks first, hashMatches counts a miss).
 */
const codeHash = (identityId, code) => vaultcrypto.keyedCodeHash(identityId, String(code == null ? '' : code).trim());

/** does the typed code match the row's stored hash? Constant time; a key that cannot be read is a miss, never an error to the door, said in the log at ERROR */
function hashMatches(row, typed) {
  try {
    return otpEqual(row.otp_code_hash, codeHash(row.identity_id, typed));
  } catch (e) {
    logger.error('otp hashMatches: a held code hash cannot be checked, VAULT_ENC_KEY is gone — counted as not matching, the person asks again and gets a new code', { identity_id: row.identity_id, err: e && e.code });
    return false;
  }
}

/**
 * a code that is not the stored one, asked in this order: PLT-45 the installer's one-time token (lib/installer-token.js: its handle only, and only before any registered
 * business is active), then the tester code (lib/dev-otp testerGuess: a guess is counted per account and the door shuts after a few). → 'installer' | 'tester' when one of
 * them lets the person in (SEC-136: verifyOtp carries it as `via` so the sign-in log can list every tester-code sign-in), else null
 */
async function otherCodeOk(code, names, row) {
  if (await require('./installer-token').installerOk(code, names)) return 'installer';
  return (await require('./dev-otp').testerGuess(code, names, row.identity_id)) ? 'tester' : null;
}

// row  — must include: identity_id, otp_code, otp_expires_at, otp_attempts (+ otp_code_hash when the door reads staff codes: it wins over otp_code).
// queryFn — a query fn: the pool `query`, or a transaction `client.query`.
// submitted — the code the user typed.
// opts.names — SEC1: the sign-in name the person typed (the identity's own email / user_id / bridge_id / contact are added here),
//   for TESTER_NAMES. The tester code (lib/dev-otp.js testerCodeOk) is checked HERE, the one verify every door uses — after the
//   attempt lock (a locked account stays locked) and before the stored code. A miss falls through to the stored code, so a
//   wrong tester code is counted and answered exactly like any wrong code.
// Returns { ok:true } (the caller then clears the OTP), or { ok:false, status, message, reason, counted? } (counted: the miss was written, so the round trip is spent) — status + message to send
// back verbatim; reason (OTP_WRONG | OTP_LOCKED | OTP_EXPIRED) is for the sign-in log (lib/signin-events.js), never the body.
async function verifyOtp(queryFn, row, submitted, opts) {
  if ((row.otp_attempts || 0) >= MAX_OTP_ATTEMPTS) return { ok: false, status: 400, reason: 'OTP_LOCKED', message: SIGNIN_REFUSED_SENTENCE };

  const code = String(submitted == null ? '' : submitted).trim();
  const names = [].concat((opts && opts.names) || [], row.email, row.user_id, row.bridge_id, row.otp_contact, row.phone);
  const storedHit = row.otp_code_hash ? hashMatches(row, code) : Boolean(row.otp_code) && otpEqual(row.otp_code, code);
  /* SEC (finding 3): a typed stored code is never a tester guess or an installer token: those are asked only on a miss */
  const openedBy = storedHit ? null : await otherCodeOk(code, names, row);
  if (openedBy) return { ok: true, via: openedBy };
  if (!storedHit) {
    await boundRead(queryFn, row.identity_id, COUNT_MISS_SQL, [row.identity_id]);
    const locked = (row.otp_attempts || 0) + 1 >= MAX_OTP_ATTEMPTS;
    return { ok: false, status: 400, reason: locked ? 'OTP_LOCKED' : 'OTP_WRONG', message: SIGNIN_REFUSED_SENTENCE, counted: true }; // SEC-81: no count, no "locked" on the door
  }
  if (new Date() > new Date(row.otp_expires_at)) return { ok: false, status: 400, reason: 'OTP_EXPIRED', message: 'Code expired — request a new one.' };

  return { ok: true };
}

module.exports = { SIGNIN_REFUSED_SENTENCE, generateOTP, verifyOtp, otpEqual, codeHash, OTP_HASH_COL, SECRET_COLS, WITH_SECRET, issueShopperOtp, spendShopperOtp, spendOrderCode, decoyAttempt, MAX_OTP_ATTEMPTS };
