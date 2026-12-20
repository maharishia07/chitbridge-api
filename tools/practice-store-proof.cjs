'use strict';
/**
 * tools/practice-store-proof.cjs — A0-13 proof on a REAL database and the running api (a booked SIT box with b925 + b955 run and a firm holding many clients). A box tool, never run offline or in CI.
 *   1. every client of the firm: the hybrid list (stored rows served) is identical to the live computation (given.noStored), client by client, band and order included (JSON-compared, so a cent is a cent)
 *   2. warm time of the list, hybrid against live
 *   3. the stale-row test, BOTH directions: a real write to one client (through the api's own door) then a read within a second shows the fresh figure and no other client is recomputed;
 *      a second write seconds after a refresh (inside the old 5 s debounce window) is still seen; after the refresh the client is served from the store again
 *   4. the hostile seat: an entity with no grant sees nothing, the stored table and the freshness function answer it zero rows, a client's own binding reads no firm row
 * Run INSIDE the api container (needs /app), booked box only: FIRM_EMAIL=<firm owner seat> CLIENT_EMAIL=<one client seat of that firm> node tools/practice-store-proof.cjs
 * OWNER     cb-accounting
 * OWNS      the A0-13 box proof (nothing else)
 * FLOW      sweep fills the store → hybrid list against the live list → a real write and a read → a stranger's reads
 * CALLED BY a person, on a booked SIT box (and the real-stack wrapper that names it)
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 */
const assert = require('assert');
const crypto = require('crypto');
if (!process.env.FIRM_EMAIL || !process.env.CLIENT_EMAIL) { console.log('skipped: needs FIRM_EMAIL and CLIENT_EMAIL (a migrated box)'); process.exitCode = 0; return; }
process.chdir(require('path').join(__dirname, '..'));
const db = require('../db');
const grants = require('../lib/books-grant');
const books = require('../lib/books-practice');
const read = require('../lib/practice-rollup-read');
const refresh = require('../lib/practice-rollup-refresh');
const identityAuth = require('../lib/identity-auth');

const seat = async (email) => (await db.query('SELECT identity_id, bridge_id, display_name, email, identity_type, owner_scope FROM identities WHERE lower(email) = lower($1) LIMIT 1', [email])).rows[0];
const tokenOf = (row) => identityAuth.issueToken(db.query, row, { device_id: 'proof-device-0001', surface: 'api', ua: 'practice-store-exact', label: 'proof' });
const wire = (value) => JSON.parse(JSON.stringify(value));
const ms = (from) => Number(process.hrtime.bigint() - from) / 1e6;
const median = (list) => list.slice().sort((a, b) => a - b)[Math.floor(list.length / 2)];
const out = (...parts) => console.log(parts.join(' '));

