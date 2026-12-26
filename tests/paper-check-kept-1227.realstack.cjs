'use strict';
/**
 * tests/paper-check-kept-1227.realstack.cjs - CMP-62 on a REAL Postgres: the one write of a paper (lib/readiness gatherDocument) keeps a registry check only on the number it was made on.
 * OWNER     cb-compliance
 * RISK      trust: a check must neither vanish on an unchanged save nor stay on another number
 * STORE     its own TEMP table entity_compliance on one connection of DATABASE_URL: nothing is written that outlives the run.
 *   save N1 checked at the registry · save N1 again, no check: kept · save N1 with a later last day: kept · save N2: dropped · check N2: there again
 */
const assert = require('assert'), path = require('path');
const { Client } = require('pg');
const stub = (name, exports) => { const file = require.resolve(path.join(__dirname, '..', name)); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };

(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL names the Postgres to use');
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query(`CREATE TEMP TABLE entity_compliance (entity_id text, standard_key text, doc_key text, status text, evidence_ref text, valid_until date,
    verification jsonb NOT NULL DEFAULT '{}'::jsonb, gathered_at timestamptz DEFAULT now(), UNIQUE (entity_id, standard_key, doc_key))`);
  stub('db', { query: (sql, params) => client.query(sql, params), withEntity: async (entity, work) => work(client) });
  stub('lib/schema', { hasTable: async () => false, hasColumn: async () => false });
  const { gatherDocument } = require('../lib/readiness');

  const save = (over) => gatherDocument('shop', Object.assign({ standard_key: 'std', doc_key: 'licence', valid_until: '2027-01-31' }, over));
  const held = async () => (await client.query(`SELECT evidence_ref, verification ->> 'method' AS method FROM entity_compliance`)).rows[0];
  const check = { verification: { method: 'registry' }, trusted: true };
  let ran = 0;
  for (const [name, over, want] of [
    ['N1 checked at the registry', Object.assign({ evidence_ref: 'N1' }, check), { evidence_ref: 'N1', method: 'registry' }],
    ['N1 saved again with nothing changed: the check stays', { evidence_ref: 'N1' }, { evidence_ref: 'N1', method: 'registry' }],
    ['N1 with a later last day: the check stays', { evidence_ref: 'N1', valid_until: '2028-01-31' }, { evidence_ref: 'N1', method: 'registry' }],
    ['another number without a check: the check goes', { evidence_ref: 'N2' }, { evidence_ref: 'N2', method: null }],
    ['the new number checked: there again', Object.assign({ evidence_ref: 'N2' }, check), { evidence_ref: 'N2', method: 'registry' }]
  ]) {
    await save(over);
    assert.deepStrictEqual(await held(), want, name);
    console.log('ok  ' + name);
    ran++;
  }
  await client.end();
  console.log(ran + ' passed');
})().catch((e) => { console.log('FAIL ' + e.message); process.exitCode = 1; });
