// @guard
/**
 * guard-only-lib-load-1221.test.cjs — T1: five api libs whose only linked checks read their TEXT, now REQUIRED and CALLED (21 Dec 2026, cov-guardonly-1221)
 * OWNS      a call of each lib with its neighbours (db, logger, capture, events, bank-rec-log, platformroot) stubbed in require.cache and a hand-worked answer each:
 *           books-store-late (the late tax entries read), books-store-start (the books-start SQL and its gate facts), chit-proposal-money (the refusals of a round's money),
 *           autoraise (a capture raised with nobody present: the token, the send, the receipt), rootlink (a new shop linked to the root, only when it is a customer).
 * CALLED BY scripts/guards.cjs (the // @guard marker above) · the api CI run; toolset/coverage runrec credits the tested column for a module a passing run executed.
 * RULE      no database, no network, no clock: every expected value is a literal worked by hand, never what the lib printed.
 * CARD      14-accounting/README
 */
'use strict';
process.env.JWT_SECRET = 'unit-secret';
process.env.CB_SELF_URL = 'http://loop.test';
const path = require('path');
const assert = require('assert');
const jwt = require('jsonwebtoken');
const ROOT = path.join(__dirname, '..');
const stub = (rel, exported) => { const file = require.resolve(path.join(ROOT, rel)); require.cache[file] = { id: file, filename: file, loaded: true, exports: exported }; };
const lib = (name) => require(path.join(ROOT, 'lib', name));
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('   ok   ' + name); };
const refused = (fn) => { try { fn(); } catch (e) { return e; } return null; };