(async () => {
  const firmSeat = await seat(process.env.FIRM_EMAIL), clientSeat = await seat(process.env.CLIENT_EMAIL);
  const firm = firmSeat.identity_id, client = String(clientSeat.identity_id);
  const roles = [grants.ADVISER, grants.AUDITOR];
  const askOptions = (extra) => Object.assign({ roles, seats: roles, actor: firm, actor_name: 'proof', owner: true, manager: false, query: { limit: '200' } }, extra || {});
  const hybrid = () => books.practice(firm, askOptions()), liveOnly = () => books.practice(firm, askOptions({ noStored: true }));
  const baseline = require('../lib/books-baseline');
  const servedNow = async () => {
    const present = await require('../lib/schema').hasTables(['review_mark', 'bank_rec_log', baseline.TABLE]);
    const live = await books.readLiveClients(firm, askOptions({ noLog: true, uncapped: true }), roles, present[baseline.TABLE]);
    return (await read.splitFresh(firm, live, {}, require('../lib/shop-clock').today(live.zone))).served;
  };

  out('step 0: fill the store (the sweep recomputes every stale client)');
  const started = process.hrtime.bigint();
  for (let pass = 0; pass < 6; pass++) { const result = await refresh.sweep(); out('  sweep', JSON.stringify(result)); if (!result.firms) break; }
  out('  filled in', Math.round(ms(started)), 'ms; served from the store:', (await servedNow()).size);

  out('step 1: identical to the live computation');
  const stored = wire(await hybrid()), live = wire(await liveOnly());
  assert.strictEqual(stored.clients.length, live.clients.length, 'same number of clients');
  const rowsServed = (await servedNow()).size;
  const differences = [];
  stored.clients.forEach((row, at) => { try { assert.deepStrictEqual(row, live.clients[at]); } catch (failure) { differences.push(row.entity_id + ' ' + String(failure.message).split('\n').slice(0, 6).join(' | ')); } });
  out('  clients', live.clients.length, '· served from the store', rowsServed, '· rows that differ', differences.length);
  differences.slice(0, 5).forEach((line) => out('   DIFF', line));
  assert.deepStrictEqual(differences, [], 'every client row identical to the live computation');
  assert.deepStrictEqual(stored.band, live.band, 'the band is identical'); assert.strictEqual(stored.total, live.total);
  assert.ok(rowsServed > 0, 'the store served something (else this proves nothing)');

  out('step 2: warm time');
  const hybridTimes = [], liveTimes = [];
  for (let i = 0; i < 6; i++) { const startedAt = process.hrtime.bigint(); await hybrid(); hybridTimes.push(ms(startedAt)); }
  for (let i = 0; i < 2; i++) { const startedAt = process.hrtime.bigint(); await liveOnly(); liveTimes.push(ms(startedAt)); }
  out('  hybrid ms', hybridTimes.map(Math.round).join(' '), '· median', Math.round(median(hybridTimes)), '· live ms', liveTimes.map(Math.round).join(' '));

  out('step 3: stale-row test, both directions');
  const api = process.env.API_URL || 'http://localhost:' + (process.env.PORT || 3000);
  const token = await tokenOf(clientSeat);
  let counter = 0;
  const write = async (amount) => {
    const day = new Date(Date.now() + 10 * 3600000).toISOString().slice(0, 10);
    const response = await fetch(api + '/api/books/events', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'x-device-id': 'proof-device-0001' }, body: JSON.stringify({ kind: 'expense', date: day, amount, narration: 'proof write ' + (++counter), client_ref: 'proof-' + crypto.randomUUID(), class: 'telephone', paid_from: 'bank' }) });
    assert.strictEqual(response.status < 300, true, 'the write was accepted: ' + response.status + ' ' + (await response.text()).slice(0, 200));
  };
  const rowOf = (answer) => answer.clients.find((row) => String(row.entity_id) === client);
  const before = rowOf(wire(await hybrid()));
  const wroteAt = process.hrtime.bigint(); await write(1234);
  const afterWrite = wire(await hybrid()); const sinceWrite = ms(wroteAt);
  const reference = rowOf(wire(await liveOnly()));
  assert.ok(sinceWrite < 5000, 'write and read inside the window: ' + Math.round(sinceWrite) + ' ms');
  assert.deepStrictEqual(rowOf(afterWrite), reference, 'a read right after the write shows the live figure for that client');
  assert.notDeepStrictEqual(rowOf(afterWrite), before, 'the row moved: the stale stored row was NOT served');
  const servedAfterWrite = await servedNow();
  assert.ok(!servedAfterWrite.has(client), 'the written client is recomputed live');
  assert.strictEqual(servedAfterWrite.size, rowsServed - 1, 'no other client lost its stored row');
  out('  write then read', Math.round(sinceWrite), 'ms: fresh figure shown; only that client recomputed (served', servedAfterWrite.size, 'of', rowsServed, ')');

  await refresh.refreshFirm(firm, new Set([client]));
  assert.ok((await servedNow()).has(client), 'after the refresh the client is served from the store again (direction 2)');
  assert.deepStrictEqual(rowOf(wire(await hybrid())), rowOf(wire(await liveOnly())), 'and the served row is the live figure');
  await write(777); /* seconds after the refresh's stamp: inside the old 5 s debounce window */
  assert.ok(!(await servedNow()).has(client), 'a second write seconds after the refresh is seen (no stale row looking fresh)');
  assert.deepStrictEqual(rowOf(wire(await hybrid())), rowOf(wire(await liveOnly())), 'and the list shows it');
  await refresh.refreshFirm(firm, new Set([client]));

  out('step 4: hostile seat');
  const stranger = crypto.randomUUID();
  const nobody = wire(await books.practice(stranger, askOptions({ actor: stranger, owner: true })));
  assert.deepStrictEqual(nobody.clients, [], 'an entity with no grant lists no client');
  const readAs = (entity) => db.withEntity(entity, async (handle) => ({ fresh: (await handle.query('SELECT * FROM ops.f_health_fresh()')).rows, rows: (await handle.query('SELECT * FROM client_health_summary')).rows }));
  const asStranger = await readAs(stranger), asClient = await readAs(client), asFirm = await readAs(firm);
  assert.deepStrictEqual([asStranger.fresh.length, asStranger.rows.length], [0, 0], 'the freshness function and the stored table answer a stranger nothing');
  assert.deepStrictEqual([asClient.fresh.length, asClient.rows.length], [0, 0], 'a client bound as itself reads no firm row');
  assert.ok(asFirm.fresh.length > 0 && asFirm.fresh.every((row) => Object.keys(row).sort().join() === 'books_fresh,client_entity,grant_id'), 'the firm gets ids and one boolean, nothing else');
  out('ALL PROOFS PASSED');
  await db.pool.end();
})().catch(async (failure) => { console.error('FAILED', failure.stack || failure); process.exitCode = 1; await db.pool.end().catch((closing) => console.error("pool did not close", closing.message)); });
