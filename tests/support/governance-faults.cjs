'use strict';
/**
 * tests/support/governance-faults.cjs - one library call per governance route, for tests/api-problem-governance.test.cjs: the library throws a database fault → the route's own 500.
 * OWNER  cb-api
 */
module.exports = [
  ['GET /api/governance/ai-skills', 'lib/ai', 'listSkills'], ['GET /api/governance/ai-usage', 'lib/ai', 'usageSummary'],
  ['GET /api/governance/commerce-standards', 'lib/instruments', 'commerceStandards'], ['GET /api/governance/instruments', 'lib/instruments', 'resolveInstruments'],
  ['GET /api/governance/journey', 'lib/instruments', 'resolveJourney'], ['GET /api/governance/lanes', 'lib/readiness', 'resolveLaneMatrix'],
  ['GET /api/governance/profile', 'lib/profile', 'getProfile'], ['GET /api/governance/profile/path', 'lib/profile', 'resolvePath'],
  ['GET /api/governance/profile/readiness', 'lib/profile', 'resolveProfileReadiness'], ['GET /api/governance/readiness', 'lib/readiness', 'resolveReadiness'],
  ['GET /api/governance/track-record', 'lib/reference', 'resolveTrackRecord'], ['GET /api/governance/vault-schema', 'lib/profile', 'SECTION_TYPES'],
  ['POST /api/governance/conformance', 'lib/conformance', 'checkConformance'], ['GET /api/governance/boilerplate/:key', 'lib/boilerplate', 'resolveBoilerplate'],
  ['POST /api/governance/boilerplate/:key/adopt', 'lib/boilerplate', 'resolveBoilerplate'], ['GET /api/governance/source/:key', 'lib/source', 'resolveSourceEntity'],
  ['POST /api/governance/compliance/restore', 'lib/paper-history', 'putBack', { standard_key: 'std', doc_key: 'doc', replaced_at: '2026-12-26T00:00:00.000Z' }],
  ['POST /api/governance/compliance', 'lib/readiness', 'gatherDocument'], ['POST /api/governance/verify', 'lib/verify', 'verifyRegistry'],
  ['GET /api/governance/country-setup', 'lib/country-setup', 'profile'], ['PUT /api/governance/profile', 'lib/profile', 'saveProfile'],
  ['PUT /api/governance/profile/vault', 'lib/profile', 'readVault'], ['POST /api/governance/ai-draft', 'lib/ai', 'invokeSkill']
];
