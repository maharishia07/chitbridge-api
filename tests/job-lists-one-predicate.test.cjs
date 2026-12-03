#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/job-lists-one-predicate.test.cjs - H-h1-008 PR1b (3 Dec 2026): the list twin of the read gate is ONE predicate, asked by the one list reader and the one inbox predicate.
 * (1) assign-register seatClosedSql: the SQL text carries the same meaning as holds(): per client, another person's open job, the switch, the owner, a manager and no-request skips;
 * (2) lib/select.js rows() and lib/folder-inventory inboxSql() both ask it (so work lists, facts, counts, home, inbox, sent, rollup and folder reads leave a held client out);
 * (3) no other list in routes/ or lib/ spells its own "another person holds this client" test.
 * The SQL runs on a real Postgres in tests/job-lists.realstack.cjs. Run: node tests/job-lists-one-predicate.test.cjs
 * CARD 01-rail-core-the-chit/assign
 */
'use strict';
const path = require('path');
const fs = require('fs');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const API = path.join(__dirname, '..');
let fail = 0, n = 0;
const check = (name, ok, extra) => { n++; if (!ok) { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); } };
const register = require('../lib/assign-register');
const inventory = require('../lib/folder-inventory');
const sql = register.seatClosedSql('ch', 'cs');

check('the condition names the session actor, the switch, the owner, a manager and the no-request case', /app\.current_actor/.test(sql) && /entity_actor_settings/.test(sql) && /cs\.entity_id::text/.test(sql) && /seat\.hat = 'manager'/.test(sql) && /IS NULL/.test(sql));
check('it asks the SAME held read as holds(): another holder, open jobs only, per client (the sealed recipient list)', /assigned_to_actor_id IS NOT NULL AND hcs\.assigned_to_actor_id <> /.test(sql) && /current_status NOT IN/.test(sql) && /jsonb_array_elements/.test(sql) && /'sender'/.test(sql));
check('it is bound to the outer row (the entity of the copy, the job\'s plug and role)', /hcs\.entity_id = cs\.entity_id/.test(sql) && /ch\.business_json -> 'job' ->> 'role'/.test(sql));
check('a copy that is no job chit leaves the condition at once', /NOT \(ch\.business_json \? 'job'\)/.test(sql));
check('inboxSql carries it (sent, rollup, inbox, folder reads)', inventory.inboxSql('ch', 'cs').includes(sql));
const selectSrc = fs.readFileSync(path.join(API, 'lib', 'select.js'), 'utf8');
check('select.rows asks it (work list, facts, counts, home, open orders, folder views)', /seatClosedSql\('ch', 'cs'\)/.test(selectSrc));
const spelled = [];
for (const dir of ['lib', 'routes']) {
  for (const file of fs.readdirSync(path.join(API, dir)).filter((name) => name.endsWith('.js'))) {
    if (file === 'assign-register.js') continue;
    if (/assigned_to_actor_id IS NOT NULL AND [a-z]*\.?assigned_to_actor_id <> /.test(fs.readFileSync(path.join(API, dir, file), 'utf8'))) spelled.push(dir + '/' + file);
  }
}
check('no other file spells its own "another person holds this" list test (' + spelled.join(', ') + ')', spelled.length === 0);
const heldDefault = register.holds.toString();
check('holds() still reads the default binding (unchanged text for holds / holdsAmong / holdersAmong)', /heldFrom\(copy, false, true\)/.test(heldDefault));

/* cb-security (3 Dec): a request that carries NO actor fails CLOSED; only code with no request at all (a job, a webhook) reads everything */
const context = require('../lib/reqctx');
const noRequest = register.seatClosedSql('ch', 'cs');
const requestNoActor = context.runWithRequest('req-1', {}, () => register.seatClosedSql('ch', 'cs'));
const requestWithActor = context.runWithRequest('req-2', {}, () => context.runWithActor('actor-1', () => register.seatClosedSql('ch', 'cs')));
check('no request at all (a job): the actor arm reads everything', /IS NULL/.test(noRequest) && /app\.current_actor/.test(noRequest));
check('a request with NO actor: only the switch or a non-job chit passes (fail closed, no actor arm)', !/app\.current_actor/.test(requestNoActor) && /NOT \(ch\.business_json \? 'job'\)/.test(requestNoActor) && !/hcs/.test(requestNoActor), requestNoActor);
check('a request with an actor: the full condition', requestWithActor === noRequest);
check('the notification feed asks it too (the sent copy of a held client job rings no seat\'s bell)', /seatClosedSql\('ch', 'cs'\)/.test(fs.readFileSync(path.join(API, 'routes', 'notifications.js'), 'utf8')));
check('GET /api/chits/unread asks it too', /\/unread[\s\S]{0,900}seatClosedSql\('ch', 'cs'\)/.test(require('../tools/chits-files.cjs').read(API))); /* the chits route's code, read through the ONE list of its files (tools/chits-files.cjs) */

if (fail) process.exitCode = 1;
else {
  console.log('job-lists-one-predicate: ok');
  console.log(String(n) + ' checks');
}
