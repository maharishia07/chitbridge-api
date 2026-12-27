'use strict';
/**
 * req21-one-branch.realstack.cjs — requirement 21 on REAL Postgres, WITH row security on identities (b860), signed in through the running api (cb_app).
 * WHY   a manager without the whole-business flag opens the books only of a business with no branch under it. "No branch" must be a positive answer: row security hides the business's own
 *       row from a session bound to the person, and an answer read that way would let every manager of a business with branches in.
 * HAND  one shop, never placed in a network (no cb_entity row): manager 200, view-only 403, the people list says yes.
 *       One shop with two branches: manager without the flag 403 with the sentence that names the way, manager with the flag 200, the people list says no and yes.
 * HOW   it applies migrations/RUN-2026-11-14-b860-identities-rls.sql itself, as the owner (CB_OWNER_DB_URL), after the shops and people exist, and puts the table back in `finally` (as sec-185-identities-rls does).
 * Run: API_BASE=http://127.0.0.1:<port> CB_OWNER_DB_URL=… DATABASE_URL=…(cb_app) node tests/req21-one-branch.realstack.cjs   (a named SIT box)
 */
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'ob' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const said = (reply) => JSON.stringify([reply.status, reply.b]).slice(0, 300);
const WAY = 'The owner can give you this under People';
const B860 = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'RUN-2026-11-14-b860-identities-rls.sql'), 'utf8').replace(/DO \$guard\$[\s\S]*?END \$guard\$;/, '');
const POLICIES = ['identities_own_tree', 'identities_created_by_me', 'identities_read_counterparty'];

