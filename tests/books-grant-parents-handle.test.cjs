#!/usr/bin/env node
// @type: unit
// @guard
/**
 * books-grant-parents-handle.test.cjs — NET-105: the owner's Give access "Who" list carries each firm's HANDLE (its bridge id) with its name, so two firms with alike names are told apart.
 * HAND: the one statement answers a grant row and three parent rows (two named "Acme Accounting", bridge ids ACME.AU and ACME.NZ; one with no node):
 *       parents = [{ p1, 'Acme Accounting', 'ACME.AU' }, { p2, 'Acme Accounting', 'ACME.NZ' }, { p3, 'Zed Books', null }]; the grant row carries no bridge_id key.
 * GUARD: undo the bridge_id column in lib/books-grant.js list() and this fails (the statement text and the answer).
 * CALLED BY CI. No database, no network.
 * CARD 04-network/ACC-176-AUDITOR-GRANT
 */
'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const assert = require('assert');
const db = require('../db');
const grants = require('../lib/books-grant');

const grantRow = { kind: 'grant', grant_id: 'g1', grantor_entity: 'm', grantee_entity: 'p1', preset: 'auditor', revoked_at: null, unexpired: true, edge_live: true, entity_id: null, name: null, bridge_id: null };
const parentRow = (entity_id, name, bridge_id) => ({ kind: 'parent', entity_id, name, bridge_id });
let seen = '';
const original = db.query;
db.query = async (sql) => {
  seen = String(sql);
  return { rows: [grantRow, parentRow('p1', 'Acme Accounting', 'ACME.AU'), parentRow('p2', 'Acme Accounting', 'ACME.NZ'), parentRow('p3', 'Zed Books', null)] };
};
(async () => {
  try {
    const out = await grants.list('m');
    assert.deepStrictEqual(out.parents.map((p) => [p.entity_id, p.name, p.bridge_id]), [['p1', 'Acme Accounting', 'ACME.AU'], ['p2', 'Acme Accounting', 'ACME.NZ'], ['p3', 'Zed Books', null]]);
    assert.ok(!('bridge_id' in out.given[0]), 'a grant row carries no bridge_id');
    assert.ok(/i\.bridge_id AS bridge_id/.test(seen) && /GROUP BY i\.identity_id, i\.display_name, i\.bridge_id/.test(seen), 'the statement reads the parent bridge id');
    console.log('ok   Give access parents carry the firm handle (two same-name firms told apart)');
  } finally {
    db.query = original;
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
