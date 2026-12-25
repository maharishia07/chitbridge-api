'use strict';
/**
 * tests/net114-ended-connection.realstack.cjs — NET-114 on a REAL Postgres, as the role the api runs as (cb_app, row security on): ending a connection ends the access it carried; connecting again starts with
 * nothing and the owner gives access anew. The real pieces: src/services/network (ask, approve, suspend, resume, disconnect) and lib/books-grant (give, list, liveById). No stand-ins.
 * BOTH DIRECTIONS  ended = revoked and not coming back · never ended = still readable (a second connection approved later, a suspended other route, a store that sits on the path with no edge row).
 * ASLEEP ALREADY   a connection ended the old way (the row only, as before this fix) keeps its grant shut by the read rule, with no data change.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/net114-ended-connection.realstack.cjs   (CI: the integration job)
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
const path = require('path');
const API = path.join(__dirname, '..');
const net = require(path.join(API, 'src', 'services', 'network'));
const db = require(path.join(API, 'db'));
const grants = require(path.join(API, 'lib', 'books-grant.js'));
const { query, withEntity } = db;

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + String(JSON.stringify(info)).slice(0, 300))); } };
const RUN = 'n114' + (Date.now() % 1e10).toString(36).padStart(6, '0');

async function business(tag) {
  const bridgeId = ('CB' + RUN + tag).toUpperCase();
  const { rows: [identity] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id`,
    [bridgeId, 'NET114 ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, id: identity.identity_id, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
/** the upper side asks, the lower side approves; answers the edge id */
async function connect(upper, lower, type) {
  const asked = await net.requestConnect({ parentId: upper.node.id, childId: lower.node.id, type }, upper.node);
  await net.approve({ edgeId: asked.id }, lower.node);
  upper.node = await net.nodeOf(upper.id);
  lower.node = await net.nodeOf(lower.id);
  return asked.id;
}
const leave = async (who, edgeId) => {
  await net.disconnect({ edgeId, by: who.id }, who.node);
  who.node = await net.nodeOf(who.id);
};
const give = (owner, holder) => grants.give(owner.id, owner.id, { grantee: holder.id, preset: 'auditor', purpose: 'NET-114' });
/** what the owner is told of the grants to one holder, newest first */
const told = async (owner, holder) => (await grants.list(owner.id)).given.filter((g) => String(g.grantee_entity) === String(holder.id)).map((g) => g.state);
const live = (owner, grantId) => withEntity(owner.id, (t) => grants.liveById(t, owner.id, grantId));
const refused = async (fn) => { try { await fn(); return null; } catch (e) { return e.code || e.message; } };

/** one arrangement over one connection type, ended by either side */
async function ended(label, type, leaver) {
  console.log('== ' + label);
  const tag = type[0] + leaver[0]; /* a bridge id holds 32 characters */
  const upper = await business(tag + 'u'), lower = await business(tag + 'l');
  const edge = await connect(upper, lower, type);
  const first = await give(lower, upper);
  ok('reads while connected', await live(lower, first.grant_id));
  await leave(leaver === 'upper' ? upper : lower, edge);
  ok('the access is ended, on the record', (await told(lower, upper))[0] === 'revoked', await told(lower, upper));
  const events = await withEntity(lower.id, (t) => t.query("SELECT count(*)::int AS n FROM access_events WHERE entity_id = $1 AND action = 'books_grant_revoked'", [lower.id]));
  ok('one access event of the ending, by the one who left', events.rows[0].n === 1, events.rows[0]);
  await connect(upper, lower, type);
  ok('connected again: nothing is open', !(await live(lower, first.grant_id)));
  const again = await give(lower, upper);
  ok('the owner gives access anew', await live(lower, again.grant_id));
}

