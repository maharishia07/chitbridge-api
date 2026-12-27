'use strict';
/**
 * req21-one-branch.realstack.cjs — requirement 21 on REAL Postgres: the sign-in reads whether the business has a branch under it, so a manager without the whole-business flag still opens the books of a one-branch shop.
 * HAND: the owner adds two people with the flag off: a manager who may edit reads the profit and loss (200) and posts an entry; a view-only person is refused (403). The people list says the manager can open the books.
 * Run: API_BASE=http://127.0.0.1:<port> node tests/req21-one-branch.realstack.cjs   (a named SIT box)
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'ob' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const said = (reply) => JSON.stringify([reply.status, reply.b]).slice(0, 300);

(async () => {
  console.log('\n══ one branch is the whole business · real Postgres · ' + RUN + ' ══\n');
  try {
    const shop = await freshShop(RUN, 'One Branch Shop', { tax: { registered: false } });
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    const join = async (tag, level, hat) => {
      const key = RUN + tag;
      const added = ok(await j('/api/actors', { method: 'POST', token: shop.token, body: { display_name: 'Person ' + tag, actor_key: key, email: key + '@test.chitbridge', access_level: level, whole_entity: false, can_see_costs: true, hat } }), 'add ' + tag).b;
      return ok(await j('/api/actors/login', { method: 'POST', body: { username: added.actor.login_format, otp: H.ENTITY_OTP } }), 'sign-in ' + tag).b.token;
    };
    const manager = await join('m', 'editor', 'manager'), viewer = await join('v', 'viewer', 'act');
    await kase('OB-1', 'a manager without the flag, in a shop with no branch, reads the books', async () => {
      const got = await j('/api/books/pl', { token: manager });
      expect(got.status === 200, said(got));
      return '200';
    });
    await kase('OB-2', 'a view-only person does not', async () => {
      const got = await j('/api/books/pl', { token: viewer });
      expect(got.status === 403, said(got));
      return '403';
    });
    await kase('OB-3', 'the people list says the manager can open the books', async () => {
      const list = ok(await j('/api/people', { token: shop.token }), 'people').b;
      const row = (list.people || []).find((person) => person.name === 'Person m');
      expect(!!row && row.access.books === true, JSON.stringify(row && row.access));
      return 'books';
    });
  } catch (e) {
    console.log('  FATAL  ' + e.message);
    process.exitCode = 1;
  }
  finish();
})();
