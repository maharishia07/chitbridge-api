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

test('fieldsOf: the two status fields, null while undeclared', () => {
  assert.deepEqual(EB.fieldsOf('company'), { entity_basis: 'company', takes_drawings: false });
  assert.deepEqual(EB.fieldsOf('sole_trader'), { entity_basis: 'sole_trader', takes_drawings: true });
  assert.deepEqual(EB.fieldsOf(undefined), { entity_basis: null, takes_drawings: null });
});

test('fail-closed: an undeclared, unknown or refused-by-the-pack form never opens drawings (null, never true)', () => {
  const au = regulation.packFor('AU');
  for (const form of [undefined, null, '', 'llc', 'nonsense']) assert.equal(EB.takesDrawings(EB.basisFromForm(au, form)), null, String(form));
});

test('drawings: only an owner-takes-money basis; a company never; unknown is null (the board asks the owner to say)', () => {
  for (const b of ['sole_trader', 'partnership', 'proprietor', 'sole_establishment']) assert.equal(EB.takesDrawings(b), true, b);
  for (const b of ['company', 'trust']) assert.equal(EB.takesDrawings(b), false, b);
  assert.equal(EB.takesDrawings(null), null);
  assert.equal(EB.takesDrawings(undefined), null);
});

test('source pins: the one SQL carries the form; GET /status exposes entity_basis and takes_drawings; entityBasisOf is untouched (switch-over is a later finding)', () => {
  assert.match(read('lib/books-store.js'), /tax_registration -> 'asked' ->> 'form'\) AS legal_form/);
  assert.match(read('routes/books.js'), /fieldsOf\(setting \? require\('\.\.\/lib\/entity-basis'\)\.basisFromForm\(BooksLib\.packOf\(setting\), setting\.legal_form\)/);
});
