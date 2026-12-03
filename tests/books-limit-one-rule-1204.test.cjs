// @guard
'use strict';
/**
 * books-limit-one-rule-1204.test.cjs — AU4-04 (walk 4 Dec 2026): every paged books read has ONE page-size rule, the Ledger's: a limit over lib/bounds LIMIT_MAX (200), below 1 or not a number is refused 422 in words at the gate; 1..200 is a page.
 * HAND CASES: limit 200 → passes the gate and is a page of 200; limit 201, 0, abc → refused "limit must be at most 200." (or at least 1 / a whole number); the Day book, the attention counts and the Ledger carry the SAME limit fragment.
 * OWNS      the proof the Day book and attention no longer clamp a larger limit silently while the Ledger refuses it.
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW      lib/books-contract operationFor(route) → its `limit` parameter schema → ajv (the gate's own) → verdict
 * CARD      16-finance/README
 *
 *   node tests/books-limit-one-rule-1204.test.cjs
 */
const path = require('path');
const Ajv = require('ajv/dist/2020');
const bounds = require(path.join(__dirname, '..', 'lib', 'bounds.js'));
const { operationFor } = require(path.join(__dirname, '..', 'lib', 'books-contract.js'));
const daybook = require(path.join(__dirname, '..', 'lib', 'books-daybook.js'));
let fail = 0;
const t = (name, ok, extra) => { if (!ok) fail++; console.log('  ' + (ok ? 'ok  ' : 'FAIL') + ' ' + name + (ok ? '' : ' ' + (extra || ''))); };

const limitSchemaOf = (route) => {
  const found = (operationFor(route).parameters || []).find((p) => p.name === 'limit');
  return found && found.schema;
};
const ajv = new Ajv({ strict: false, coerceTypes: true });
const allows = (schema, value) => !!schema && ajv.compile(schema)(value);

for (const route of ['GET /daybook', 'GET /attention', 'GET /ledger/:account']) {
  const schema = limitSchemaOf(route);
  t(route + ' declares the one limit bound (1..' + bounds.LIMIT_MAX + ')', !!schema && schema.maximum === bounds.LIMIT_MAX && schema.minimum === 1, JSON.stringify(schema));
  t(route + ' · 200 is a page', allows(schema, '200'));
  t(route + ' · 201 is refused', !allows(schema, '201'));
  t(route + ' · 0 and abc are refused', !allows(schema, '0') && !allows(schema, 'abc'));
}
t('the Day book pager honours 200 and never reads past the one maximum, even with the gate bypassed', daybook.daybookPageQ({ limit: '200' }).limit === 200 && daybook.daybookPageQ({ limit: '99999' }).limit === bounds.LIMIT_MAX);
t('nothing asked is the Day book default page (100)', daybook.daybookPageQ({}).limit === 100);
console.log(fail ? '\n' + fail + ' FAILED' : '\nall ok');
process.exitCode = fail ? 1 : 0;
