'use strict';
/**
 * tests/firm-direction.realstack.cjs — a firm and its client are joined by ONE edge, the firm the parent, whichever side starts the ask (lane connect-dir-1223), on a REAL Postgres as cb_app.
 *
 * OWNS      the proof that: a firm (declared by the 'practice' constitution) asking a shop with the SHOP-direction body (the Requests page's own button) and a shop asking its firm end in the SAME edge (parent = firm, requested_by = the asker) ·
 *           two businesses with no firm are left as sent · a live edge written the wrong way (the 23 Dec data) is listed in asksOf.reversed for the shop and for nobody else, ends with disconnect, and the firm then asks again: the edge is right ·
 *           after Accept the shop gives the firm access (the grant needs the firm as the edge's parent).
 * HAND-COMPUTED  firm F + shop S1: F asks with {parentId: S1 node, childId: F node}: one edge, parent F child S1. Shop S2 asks F with {parentId: F}: one edge, parent F child S2. Two plain shops X and Y: X asks Y: parent X (as sent).
 *           A raw wrong edge parent S3 child F (active): S3.reversed 1, F.reversed 0. Disconnect: S3.reversed 0. F asks S3 again: one open edge, parent F.
 * CALLED BY CI integration job. Run on a SIT host or the compose db with DATABASE_URL as cb_app.
 * CARD      04-network/connections-and-invitations
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'firm_direction_test_secret_at_least_32_chars_pad';
const path = require('path');
const API = path.join(__dirname, '..');
const net = require(path.join(API, 'src', 'services', 'network'));
const { query, withEntity } = require(path.join(API, 'db'));
const asks = require(path.join(API, 'lib', 'connect-asks.js'));
const grants = require(path.join(API, 'lib', 'books-grant.js'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 400) : '')); } };
const RUN = 'fd' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const made = [];
async function business(tag, { firm = false } = {}) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id, catalogue_visibility) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3, 'network') RETURNING identity_id`,
    [bridgeId, 'FIRMDIR ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  made.push(identity.identity_id);
  if (firm) await withEntity(identity.identity_id, (handle) => handle.query(`INSERT INTO entity_governance (entity_id, constitution_key, installation_key, setup_source) VALUES ($1, 'practice', 'platform-0', '{}'::jsonb)`, [identity.identity_id]));
  return { tag, bridgeId, id: identity.identity_id, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const edgesOf = async (a, b) => (await query(`SELECT id, parent_id, child_id, requested_by, state FROM cb_edge WHERE type = 'agency' AND ((parent_id = $1 AND child_id = $2) OR (parent_id = $2 AND child_id = $1)) AND state IN ('requested','active','suspended')`, [a.node.id, b.node.id])).rows;
const parentIs = (edges, who, requestedBy) => edges.length === 1 && edges[0].parent_id === who.node.id && edges[0].requested_by === requestedBy.node.id;

async function startingSides(F, S1, S2) {
  /* what the Requests page's own button sends from a FIRM seat: the shop as `parent` */
  await net.requestConnect({ parentId: S1.node.id, childId: F.node.id, type: 'agency' }, F.node);
  ok('1 the firm asks with the shop-direction body: the edge is firm = parent, asked by the firm', parentIs(await edgesOf(F, S1), F, F), JSON.stringify(await edgesOf(F, S1)));
  await net.requestConnect({ parentId: F.node.id, type: 'agency' }, S2.node);
  ok('2 the shop asks its firm: the same edge, firm = parent, asked by the shop', parentIs(await edgesOf(F, S2), F, S2), JSON.stringify(await edgesOf(F, S2)));
}
async function noFirm(X, Y) {
  await net.requestConnect({ parentId: X.node.id, childId: Y.node.id, type: 'agency' }, X.node);
  ok('3 two businesses with no firm: left as sent (X parent)', parentIs(await edgesOf(X, Y), X, X));
}
async function reversedWay(F, S3) {
  const { rows: [raw] } = await query(`INSERT INTO cb_edge (parent_id, child_id, type, state, requested_by) VALUES ($1, $2, 'agency', 'active', $2) RETURNING id`, [S3.node.id, F.node.id]);
  ok('4 a live wrong-way edge is listed for the shop (reversed 1) and not for the firm (0)', (await asks.asksOf(S3.id)).reversed.length === 1 && (await asks.asksOf(F.id)).reversed.length === 0);
  await net.disconnect({ edgeId: raw.id }, S3.node);
  ok('5 the shop undoes it: reversed 0', (await asks.asksOf(S3.id)).reversed.length === 0);
  await net.requestConnect({ parentId: S3.node.id, childId: F.node.id, type: 'agency' }, F.node);
  const again = await edgesOf(F, S3);
  ok('6 the firm asks again: one open edge, firm = parent', again.length === 1 && again[0].parent_id === F.node.id, JSON.stringify(again));
  await net.approve({ edgeId: again[0].id }, S3.node);
  const given = await grants.give(S3.id, S3.id, { grantee: F.id, purpose: 'bookkeeping', consent: true, can_see_costs: false }).catch((e) => e);
  ok('7 after Accept the shop gives the firm access', given && given.grant_id, given && (given.words || given.message));
}
async function cleanup() {
  const nodes = (await query(`SELECT id FROM cb_entity WHERE bridge_id LIKE $1`, ['CB' + RUN + '%'])).rows.map((r) => r.id);
  await query(`DELETE FROM books_access_grant WHERE grantor_entity = ANY($1::uuid[]) OR grantee_entity = ANY($1::uuid[])`, [made]).catch(() => {});
  await query(`DELETE FROM cb_edge WHERE parent_id = ANY($1::uuid[]) OR child_id = ANY($1::uuid[])`, [nodes]);
  for (const id of made) await withEntity(id, (handle) => handle.query(`DELETE FROM entity_governance WHERE entity_id = $1`, [id])).catch((e) => console.log('  note  governance row stays: ' + e.message));
  await query(`DELETE FROM cb_entity WHERE id = ANY($1::uuid[])`, [nodes]);
  await query(`DELETE FROM identities WHERE identity_id = ANY($1::uuid[])`, [made]);
}
(async () => {
  console.log('\n── firm-direction, real Postgres · run ' + RUN + ' ──');
  try {
    const F = await business('f', { firm: true }), S1 = await business('a'), S2 = await business('b'), S3 = await business('c'), X = await business('x'), Y = await business('y');
    await startingSides(F, S1, S2);
    await noFirm(X, Y);
    await reversedWay(F, S3);
  } catch (e) { ok('the run reached its end', false, e && e.stack); } finally { await cleanup().catch((e) => console.log('  note  throwaway rows stay: ' + e.message)); }
  console.log('\n' + pass + ' ok, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
