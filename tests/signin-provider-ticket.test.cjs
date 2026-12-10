// @guard
// OWNS      the unit tests of lib/signin-provider-ticket.js (SEC-112 P1b): the ticket a provider-proven person holds, device-bound and single use; the hint, the suggestions, the chooser's link
// CALLED BY CI (guards: the offline test list) · the routes are proved through the stand-in provider in tests/signin-provider.test.cjs (sections F and G)
// MIN unit-per-rule · MIN refusal-path · MIN fail-closed
'use strict';
const assert = require('assert');
const path = require('path');

let pass = 0;
let fail = 0;
const check = async (what, fn) => {
  try {
    await fn();
    pass++;
    console.log('  ok   ' + what);
  } catch (failure) {
    fail++;
    console.log('  FAIL ' + what + '\n         ' + String(failure.message).slice(0, 300));
  }
};

/* the pending store and the database, in memory: a spent row is gone, a row is found by its reference only */
const rows = new Map();
const stubOf = (file, exports) => {
  const resolved = require.resolve(file);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
};
const state = { candidates: [], accounts: [], down: false };
stubOf(path.join(__dirname, '..', 'db'), { query: async () => ({ rows: [] }), withEntity: async (id, fn) => fn({ query: async () => ({ rows: [] }) }) });
const provider = require('../lib/signin-provider');
const pendingStub = {
  put: async (kind, ref, payload) => rows.set(kind + ':' + ref, JSON.parse(JSON.stringify(payload))),
  take: async (kind, ref) => {
    const key = kind + ':' + ref;
    const row = rows.get(key) || null;
    rows.delete(key);
    return row;
  }
};
stubOf(path.join(__dirname, '..', 'lib', 'signin-pending'), pendingStub);
const identityAuth = require('../lib/identity-auth');
identityAuth.rowsOfCandidates = async (query, ids) => state.accounts.filter((account) => ids.includes(account.identity_id));
identityAuth.choicesOf = async (query, list) => list.map((row) => ({ id: row.user_id, kind: 'owner', name: row.display_name, shop: row.display_name }));
const signinLookup = require('../lib/signin-lookup');
signinLookup.candidates = async () => {
  if (state.down) throw Object.assign(new Error('the database is unavailable'), { code: '57P01' });
  return state.candidates;
};
const tickets = require('../lib/signin-provider-ticket');

const HELD = { provider: 'google', device_id: 'device-12345678', next: '/app.html', claims: { issuer: 'https://accounts.example.test', tenant: '', subject: 'sub-secret-1', email: 'ravi.kumar@example.com', email_verified: true, name: 'Ravi' }, links: [] };

(async () => {
  console.log('signin-provider-ticket · the ticket of a provider-proven person (P1b)');

  await check('a ticket is spent by its first take, on its own device only; a made-up, spent or another device ticket is refused as null, in one answer', async () => {
    const ticket = await tickets.open(HELD, 'connect');
    assert.ok(ticket.length >= 20, 'a long random reference');
    assert.strictEqual(await tickets.take(ticket, 'device-someone-else'), null, 'another device is refused');
    assert.strictEqual(await tickets.take(ticket, 'device-12345678'), null, 'and the refused try spent it: nothing is left to guess at');
    const again = await tickets.open(HELD, 'connect');
    const held = await tickets.take(again, 'device-12345678');
    assert.strictEqual(held.claims.subject, 'sub-secret-1');
    assert.strictEqual(await tickets.take(again, 'device-12345678'), null, 'single use: a replay is refused');
    assert.strictEqual(await tickets.take('made-up-ticket-that-was-never-issued', 'device-12345678'), null);
    assert.strictEqual(await tickets.take('', 'device-12345678'), null);
    assert.strictEqual(await tickets.take(again, ''), null, 'no device, no ticket');
  });

  await check('the connect body carries the person\'s own claims as a hint and never the subject, issuer or a token', async () => {
    const ticket = await tickets.open(HELD, 'connect');
    const body = await tickets.connectBody(ticket, HELD);
    assert.deepStrictEqual(Object.keys(body).sort(), ['hint', 'label', 'provider', 'step', 'suggestions', 'ticket']);
    assert.deepStrictEqual(body.hint, { email: 'ravi.kumar@example.com', name: 'Ravi', verified: true });
    assert.ok(!JSON.stringify(body).includes('sub-secret-1') && !JSON.stringify(body).includes('accounts.example.test'), 'no subject, no issuer');
    assert.ok(body.suggestions.length >= 1 && body.suggestions.every((name) => /^[a-z0-9]{8,20}$/.test(name)), 'well-formed user ids: ' + body.suggestions);
  });

  await check('the suggestions skip a user id that is taken, and fail closed to none when the lookup is unavailable (the screen still works)', async () => {
    state.candidates = [{ identity_id: 'x' }]; // every handle is taken
    assert.deepStrictEqual(await tickets.suggestions(HELD.claims), []);
    state.candidates = [];
    assert.ok((await tickets.suggestions(HELD.claims)).length >= 1);
    state.down = true;
    assert.deepStrictEqual(await tickets.suggestions(HELD.claims), [], 'a database that is down gives no suggestion, never an error');
    state.down = false;
    assert.deepStrictEqual(await tickets.suggestions({}), [], 'no e-mail, no suggestion');
  });

  await check('an unconfirmed e-mail is still only a hint: the body says verified false and the ticket holds the same claims', async () => {
    const unconfirmed = Object.assign({}, HELD, { claims: Object.assign({}, HELD.claims, { email_verified: false }) });
    const ticket = await tickets.open(unconfirmed, 'connect');
    assert.strictEqual((await tickets.connectBody(ticket, unconfirmed)).hint.verified, false);
  });

  await check('the chooser: an id that is not one of the ticket\'s own links is no choice (refused); an id of one of them finds exactly that link', async () => {
    state.accounts = [
      { identity_id: 'id-1', user_id: 'owner-one', display_name: 'One', identity_type: 'entity', status: 'active' },
      { identity_id: 'id-2', user_id: 'owner-two', display_name: 'Two', identity_type: 'entity', status: 'active' }
    ];
    const links = [{ link_id: 'l1', identity_id: 'id-1' }, { link_id: 'l2', identity_id: 'id-2' }];
    assert.strictEqual((await tickets.linkChosen(links, 'owner-two')).link_id, 'l2');
    assert.strictEqual(await tickets.linkChosen(links, 'owner-three'), null, 'not one of its links');
    assert.strictEqual(await tickets.linkChosen(links, ''), null);
    assert.strictEqual((await tickets.choicesOfLinks(links)).length, 2);
  });

  console.log('\n' + (pass + fail) + ' checks · ' + pass + ' passed · ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
void provider;
