#!/usr/bin/env node
// @type: contract
// @guard
/**
 * client-access.test.cjs — lib/client-access: a firm asks for access to a business's books, and the owner's one yes gives exactly that (NET-131).
 * OWNS      one check per rule of askedOf, shownAccess, refuseUnlessFirmAsks, shownTo and yesWithAccess.
 * CALLED BY scripts/guards.cjs · CI. No database: the grant door and the network service are stand-ins placed in the module cache.
 * FLOW      stand-ins → the real lib/client-access → each answer or refusal compared
 * MIN       unit-per-rule - each rule has its own check; refusal-path - every refusal is named by its code; fail-closed - a request that is not this business's, or from another firm, writes no grant
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 */
'use strict';
const path = require('path');
process.env.NODE_ENV = 'test';

/** place(file, exports) → the stand-in every later require of that file receives */
const place = (file, exports) => {
  const at = require.resolve(path.join(__dirname, '..', file));
  require.cache[at] = { id: at, filename: at, loaded: true, exports };
};

const wrote = [];
let edgeRow = null;
let actorRow = null;
const transaction = {
  query: async (sql) => {
    if (/FROM cb_edge/.test(sql)) return { rows: edgeRow ? [edgeRow] : [] };
    return { rows: [{ bridge_id: 'CBFIRM01' }] };
  }
};
const FIRM_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
place('lib/books-grant', {
  DEFAULT_MONTHS: 12,
  heldAnyGrantSql: () => 'false', /* lib/people, reached through firm-direction, builds its firm rule from it when loaded */
  refusal: (code, status, words) => Object.assign(new Error(words), { code, status, words }),
  asEntity: (owner, work) => work(transaction),
  giveTerms: async (owner, body) => ({ grantee: body.grantee }),
  giveOn: async (held, owner, by, terms) => {
    wrote.push('grant');
    return { grant_id: 'g1', grantee: terms.grantee };
  }
});
/* the grantee's own row is read under its own binding, before the transaction (SEC-185) */
place('db', { query: async (sql, params) => ({ rows: [{ bridge_id: params[0] === FIRM_ID ? 'CBFIRM01' : 'CBELSE01' }] }) });
place('src/services/network', {
  nodeOf: async () => actorRow,
  approveOn: async () => {
    wrote.push('approve');
  }
});
const { CHOICES, accessAsk, asSeenBy, askedOf,shownAccess, refuseUnlessFirmAsks, shownTo, yesWithAccess } = require(path.join(__dirname, '..', 'lib', 'client-access'));

let failed = 0;
const check = (name, holds) => {
  if (!holds) failed++;
  console.log((holds ? 'ok   ' : 'FAIL ') + name);
};
/** refusedAs(work) → the code of the refusal, or 'answered' */
const refusedAs = async (work) => {
  try {
    await work();
    return 'answered';
  } catch (error) {
    return error.code;
  }
};
const FIRM = { id: 'f', bridge_id: 'CBFIRM01' };
const SHOP = { id: 's', bridge_id: 'CBSHOP01' };
const queryOf = (firms) => async (sql, params) => {
  if (/bridge_key/.test(sql)) return { rows: params[0].filter((key) => key in firms).map((key) => ({ bridge_key: key, identity_id: key })) };
  return { rows: Object.keys(firms).map((key) => ({ identity_id: key, firm: firms[key] })) };
};

async function askChecks() {
  const asked = askedOf({ may: 'post', costs: false }, ' Demo Stores ');
  check('askedOf keeps the two choices and the typed name', asked.may === 'post' && asked.costs === false && asked.typed === 'Demo Stores');
  check('askedOf refuses no choice of what to do', (await refusedAs(async () => askedOf({ costs: true }))) === 'CLIENT_ACCESS_NEEDED');
  check('askedOf refuses a choice that is not one of the three', (await refusedAs(async () => askedOf({ may: 'constructor', costs: true }))) === 'CLIENT_ACCESS_NEEDED');
  check('askedOf refuses an extra key', (await refusedAs(async () => askedOf({ may: 'look', costs: true, preset: 'adviser' }))) === 'CLIENT_ACCESS_NEEDED');
  check('askedOf refuses costs that is not yes or no', (await refusedAs(async () => askedOf({ may: 'look', costs: 'yes' }))) === 'CLIENT_COSTS_NEEDED');
  const shown = shownAccess({ may: 'prepare', costs: true }, '2026-01-15T00:00:00.000Z');
  check('shownAccess gives the grant fields of the choice and ends the usual months later', shown.preset === CHOICES.prepare.preset && shown.posting === 'owner_approves' && shown.can_see_costs === true && shown.expires_at.startsWith('2027-01-1'));
  check('shownAccess of an ask without access shows nothing', shownAccess(null, '2026-01-15') === undefined);
  check('accessAsk refuses access on an ask that is not a firm ask, before anything is read', (await refusedAs(() => accessAsk({ type: 'governance', typed: 'x' }))) === 'BAD_TYPE');
  const waiting = { typed: 'Demo Stores', state: 'requested', child_id: 'c', child_name: 'Real name' };
  check('asSeenBy shows the firm only the name it typed until the answer', asSeenBy(waiting, 'p').child_name === 'Demo Stores' && asSeenBy(waiting, 'p').child_id === null);
  check('asSeenBy shows the business its own row whole', asSeenBy(waiting, 'c').child_name === 'Real name');
}

