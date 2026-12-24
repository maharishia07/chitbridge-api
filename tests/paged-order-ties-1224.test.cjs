#!/usr/bin/env node
// @guard
// @type: unit
/**
 * paged-order-ties-1224.test.cjs — a list read page by page is sorted the same way on every request: each of these sorts ends on the row's own id (24 Dec 2026)
 * HAND CASES: definitions kind, name, then definition_id · actors state, display_name, then identity_id · combo templates newest, then id · stock by item_id · an enquiry thread oldest, then message_id
 *   · the network store: the shops by id after the brand, and each shop's items newest, then item_id (lib/catalogue-view). Two rows with the same name or the same time are otherwise free to swap between two
 *   requests, so a reader of page 1 then page 2 meets one row twice and another never.
 * MIN fail-closed: the mutant of each sort (its id taken out) is refused by the same check, so a check that matches nothing cannot pass.
 * OWNS    the stored proof that the lists still to be paged (R6) have one fixed order.
 * CALLED BY scripts/guards.cjs · CI. Pure: no database, the statements are read from their source.
 * FLOW    routes/*.js and lib/catalogue-view.js source ──▶ the one statement (or line) of each list ──▶ its sort ends on the id
 * CARD    28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
const check = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const flat = (text) => text.replace(/\s+/g, ' ');
const sourceOf = (file) => flat(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));

/* route · file · the list's own statement up to its sort · the sort · the id that breaks a tie */
const SORTS = [
  ['GET /api/definitions', 'routes/definitions.js', 'v.version = d.current_version WHERE ${where} ORDER BY ', 'd.kind, d.name', ', d.definition_id`'],
  ['GET /api/actors', 'routes/actors.js', "WHEN 'removed' THEN 5 END, ", 'display_name ASC', ', identity_id`'],
  ['GET /api/combo-templates', 'routes/combo-templates.js', 'FROM combo_templates WHERE entity_id=$1 ORDER BY ', 'created_at DESC', ', id LIMIT 200`'],
  ['GET /api/integrations/stock/:handle', 'routes/integrations.js', "AND item_data ? 'avail' ORDER", ' BY', ' item_id`'],
  ['GET /api/catalogue/enquiry/:item_id', 'routes/catalogue.js', "WHERE subject_type = 'product' AND subject_id = $1 ORDER BY ", 'created_at ASC', ', message_id`'],
  ['GET /api/catalogue/network-store/:networkId (items)', 'lib/catalogue-view.js', 'WHERE entity_id = $1 AND is_active = true ORDER BY ', 'created_at DESC', ', item_id`'],
  ['GET /api/catalogue/network-store/:networkId (shops)', 'routes/catalogue.js', '[String(brand.identity_id)].concat(members.map(String)', '', '.sort())']
];
/** the list's statement is there once and its sort ends on the id */
const endsOnId = (text, lead, sort, id) => text.split(lead).length === 2 && text.includes(lead + sort + id);

SORTS.forEach(([route, file, lead, sort, id]) => {
  const text = sourceOf(file);
  check(route + ': a tie is broken by the id (' + file + ')', () => {
    assert.ok(endsOnId(text, lead, sort, id), file + ': the sort of this list no longer ends on ' + id.replace(/[`,]/g, '').trim());
  });
  check(route + ': the mutant without the id is refused', () => {
    assert.ok(!endsOnId(text.replace(lead + sort + id, () => lead + sort + '`'), lead, sort, id), 'the check passes without the id');
  });
});
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
