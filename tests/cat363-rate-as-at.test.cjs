'use strict';
// @guard
// CAT-363: which saved version of a shop's tax rate holds on a day; hand figures on 100.00 before tax. Pure: no database, no network.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const rateAsAt = require('../lib/rate-as-at');
const taxShelf = require('../lib/tax-shelf');
const taxLines = require('../lib/tax-lines');

const zone = { country: 'AU', timezone: 'Australia/Sydney' };
const saved = (v, rate, at, from) => ({ v, at, rules: Object.assign({ rate }, from ? { effective_from: from } : {}) });
const total = (history, day) => {
  const held = rateAsAt.inForce(history, day, zone);
  return held ? Math.round(100 * (100 + Number(held.rules.rate))) / 100 : null;
};
let done = 0;
const t = (name, got, want) => {
  assert.deepStrictEqual(got, want, name);
  done++;
  console.log('  ok  ' + name);
};

const D1 = '2026-12-01T01:00:00Z', D2 = '2026-12-02T01:00:00Z', D26 = '2026-12-25T21:00:00Z'; /* 26 Dec in Sydney, still 25 Dec in UTC */
const moved = [saved(1, 10, D1), saved(2, 15, D2, '2027-02-01'), saved(3, 15, D26, '2027-03-01')];
t('15 from 1 Feb moved to 1 Mar: 10 Feb bills 110.00', total(moved, '2027-02-10'), 110);
t('... and 1 Mar bills 115.00', total(moved, '2027-03-01'), 115);
const earlier = [saved(1, 10, D1), saved(2, 15, D2, '2027-02-01'), saved(3, 12, D26, '2027-01-01')];
t('15 from 1 Feb, then 12 from 1 Jan: 31 Dec 110.00', total(earlier, '2026-12-31'), 110);
t('1 Jan 112.00', total(earlier, '2027-01-01'), 112);
t('1 Feb 112.00', total(earlier, '2027-02-01'), 112);
const edited = [saved(1, 10, D1, '2026-07-01'), saved(2, 15, D26, '2026-07-01')];
t('rate edited on 26 Dec, start day left at 1 July: 25 Dec bills 110.00 (the shop day, not UTC)', total(edited, '2026-12-25'), 110);
t('26 Dec bills 115.00', total(edited, '2026-12-26'), 115);
/* a second save with the same rate (the form sends the rules back when only the name changed) does not move the new rate back */
const D27 = '2026-12-26T21:00:00Z', D28 = '2026-12-27T21:00:00Z';
const renamed = edited.concat([saved(3, 15, D27, '2026-07-01'), saved(4, 15, D28, '2026-07-01')]);
t('10 from 1 Jul, 15 saved 26 Dec, then only the name twice: 25 Dec still bills 110.00', total(renamed, '2026-12-25'), 110);
t('... and 26 Dec 115.00', total(renamed, '2026-12-26'), 115);
const noDay = [saved(1, 10, D1), saved(2, 15, D26)];
t('no start day: from the day saved; yesterday stays 110.00', [total(noDay, '2026-12-25'), total(noDay, '2026-12-26')], [110, 115]);
const behind = { country: 'US', timezone: 'America/Los_Angeles' };
t('a shop behind UTC saved on its 25th', rateAsAt.startOf(noDay[1], noDay[0], behind), '2026-12-25');
const withdrawn = [saved(1, 10, D1), saved(2, 15, D2, '2027-01-01'), saved(3, 10, D26)];
t('a later rate withdrawn before its day: the old one stays', total(withdrawn, '2027-01-05'), 110);
t('a new rate made only for a later day has none today', total([saved(1, 15, D26, '2027-01-01')], '2026-12-26'), null);
t('the pending later rate edited, its start kept', total([saved(1, 10, D1), saved(2, 15, D2, '2027-02-01'), saved(3, 16, D26, '2027-02-01')], '2027-02-01'), 116);