(async () => {
  await ok('books-store-late: the window, the close time and both role lists go to the one query, and its rows are carried unchanged', async () => {
    const seen = [];
    const db = { query: async (sql, params) => { seen.push([sql, params]); return { rows: [{ entry_id: 'e1', dr_minor: '0', cr_minor: '1000' }] }; } };
    const rows = await lib('books-store-late').lateTaxEntries(db, 'ent-1', '2026-10-01', '2026-12-31', '2026-12-31T10:00:00Z', ['gst_collected'], ['bank', 'tax_payable']);
    assert.deepStrictEqual(rows, [{ entry_id: 'e1', dr_minor: '0', cr_minor: '1000' }]);
    assert.deepStrictEqual(seen[0][1], ['ent-1', '2026-10-01', '2026-12-31', '2026-12-31T10:00:00Z', ['gst_collected'], ['bank', 'tax_payable']]);
    assert.ok(/h\.created_at > \$4::timestamptz/.test(seen[0][0]) && /is_opening IS NOT TRUE/.test(seen[0][0]) && /HAVING bool_or\(role = ANY\(\$5::text\[\]\)\) AND NOT bool_and\(role = ANY\(\$6::text\[\]\)\)/.test(seen[0][0]));
  });

  await ok('books-store-start: the one purpose filter names the chits that reach the ledger; the gate facts are the four counts and the sign-offs', async () => {
    const calls = [];
    stub('db', { trySavepoint: async (db, fn, dflt) => { try { return await fn(); } catch (e) { return dflt; } } });
    stub('lib/bank-rec-log', { signedBefore: async (db, e, day) => { calls.push(['signedBefore', e, day]); return 3; } });
    const mod = lib('books-store-start');
    for (const word of ["'invoice'", "'credit_note'", "'debit_note'", "'expense'", "'income'", "'payment_received'", "'bill_no'"]) assert.ok(mod.POSTING_CHIT_SQL.includes(word), word);
    const queries = [];
    const db = {
      query: async (sql, params) => {
        queries.push([sql, params]);
        if (sql.includes('FROM chit_header')) return { rows: [{ n: 4 }] };
        if (sql.includes('FROM journal_entry')) return { rows: [{ inside: 2, opening: 1 }] };
        if (sql.includes('FROM fiscal_period')) return { rows: [{ n: 5 }] };
        return { rows: [] };
      }
    };
    await mod.startFacts.keepLiveFrom(db, 'ent-1', '2026-07-01T00:00:00Z');
    assert.deepStrictEqual(queries[0][1], ['ent-1', '2026-07-01T00:00:00Z']);
    assert.ok(queries[0][0].includes('COALESCE(live_from, $2::timestamptz)'));
    const facts = await mod.startFacts.emptyFacts(db, 'ent-1', '2026-07-01T00:00:00Z', '2026-12-01T00:00:00Z', '2026-07-01', '2026-10-01');
    assert.deepStrictEqual(facts, { chits: 4, entries_in_window: 2, opening: 1, closed: 5, signed_off: 3 });
    assert.deepStrictEqual(queries[1][1], ['ent-1', '2026-07-01T00:00:00Z', '2026-12-01T00:00:00Z']);
    assert.ok(queries[1][0].includes(mod.POSTING_CHIT_SQL) && queries[1][0].includes("h.role <> 'Draft'"));
    assert.deepStrictEqual(queries[2][1], ['ent-1', '2026-07-01', '2026-10-01']);
    assert.deepStrictEqual(calls, [['signedBefore', 'ent-1', '2026-10-01']]);
  });

  await ok('chit-proposal-money: a price or quantity below zero is no offer; past the widest the chit columns hold is a refusal in words; a peer total must be a non-negative number', async () => {
    const m = lib('chit-proposal-money');
    for (const [price, qty] of [[-1, 2], [5, -0.5]]) {
      const e = refused(() => m.refuseLine(price, qty));
      assert.deepStrictEqual([e.status, e.code, e.refused, e.message], [400, 'PROPOSAL_BAD', true, 'A price and a quantity cannot be below zero.']);
    }
    assert.strictEqual(refused(() => m.refuseLine(10.5, 2)), null);
    assert.strictEqual(refused(() => m.refuseLine(0, 0)), null);
    /* price is numeric(18,2): below 10^16; quantity numeric(18,3): below 10^15 */
    const price = refused(() => m.refuseLine(1e16, 1));
    assert.deepStrictEqual([price.code, price.body.field, price.body.max], ['CHIT_AMOUNT_TOO_LARGE', 'price', '9999999999999999.99']);
    const qty = refused(() => m.refuseLine(1, 1e15));
    assert.deepStrictEqual([qty.code, qty.body.field, qty.body.max], ['CHIT_AMOUNT_TOO_LARGE', 'quantity', '999999999999999.999']);
    for (const bad of [[], 'x']) assert.strictEqual(refused(() => m.refusePeerMoney({ invoice: bad })).message, 'The invoice on that round is not in a form we can keep, so it was not saved.');
    for (const total of ['abc', -1]) {
      const e = refused(() => m.refusePeerMoney({ summary: { total_value: total } }));
      assert.deepStrictEqual([e.status, e.code, e.message], [400, 'PROPOSAL_BAD', 'The total on that round is not a number we can keep, so it was not saved.']);
    }
    /* total is numeric(15,2): below 10^13, said with the round's currency beside it */
    const over = refused(() => m.refusePeerMoney({ summary: { total_value: 1e13 }, currency_code: 'AUD' }));
    assert.deepStrictEqual([over.code, over.body.field, over.body.max, over.body.currency_code], ['CHIT_AMOUNT_TOO_LARGE', 'total', '9999999999999.99', 'AUD']);
    assert.strictEqual(refused(() => m.refusePeerMoney({ invoice: { a: 1 }, summary: { total_value: '12.50' } })), null);
    assert.strictEqual(refused(() => m.refusePeerMoney({})), null);
  });

  await ok('rootlink: no root, no entity, the root itself and anything not a customer are skipped and SAY why; a customer gets its two rows', async () => {
    const warned = [], runs = [];
    let kind = 'customer', root = 'root-1', failOn = null, kindFails = false;
    stub('lib/logger', { warn: (msg) => warned.push(msg), info() {}, orElse: (m, v) => () => v, fellBack() {} });
    stub('lib/platformroot', { root: () => root, isRoot: (id) => id === 'root-1' });
    stub('db', {
      withEntity: async (entity, fn) => {
        const db = { query: async (sql, params) => {
          if (sql.includes('entity_kind')) { if (kindFails) throw new Error('db down'); return { rows: [{ entity_kind: kind }] }; }
          const table = sql.includes('customer_list') ? 'customer_list' : 'supplier_list';
          if (failOn === table) throw new Error(table + ' down');
          runs.push([entity, table, params]);
          return { rows: [] };
        } };
        return fn(db);
      }
    });
    const link = lib('rootlink');
    root = null;
    assert.deepStrictEqual(await link.connect('shop-1'), { linked: false, reason: 'no root configured' });
    root = 'root-1';
    assert.deepStrictEqual(await link.connect(''), { linked: false, reason: 'no entity' });
    assert.deepStrictEqual(await link.connect('root-1'), { linked: false, reason: 'the root is not its own customer' });
    kind = 'fixture';
    assert.deepStrictEqual(await link.connect('shop-1'), { linked: false, reason: 'not a customer (fixture)' });
    kind = null;
    assert.deepStrictEqual(await link.connect('shop-1'), { linked: false, reason: 'not a customer (null)' });
    kindFails = true;
    assert.deepStrictEqual(await link.connect('shop-1', 'r1'), { linked: false, reason: 'entity_kind unreadable' });
    assert.deepStrictEqual(warned, ['root link: could not read entity_kind, not linking']);
    assert.strictEqual(runs.length, 0);
    kindFails = false; kind = 'customer'; warned.length = 0;
    /* the customer row lands in the ROOT's entity, the supplier row in the SHOP's: two writes, not one */
    assert.deepStrictEqual(await link.connect('shop-1'), { linked: true, customer: true, supplier: true });
    assert.deepStrictEqual(runs, [['root-1', 'customer_list', ['root-1', 'shop-1']], ['shop-1', 'supplier_list', ['shop-1', 'root-1']]]);
    /* one failing leaves a partial link, reported separately, and the registration still goes on */
    failOn = 'supplier_list';
    assert.deepStrictEqual(await link.connect('shop-2'), { linked: false, customer: true, supplier: false });
    assert.deepStrictEqual(warned, ['root link: supplier row not written']);
    failOn = 'customer_list'; warned.length = 0;
    assert.deepStrictEqual(await link.connect('shop-3'), { linked: false, customer: false, supplier: true });
    assert.deepStrictEqual(warned, ['root link: customer row not written']);
  });

  await ok('autoraise: sendAs and run mint a 60-second machine token for an ACTIVE entity only, post over loopback, keep the receipt and the original, and never throw', async () => {
    const fetched = [], converted = [], bells = [];
    let active = true, captureFails = null, raiseFails = false, reply = { ok: true, status: 200, body: { chit_id: 'c1' } }, fetchThrows = false;
    stub('db', { query: async (sql, params) => (active && params[0] === 'ent-1' ? { rows: [{ identity_id: 'ent-1', bridge_id: 'b1', display_name: 'Corner Hardware', email: 'shop@example.com' }] } : { rows: [] }) });
    stub('lib/logger', { info() {}, warn() {}, orElse: (m, v) => () => v, fellBack() {} });
    stub('lib/events', { emit: (ids, ev) => bells.push([ids, ev]) });
    stub('lib/capture', {
      structureCapture: async () => { if (captureFails) throw new Error(captureFails); },
      raisePayload: async () => { if (raiseFails) throw new Error('409'); return { recipients: ['r'], subject: 'Order', line_items: [{ name: 'Nails' }], purpose: 'inquiry', business_json: { unverified: true }, self_copy: true, original: { text: 'two boxes of nails' } }; },
      markConverted: async (e, cap, chit) => converted.push([e, cap, chit])
    });
    global.fetch = async (url, init) => {
      fetched.push([url, init]);
      if (fetchThrows) throw new Error('refused to connect');
      return { ok: reply.ok, status: reply.status, json: async () => reply.body };
    };
    const raise = lib('autoraise');
    /* sendAs: no credential for an entity that is not active */
    assert.deepStrictEqual(await raise.sendAs('ent-9', {}), { ok: false, status: 0, body: null, reason: 'no-token' });
    assert.strictEqual(fetched.length, 0);
    const sent = await raise.sendAs('ent-1', { subject: 'Hi' }, { idempotency_key: 'k'.repeat(200) });
    assert.deepStrictEqual([sent.ok, sent.status, sent.body.chit_id, sent.reason], [true, 200, 'c1', null]);
    assert.strictEqual(fetched[0][0], 'http://loop.test/api/chits/send');
    assert.strictEqual(fetched[0][1].headers['Idempotency-Key'].length, 120);
    assert.deepStrictEqual(JSON.parse(fetched[0][1].body), { subject: 'Hi' });
    const token = jwt.verify(fetched[0][1].headers.Authorization.replace('Bearer ', ''), 'unit-secret');
    assert.deepStrictEqual([token.identity_id, token.identity_type, token.auto, token.kind, token.exp - token.iat], ['ent-1', 'entity', true, 'auto', 60]);
    reply = { ok: false, status: 409, body: { error: 'x' } };
    const refusedSend = await raise.sendAs('ent-1', {});
    assert.deepStrictEqual([refusedSend.ok, refusedSend.status, refusedSend.reason], [false, 409, 'send-failed']);
    fetchThrows = true;
    const down = await raise.sendAs('ent-1', {});
    assert.deepStrictEqual([down.ok, down.reason, down.error], [false, 'send-error', 'refused to connect']);
    fetchThrows = false;
    /* run: a message it cannot read, or that has no lines, is left in intake */
    captureFails = 'no words';
    assert.deepStrictEqual(await raise.run('ent-1', 'cap-1'), { ok: false, reason: 'unreadable' });
    captureFails = null; raiseFails = true;
    assert.deepStrictEqual(await raise.run('ent-1', 'cap-1'), { ok: false, reason: 'no-lines' });
    raiseFails = false; active = false;
    assert.deepStrictEqual(await raise.run('ent-1', 'cap-1'), { ok: false, reason: 'no-token' });
    active = true; fetched.length = 0;
    /* the good run: the chit is sent as the payload says, the receipt is kept, the bell rings, the original rides along as base64 evidence */
    reply = { ok: true, status: 200, body: { chit_id: 'c1' } };
    assert.deepStrictEqual(await raise.run('ent-1', 'cap-1'), { ok: true, chit_id: 'c1' });
    assert.deepStrictEqual(JSON.parse(fetched[0][1].body), { recipients: ['r'], subject: 'Order', line_items: [{ name: 'Nails' }], purpose: 'inquiry', business_json: { unverified: true }, self_copy: true });
    assert.deepStrictEqual(converted, [['ent-1', 'cap-1', 'c1']]);
    assert.deepStrictEqual(bells, [[['ent-1'], { kind: 'chit', id: 'c1', note: 'auto-raised' }]]);
    assert.strictEqual(fetched[1][0], 'http://loop.test/api/attachments');
    assert.deepStrictEqual(JSON.parse(fetched[1][1].body), { chit_id: 'c1', name: 'original-message.txt', mime: 'text/plain', data_base64: Buffer.from('two boxes of nails').toString('base64') });
    /* a refused send leaves the capture pending; a thrown one never reaches the caller */
    reply = { ok: false, status: 400, body: { error: 'bad' } };
    assert.deepStrictEqual(await raise.run('ent-1', 'cap-2'), { ok: false, reason: 'send-failed' });
    fetchThrows = true;
    assert.deepStrictEqual(await raise.run('ent-1', 'cap-3'), { ok: false, reason: 'send-error' });
    assert.strictEqual(converted.length, 1);
  });

  console.log(pass + ' passed');
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exitCode = 1; });
