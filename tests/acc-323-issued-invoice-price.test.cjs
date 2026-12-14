// @guard
/**
 * tests/acc-323-issued-invoice-price.test.cjs — ACC-323: an ISSUED invoice cannot be repriced from the catalogue (lib/reprice → lib/invoice-issued).
 *
 * Hand figures (the same as the real-Postgres twin tests/acc-323-issued-invoice-price.realstack.cjs): the invoice was issued at 10.00, the catalogue now says 18.00.
 *   I  issued (a books entry): reprice.plan (the preview) and reprice.apply both throw 409 INVOICE_MONEY_LOCKED before any line is read or written
 *   N  not issued (a sent order whose carried figures are the engine's, a quote, a pro-forma, a draft): the guard lets the call through to the lines, exactly as before
 *   S  the answer: faultOf turns the refusal into the same problem the amend door gives (409, code INVOICE_MONEY_LOCKED, the registered sentence)
 *   C  the contract row of POST /:chit_id/reprice declares the 409
 *
 * Offline, no database. Run on CI / a SIT box only. CARD 01-rail-core-the-chit/amend-reprice-costs
 */
'use strict';
const assert = require('assert');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const root = (p) => path.join(__dirname, '..', p);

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

let HEADER = null;
const db = { query: async (sql) => ({ rows: /AS has_invoice/.test(String(sql)) && HEADER ? [HEADER] : [] }) };
const stub = (file, exp) => {
  const id = require.resolve(root(file));
  require.cache[id] = { id, filename: id, loaded: true, exports: exp };
};
stub('db/index.js', { query: db.query, pool: { query: db.query }, withEntity: async (id, fn) => fn(db), onEntity: async (id, d, fn) => fn(d || db) });
require(root('lib/schema')).hasTable = async () => true;
const amend = require(root('lib/amend'));
let READS = 0;
amend.readLines = async () => { READS++; return null; }; /* a copy with no line rows: plan stops there with 503, proof the guard let the call through */
amend.record = async () => { throw new Error('amend.record must not be reached'); };
const reprice = require(root('lib/reprice'));
const { faultOf } = require(root('lib/chits-contract'));
const SENTENCE = 'This bill is already invoiced. A change in price needs a credit or debit note. Propose the change; the note is issued when the other side accepts.';
const row = (o) => Object.assign({ has_invoice: false, frozen_at: null, document: null, posted: false, deal_type: null }, o);
const isRefusal = (e) => e.status === 409 && e.code === 'INVOICE_MONEY_LOCKED' && e.message === SENTENCE;