/* the shelf: today's rules and a name that says today's figure */
const row = { definition_id: 's1', kind: 'tax', name: 'GST 15%', rules: { rate: 15, effective_from: '2027-01-01' }, history: [saved(1, 10, D1), saved(2, 15, D26, '2027-01-01')] };
const shelf = (day, rows) => taxShelf.shelfFromRows({ defs: { rows: rows || [row] }, items: { rows: [{ item_id: 'p1', item_data: { name: 'Cake', tax_slab: 's1' } }] }, gstn: 'X', zone, face: {}, gov: [], billDay: day });
const today = taxLines.decorate([{ item_id: 'p1', qty: 2, unit_price: 100 }], shelf('2026-12-26'))[0];
t('a door today: 10%, never named "GST 15%"', [today.gst_rate, today.tax_slab_name], [10, 'GST 10%']);
t('a door on 1 Jan: 15%', taxLines.decorate([{ item_id: 'p1' }], shelf('2027-01-01'))[0].gst_rate, 15);
const only = Object.assign({}, row, { history: [saved(1, 15, D26, '2027-01-01')] });
assert.throws(() => taxLines.decorate([{ item_id: 'p1' }], shelf('2026-12-26', [only])), (e) => e.code === rateAsAt.CODE && e.status === 409);
t('a rate with no version today refuses the line in words', 'refused', 'refused');

/* the counter's next rate, carried with today's */
t('the shelf carries today’s rate and the one that takes over', [shelf('2026-12-26').slabs.get('s1').rate, shelf('2026-12-26').slabs.get('s1').next], [10, { effective_from: '2027-01-01', rate: 15, cess: 0 }]);
t('on the start day there is no further one', shelf('2027-01-01').slabs.get('s1').next, undefined);

/* cess: none stated is 0; a figure is read; words that are no number are not known and refuse the bill, never 0 */
const cessRow = (cess) => {
  const version = saved(1, 10, D1);
  if (cess !== undefined) version.rules.cess = cess;
  const later = saved(2, 15, D26, '2027-01-01');
  if (cess !== undefined) later.rules.cess = cess;
  return { definition_id: 's1', kind: 'tax', name: 'GST 10%', rules: later.rules, history: [version, later] };
};
const cessNext = (cess) => shelf('2026-12-26', [cessRow(cess)]).slabs.get('s1').next;
t('a rate that states no cess: cess 0', cessNext(undefined), { effective_from: '2027-01-01', rate: 15, cess: 0 });
t('cess "12" is 12', cessNext('12'), { effective_from: '2027-01-01', rate: 15, cess: 12 });
t('cess "abc" is not known, never 0', cessNext('abc'), { effective_from: '2027-01-01', rate: 15, cess: null, cess_unreadable: true });
const unread = taxLines.decorate([{ item_id: 'p1', qty: 1, unit_price: 100 }], shelf('2026-12-26', [cessRow('abc')]));
t('cess "abc": the line says it could not be read', unread[0].cess_unreadable, true);
const status = require('../lib/tax-line-status');
assert.throws(
  () => status.refuseUnavailable(status.lineTaxStatusOf({ _cb: {}, ItemList: [{ GstRt: 10 }] }, unread), unread, 'invoice'),
  (e) => e.code === 'TAX_LINE_UNAVAILABLE' && e.reason === 'cess_rate_unreadable' && e.status === 422
);
t('cess "abc": the bill is refused', 'refused', 'refused');