(async () => {
  console.log('\n══ one branch is the whole business · real Postgres, row security on · ' + RUN + ' ══\n');
  const ownerUrl = process.env.CB_OWNER_DB_URL || process.env.TRUTH_DB; /* the local-stack family names the owner's URL TRUTH_DB */
  if (!ownerUrl || !process.env.DATABASE_URL) { console.log('  FATAL  needs the owner URL (TRUTH_DB) and DATABASE_URL (cb_app)'); process.exit(3); }
  const owner = new Pool({ connectionString: ownerUrl, max: 1 }), app = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  let wasOn = true;
  try {
    const open = async (tag, label) => {
      const shop = await freshShop(RUN + tag, label, { tax: { registered: false } });
      ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
      return shop;
    };
    const add = async (shop, tag, level, hat, whole) => {
      const key = RUN + tag;
      const added = ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: 'Person ' + tag, actor_key: key, email: key + '@test.chitbridge', access_level: level, whole_entity: whole, can_see_costs: true, hat } }), 'add ' + tag).b;
      return added.actor.login_format;
    };
    const one = await open('one', 'One Branch Shop'), two = await open('two', 'Two Branch Shop');
    const logins = {
      manager: await add(one, 'm', 'editor', 'manager', false),
      viewer: await add(one, 'v', 'viewer', 'act', false),
      branch: await add(two, 'b', 'editor', 'manager', false),
      head: await add(two, 'h', 'editor', 'manager', true),
      looks: await add(one, 'a', 'commenter', 'audit', false),
      auditor: await add(one, 'f', 'commenter', 'audit', true),
    };
    const root = 'r' + RUN;
    const place = (bridge, name, at) => owner.query("INSERT INTO cb_entity (bridge_id, name, mode, owner_scope, path, claimed) VALUES ($1, $2, 'b2b', 'entity', $3::ltree, true)", [bridge, name, at]);
    await place(two.bridge, two.name, root);
    await place('BR' + RUN + 'a', 'Branch A', root + '.a');
    await place('BR' + RUN + 'b', 'Branch B', root + '.b');

    wasOn = (await owner.query("SELECT relrowsecurity AS on FROM pg_class WHERE oid = 'public.identities'::regclass")).rows[0].on;
    if (!wasOn) await owner.query(B860); /* a secured database is left as it is: applying b860 again would put back the wide creator policy that b909 narrowed */
    const unbound = (await app.query('SELECT count(*)::int AS n FROM identities')).rows[0].n;
    const token = {};
    for (const who of Object.keys(logins)) token[who] = ok(await j('/api/actors/login', { method: 'POST', body: { username: logins[who], otp: H.ENTITY_OTP } }), 'sign-in ' + who).b.token;
    const pl = (who) => j('/api/books/pl', { token: token[who] });
    const listed = async (shop, name) => ((ok(await j('/api/people', { token: shop.token }), 'people').b.people || []).find((person) => person.name === name) || {}).access;

    await kase('OB-0', 'row security is on for the api role: unbound, it sees no identity', async () => {
      expect(unbound === 0, 'rows seen: ' + unbound);
      return 'on';
    });
    await kase('OB-1', 'a manager without the flag, in a business with no branch, reads the books', async () => {
      const got = await pl('manager');
      expect(got.status === 200, said(got));
      return '200';
    });
    await kase('OB-2', 'a view-only person does not', async () => {
      const got = await pl('viewer');
      expect(got.status === 403, said(got));
      return '403';
    });
    await kase('OB-3', 'the people list says the manager can open the books', async () => {
      const access = await listed(one, 'Person m');
      expect(!!access && access.books === true, JSON.stringify(access));
      return 'books';
    });
    await kase('OB-4', 'two branches: a manager without the flag is refused, with the way', async () => {
      const got = await pl('branch');
      expect(got.status === 403 && JSON.stringify(got.b).includes(WAY), said(got));
      return '403';
    });
    await kase('OB-5', 'two branches: the manager with the flag is in', async () => {
      const got = await pl('head');
      expect(got.status === 200, said(got));
      return '200';
    });
    await kase('OB-6', 'two branches: the people list says no for the one and yes for the other', async () => {
      const no = await listed(two, 'Person b'), yes = await listed(two, 'Person h');
      expect(!!no && no.books === false && !!yes && yes.books === true, JSON.stringify([no, yes]));
      return 'no, yes';
    });
    await kase('OB-7', 'no branch: comment level with sight of costs and no flag is still refused, and the Auditor seat with the flag reads', async () => {
      const no = await pl('looks'), yes = await pl('auditor');
      expect(no.status === 403 && yes.status === 200, said(no) + ' · ' + said(yes));
      return '403, 200';
    });
    /* row security off again before GET /me: that route still reads identities unbound (an open SEC-185 site, as on develop) and answers 404 to everybody under b860 */
    if (!wasOn) { await owner.query('ALTER TABLE identities NO FORCE ROW LEVEL SECURITY'); await owner.query('ALTER TABLE identities DISABLE ROW LEVEL SECURITY'); }
    await kase('OB-8', 'the menu answer (GET me) and the people list say what the gate says', async () => {
      const seen = {};
      for (const who of ['manager', 'branch', 'looks', 'auditor']) seen[who] = (((ok(await j('/api/entities/me', { token: token[who] }), 'me ' + who).b.entity) || {}).seat || {}).money;
      const listedLooks = await listed(one, 'Person a'), listedAuditor = await listed(one, 'Person f');
      expect(seen.manager === true && seen.branch === false && seen.looks === false && seen.auditor === true, JSON.stringify(seen));
      expect(listedLooks.books === false && listedAuditor.books === true, JSON.stringify([listedLooks, listedAuditor]));
      return JSON.stringify(seen);
    });
  } catch (e) {
    console.log('  FATAL  ' + e.message);
    process.exitCode = 1;
  } finally {
    if (!wasOn) {
      try {
        await owner.query('ALTER TABLE identities NO FORCE ROW LEVEL SECURITY');
        await owner.query('ALTER TABLE identities DISABLE ROW LEVEL SECURITY');
        for (const policy of POLICIES) await owner.query('DROP POLICY IF EXISTS ' + policy + ' ON identities');
      } catch (e) { console.log('  FATAL  restore failed: ' + e.message); process.exitCode = 1; }
    }
    try { await owner.query('DELETE FROM cb_entity WHERE path <@ $1::ltree', ['r' + RUN]); } catch (e) { console.log('  cleanup failed: ' + e.message); }
    await owner.end();
    await app.end();
  }
  finish();
})();
