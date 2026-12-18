#!/usr/bin/env node
// @guard
/**
 * tax-shelf-reporting-golden.test.cjs — lib/tax-shelf.js readShelf and lib/reporting.js convertForReport answer the same bytes after their readability split: unit, refusal and fail closed
 *
 * OWNS      the replay of tests/fixtures/tax-shelf-reporting-golden.json: readShelf over stand-in readers (a GSTIN shop, a shop with no GSTIN, a US shop with no tax id, an unreadable
 *           tax-id row, items asked for, no readers) with the statements it sent, and convertForReport / reportingCurrencyFor with good and refused inputs (no currency, no date, no
 *           source, a missing rate, a rate of zero). Recorded from the code BEFORE the split (`--golden-write`); a changed answer or a changed refusal fails closed (exit 1).
 * CALLED BY scripts/guards.cjs · CI. No database, no network.
 * FLOW      stand-in readers below → the functions → JSON (the refusals as message · status · missing) → compared with the fixture byte for byte
 */
'use strict';
const fs = require('fs');
const path = require('path');
const shelf = require('../lib/tax-shelf');
const reporting = require('../lib/reporting');

const FIXTURE = path.join(__dirname, 'fixtures', 'tax-shelf-reporting-golden.json');
const SHOP = '11111111-1111-4111-8111-111111111111';
const slabRow = { definition_id: 'IN-GST-18', kind: 'tax', name: 'GST 18', rules: { rate: 18, scheme: 'gst' } };
const catRow = { definition_id: 'cat-1', kind: 'category', name: 'Food', rules: { tax: 'IN-GST-18' } };

/** a stand-in db: answers each statement by its text, and records the order of the statements */
const dbFor = (identity, sent) => ({
  query: async (text) => {
    sent.push(String(text).replace(/\s+/g, ' ').trim().slice(0, 60));
    if (/FROM definition d/.test(text)) return { rows: [slabRow, catRow] };
    if (/FROM identities/.test(text)) {
      if (identity === 'fails') throw new Error('identities unreadable');
      return { rows: identity ? [identity] : [] };
    }
    if (/FROM catalogue_items/.test(text)) return { rows: [{ item_id: 'i1', item_data: { name: 'Tea' } }] };
    return { rows: [] };
  }
});
const shelfOf = async (identity, options, extra) => {
  const sent = [];
  const readers = Object.assign({ withEntity: async (entity, work) => work(dbFor(identity, sent)), getFace: async () => ({ currency: 'INR' }) }, extra || {});
  try {
    const answer = await shelf.readShelf(SHOP, readers, options);
    return { answer: answer && Object.assign({}, answer, { slabs: Array.from(answer.slabs.entries()) }), sent };
  } catch (failure) {
    return { threw: { message: failure.message, code: failure.code, status: failure.status, refused: failure.refused }, sent };
  }
};
const refusalOf = (call) => {
  try {
    return call();
  } catch (failure) {
    return { message: failure.message, status: failure.status, missing: failure.missing };
  }
};
const summary = { by_currency: [{ currency: 'INR', total: 1000, chits: 2 }, { currency: 'USD', total: 10.5, chits: 1 }], excluded: null };
const terms = { to: 'inr', rates: { USD: 88.2, INR: 1 }, as_of: '2026-12-01', source: 'rbi', basis: 'operator' };
const answers = async () => ({
  shelf: [
    await shelfOf({ gstn: '27AAAAA0000A1Z5', country: 'IN', timezone: 'Asia/Kolkata' }),
    await shelfOf({ gstn: '27AAAAA0000A1Z5', country: 'IN', timezone: 'Asia/Kolkata' }, { withItems: true }),
    await shelfOf({ gstn: null, country: 'IN', timezone: 'Asia/Kolkata' }),
    await shelfOf({ gstn: ' ', country: 'US', timezone: 'America/New_York' }),
    await shelfOf(null),
    await shelfOf('fails'),
    await shelfOf({ gstn: '27AAAAA0000A1Z5', country: 'IN' }, {}, { getFace: async () => { throw new Error('face down'); } }),
    await shelfOf({ gstn: '27AAAAA0000A1Z5', country: 'IN' }, {}, { query: async () => ({ rows: [] }), regionLayer: async () => null }),
    { noEntity: await shelf.readShelf('', { withEntity: async () => ({}) }), noReaders: await shelf.readShelf(SHOP, null) }
  ],
  convert: [
    refusalOf(() => reporting.convertForReport(summary, terms)),
    refusalOf(() => reporting.convertForReport(summary, Object.assign({}, terms, { to: '' }))),
    refusalOf(() => reporting.convertForReport(summary, Object.assign({}, terms, { as_of: null }))),
    refusalOf(() => reporting.convertForReport(summary, Object.assign({}, terms, { source: '' }))),
    refusalOf(() => reporting.convertForReport(summary, Object.assign({}, terms, { rates: { INR: 1 } }))),
    refusalOf(() => reporting.convertForReport(summary, Object.assign({}, terms, { rates: { USD: 0, INR: 1 } }))),
    refusalOf(() => reporting.convertForReport(summary, Object.assign({}, terms, { rates: { USD: 88.2, EUR: -1 } }))),
    refusalOf(() => reporting.convertForReport(null, { to: 'AUD', as_of: '2026-12-01', source: 'x' })),
    refusalOf(() => reporting.convertForReport(summary))
  ],
  network: [await reporting.reportingCurrencyFor('n1', {}), await reporting.reportingCurrencyFor('', { query: () => 1 }), await reporting.reportingCurrencyFor('n1', { query: () => 1, withEntity: async () => { throw new Error('down'); } })]
});

(async () => {
  const text = JSON.stringify(await answers(), null, 1);
  let checks = 0;
  if (process.argv.includes('--golden-write')) {
    fs.writeFileSync(FIXTURE, text);
    console.log('  recorded ' + text.length + ' bytes');
  } else {
    checks++;
    const same = fs.existsSync(FIXTURE) && fs.readFileSync(FIXTURE, 'utf8') === text;
    console.log((same ? '  ok    ' : '  FAIL  ') + 'readShelf, convertForReport and reportingCurrencyFor answer the recorded bytes (a changed answer or refusal fails closed)');
    if (!same) process.exitCode = 1;
  }
  console.log(checks + ' checks');
})();
