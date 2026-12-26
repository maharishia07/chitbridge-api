#!/usr/bin/env node
/**
 * sec102-readiness-evidence.test.cjs — SEC-102: a clearance's evidence chit counts only when the ownership check RAN and found THIS shop's copy.
 * @type: contract
 *
 * OWNS      the unit proof of lib/readiness.js gatherDocument's evidence_ref check: an owned chit keeps the ref; no owned chit stores NULL with no met status; a check that
 *           FAILED (a database error) refuses and writes nothing, so nothing ever reads "documented" on it; the check names the shop in the query (chit_id AND entity_id), not only through row security.
 * CALLED BY scripts/guards.cjs.
 * FLOW      stand-in db (require cache: ../db withEntity) → gatherDocument(...) → the parameters of the INSERT into entity_compliance → rungOf on what was stored
 * CARD      21-compliance-attestation-and-trade/functions/readiness
 * CARD      21-compliance-attestation-and-trade/attestation-and-verification
 *
 *   node tests/sec102-readiness-evidence.test.cjs
 */
'use strict';
const path = require('path');

const HERE = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';

const SHOP = '11111111-1111-4111-8111-111111111111';
const OWNED_CHIT = '22222222-2222-4222-8222-222222222222';
const FOREIGN_CHIT = '33333333-3333-4333-8333-333333333333';
const FAILING_CHIT = '44444444-4444-4444-8444-444444444444';

