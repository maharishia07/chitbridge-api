/**
 * tests/acc636-637-seller-day.test.cjs - ACC-636 (the financial year label of an Indian number follows the seller's day on a UTC host) and ACC-637 (a price-change note carries the seller's own day).
 * @type regression
 *
 * HAND (India is UTC+5:30; its year starts 1 April): 31 Mar 23:59 India = 31 Mar 18:29Z -> 25-26 · 1 Apr 00:01 = 18:31Z, 00:30 = 19:00Z, 05:29 = 23:59Z, 05:31 = 1 Apr 00:01Z -> 26-27.
 * Sydney (AEDT, UTC+11): 1 Apr 09:00 = 31 Mar 22:00Z -> dated 1 April. 31 Mar 14:30Z = Sydney 1 Apr 01:30, Perth 31 Mar 22:30.
 * A zone name Intl does not know (Asia/Kolkatta): the note goes out in the country zone, one warning line.
 * Run: node tests/acc636-637-seller-day.test.cjs  (CB_ENGINES_DIR = an engines checkout)
 */
// @guard
'use strict';
process.env.TZ = 'UTC'; /* the host the servers run on */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.DATABASE_URL = '';
const assert = require('assert'),
  fs = require('fs'),
  path = require('path');
require('./support/books-harness.cjs');

let pass = 0;
let fail = 0;
const t = async (name, fn) => {
  try {
    await fn();
    pass++;
    console.log('   ok   ' + name);
  } catch (e) {
    fail++;
    console.log('   FAIL ' + name + '\n          ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n          ') : e));
  }
};

/* the database, in memory: it must be in place before rail-invoice-number is loaded (it takes withEntity at load) */
const db = require('../db');
db.query = async () => ({
  rows: [
    { identity_id: 's1', gstn: '27AAPFU0939F1ZV', display_name: 'Seller', policy_flags: { price_includes_tax: 'no' }, country: 'IN' },
    { identity_id: 'b1', gstn: '27AABCU9603R1ZX', display_name: 'Buyer', policy_flags: {}, country: 'IN' }
  ]
});
const held = []; /* earlier documents of the seller: { number, at } */
const asked = []; /* every duplicate read's parameters */
const counter = { next: 1 };
const handle = {
  query: async (sql, args) => {
    if (/FROM chit_header/.test(sql) && /created_at >=/.test(sql)) {
      asked.push(args);
      return { rows: held.filter((d) => d.number === args[2] && Date.parse(d.at) >= Date.parse(args[3])).map(() => ({ chit_id: 'old' })) };
    }
    if (/books_counter/.test(sql)) return /^UPDATE/.test(sql) ? { rows: [] } : { rows: [{ n: counter.next++ }] };
    return { rows: [] };
  }
};
Object.defineProperty(db, 'withEntity', { value: async (entity, fn) => fn(handle), configurable: true, writable: true });
require('../lib/country-setup').registrationOfShop = async () => 'regular';

const log = require('../lib/logger');
const warnings = [];
const realWarn = log.warn;
log.warn = (...args) => {
  warnings.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  return realWarn && realWarn.apply(log, args);
};
const clock = require('../lib/shop-clock');
const sendMoney = require('../lib/send-money');
const priceNote = require('../lib/price-note');
const rail = require('../lib/rail-invoice-number');
const keyed = require('../lib/books-invoice-number');

const at = (iso) => new Date(iso);
const INDIA = [
  ['31 March 23:59', '2026-03-31T18:29:00Z', '25-26', '2026-03-31'],
  ['1 April 00:01', '2026-03-31T18:31:00Z', '26-27', '2026-04-01'],
  ['1 April 00:30', '2026-03-31T19:00:00Z', '26-27', '2026-04-01'],
  ['1 April 05:29', '2026-03-31T23:59:00Z', '26-27', '2026-04-01'],
  ['1 April 05:31', '2026-04-01T00:01:00Z', '26-27', '2026-04-01']
];

