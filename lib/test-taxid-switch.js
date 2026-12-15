'use strict';
/**
 * test-taxid-switch.js — the ONE answer to "may this install accept a reserved test tax ID?" (AW-11, docs/critique/TEST-TAXID-PLAN.md §4).
 * OWNER     cb-security
 * RISK      security
 * OWNS      mayAcceptTestTaxId · the boot refusal and WARN for TEST_TAXID_OK
 * CALLED BY lib/dev-otp.js (re-exports all three; callers import them from there) · lib/fault-switch.js (dbHostIsUnmanaged)
 * FLOW      dev-otp hands in its env() reading and OPEN_ENVS ──▶ the three functions
 * CARD      platform/dev-otp
 */
const logger = require('./logger');
/** the three switch functions, built over the caller's env() and open-word list (dev-otp hands in its own) */
module.exports = ({ env, openEnvs }) => {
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
  const mayAcceptTestTaxId = () => taxIdFlag() && openEnvs.includes(env()) && dbHostIsUnmanaged();
  /** boot: the flag is set where it can never be right (a sealed env, or an env word that is not open) — refuse to start; empty when the flag is unset */
  function testTaxIdPostureErrors() {
    if (!taxIdFlag() || openEnvs.includes(env())) return [];
    return ['TEST_TAXID_OK is set but NODE_ENV (' + (env() || 'unset') + ') is not an open word (' + openEnvs.join(', ') + ') — reserved test tax IDs must not be enabled here; remove TEST_TAXID_OK'];
  }
  /** boot WARN while the flag is set, like the tester code */
  function testTaxIdNotices() {
    if (!taxIdFlag()) return [];
    const here = mayAcceptTestTaxId() ? '' : ' (but NOT here: the database host is managed or unknown)';
    return [{ level: 'warn', msg: 'TEMPORARY: reserved TEST tax IDs are accepted' + here, reason: 'TEST_TAXID_OK=1 is for SIT and local stacks only (docs/critique/TEST-TAXID-PLAN.md); never set it on a host with real users' }];
  }
  return { mayAcceptTestTaxId, testTaxIdPostureErrors, testTaxIdNotices, dbHostIsUnmanaged }; /* dbHostIsUnmanaged: also read by lib/fault-switch.js (one reading of "is this a test box's database") */
};
