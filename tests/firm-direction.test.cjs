#!/usr/bin/env node
// @type: contract
// @guard
/**
 * firm-direction.test.cjs — a firm is ALWAYS the parent of its client, whichever side asks (lane connect-dir-1223, 23 Dec rehearsal).
 * OWNS      the proof that lib/firm-direction.orient turns an agency ask when exactly one end is a firm and it is the child · leaves it as sent when both or neither is a firm, when the type is not agency, and when the read finds nothing (fail closed: no turn) ·
 *           never answers or logs "is a firm" (the answer holds the two nodes and a flag only) · that requestConnect reads its ends through it, before the open-edge and reverse-pair checks.
 * CALLED BY scripts/guards.cjs · CI. No database: a stand-in query that answers the firm read from a table of flags.
 * FLOW      stub query → orient → ends compared · source text of src/services/network.js read for the one call
 * MIN       unit-per-rule - each rule above has its own check; refusal-path - the unchanged ask stays unchanged and the same-pair reverse refusal is still lib/connect-caps; fail-closed - an unreadable firm flag turns nothing
 * CARD      04-network/connections-and-invitations
 */
'use strict';
const fs = require('fs');
const path = require('path');
process.env.NODE_ENV = 'test';
const { orient, turnedOf, firmEnds } = require(path.join(__dirname, '..', 'lib', 'firm-direction'));

let failed = 0;
const check = (name, cond) => { if (!cond) { failed++; console.log('FAIL ' + name); } else console.log('ok   ' + name); };
const FIRM = { id: 'f', bridge_id: 'cbfirm01' };
const SHOP = { id: 's', bridge_id: 'CBSHOP01' };
const OTHER = { id: 'o', bridge_id: 'CBSHOP02' };
const queryOf = (firms, broken) => async (sql, params) => {
  if (broken) throw new Error('read failed');
  if (/bridge_key/.test(sql)) return { rows: params[0].filter((key) => key in firms).map((key) => ({ bridge_key: key, identity_id: key })) }; /* the identity of each bridge id (its own id is the key here) */
  return { rows: Object.keys(firms).map((key) => ({ identity_id: key, firm: firms[key] })) }; /* the firm test of the businesses, each read under ITS binding (one trip) */
};

(async () => {
  check('turnedOf: only a firm child under a non-firm parent turns', turnedOf(false, true) === true && turnedOf(true, false) === false && turnedOf(true, true) === false && turnedOf(false, false) === false);
  const flags = { CBFIRM01: true, CBSHOP01: false, CBSHOP02: false };
  const wrong = await orient(queryOf(flags), { type: 'agency', parent: SHOP, child: FIRM });
  check('the firm asked with the shop as parent: turned, the firm is the parent', wrong.turned === true && wrong.parent === FIRM && wrong.child === SHOP);
  const right = await orient(queryOf(flags), { type: 'agency', parent: FIRM, child: SHOP });
  check('the shop asked its firm: left as sent, the firm is the parent', right.turned === false && right.parent === FIRM && right.child === SHOP);
  const none = await orient(queryOf(flags), { type: 'agency', parent: SHOP, child: OTHER });
  check('neither is a firm: left as sent', none.turned === false && none.parent === SHOP);
  const both = await orient(queryOf({ CBFIRM01: true, CBSHOP01: true }), { type: 'agency', parent: SHOP, child: FIRM });
  check('both are firms: left as sent (nothing says which is the firm)', both.turned === false && both.parent === SHOP);
  let asked = 0;
  const counting = async () => { asked++; return { rows: [] }; };
  const brand = await orient(counting, { type: 'governance', parent: SHOP, child: FIRM });
  check('a brand invitation (not agency) is left as sent and reads nothing', brand.turned === false && asked === 0);
  const unreadable = await orient(queryOf(flags), { type: 'agency', parent: { id: 'x' }, child: { id: 'y' } });
  check('a node with no bridge id turns nothing (no key, no firm: fail closed)', unreadable.turned === false);
  check('an unreadable firm flag is an error, never a guessed turn', await orient(queryOf(flags, true), { type: 'agency', parent: SHOP, child: FIRM }).then(() => false, () => true));
  check('firmEnds answers a Set of upper-case bridge ids only', (await firmEnds(queryOf(flags), [FIRM, SHOP])).has('CBFIRM01') && !(await firmEnds(queryOf(flags), [FIRM, SHOP])).has('CBSHOP01'));
  const ownText = fs.readFileSync(path.join(__dirname, '..', 'lib', 'firm-direction.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  check('firm-direction names no grant check (comments stripped): none of books_access_grant, isGrantParentSql, checkGrant', !/books_access_grant|isGrantParentSql|checkGrant/.test(ownText));
  check('orient answers exactly the keys parent, child, turned', JSON.stringify(Object.keys(wrong).sort()) === JSON.stringify(['child', 'parent', 'turned']) && JSON.stringify(Object.keys(none).sort()) === JSON.stringify(['child', 'parent', 'turned']));
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'network.js'), 'utf8');
  const askedEnds = source.indexOf("require('../../lib/firm-direction').orient");
  const ask = source.slice(source.indexOf('async function requestConnect('), source.indexOf('async function requestEdgeOn('));
  const insert = source.slice(source.indexOf('async function requestEdgeOn('));
  check('requestConnect reads its ends through orient, then asks through requestEdgeOn, which makes the open-edge check before its insert', askedEnds > 0 && ask.indexOf('await _askedEnds(') > 0 && ask.indexOf('await _askedEnds(') < ask.indexOf('requestEdgeOn(') && insert.indexOf('await _refuseOpenEdge(') > 0 && insert.indexOf('await _refuseOpenEdge(') < insert.indexOf('insert into cb_edge('));
  process.exitCode = failed ? 1 : 0;
})();
