// @guard
'use strict';
/**
 * tests/entity-basis.test.cjs — biztype-1223: the shop's business type has ONE home (entity_governance.tax_registration.asked.form) and ONE reader (lib/entity-basis).
 * Fails when undone: entityBasisOf ignores the declared form · books_setting.entity_basis is read again (a second, unwritten path) · GET /status drops the field · a company is offered drawings.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const EB = require('../lib/entity-basis');
const regulation = require('../lib/regulation');
const Books = require('../lib/books');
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

test('entityBasisOf reads the declared form on the setting row (legal_form), not a books_setting.entity_basis column', () => {
  const row = (extra) => Object.assign({ entity_id: 'e', enabled: true, country: 'AU', fy_start_month: 7, functional_currency: 'AUD' }, extra);
  assert.equal(Books.entityBasisOf(row({ legal_form: 'sole_trader' })), 'sole_trader');
  assert.equal(Books.entityBasisOf(row({ legal_form: 'company' })), 'company');
  assert.equal(Books.entityBasisOf(row({})), undefined, 'nothing declared: undefined (company grouping, as before)');
  assert.equal(Books.entityBasisOf(row({ entity_basis: 'sole_trader' })), undefined, 'the dead entity_basis key is no longer read');
  assert.equal(Books.entityBasisOf(null), undefined);
});

test('source pins: the one SQL carries the form; GET /status exposes entity_basis and takes_drawings; no second reader of setting.entity_basis', () => {
  assert.match(read('lib/books-store.js'), /tax_registration -> 'asked' ->> 'form'\) AS legal_form/);
  assert.match(read('routes/books.js'), /require\('\.\.\/lib\/entity-basis'\)\.fieldsOf\(setting \? BooksLib\.entityBasisOf\(setting\)/);
  for (const file of ['lib/books.js', 'lib/books-period.js', 'lib/books-bs-read.js']) assert.doesNotMatch(read(file), /setting\.entity_basis|Set books\.entity_basis/, file);
});
