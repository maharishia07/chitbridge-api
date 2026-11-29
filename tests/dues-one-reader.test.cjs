#!/usr/bin/env node
/**
 * dues-one-reader.test.cjs — R8-08 guard (Athi 29 Nov: the staff accountant reads dues like Xero/MYOB's accountant role): ONE decider per books figure.
 *
 * OWNS      (1) the seat that reads the ledger's money through the books' own gate (lib/books-readers mayReadMoney: owner, in-house accountant) also passes GET /dues?finance=1
 *           (mayDo('collections')); the counter, view-only and a key stay refused; (2) every GET handler of routes/books.js that decides a seat INSIDE its body (isOwner( / mayDo( /
 *           isInHouseAccountant( / auditorMay() is on a named list with its reason, and a listed row that no longer matches fails: a new second check cannot slip in beside the shared gate.
 * CALLED BY scripts/guards-list-1.cjs
 * FLOW      seats built from the presets' own facts → real predicates → verdict; routes/books.js read as text → GET handlers → in-body decisions → list
 *
 *   node tests/dues-one-reader.test.cjs
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const fs = require('fs');
const path = require('path');
const access = require('../lib/access');
const abilities = require('../lib/seat-abilities');
let failed = 0, passed = 0;
const check = (ok, text) => { if (ok) passed++; else { failed++; console.log('  FAIL ' + text); } };

const mk = (x) => ({ api_key: null, identity: { identity_type: 'actor', parent_entity_id: 'shop', hat: x.hat || 'act', access_level: x.level, whole_entity: x.whole_entity, can_see_costs: x.can_see_costs } });
const preset = (k) => access.PRESETS.find((p) => p.key === k);
const accountant = mk(preset('bookkeeper'));
const costBlindAccountant = mk(Object.assign({}, preset('bookkeeper'), { can_see_costs: false }));
const owner = { api_key: null, identity: { identity_type: 'entity' } };
check(abilities.mayDo('collections', owner) === true, 'the owner reads collections');
check(abilities.mayDo('collections', accountant) === true, 'the staff accountant (manager hat, editor) reads collections and payables');
check(abilities.mayDo('collections', costBlindAccountant) === true, 'a cost-blind accountant is the same seat as the books gate lets through');
['counter', 'view_only', 'regional', 'auditor', 'reports'].forEach((k) => check(abilities.mayDo('collections', mk(preset(k))) === false, k + ' stays refused'));
check(abilities.mayDo('collections', { api_key: 'k', identity: accountant.identity }) === false, 'a key is refused');
check(abilities.mayDo('collections', { api_key: null, identity: Object.assign({}, accountant.identity, { acting_for_grant: true }) }) === false, 'an outside grant identity is refused here (it has its own door)');
check(access.PRESETS.find((p) => p.key === 'bookkeeper').does.includes('collections') && !preset('bookkeeper').stays.includes('collections'), 'the Bookkeeper grant says what the gate does');

/* (2) a GET handler that decides a seat inside its body must be listed with its reason */
const ALLOW = {
  'GET /terms': 'isOwner only sets the may_set flag for the Set-terms button; the terms themselves are served to every non-key seat',
  'GET /dues': 'the finance=1 view asks mayDo(collections), the one decider the Bookkeeper grant text is also checked against',
  'GET /cheques': 'isOwner only sets the may flag for the cheque writes',
  'GET /move-in/imports': 'the auditor reader helper is defined here; the route itself is owner-only by gate',
  'GET /periods': 'seatAnswer words the advice for the seat; the figures stay behind periodsReader',
  'GET /todo': 'counts for every seat; the entries behind them come from forBooksDoor',
  'GET /gst/lodged': 'fxMay words the FX-rate button, not the figure'
};
const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8').split('\n');
let cur = null; const found = new Set();
src.forEach((l) => {
  const m = l.match(/^router\.(get|post|put|delete|patch)\('([^']+)'/);
  if (m) cur = m[1] === 'get' ? 'GET ' + m[2] : null;
  else if (cur && /isOwner\(|mayDo\(|isInHouseAccountant\(|auditorMay\(/.test(l)) found.add(cur);
});
found.forEach((r) => check(!!ALLOW[r], r + ' decides a seat inside its body but is not on the list: use the shared gate (moneyReader / mayReadMoney) or list it with its reason'));
Object.keys(ALLOW).forEach((r) => check(found.has(r), 'the list row "' + r + '" no longer matches a GET handler: remove it'));
console.log('\n  ' + (passed + failed) + ' checks, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