const line = (name, quantity, price) => ({ particulars: name, quantity, unit: 'pc', price, total: quantity * price, list_price: price, gst_rate: 18 });
let proposals = 0;
/** one price-change note through issue(): what the send got */
async function note({ country = 'IN', timezone, when, to = 1100, priceNoteModule = priceNote }) {
  const kept = [];
  priceNoteModule.useSender(async (issuer, body) => {
    kept.push(body);
    return { ok: true, status: 200, body: { chit_id: 'n' + kept.length } };
  });
  const lines = [line('Pump', 1, 1000)];
  const edits = [{ line_index: 0, line: line('Pump', 1, to) }];
  const copy = { lines, live: lines.map((l) => ({ live: l, original: l })) };
  const delta = priceNoteModule.deltaOf(copy, edits);
  const invoice = await sendMoney.invoiceOfLines({ lines: delta.lines, sellerId: 's1', buyerId: 'b1', business_json: {}, currency_code: 'INR' });
  const args = {
    issuer: 's1',
    buyer: 'b1',
    chit_id: 'orig-1',
    row: { proposal_id: 'p-' + ++proposals, edits, invoice, currency: 'INR' },
    copy,
    original: { bill_no: 'INV-7', billed_at: '2025-06-01T00:00:00Z' },
    issuerBridge: 'CBSEL00001',
    country,
    seller: timezone === undefined ? undefined : { country, timezone }
  };
  if (when) clock.set(when);
  try {
    await priceNoteModule.issue(args);
  } finally {
    if (when) clock.reset();
  }
  assert.strictEqual(kept.length, 1, 'one note was sent');
  return { number: kept[0].business_json.printed_as, date: String(kept[0].business_json.invoice.DocDtls.Dt).slice(0, 10), purpose: kept[0].purpose };
}

