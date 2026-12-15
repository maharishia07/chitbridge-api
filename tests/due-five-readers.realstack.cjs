'use strict';
/**
 * tests/due-five-readers.realstack.cjs - crm-finance P1-1 (FABLE-1130-4) ON REAL POSTGRES: ONE supplier debt must carry ONE due date and ONE terms word on every screen that reads it:
 * Dues (GET /dues), Payables (GET /dues?finance=1 payable rows), Cash (GET /cashflow), Home (GET /todo) and CRM (the party list).
 * Fixture (one fresh shop): supplier S1 with a purchase bill dated 15 Oct 2026 and ITS OWN due date 20 Nov 2026 (no credit days);
 *   supplier S2 with 30 agreed credit days and a purchase bill dated 1 Oct 2026 with no due date of its own (due = 31 Oct 2026).
 * Hand: S1 due 2026-11-20, S2 due 2026-10-31, neither "no terms". Every due date a reader prints inside the supplier's own part of its answer must equal that date; every no_terms flag false.
 * The run PRINTS what each reader said (reader, supplier, due dates found, no_terms found) so a difference is named.
 * Run (CI integration job): API_BASE=... TRUTH_DB=... DATABASE_URL=... node tests/due-five-readers.realstack.cjs
 */
const path = require('path');
const H = require('./lib/truth-harness.cjs');
const { ok, j, kase, expect, freshShop, finish } = H;
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const { RUN } = require('./lib/books-realdb.cjs');

let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(++seq).padStart(4, '0');
const idOf = (r, key) => { const x = (r.b || {})[key] || {}; const id = x[key + '_identity_id'] || x[key + '_entity_id'] || x.party_id || x.id; if (!id) throw new Error('no ' + key + ' id in ' + JSON.stringify(r.b).slice(0, 300)); return id; };
const DUE_KEYS = /^(due_date|oldest_due|supplier_oldest_due|customer_oldest_due|pay_by)$/, FLAG_KEYS = /^(no_terms|supplier_no_terms)$/;
/** every object in the answer that names this party (any value equal to its id), and inside it every due-date and no_terms value */
function whatSaid(answer, party) {
  const dues = [], flags = [];
  const walk = (node, inside) => {
    if (Array.isArray(node)) return node.forEach((item) => walk(item, inside));
    if (!node || typeof node !== 'object') return;
    const mine = inside || Object.values(node).some((value) => value === party);
    Object.keys(node).forEach((key) => {
      const value = node[key];
      if (mine && DUE_KEYS.test(key) && typeof value === 'string') dues.push(key + '=' + value.slice(0, 10));
      if (mine && FLAG_KEYS.test(key) && typeof value === 'boolean') flags.push(key + '=' + value);
      if (value && typeof value === 'object') walk(value, mine);
    });
  };
  walk(answer, false);
  return { dues, flags };
}

(async () => {
  console.log('\n-- due date, five readers, one supplier debt, real Postgres - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const shop = await freshShop(RUN + 'd5', 'Due five readers', { tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const s1 = idOf(ok(await j('/api/relationships/suppliers', { method: 'POST', token: shop.token, body: { name: 'Own-date supplier ' + RUN } }), 's1'), 'supplier');
  const made2 = ok(await j('/api/relationships/suppliers', { method: 'POST', token: shop.token, body: { name: 'Thirty-day supplier ' + RUN } }), 's2'), s2 = idOf(made2, 'supplier');
  ok(await j('/api/books/terms', { method: 'POST', token: shop.token, body: { party_id: s2, side: 'supplier', credit_days: 30 } }), 'supplier 30 agreed days (POST /books/terms, the owner\'s one door)');
  const bill = async (party, date, due) => { const id = chitId(), event = { type: 'purchase_bill', date, currency: 'INR', party, source_chit_id: id, by_rate: [{ rate: 0, taxable: 218 }], paid: {}, round_off: 0, source_ref: 'chit:' + id }; if (due) event.due_date = due; const r = await Books.postEntry(null, shop.entity, event); expect(r && !r.refused && !r.error, 'bill not posted: ' + JSON.stringify(r).slice(0, 200)); };
  await bill(s1, '2026-10-15', '2026-11-20');
  await bill(s2, '2026-10-01', null);
  const READERS = [
    ['Dues', '/api/books/dues?side=supplier'],
    ['Payables', '/api/books/dues?side=supplier&finance=1'],
    ['Cash', '/api/books/cashflow'],
    ['Home', '/api/books/todo'],
    ['CRM', '/api/crm/parties?limit=200']
  ];
  const WANT = [[s1, '2026-11-20', 'own due date'], [s2, '2026-10-31', '30 agreed days']];
  for (const [name, url] of READERS) {
    const answer = (await j(url, { token: shop.token })).b;
    for (const [party, want, label] of WANT) {
      await kase('D5-' + name + '-' + label.replace(/ /g, '-'), name + ': supplier with ' + label + ' reads due ' + want + ', not no_terms', async () => {
        const said = whatSaid(answer, party);
        console.log('   ' + name + ' | ' + label + ' | due: ' + (said.dues.join(' ') || '(none printed)') + ' | flags: ' + (said.flags.join(' ') || '(none printed)'));
        if (!said.dues.length) console.log('   RAW ' + name + ' keys: ' + Object.keys(answer || {}).join(',') + ' | ' + JSON.stringify(answer).slice(0, 900));
        const CARRIES = ['Dues', 'Payables', 'Cash']; /* run 14 Dec: CRM (dues carries customer_oldest_due only) and Home (/todo) print NO supplier due date: they may not contradict, they are not asked to print one */
        if (CARRIES.includes(name)) expect(said.dues.length > 0, name + ' prints no due date for this supplier (cannot compare)');
        expect(said.dues.every((entry) => entry.endsWith('=' + want)), name + ' due dates ' + said.dues.join(' ') + ' differ from ' + want);
        expect(said.flags.every((entry) => entry.endsWith('=false')), name + ' says no terms: ' + said.flags.join(' '));
      });
    }
  }
  finish('due-five-readers', process.env.OS_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
