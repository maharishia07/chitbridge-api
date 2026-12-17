// lib/vaultcrypto.js — VAULT AT-REST ENCRYPTION (reviewer F1, 2026-07-13).
// CALLED BY lib/profile.js, routes/identity-docs.js, scripts/vault-crypto-test.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// OWNS the vault key (VAULT_ENC_KEY), the vault envelope, and the keyed hashes of identity documents (SEC-101) and staff sign-in codes (SEC-106).
// FLOW  getKey -> encryptVault / decryptVault (AES-256-GCM) · getKey -> HKDF -> keyedDocHash (HMAC-SHA256)
// CARD 18-identity-sign-in-and-access/identity-documents-and-the-vault
// The vault holds a business's complete banking + tax identity. RLS does NOT defend a DB dump or an admin credential, so
// the column must never hold plaintext. This encrypts the whole vault object with AES-256-GCM (authenticated) under a key
// that lives ONLY in the app env (VAULT_ENC_KEY) — never in the DB. A dump/admin therefore sees ciphertext only.
//
// Stored form = a VERSIONED ENVELOPE {v,alg,iv,tag,ct} (base64). `v` lets the scheme rotate. Key = 32 bytes, supplied as
// hex (64 chars) or base64. Generate one with:  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
//
// FAIL-CLOSED on write: encryptVault THROWS if no key is configured → saveVault refuses to store, so real vault data can
// NEVER land in plaintext by accident. On read, a missing/wrong key returns {} (never throws) so a misconfig can't crash.
const crypto = require('crypto');
const logger = require('./logger');
const CIPHER_NAME = 'aes-256-gcm';

// the 32-byte vault key from VAULT_ENC_KEY (64 hex chars or base64), or null when it is unset, unreadable or the wrong length
function getKey() {
  const keyText = process.env.VAULT_ENC_KEY;
  if (!keyText) return null;
  let buf;
  try {
    buf = /^[0-9a-fA-F]{64}$/.test(keyText) ? Buffer.from(keyText, 'hex') : Buffer.from(keyText, 'base64');
  } catch (e) {
    logger.fellBack('vaultcrypto getKey: did not parse — answered with nothing', e, 'debug');
    return null;
  }
  return buf && buf.length === 32 ? buf : null;
}

// is encryption configured (a valid 32-byte key present)? Used to gate the vault feature honestly.
function isConfigured() {
  return !!getKey();
}

function isEnvelope(x) {
  return !!(x && typeof x === 'object' && x.ct && x.iv && x.tag && x.alg);
}

// obj → envelope. Throws 503 VAULT_ENC_UNCONFIGURED if no key (fail closed — never store plaintext).
function encryptVault(obj) {
  const key = getKey();
  if (!key) {
    const e = new Error('Vault encryption not configured — set VAULT_ENC_KEY before storing vault data.');
    e.status = 503;
    e.code = 'VAULT_ENC_UNCONFIGURED';
    throw e;
  }
  const initVector = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(CIPHER_NAME, key, initVector);
  const cipherBytes = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(obj || {}), 'utf8')), cipher.final()]);
  return { v: 1, alg: CIPHER_NAME, iv: initVector.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ct: cipherBytes.toString('base64') };
}

// stored value → obj. Non-envelope (no data) → {} ; missing/wrong key or tamper → {} (authenticated, never throws on read).
function decryptVault(stored) {
  if (!isEnvelope(stored)) return {}; // null / empty / non-envelope → nothing to decrypt
  const key = getKey();
  if (!key) return {}; // can't decrypt without the key → empty (safe)
  try {
    const decipher = crypto.createDecipheriv(stored.alg, key, Buffer.from(stored.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
    const plainBytes = Buffer.concat([decipher.update(Buffer.from(stored.ct, 'base64')), decipher.final()]);
    return JSON.parse(plainBytes.toString('utf8'));
  } catch (e) {
    logger.fellBack('vaultcrypto decryptVault: did not parse — answered with an empty set', e, 'debug');
    return {};
  } // GCM auth failure (tamper / wrong key) → empty
}

/** the same read, but a vault that is HELD and cannot be opened (no key, wrong key, damaged) THROWS instead of answering empty: a guard that must not say "no number" about a vault it could not read */
function decryptVaultStrict(stored) {
  if (!isEnvelope(stored)) return {};
  const key = getKey();
  if (!key) throw Object.assign(new Error('vault held but no key to open it'), { code: 'VAULT_ENC_UNCONFIGURED', status: 503 });
  const decipher = crypto.createDecipheriv(stored.alg, key, Buffer.from(stored.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(stored.ct, 'base64')), decipher.final()]).toString('utf8'));
}

