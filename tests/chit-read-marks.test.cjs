/**
 * tests/chit-read-marks.test.cjs - what opening a chit writes about who has read it (lib/chit-read-marks.js, lifted from routes/chits.js in develop clean-up 2).
 * MIN fail-closed: under a books grant (a firm reading a client's source document) nothing is written and no participants are read - the request stays read only (SEC-117).
 * Run: node tests/chit-read-marks.test.cjs
 */
'use strict';
const plain = require('assert');
let checks = 0; /* the guard runner reads the last "<n> checks" */
const assert = new Proxy(plain, { get: (target, key) => (typeof target[key] === 'function' ? (...args) => { checks++; return target[key](...args); } : target[key]) });
const M = require('../lib/chit-read-marks');
const stub = (answer) => { const log = []; return { log, query: async (sql) => { log.push(String(sql).split('\n')[0].trim().slice(0, 40)); if (typeof answer === 'function') return answer(sql); return answer || { rows: [] }; } }; };
const actor = { identity: { identity_type: 'actor', identity_id: 'a1', display_name: 'A' } };
(async () => {
  const grant = Object.assign({ acting_for_grant: true }, actor);
  const g = stub();
  await M.markRead(g, grant, 'c1');
  await M.firstOpened(g, grant, 'c1', 'e1');
  assert.deepStrictEqual(await M.participantsRows(g, grant, 'c1'), [], 'a grant reads no participants');
  assert.strictEqual(g.log.length, 0, 'a grant never writes or reads anything');
  const own = stub();
  await M.markRead(own, actor, 'c1');
  assert.deepStrictEqual(own.log, ['SAVEPOINT mark_read', 'INSERT INTO chit_reads (chit_id, actor_id, read_at) VALUES ($1, $2, NOW())'.slice(0, 40), 'RELEASE SAVEPOINT mark_read'], 'an actor opening a chit is marked read inside a savepoint');
  const entity = stub();
  await M.markRead(entity, { identity: { identity_type: 'entity' } }, 'c1');
  assert.strictEqual(entity.log.length, 0, 'only an actor has a read mark');
  const first = stub();
  await M.firstOpened(first, actor, 'c1', 'e1');
  assert.strictEqual(first.log.length, 1, 'the stamp and its log row are one statement');
  console.log('chit-read-marks: ok · ' + checks + ' checks');
})().catch((error) => { console.error(error); process.exit(1); });
