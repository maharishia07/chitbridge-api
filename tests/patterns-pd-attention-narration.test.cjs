'use strict';
/**
 * tests/patterns-pd-attention-narration.test.cjs — PATTERN PD (an id where words belong), R8 #18 on the "See them" list: the entries behind a BAS / evidence flag say a bill by its number, never by its id.
 * OWNS      lib/books-evidence attentionPage → lib/books-narration.saidAll (the one reader the Day book, the ledger and the party statement already use, api #1511)
 * CALLED BY npm run guards
 * FLOW      attentionIn(.., kind) ──▶ the entries page ──▶ narration said in words ──▶ the web's "See them"
 * HAND      Banksia's debit note MJ/2026-27/000003: "Goods returned against bill 24db6514-5def-45ba-ae53-a520b74f9a31"; that rail bill's number is PV/2026-27/000001
 * FAILS WHEN  attentionPage hands the stored narration out as it is (the id reaches the screen)
 */
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const storage = require('../lib/storage');
storage.hasEntryColumns = async () => true;
const Evidence = require('../lib/books-evidence');
const BILL = '24db6514-5def-45ba-ae53-a520b74f9a31';
let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; } };

const handle = {
  async query(sql, params) {
    if (/printed_as/.test(sql)) return { rows: (params[1] || []).filter((id) => id === BILL).map((id) => ({ chit_id: id, no: 'PV/2026-27/000001' })) };
    if (/AS total,/.test(sql)) return { rows: [{ total: 1, nodoc: 1, none: 0 }] };
    if (/total_rows/.test(sql)) return { rows: [{ entry_id: 'e1', entry_no: 'MJ/2026-27/000003', posting_date: '2026-10-12', event_type: 'purchase_return', narration: 'Goods returned against bill ' + BILL, total_minor: '6000', total_rows: '1' }] };
    return { rows: [] };
  }
};
(async () => {
  await t('the attention list says the bill by its number', async () => {
    const page = await Evidence.attentionIn(handle, '00000000-0000-4000-8000-000000000001', { pack: null, cur: 'AUD' }, '2026-07-01', '2026-09-30', 'nodoc', { page: 1, limit: 25 });
    const found = (page.entries || []);
    assert.ok(found.length >= 1, 'the fake page held one entry: ' + JSON.stringify(Object.keys(page)));
    assert.strictEqual(found[0].narration, 'Goods returned against bill PV/2026-27/000001');
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(JSON.stringify(found)), 'no id reaches the screen');
  });
  console.log(process.exitCode ? 'patterns-pd FAILED' : 'patterns-pd ok (' + pass + ')');
})();