/* the stand-in: the ownership check finds only OWNED_CHIT for SHOP, throws for FAILING_CHIT; the INSERT is recorded */
const seen = { checks: [], inserts: [] };
const client = {
  async query(text, params) {
    if (/FROM chit_status/.test(text)) {
      seen.checks.push({ text, params });
      if (params[0] === FAILING_CHIT) throw new Error('connection reset');
      const owned = params[0] === OWNED_CHIT && params[1] === SHOP && /entity_id = \$2/.test(text);
      return { rows: owned ? [{ '?column?': 1 }] : [] };
    }
    if (/FROM standard_document/.test(text)) return { rows: [{ one: 1 }] }; /* AR-F-06: the standard is known (an unknown one is refused before the write) */
    if (/INSERT INTO entity_compliance/.test(text)) {
      seen.inserts.push(params);
      return { rows: [{}] };
    }
    return { rows: [] };
  }
};
/* the active standards the conformance check reads: EXIM wants an hs_code on the chit, ISO 9001 is an entity-scope standard */
const STANDARDS = [{ standard_key: 'exim-policy', version: 'v1', facet: 'trade', title: 'EXIM', template: { scope: 'chit', required: ['hs_code'] } }, { standard_key: 'iso-9001', version: 'v2', facet: 'quality', title: null, template: {} }];
const dbPath = require.resolve(path.join(HERE, 'db'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { withEntity: async (_e, fn) => fn(client), query: async (text) => ({ rows: /FROM standard_source/.test(text) ? STANDARDS : [] }) } };

const readiness = require(path.join(HERE, 'lib', 'readiness'));

let checks = 0;
let failed = 0;
function check(name, ok, detail) {
  checks++;
  if (!ok) failed++;
  console.log((ok ? '  ok   ' : '  FAIL ') + name + (ok || detail === undefined ? '' : '\n         ' + JSON.stringify(detail)));
}

/** what gatherDocument stored as evidence_ref (the 5th INSERT parameter) */
async function storedRef(ref) {
  seen.inserts.length = 0;
  await readiness.gatherDocument(SHOP, { standard_key: 'S', doc_key: 'D', evidence_ref: ref });
  return seen.inserts[0] ? seen.inserts[0][4] : 'no insert';
}

(async () => {
  console.log('-- SEC-102: the evidence chit of a clearance --');
  check('premise: gatherDocument is exported', typeof readiness.gatherDocument === 'function');

  check('an owned chit keeps the ref (documented)', (await storedRef(OWNED_CHIT)) === OWNED_CHIT);
  check('a chit this shop does not hold stores NULL, and the paper has no standing (CMP-64)', (await storedRef(FOREIGN_CHIT)) === null && seen.inserts[0][3] === 'pending');
  const refused = await storedRef(FAILING_CHIT).then(() => null, (err) => err);
  check('a check that FAILED refuses the save and writes nothing: fail closed, the old record stands', Boolean(refused) && refused.status === 503 && refused.code === 'PAPER_NOT_READ' && seen.inserts.length === 0, refused && refused.message);
  check('the check names the shop in the query (chit_id AND entity_id), with the shop as $2', seen.checks.every((one) => /chit_id = \$1 AND entity_id = \$2/.test(one.text) && one.params[1] === SHOP), seen.checks.map((one) => one.text));
  check('a ref that is not a chit id is kept as text and never looked up (a paper reference, declared)', (await storedRef('INV-2026-001')) === 'INV-2026-001');

  const rung = (ref) => readiness.rungOf ? readiness.rungOf({ evidence_ref: ref, verification: {} }) : null;
  if (readiness.rungOf) {
    check('rungOf: the NULL stored for a foreign chit reads "declared"', rung(null) === 'declared');
    check('rungOf: an owned chit reads "documented"', rung(OWNED_CHIT) === 'documented');
  }

  /* COV-TEST-1219 (card 21 attestation-and-verification, the trust ladder): all four rungs, and an entity's own write can never mint 'verified' or 'attested' (reviewer T1) */
  check('ladder: registry -> verified', readiness.rungOf({ verification: { method: 'registry' } }) === 'verified');
  check('ladder: attested -> attested', readiness.rungOf({ verification: { method: 'attested' } }) === 'attested');
  check('ladder: a bare claim -> declared; a paper reference -> declared', readiness.rungOf({ verification: {} }) === 'declared' && readiness.rungOf({ evidence_ref: 'INV-2026-001', verification: {} }) === 'declared');
  check('ladder: registry beats a documented chit (the highest rung wins)', readiness.rungOf({ evidence_ref: OWNED_CHIT, verification: { method: 'registry' } }) === 'verified');
  const stamp = async (who, verification) => { seen.inserts.length = 0; await readiness.gatherDocument(SHOP, { standard_key: 'S', doc_key: 'D', verification, trusted: who }); return JSON.parse(seen.inserts[0][6]); };
  const untrusted = await stamp(false, { method: 'registry', provider: 'x' });
  check('T1: an UNTRUSTED write claiming "registry" stores an empty stamp, so it reads declared', Object.keys(untrusted).length === 0 && readiness.rungOf({ evidence_ref: null, verification: untrusted }) === 'declared', untrusted);
  const trustedStamp = await stamp(true, { method: 'registry', provider: 'x' });
  check('T1: the TRUSTED /verify path keeps the registry stamp, so it reads verified', trustedStamp.method === 'registry' && readiness.rungOf({ verification: trustedStamp }) === 'verified', trustedStamp);
  const sameAttested = await stamp(false, { method: 'attested' });
  check('T1: an untrusted "attested" is dropped too', Object.keys(sameAttested).length === 0, sameAttested);

  /* the other two legs of the same unit: the advisory conformance verdict and reattest (card 21 attestation-and-verification) */
  const flagged = await require(path.join(HERE, 'lib', 'conformance')).checkConformance({}, 'chit');
  const passed = await require(path.join(HERE, 'lib', 'conformance')).checkConformance({ hs_code: '1006' }, 'chit');
  check('conformance: a chit with no hs_code is FLAGGED, naming the missing item and its standard', flagged.status === 'flagged' && flagged.gaps.length === 1 && flagged.gaps[0].missing === 'hs_code' && /exim-policy/.test(flagged.gaps[0].standard), flagged);
  check('conformance: with the hs_code it PASSES with no gaps, and stays advisory', passed.status === 'pass' && passed.gaps.length === 0 && passed.advisory === true, passed);
  check('conformance: a standard of another scope is listed but not applied, so no gap for a chit', flagged.checked.length === 2 && flagged.checked.filter((one) => one.applied).length === 1, flagged.checked);
  const active = { version: '7', params: { defaults: { exposure_default: 'network' }, allowed: { exposure_tiers: ['private', 'network', 'public'], languages: ['en'] } } };
  check('reattest: a shop is stamped with the ACTIVE constitution version', require(path.join(HERE, 'governance', 'mint')).reattest(active, {}).constitution_version === '7');

  /* lib/verify.js: the registry lookup is honest by construction (a format match is never "verified"; only a found AND active registry answer is) - a stand-in provider through the generic route */
  const verify = require(path.join(HERE, 'lib', 'verify'));
  const IEC = 'ABCDE12345', realFetch = global.fetch;
  const lookupWith = async (reply) => { global.fetch = async () => reply(); return verify.verifyRegistry('iec', IEC); };
  delete process.env.CB_KYB_PROVIDER; delete process.env.CB_KYB_BASE; delete process.env.CB_KYB_KEY;
  const noProvider = await verify.verifyRegistry('iec', IEC);
  check('verify: no registry connected -> method "format", never registry (so it reads declared)', noProvider.ok === true && noProvider.method === 'format' && readiness.rungOf({ verification: { method: noProvider.method } }) === 'declared', noProvider);
  Object.assign(process.env, { CB_KYB_PROVIDER: 'generic', CB_KYB_BASE: 'http://kyb.example.com/x', CB_KYB_KEY: 'k' });
  const reply = (body, httpOk = true) => ({ ok: httpOk, status: httpOk ? 200 : 502, json: async () => body });
  const confirmed = await lookupWith(() => reply({ found: true, active: true, legal_name: 'Example Traders' }));
  check('verify: found AND active -> method "registry" with the provider and the legal name, so it reads verified', confirmed.ok && confirmed.method === 'registry' && confirmed.provider === 'generic' && confirmed.registry.legal_name === 'Example Traders' && readiness.rungOf({ verification: { method: confirmed.method } }) === 'verified', confirmed);
  const inactive = await lookupWith(() => reply({ found: true, active: false, legal_name: 'Example Traders' }));
  check('verify: found but NOT active -> refused as unconfirmed (fail closed)', inactive.ok === false && inactive.reason === 'unconfirmed', inactive);
  const wordInactive = await lookupWith(() => reply({ legal_name: 'Example Traders', status: 'Inactive' }));
  check('verify: the status word "Inactive" is not read as active', wordInactive.ok === false && wordInactive.reason === 'unconfirmed', wordInactive);
  const wordActive = await lookupWith(() => reply({ legal_name: 'Example Traders', status: 'Active - Regular' }));
  check('verify: "Active - Regular" with a legal name is confirmed', wordActive.ok === true && wordActive.method === 'registry', wordActive);
  const emptyBody = await lookupWith(() => reply({}));
  check('verify: an empty or unmapped provider body is unconfirmed, never verified', emptyBody.ok === false && emptyBody.reason === 'unconfirmed', emptyBody);
  const down = await lookupWith(() => { throw new Error('connect ECONNREFUSED secret-internal-host'); });
  check('verify: a provider that is down is "unreachable" (transient) and the note does not leak its error text', down.ok === false && down.reason === 'unreachable' && down.transient === true && !/secret-internal-host/.test(down.note), down);
  check('verify: a bad format is refused before any registry call', (await verify.verifyRegistry('gstn', '123')).ok === false);
  check('verify: activeFromStatus negations (Not registered, Cancelled, Suspended, Invalid) are never active', ['Not registered', 'Cancelled', 'Suspended', 'Invalid', ''].every((w) => verify.activeFromStatus(w) === false) && verify.activeFromStatus('Registered') === true);
  global.fetch = realFetch; ['CB_KYB_PROVIDER', 'CB_KYB_BASE', 'CB_KYB_KEY'].forEach((k) => delete process.env[k]);

  console.log('\n  ' + checks + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('  test crashed:', e);
  process.exit(1);
});