async function controls() {
  console.log('== never ended');
  const firm = await business('cf'), shop = await business('cs');
  const agency = await connect(firm, shop, 'agency');
  const g = await give(shop, firm);
  await net.suspend(agency, firm.node);
  await net.resume(agency, firm.node);
  ok('suspend and resume keep the same access', await live(shop, g.grant_id));
  const second = await connect(firm, shop, 'commercial');
  ok('a second connection approved later changes nothing', await live(shop, g.grant_id));
  await leave(shop, second);
  ok('ending the second keeps the first one\'s access', await live(shop, g.grant_id) && (await told(shop, firm))[0] === 'live');

  const brand = await business('cb'), store = await business('ct');
  const tree = await connect(brand, store, 'governance');
  const beside = await connect(brand, store, 'commercial');
  const held = await give(store, brand);
  await net.suspend(tree, brand.node);
  await leave(store, beside);
  ok('a paused other route keeps the access (paused, not ended)', (await told(store, brand))[0] !== 'revoked', await told(store, brand));
  await net.resume(tree, brand.node);
  ok('and it reads again on resume', await live(store, held.grant_id));

  const head = await business('ch'), built = await business('cu');
  const builtEdge = await connect(head, built, 'governance');
  const extra = await connect(head, built, 'commercial');
  await query('DELETE FROM cb_edge WHERE id = $1', [builtEdge]); /* a store on the path with no edge row of its own (a build) */
  const kept = await give(built, head);
  await leave(built, extra);
  ok('a store on the path with no tree edge keeps its access', await live(built, kept.grant_id), await told(built, head));
}

async function branch() {
  console.log('== a branch leaves');
  const brand = await business('bb'), mid = await business('bm'), leaf = await business('bl');
  const top = await connect(brand, mid, 'governance');
  await connect(mid, leaf, 'governance');
  const toBrand = await give(leaf, brand), toMid = await give(leaf, mid);
  await leave(brand, top);
  ok('the store under the branch ends the brand\'s access', (await told(leaf, brand))[0] === 'revoked', await told(leaf, brand));
  ok('and keeps the access of the business it is still under', await live(leaf, toMid.grant_id));
  await connect(brand, mid, 'governance');
  ok('the branch comes back: the brand has nothing open', !(await live(leaf, toBrand.grant_id)));
}

async function asleep() {
  console.log('== asleep before the fix');
  const firm = await business('af'), shop = await business('as');
  const edge = await connect(firm, shop, 'agency');
  const g = await give(shop, firm);
  await query("UPDATE cb_edge SET state = 'disconnected', archived_at = now() WHERE id = $1", [edge]); /* the old disconnect: the row only */
  await connect(firm, shop, 'agency');
  ok('the old access does not wake', !(await live(shop, g.grant_id)));
  ok('the owner reads it as ended', (await told(shop, firm))[0] === 'revoked', await told(shop, firm));
  const code = await refused(() => give(shop, firm));
  ok('and can give access anew', code === null, code);
}

/** a grant left asleep the old way: a real disconnect, then the ending taken off the row (the state a disconnect left before this fix) */
const unEnd = (owner, grantId) => withEntity(owner.id, (t) => t.query('UPDATE books_access_grant SET revoked_at = NULL, revoked_by = NULL WHERE grant_id = $1 AND grantor_entity = $2', [grantId, owner.id]));

async function asleepInATree(label, who) {
  console.log('== asleep before the fix, three levels, ' + label);
  const brand = await business(who + 'b'), mid = await business(who + 'm'), leaf = await business(who + 'l');
  const top = await connect(brand, mid, 'governance');
  const low = await connect(mid, leaf, 'governance');
  const g = await give(leaf, brand);
  if (who === 'x') { await leave(leaf, low); await unEnd(leaf, g.grant_id); await connect(mid, leaf, 'governance'); }
  else { await leave(mid, top); await unEnd(leaf, g.grant_id); await connect(brand, mid, 'governance'); }
  ok('the old access does not wake', !(await live(leaf, g.grant_id)));
}

async function asleepThenTree() {
  console.log('== asleep before the fix, joined again as a tree');
  const brand = await business('yb'), shop = await business('ys');
  const edge = await connect(brand, shop, 'agency');
  const g = await give(shop, brand);
  await leave(shop, edge);
  await unEnd(shop, g.grant_id);
  await connect(brand, shop, 'governance');
  ok('a tree joined later does not wake it', !(await live(shop, g.grant_id)));
}

(async () => {
  await ended('a firm, the client leaves', 'agency', 'lower');
  await ended('a firm, the firm leaves', 'agency', 'upper');
  await ended('a brand tree, the brand removes', 'governance', 'upper');
  await ended('a brand network, the store leaves', 'commercial', 'lower');
  await controls();
  await branch();
  await asleep();
  await asleepInATree('the leaf had left', 'x');
  await asleepInATree('the branch had left', 'z');
  await asleepThenTree();
  console.log('net114: ' + pass + ' ok, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