/* a note: the bill's rate, never today's; and the day a document is dated */
const note = [{ item_id: 'p1', qty: 1 }];
const billRows = [{ item_id: 'p1', gst_rate: 10 }];
t('a line without a rate reads its bill’s line', rateAsAt.creditLines(note, billRows)[0].gst_rate, 10);
const noteOf = (purpose, lines) => rateAsAt.noteLines(lines, { purpose, business_json: { against: { chit_id: '11111111-1111-4111-8111-111111111111' } }, entity: 'e1', queryAs: async () => ({ rows: [{ lines: billRows }] }) });
const later = async () => {
  t('a credit note reads its bill', (await noteOf('credit_note', note))[0].gst_rate, 10);
  t('a debit note reads it too', (await noteOf('debit_note', note))[0].gst_rate, 10);
  await assert.rejects(() => noteOf('credit_note', [{ name: 'Typed thing', qty: 1 }]), (e) => e.code === rateAsAt.CREDIT_CODE);
  t('a typed line that is not on the bill is refused, never the standard rate', 'refused', 'refused');
  t('an invoice is left alone', (await noteOf('invoice', note))[0].gst_rate, undefined);
  /* one item twice on the bill at two charges: a note line that states no rate cannot say which */
  const twice = (second) => [{ item_id: 'p1', gst_rate: 10 }, Object.assign({ item_id: 'p1' }, second)];
  const asked = (second, typed) => rateAsAt.creditLines(typed || note, twice(second))[0].bill_line;
  t('the same item at 10% and at 0%: neither is taken', asked({ gst_rate: 0 }), undefined);
  t('... at 10% with and without cess: neither', asked({ gst_rate: 10, cess_rate: 12 }), undefined);
  t('... at 10% and as a nil-rated kind: neither', asked({ nil_kind: 'exempt' }), undefined);
  t('... at 10% twice: 10%', Number(rateAsAt.creditLines(note, twice({ gst_rate: '10' }))[0].gst_rate), 10);
  t('... at 10% and a line that says no tax at all: 10%', rateAsAt.creditLines(note, twice({}))[0].gst_rate, 10);
  await assert.rejects(() => rateAsAt.noteLines(note, { purpose: 'credit_note', business_json: { against: { chit_id: '11111111-1111-4111-8111-111111111111' } }, entity: 'e1', queryAs: async () => ({ rows: [{ lines: twice({ gst_rate: 0 }) }] }) }), (e) => e.code === rateAsAt.CREDIT_CODE);
  t('such a note line is refused in words', 'refused', 'refused');
};
t('a bill dated yesterday is judged on its day', rateAsAt.dayOfDocument({ invoice: { DocDtls: { Dt: '25/12/2026' } } }, 'invoice')(zone), '2026-12-25');
t('a counter bill’s billed moment, on the shop’s calendar', rateAsAt.dayOfDocument({ billed_at: '2026-12-25T21:00:00Z' }, 'invoice')(zone), '2026-12-26');

/* guard: a resolver call hands in a day; rate rules are read from the saved versions only where named */
const root = path.join(__dirname, '..');
const sources = ['lib', 'routes'].flatMap((dir) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.js') && !/browser/.test(f)).map((f) => dir + '/' + f));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const dayless = sources.filter((f) => f !== 'lib/tax-slab.js' && f !== 'lib/tax.js').filter((f) => read(f).split(/(?:taxSlab|slab)\.resolve\(/).slice(1).some((call) => !/asOf:/.test(call.slice(0, 320))));
t('every slab resolver call hands in a day', dayless, []);
const WHO_READS_TAX_RULES = {
  'lib/tax-shelf.js': 'the one reader every door uses, through rate-as-at',
  'routes/definitions.js': 'the shelf of rates itself and the takeover, which refuses a rate not yet in force',
  'lib/slab-cites.js': 'counts citers; takeover rewrite is CAT-362',
  'routes/till.js': 'offers and the till rate door',
  'routes/testing.js': 'seeds',
  'lib/books-store.js': 'a books check that counts 0% rates saved without a kind; no rate is put on a document',
  'lib/definitions-guards.js': 'the save check of a rate’s own words; no rate is put on a document'
};
/* guard: every shelf read says the day it judges rates on; these doors have no document date of their own, so today is their document's day */
const NO_DOCUMENT_DAY = {
  'routes/catalogue.js': 'a shop window order is made now',
  'lib/catalogue-view.js': 'the shop window shows today',
  'lib/services.js': 'the service doors take no document date',
  'routes/till.js': 'the counter snapshot, recheck and rate door are about now'
};
const readsWithoutDay = sources.filter((f) => !NO_DOCUMENT_DAY[f] && f !== 'lib/tax-shelf.js').filter((f) => read(f).split(/\.readShelf\(/).slice(1).some((call) => !/\bday:/.test(call.slice(0, 420))));
t('every other shelf read hands in the document’s day', readsWithoutDay, []);
const direct = sources.filter((f) => /kind[^\n]{0,20}'tax'[\s\S]{0,400}definition_version|definition_version[\s\S]{0,400}kind[^\n]{0,20}'tax'/.test(read(f))).filter((f) => !WHO_READS_TAX_RULES[f]);
t('nobody else reads a tax rate’s rules from the definition', direct, []);
later().then(() => console.log(done + ' passed'), (e) => {
  console.error(e);
  process.exitCode = 1;
});