const DOC_HASH_INFO = 'identity-doc-hash/v1'; // HKDF context: this key only ever hashes identity documents, never encrypts

const STAFF_CODE_HASH_INFO = 'staff-code-hash/v1'; // HKDF context of SEC-106: a staff sign-in code, a different key from the documents' one

/**
 * keyedHashUnder(info, scheme, normalisedValue) -> 64 hex chars. The ONE keyed hash: HMAC-SHA256 under a key derived (HKDF) from
 * VAULT_ENC_KEY with the context `info`, so each use has its own key. THROWS 503 VAULT_ENC_UNCONFIGURED without a key (fail closed,
 * like encryptVault).
 */
function keyedHashUnder(info, scheme, normalisedValue) {
  const key = getKey();
  if (!key) {
    const e = new Error('Vault encryption not configured - set VAULT_ENC_KEY before storing a keyed hash.');
    e.status = 503;
    e.code = 'VAULT_ENC_UNCONFIGURED';
    throw e;
  }
  const hashKey = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), info, 32));
  return crypto.createHmac('sha256', hashKey).update(String(scheme) + ':' + String(normalisedValue)).digest('hex');
}

/**
 * keyedDocHash(scheme, normalisedValue) -> 64 hex chars (SEC-101). A national ID such as Aadhaar is a 10^12 space, so a plain
 * sha256 of it is recovered from a database dump in minutes. This is HMAC-SHA256 under a key derived (HKDF) from VAULT_ENC_KEY,
 * so a dump alone cannot be enumerated. Same input, same key -> same hash ('is this the same document'). THROWS 503
 * VAULT_ENC_UNCONFIGURED without a key (fail closed, like encryptVault). Called by routes/identity-docs.js docHash.
 */
function keyedDocHash(scheme, normalisedValue) {
  return keyedHashUnder(DOC_HASH_INFO, scheme, normalisedValue);
}

/**
 * keyedCodeHash(identityId, code) -> 64 hex chars (SEC-106). A 6-digit staff sign-in code is a 10^6 space, so even a slow hash is
 * reversed from a dump; only a key held outside the database stops that. The person's id is part of the input, so two people holding
 * the same code hold different hashes. Called by lib/employee-code.js hashCode.
 */
function keyedCodeHash(identityId, code) {
  return keyedHashUnder(STAFF_CODE_HASH_INFO, identityId, code);
}

const SUBJECT_HASH_INFO = 'signin-subject-hash/v1'; // HKDF context of SEC-112: a provider subject in the sign-in log, a different key from the documents' and the codes'
/**
 * keyedSubjectHash(provider, issuer, tenant, subject) -> 64 hex chars (SEC-112). The sign-in log shows "the same provider identity" without naming it: HMAC-SHA256 under a key derived (HKDF) from
 * VAULT_ENC_KEY, over the parts joined by a separator no part may hold. THROWS 503 VAULT_ENC_UNCONFIGURED without a key (fail closed). Called by routes/signin-provider.js.
 */
function keyedSubjectHash(provider, issuer, tenant, subject) {
  const parts = [provider, issuer, tenant || '', subject].map((part) => String(part == null ? '' : part));
  if (parts.some((part) => part.includes('\u0000'))) throw new Error('keyedSubjectHash: a part holds the separator');
  return keyedHashUnder(SUBJECT_HASH_INFO, parts[0], parts.slice(1).join('\u0000'));
}

const ACTION_HASH_INFO = 'books-action-pay-run-hash/v1'; // HKDF context of PPL-68: the hash of a held pay run (names and pay), a different key from every other use
/** keyedActionHash(value) -> 64 hex chars (PPL-68): HMAC-SHA256 under a key derived from VAULT_ENC_KEY; deterministic, so equal bodies still match; THROWS 503 VAULT_ENC_UNCONFIGURED without a key. */
const keyedActionHash = (value) => keyedHashUnder(ACTION_HASH_INFO, 'action', value);

module.exports = { encryptVault, decryptVault, decryptVaultStrict, isConfigured, isEnvelope, keyedDocHash, keyedCodeHash, keyedSubjectHash, keyedActionHash };