(async () => {
  console.log('\n== I · an issued invoice is refused, preview and apply ==\n');
  HEADER = row({ posted: true });
  READS = 0;
  await t('the preview (plan) on a posted invoice: 409 INVOICE_MONEY_LOCKED, no line read', async () => {
    await assert.rejects(reprice.plan('e1', 'c1', {}), isRefusal);
    assert.strictEqual(READS, 0);
  });
  await t('apply on a posted invoice: the same 409, nothing recorded', () => assert.rejects(reprice.apply('e1', 'c1', {}, {}), isRefusal));
  await t('a carried tax invoice, and a frozen one, are refused too (the other two markers of the one reader)', async () => {
    HEADER = row({ has_invoice: true, document: 'tax_invoice' });
    await assert.rejects(reprice.plan('e1', 'c1', {}), isRefusal);
    HEADER = row({ has_invoice: true, frozen_at: '2026-12-01' });
    await assert.rejects(reprice.plan('e1', 'c1', {}), isRefusal);
  });

  await t('an order the books HAVE posted is issued; the amend/round reader still reads a sent order as before (the order flag is reprice-only)', async () => {
    HEADER = row({ posted: true, purpose: 'order' });
    await assert.rejects(reprice.plan('e1', 'c1', {}), isRefusal);
    const reader = require(root('lib/invoice-issued'));
    assert.strictEqual(reader.isIssuedRow(row({ has_invoice: true, purpose: 'order' })), true);
    assert.strictEqual(reader.isIssuedRow(row({ has_invoice: true, purpose: 'order' }), true), false);
  });

  console.log('\n== N · what is no issued invoice still reprices ==\n');
  for (const [what, header] of [['an order with no invoice', row({})], ['a quotation', row({ has_invoice: true, document: 'quotation' })], ['a pro-forma', row({ has_invoice: true, document: 'pro_forma' })], ['a SENT ORDER carrying the engine figures (purpose order)', row({ has_invoice: true, purpose: 'order' })], ['an ask for a quote', row({ has_invoice: true, deal_type: 'rfq' })], ['a copy the shop cannot read (no row)', null]]) {
    await t(what + ': the guard lets plan through to the lines', async () => {
      HEADER = header;
      READS = 0;
      await assert.rejects(reprice.plan('e1', 'c1', {}), (e) => e.status === 503);
      assert.strictEqual(READS, 1);
    });
  }

  console.log('\n== S · the answer is the amend door\'s answer ==\n');
  await t('faultOf gives 409, code INVOICE_MONEY_LOCKED, the registered sentence, at most 30 words', async () => {
    HEADER = row({ posted: true });
    const err = await reprice.plan('e1', 'c1', {}).catch((e) => e);
    const spec = faultOf(err, { id: 'r1', path: '/x' }, 'Reprice failed', { words: true });
    assert.strictEqual(spec.status, 409);
    assert.strictEqual(spec.code, 'INVOICE_MONEY_LOCKED');
    assert.strictEqual(spec.detail, SENTENCE);
    assert.ok(SENTENCE.split(/\s+/).length <= 30);
    assert.strictEqual(spec.legacy.message, SENTENCE);
  });

  console.log('\n== A · the chit answer says it (actions.reprice) ==\n');
  const issuedMod = require(root('lib/invoice-issued'));
  const may = (facts) => issuedMod.withReprice({ amend: { ok: true } }, facts).reprice;
  await t('an issued invoice (posted): ok false, why invoice_issued, the code and the registered sentence', () => assert.deepStrictEqual(may(row({ posted: true, purpose: 'invoice' })), { ok: false, why: 'invoice_issued', code: 'INVOICE_MONEY_LOCKED', say: SENTENCE }));
  await t('the received copy of an invoice (a carried tax invoice on the buyer copy): the same refusal', () => assert.strictEqual(may(row({ has_invoice: true, document: 'tax_invoice', purpose: 'invoice' })).ok, false));
  await t('an order sent (carried engine figures): ok true; a draft (no invoice, no books): ok true', () => {
    assert.deepStrictEqual(may(row({ has_invoice: true, purpose: 'order' })), { ok: true });
    assert.deepStrictEqual(may(row({ purpose: 'invoice' })), { ok: true });
  });
  await t('a seat the rail does not let amend (viewer, commenter) gets the amend refusal as reprice, before the invoice is looked at', () => {
    const viewer = { amend: { ok: false, why: 'read_only' } };
    assert.deepStrictEqual(issuedMod.withReprice(viewer, row({ posted: true })).reprice, { ok: false, why: 'read_only' });
    assert.deepStrictEqual(issuedMod.withReprice(viewer, row({})).reprice, { ok: false, why: 'read_only' });
  });
  await t('no facts (the fallback path): no claim, the actions come back as they were; the other actions are kept', () => {
    assert.deepStrictEqual(issuedMod.withReprice({ amend: { ok: true } }, null), { amend: { ok: true } });
    assert.deepStrictEqual(issuedMod.withReprice({ amend: { ok: true } }, row({})).amend, { ok: true });
  });
  await t('the verdict and the door cannot drift: the door refuses exactly when the answer says ok false (same isIssuedRow, order flag on)', async () => {
    for (const facts of [row({ posted: true }), row({ has_invoice: true, purpose: 'order' }), row({ has_invoice: true, document: 'quotation' }), row({})]) {
      HEADER = facts;
      const refused = await reprice.plan('e1', 'c1', {}).then(() => false, (e) => e.code === 'INVOICE_MONEY_LOCKED');
      assert.strictEqual(refused, may(facts).ok === false);
    }
  });

  console.log('\n== C · the contract ==\n');
  await t('POST /:chit_id/reprice declares the 409 inline, as amend does', () => {
    const src = require('fs').readFileSync(root('lib/chits-contract.js'), 'utf8');
    const line = src.split('\n').find((l) => l.includes("'POST /:chit_id/reprice'"));
    assert.ok(/inline: \[409\]/.test(line), 'reprice row has no inline 409');
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