async function firmChecks() {
  const query = queryOf({ CBFIRM01: true, CBSHOP01: false });
  const ends = { actor: FIRM, parent: FIRM, child: SHOP };
  check('a firm asking a business that is not a firm passes', (await refusedAs(() => refuseUnlessFirmAsks(query, ends))) === 'answered');
  check('the business cannot ask with access', (await refusedAs(() => refuseUnlessFirmAsks(query, { ...ends, actor: SHOP }))) === 'CLIENT_ACCESS_FIRM_ONLY');
  check('a business that is not a firm cannot ask', (await refusedAs(() => refuseUnlessFirmAsks(queryOf({ CBFIRM01: false, CBSHOP01: false }), ends))) === 'CLIENT_ACCESS_FIRM_ONLY');
  check('a firm cannot ask another firm', (await refusedAs(() => refuseUnlessFirmAsks(queryOf({ CBFIRM01: true, CBSHOP01: true }), ends))) === 'CLIENT_ACCESS_FIRM_ONLY');
  const waiting = { asked: { may: 'look' }, state: 'suspended_request', child_id: 's' };
  check('before the yes the asker is not told which record the name belongs to', shownTo(waiting).child_id === null && waiting.child_id === 's');
  check('after the yes the edge is shown whole', shownTo({ ...waiting, state: 'active' }).child_id === 's');
  check('an ask without access is shown as it is', shownTo({ state: 'suspended_request', child_id: 's' }).child_id === 's');
}

/** yes(body) → the code of the refusal or 'answered', with the writes of this press alone in `wrote` */
const yes = (body) => {
  wrote.length = 0;
  return refusedAs(() => yesWithAccess('owner', 'owner', 'ask-1', body));
};

async function yesChecks() {
  actorRow = { id: 's' };
  edgeRow = { parent_id: 'f', child_id: 's', type: 'agency' };
  const body = { grantee: FIRM_ID, can_see_costs: false };
  check('the yes approves first and then writes the grant', (await yes(body)) === 'answered' && wrote.join() === 'approve,grant');
  check('a yes that does not say about costs is refused and writes nothing', (await yes({ grantee: FIRM_ID })) === 'CLIENT_COSTS_NEEDED' && wrote.length === 0);
  check('a grant for another firm than the asker is refused, no grant', (await yes({ ...body, grantee: OTHER_ID })) === 'BOOKS_GRANT_NO_PARENT' && !wrote.includes('grant'));
  check('a grantee that is not a business id is refused, no grant', (await yes({ ...body, grantee: 'other' })) === 'BOOKS_GRANT_NO_PARENT' && !wrote.includes('grant'));
  edgeRow = { parent_id: 'f', child_id: 'another', type: 'agency' };
  check('a request to another business is not found, nothing approved', (await yes(body)) === 'EDGE_NOT_FOUND' && wrote.length === 0);
  edgeRow = { parent_id: 'f', child_id: 's', type: 'governance' };
  check('a request that is not a firm ask is not found', (await yes(body)) === 'EDGE_NOT_FOUND');
  edgeRow = null;
  check('a missing request is not found', (await yes(body)) === 'EDGE_NOT_FOUND');
  const words = await yesWithAccess('owner', 'owner', 'ask-1', body).then(() => '', (error) => error.words);
  check('a connection refusal reaches the grant door with its words', words === 'There is no such request to your business.');
}

(async () => {
  await askChecks();
  await firmChecks();
  await yesChecks();
  console.log(failed ? failed + ' FAILED' : 'all passed');
  process.exitCode = failed ? 1 : 0;
})();