(async () => {
  console.log('\n== ACC-636 · the year of an Indian number on a UTC host ==\n');
  await t('the host of this run is on UTC', async () => assert.strictEqual(new Date().getTimezoneOffset(), 0));
  for (const [name, instant, year, day] of INDIA) {
    await t('invoice, credit note and debit note numbered at ' + name + ' India carry ' + year, async () => {
      const numbers = [['invoice', ''], ['credit_note', 'CN'], ['debit_note', 'DN']].map(([purpose, prefix]) => priceNote.numberOf({ country: 'IN', purpose, prefix, sequence: 1, at: at(instant) }));
      assert.deepStrictEqual(numbers, [year + '/0001', 'CN/' + year + '/0001', 'DN/' + year + '/0001']);
    });
    await t('a price change issued at ' + name + ' India: the debit note and the credit note carry ' + year + ' and are dated ' + day, async () => {
      const raise = await note({ when: instant });
      const lower = await note({ when: instant, to: 900 });
      assert.deepStrictEqual([raise.purpose, lower.purpose], ['debit_note', 'credit_note']);
      assert.ok(raise.number.startsWith('DN/' + year + '/'), raise.number);
      assert.ok(lower.number.startsWith('CN/' + year + '/'), lower.number);
      assert.deepStrictEqual([raise.date, lower.date], [day, day]);
    });
  }
  await t('a country without a year label (AU) prints the same number on both sides of its year turn', async () => {
    const numbers = ['2026-06-30T13:59:00Z', '2026-06-30T14:01:00Z'].map((i) => priceNote.numberOf({ country: 'AU', purpose: 'invoice', prefix: '', sequence: 7, at: at(i) }));
    assert.deepStrictEqual(numbers, ['0007', '0007']);
  });
  await t('the duplicate read starts at India midnight: a document of 1 April 00:10 India (31 Mar 18:40Z) is seen, one of 31 March 23:50 India is not', async () => {
    held.length = 0;
    asked.length = 0;
    held.push({ number: '26-27/0001', at: '2026-03-31T18:40:00Z' }, { number: '26-27/0002', at: '2026-03-31T18:20:00Z' });
    assert.ok(await rail.duplicateIn('s1', 'invoice', '26-27/0001', '2026-04-01', 'r1', 'IN'), 'the document of 00:10 is seen');
    assert.strictEqual(await rail.duplicateIn('s1', 'invoice', '26-27/0002', '2026-04-01', 'r1', 'IN'), null, 'the document of the year before is not');
    assert.strictEqual(asked[0][3], '2026-03-31T18:30:00.000Z');
  });
  await t('door 1, a keyed invoice: heldAlready hands the country on; a note with no country reads from the bare day', async () => {
    const store = require('../lib/books-store');
    const real = store.saleNumberHeld;
    store.saleNumberHeld = async () => false;
    try {
      asked.length = 0;
      await keyed.heldAlready(handle, 's1', { ev: { date: '2026-04-05' }, numbering: { country: 'IN', source_ref: 'r2' } }, 'X');
      await keyed.heldAlready(handle, 's1', { ev: { date: '2026-04-05' }, numbering: { source_ref: 'r3' } }, 'X');
      assert.strictEqual(asked[0][3], '2026-03-31T18:30:00.000Z', 'India: its own midnight');
      assert.strictEqual(asked[1][3], '2026-01-01', 'no country: the bare day of the default year start (UTC midnight), no throw');
    } finally {
      store.saleNumberHeld = real;
    }
  });
  await t('door 2, the rail number: a missing country still reads (from the bare day), never throws', async () => {
    asked.length = 0;
    held.length = 0;
    for (const country of [undefined, null, '']) await rail.duplicateIn('s1', 'invoice', 'X', '2026-04-01', 'r4', country);
    assert.deepStrictEqual(asked.map((a) => a[3]), ['2026-04-01', '2026-04-01', '2026-04-01']);
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'rail-invoice-number.js'), 'utf8');
    assert.strictEqual((source.match(/await lookup\([^;]*(clientRef|sendState\.client_ref), zone \|\| country\)/g) || []).length, 2, 'both callers of the duplicate read pass the seller zone, else the country');
  });
  /* HAND: 30 June 14:30Z is 1 July 00:30 in Sydney (UTC+10) and 30 June 22:30 in Perth (UTC+8). The year starts 1 July: Sydney is in the year from 2026-07-01 (= 30 June 14:00Z), Perth still in the year from 2025-07-01 (= 30 June 2025 16:00Z) */
  await t('the rail number step: a Perth seller beside a Sydney seller is each judged from their own year start; a typo zone reads the country zone', async () => {
    const HOOKS = { DOCUMENTS: { invoice: { prefix: 'INV' } }, nextSequence: async () => 7, numberOf: ({ prefix, sequence }) => prefix + '-' + sequence, giveBackNumber: async () => {} };
    const seen = [];
    const run = async (zoneName) => {
      const req = { body: { purpose: 'invoice', business_json: { till: { id: 'BANK' }, bank_line: 'bank:a1b2c3d4e5f60718293a4b5c-4', customer: { party_id: 'p1' } } } };
      const step = rail.railNumberStep(async () => 'AU', async (...args) => void seen.push(args), HOOKS, async () => null, async () => zoneName);
      await step({ sender_id: 's1', client_ref: 'r5' }, req, { locals: {}, once() {} });
      return seen[seen.length - 1];
    };
    clock.set('2026-06-30T14:30:00Z');
    try {
      const sydney = await run('Australia/Sydney');
      const perth = await run('Australia/Perth');
      assert.deepStrictEqual([sydney[3], sydney[5]], ['2026-07-01', 'Australia/Sydney']);
      assert.deepStrictEqual([perth[3], perth[5]], ['2025-07-01', 'Australia/Perth']);
      asked.length = 0;
      await rail.duplicateIn(...sydney);
      await rail.duplicateIn(...perth);
      assert.deepStrictEqual(asked.map((a) => a[3]), ['2026-06-30T14:00:00.000Z', '2025-06-30T16:00:00.000Z']);
      const typo = await run('Australia/Pert');
      assert.strictEqual(typo[5], 'AU', 'an unknown zone name falls back to the country');
    } finally {
      clock.reset();
    }
  });

  console.log('\n== ACC-637 · the date on a note from a price change ==\n');
  await t('Sydney, 1 April 09:00 (31 March 22:00Z): the note is dated 1 April, not the UTC day', async () => {
    const n = await note({ timezone: 'Australia/Sydney', when: '2026-03-31T22:00:00Z' });
    assert.strictEqual(n.date, '2026-04-01');
  });
  await t('one instant, two sellers (31 March 14:30Z): Sydney is already on 1 April, Perth still on 31 March', async () => {
    const sydney = await note({ timezone: 'Australia/Sydney', when: '2026-03-31T14:30:00Z' });
    const perth = await note({ timezone: 'Australia/Perth', when: '2026-03-31T14:30:00Z' });
    assert.deepStrictEqual([sydney.date, perth.date], ['2026-04-01', '2026-03-31']);
  });
  await t('number and date come from ONE moment: a clock that steps over the year between two reads changes neither', async () => {
    const real = clock.now;
    let reads = 0;
    clock.now = () => at(reads++ === 0 ? '2026-03-31T18:29:59Z' : '2026-03-31T18:30:01Z');
    try {
      const n = await note({});
      assert.deepStrictEqual([n.number.slice(0, 8), n.date], ['DN/25-26', '2026-03-31']);
    } finally {
      clock.now = real;
    }
  });
  await t('a backdated typed (keyed) invoice keeps the label of its own day: 31 March -> 25-26, 1 April -> 26-27, whatever the clock says', async () => {
    const store = require('../lib/books-store');
    const lock = require('../lib/xact-lock');
    const real = { held: store.saleNumberHeld, bySource: store.entryBySource, lock: lock.lockKeys };
    store.saleNumberHeld = async () => false;
    store.entryBySource = async () => null;
    lock.lockKeys = async () => {};
    clock.set('2027-05-05T00:00:00Z');
    held.length = 0;
    try {
      const numbers = [];
      for (const day of ['2026-03-31', '2026-04-01']) {
        const built = { ev: { date: day, narration: 'Invoice to customer' }, numbering: { country: 'IN', source_ref: 'ev:sale_invoice:' + day } };
        await keyed.beforePost('s1', built)(handle);
        numbers.push(built.ev.doc_ref.slice(0, 5));
      }
      assert.deepStrictEqual(numbers, ['25-26', '26-27']);
    } finally {
      clock.reset();
      store.saleNumberHeld = real.held;
      store.entryBySource = real.bySource;
      lock.lockKeys = real.lock;
    }
  });

  console.log('\n== a zone name with a typo ==\n');
  await t('Asia/Kolkatta at 1 April 2027 00:30 India: the note goes out, 27-28, dated 1 April, exactly one warning line about the zone', async () => {
    warnings.length = 0;
    const n = await note({ timezone: 'Asia/Kolkatta', when: '2027-03-31T19:00:00Z' });
    assert.ok(n.number.startsWith('DN/27-28/'), n.number);
    assert.strictEqual(n.date, '2027-04-01');
    const about = warnings.filter((w) => /time zone/.test(w));
    assert.strictEqual(about.length, 1, warnings.join(' || '));
    assert.ok(/Kolkatta/.test(about[0]), about[0]);
  });
  await t('a known zone warns nothing', async () => {
    warnings.length = 0;
    await note({ timezone: 'Asia/Kolkata', when: '2027-03-31T19:00:00Z' });
    assert.strictEqual(warnings.filter((w) => /time zone/.test(w)).length, 0, warnings.join(' || '));
  });

  console.log('\n== the guard ==\n');
  await t('the document number is composed in ONE place (price-note.numberOf) and that call passes timeZone', async () => {
    const root = path.join(__dirname, '..');
    const calls = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = dir + '/' + e.name;
        if (e.isDirectory()) walk(rel);
        else if (/\.(c|m)?js$/.test(e.name) && rel !== 'lib/docnumber.js') {
          fs.readFileSync(path.join(root, rel), 'utf8')
            .split('\n')
            .forEach((text) => {
              if (/docnumber[\w.)'\]]*\.compose\(|[^.\w]compose\(\{ country/.test(text)) calls.push({ rel, text });
            });
        }
      }
    };
    walk('lib');
    walk('routes');
    assert.deepStrictEqual(calls.map((c) => c.rel), ['lib/price-note.js'], calls.map((c) => c.rel).join(', '));
    assert.ok(/timeZone/.test(calls[0].text), calls[0].text.slice(0, 200));
    assert.ok(/function numberOf\(/.test(fs.readFileSync(path.join(root, 'lib', 'price-note.js'), 'utf8').split('docnumber.compose(')[0].split('\nfunction ').slice(-1).map((s) => 'function ' + s)[0]), 'the call sits in numberOf');
  });

  console.log('\nacc636-637-seller-day: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0; /* not exit(): output on a pipe is not cut */
})();
