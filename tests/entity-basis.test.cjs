// @guard
'use strict';
/**
 * tests/entity-basis.test.cjs — biztype-1223: the shop's business type has ONE home (entity_governance.tax_registration.asked.form) and ONE reader (lib/entity-basis).
 * Fails when undone: GET /status drops entity_basis / takes_drawings · the one SQL stops carrying the declared form · a company is offered drawings.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const EB = require('../lib/entity-basis');
const regulation = require('../lib/regulation');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('a form that is its own entity_bases key is that basis; unknown or empty is null (never guessed)', () => {
  const au = regulation.packFor('AU');
  assert.equal(EB.basisFromForm(au, 'sole_trader'), 'sole_trader');
  assert.equal(EB.basisFromForm(au, 'company'), 'company');
  assert.equal(EB.basisFromForm(au, ''), null);
  assert.equal(EB.basisFromForm(au, null), null);
  assert.equal(EB.basisFromForm(au, 'llc'), null, 'AU has no llc basis: not guessed');
  assert.equal(EB.basisFromForm(null, 'company'), null);
});

test('AE keeps its stored form values: each maps to an AE entity_bases key; every AE form the pack offers is mapped', () => {
  const ae = regulation.packFor('AE');
  assert.equal(EB.basisFromForm(ae, 'sole'), 'sole_establishment');
  assert.equal(EB.basisFromForm(ae, 'partnership'), 'partnership');
  assert.equal(EB.basisFromForm(ae, 'llc'), 'company');
  for (const f of ae.legalForms || []) assert.ok(EB.basisFromForm(ae, f.value), 'AE form ' + f.value + ' has a basis');
});

test('fieldsOf / statusOf: the two status fields, null while undeclared', () => {
  const au = regulation.packFor('AU');
  assert.deepEqual(EB.fieldsOf(au, 'company'), { entity_basis: 'company', takes_drawings: false });
  assert.deepEqual(EB.fieldsOf(au, 'sole_trader'), { entity_basis: 'sole_trader', takes_drawings: true });
  assert.deepEqual(EB.fieldsOf(au, undefined), { entity_basis: null, takes_drawings: null });
  assert.deepEqual(EB.statusOf({ country: 'AU', legal_form: 'partnership' }, au), { entity_basis: 'partnership', takes_drawings: true });
  assert.deepEqual(EB.statusOf(null, au), { entity_basis: null, takes_drawings: null });
});

test('drawings are the pack\'s own presentation.ownerCapitalBases, for every pack that has one (no hardcoded list)', () => {
  for (const pack of regulation.list()) {
    const owned = pack.presentation && pack.presentation.ownerCapitalBases;
    if (!Array.isArray(owned)) continue;
    for (const basis of Object.keys(pack.entity_bases || {})) assert.equal(EB.takesDrawings(pack, basis), owned.indexOf(basis) >= 0, pack.id + ' ' + basis);
  }
  const fake = { presentation: { ownerCapitalBases: ['made_up'] } };
  assert.equal(EB.takesDrawings(fake, 'made_up'), true);
  assert.equal(EB.takesDrawings(fake, 'sole_trader'), false, 'a basis the pack does not list never takes drawings');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib/entity-basis.js'), 'utf8'), /^(?![\s\S]*TAKES_DRAWINGS)/, 'no hardcoded drawings list returns');
});

test('fail-closed: an undeclared, unknown or refused-by-the-pack form never opens drawings (null, never true)', () => {
  const au = regulation.packFor('AU');
  for (const form of [undefined, null, '', 'llc', 'nonsense']) assert.equal(EB.takesDrawings(au, EB.basisFromForm(au, form)), null, String(form));
  assert.equal(EB.takesDrawings(null, 'sole_trader'), null, 'no pack: not known');
});

test('source pins: the one setting SQL carries the form as a scalar sub-select; GET /status exposes entity_basis and takes_drawings; entityBasisOf is untouched (switch-over is a later finding)', () => {
  assert.match(read('lib/books-store.js'), /\(SELECT g\.tax_registration -> 'asked' ->> 'form' FROM entity_governance g WHERE g\.entity_id = s\.entity_id\) AS legal_form/, 'a scalar sub-select: an absent governance row is null, the setting row is never dropped');
  assert.match(read('routes/books.js'), /entity-basis'\)\.statusOf\(setting && setting\.country \? setting : null, setting && setting\.country \? BooksLib\.packOf\(setting\) : null\)/);
});

test('no governance row, no setting row, no country, no pack: nulls, never an error (a row from SETTING_SQL has legal_form null then)', () => {
  const au = regulation.packFor('AU');
  const nulls = { entity_basis: null, takes_drawings: null };
  assert.deepEqual(EB.statusOf({ entity_id: 'e', enabled: false }, null), nulls, 'the shop has no books row yet: no pack');
  assert.deepEqual(EB.statusOf({ country: 'AU', legal_form: null }, au), nulls, 'no governance row: the sub-select gives null');
  assert.deepEqual(EB.statusOf(null, au), nulls);
  assert.deepEqual(EB.statusOf({ country: 'AU', legal_form: 'sole_trader' }, au), { entity_basis: 'sole_trader', takes_drawings: true });
});
