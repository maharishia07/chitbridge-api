'use strict';
/**
 * tests/crm-34-cash-value-truth.realstack.cjs — CRM-34: A CUSTOMER WHO PAYS AT ONCE IS HIGH VALUE BY WHAT THEY BOUGHT (SEGMENT_SQL reads the Ledger's own rows).
 * Rule: the high_value segment ranks named customers by their last 12 months of sales read from the Ledger: a credit bill opens a party_item, a bill paid at once posts a
 * sale_bill entry with no party line, so it counts through its entry's own chit's customer; a credit note of the customer takes its total off; a walk-in with no named customer is out.
 * HAND FIGURES (shop untaxed, Rice at 60): X buys 2 for cash (120) + 5 on credit (300) and returns 4 on a credit note (-240) = 180 · Y buys 4 for cash = 240 · Z buys 1 on credit = 60 ·
 * a walk-in buys 20 for cash (1200, named by nobody). The shop's rule is top 1 % with at least 1 bill, so exactly the first by value is high_value:
 *   Y (240) is high_value; X (180, not 420 before the note) and Z (60) are not; the walk-in is on no list. Before CRM-34 only party_item counted: X (300) was high_value and Y (cash) was nobody.
 * Runs on a box (sit-realstack.sh), never on a laptop: node tests/crm-34-cash-value-truth.realstack.cjs
 * CARD 11-crm-and-marketing/crm-groups
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, pause, kase, expect, bill, creditNote, freshShop, finish } = H;
const RUN = 'c34' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const NOT_REGISTERED = { tax: { registered: false } };

(async () => {
  console.log('\n── crm-34 cash value on ' + H.API + ' · run ' + RUN + ' ──');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  try {
    const A = await freshShop(RUN + 'a', 'Crm34', NOT_REGISTERED);
    ok(await j('/api/books/enable', { method: 'POST', token: A.token }), 'books on');
    const r = ok(await j('/api/products', { method: 'POST', token: A.token, body: { item_data: { name: 'Rice', unit: 'piece', price: 60 } } }), 'product').b;
    const P = { id: r.item.item_id, name: 'Rice', unit: 'piece', price: 60 };
    await pg.query(`UPDATE identities SET policy_flags = jsonb_set(COALESCE(policy_flags, '{}'::jsonb), '{crm}', '{"high_value_pct":1,"high_value_min_bills":1}'::jsonb) WHERE identity_id = $1`, [A.entity]);
    const lead = async (name, phone) => ok(await j('/api/crm/leads', { method: 'POST', token: A.token, body: { name, phone } }), 'lead ' + name).b.party;
    const who = {};
    for (const [k, phone] of [['X', '9876534001'], ['Y', '9876534002'], ['Z', '9876534003']]) { const l = await lead('Cash value ' + k, phone); who[k] = { party_id: l.party_id, name: l.display_name }; }
    const sale = async (no, qty, person, credit) => {
      const b = bill(no, [[P, qty]]); b.business_json.customer = person ? { name: person.name, party_id: person.party_id } : { name: 'Walk-in' };
      if (credit) { b.business_json.payment = { mode: 'credit', paid: 0, change: 0, parts: [{ how: 'credit', amount: qty * P.price }] }; b.business_json.slip = 'credit'; }
      return ok(await j('/api/chits/send', { method: 'POST', token: A.token, body: b }), 'bill ' + no).b;
    };
    await sale(RUN + '-x1', 2, who.X, false); await sale(RUN + '-x2', 5, who.X, true);
    await sale(RUN + '-y1', 4, who.Y, false); await sale(RUN + '-z1', 1, who.Z, true); await sale(RUN + '-w1', 20, null, false);
    const note = creditNote(RUN + '-xn', RUN + '-x2', [[P, 4]], { customer: { name: who.X.name, party_id: who.X.party_id } });
    ok(await j('/api/chits/send', { method: 'POST', token: A.token, body: note }), 'credit note');
    /* V buys 10 for cash (600, the largest of all) and gives it all back on a credit note (-600): it nets 0, so V is not high_value (it would be, at 600, if the note were ignored) */
    const lv = await lead('Cash value V', '9876534004'); who.V = { party_id: lv.party_id, name: lv.display_name };
    const sold = await sale(RUN + '-v1', 10, who.V, false);
    await pause(1500);
    /* a paid sale cannot be withdrawn (409 "a credit note is the way out"): the way out IS the full credit note */
    ok(await j('/api/chits/send', { method: 'POST', token: A.token, body: creditNote(RUN + '-vn', RUN + '-v1', [[P, 10]], { customer: { name: who.V.name, party_id: who.V.party_id } }) }), 'credit note V');
    await pause(3000);
    /* the ONE expression (lib/customer-groups.segmentSql), read for each customer of the shop with the shop's own rule */
    const segOf = async () => {
      const sql = `SELECT cl.customer_identity_id AS party_id, ${require('../lib/customer-groups').segmentSql({ pct: 1, minBills: 1 })} AS segment FROM customer_list cl WHERE cl.owner_entity_id = $1`;
      const m = {}; (await pg.query(sql, [A.entity])).rows.forEach((p) => { m[p.party_id] = p.segment; }); return m;
    };
    const seg = await segOf();
    const seen = (await pg.query(`SELECT je.event_type, je.total_minor, je.reverses_entry_id IS NOT NULL AS rev, je.source_chit_id IS NOT NULL AS has_chit, ch.business_json->'customer' AS cust,
        EXISTS (SELECT 1 FROM party_item pj WHERE pj.entity_id = je.entity_id AND pj.entry_id = je.entry_id) AS has_item
      FROM journal_entry je LEFT JOIN chit_header ch ON ch.chit_id = je.source_chit_id AND ch.entity_id = je.entity_id WHERE je.entity_id = $1 ORDER BY je.created_at`, [A.entity])).rows;
    console.log('  journal seen: ' + JSON.stringify(seen));
    await kase('CRM34-a', 'Y paid cash only (240) and is the top customer: high_value', async () => {
      expect(seg[who.Y.party_id] === 'high_value', 'Y segment ' + seg[who.Y.party_id] + ' (hand: 240 is the largest of 180, 240, 60)');
    });
    await kase('CRM34-b', 'X (120 cash + 300 credit - 240 credit note = 180) is below Y: not high_value (420 if the note were ignored)', async () => {
      expect(seg[who.X.party_id] !== 'high_value', 'X segment ' + seg[who.X.party_id]);
    });
    await kase('CRM34-d', 'V (600 cash, then returned in full on a credit note) nets 0: not high_value, and Y (240) stays the only one', async () => {
      expect(seg[who.V.party_id] !== 'high_value', 'V segment ' + seg[who.V.party_id] + ' (hand: 600 - 600 reversed = 0)');
    });
    await kase('CRM34-c', 'Z (60 on credit) is not high_value, and the walk-in cash 1200 made nobody high_value', async () => {
      const high = Object.entries(seg).filter(([, s]) => s === 'high_value').map(([id]) => id);
      expect(seg[who.Z.party_id] !== 'high_value' && high.length === 1 && high[0] === who.Y.party_id, 'high_value parties ' + JSON.stringify(high));
    });
    /* the party record counts the SAME sales (CRM-34 follow-up): a cash customer is high_value AND shows the sale, never "0 bills" */
    const recordOf = async (person) => ok(await j('/api/crm/parties/' + person.party_id, { token: A.token }), 'record ' + person.name).b.bills;
    await kase('CRM34-e', 'Y (one cash sale of 240, no bill on account) shows 1 sale on the record, 0 on account (red before: 0)', async () => {
      const bills = await recordOf(who.Y);
      expect(bills.n === 1 && bills.on_account === 0, 'Y record bills ' + JSON.stringify(bills));
    });
    await kase('CRM34-f', 'X shows 2 (one cash sale + one bill on account), 1 on account; Z shows 1, 1 on account; a credit note is not a sale', async () => {
      const x = await recordOf(who.X), z = await recordOf(who.Z);
      expect(x.n === 2 && x.on_account === 1 && z.n === 1 && z.on_account === 1, 'X ' + JSON.stringify(x) + ' Z ' + JSON.stringify(z));
    });
    /* the reversed-entry clause: a cash sale whose journal entry a mirror entry reverses counts as nothing. A paid chit cannot be withdrawn through the books (409 "a credit note is the way out"), so the
       mirror is written straight into the journal (a copy of the entry that names the original: reverses_entry_id), which is the very shape the clause reads. */
    const lw = await lead('Cash value W', '9876534005'); who.W = { party_id: lw.party_id, name: lw.display_name };
    await sale(RUN + '-w9', 10, who.W, false); await pause(2500);
    const before = await segOf();
    const original = (await pg.query(`SELECT je.entry_id FROM journal_entry je JOIN chit_header ch ON ch.chit_id = je.source_chit_id AND ch.entity_id = je.entity_id
        WHERE je.entity_id = $1 AND je.event_type = 'sale_bill' AND ch.business_json->'customer'->>'party_id' = $2`, [A.entity, who.W.party_id])).rows[0];
    await kase('CRM34-g1', 'W buys 10 for cash (600, the largest): high_value before any reversal (the entry is read)', async () => {
      expect(original && before[who.W.party_id] === 'high_value', 'W segment ' + before[who.W.party_id] + ' entry ' + JSON.stringify(original));
    });
    const unique = (await pg.query(`SELECT DISTINCT a.attname AS col, format_type(a.atttypid, a.atttypmod) AS typ FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = 'journal_entry'::regclass AND i.indisunique`)).rows.filter((c) => c.col !== 'entity_id' && c.col !== 'entry_id');
    const fresh = unique.map((c) => `'${c.col}', ${/uuid/.test(c.typ) ? 'to_jsonb(gen_random_uuid())' : /int|numeric/.test(c.typ) ? 'to_jsonb(7000000 + (random() * 1000000)::int)' : "to_jsonb(md5(random()::text))"}`);
    await pg.query(`INSERT INTO journal_entry SELECT r.* FROM (SELECT to_jsonb(je) || jsonb_build_object('entry_id', gen_random_uuid(), 'reverses_entry_id', je.entry_id${fresh.length ? ', ' + fresh.join(', ') : ''}) AS j
        FROM journal_entry je WHERE je.entity_id = $1 AND je.entry_id = $2) s, jsonb_populate_record(NULL::journal_entry, s.j) r`, [A.entity, original.entry_id]);
    const after = await segOf();
    await kase('CRM34-g2', 'the same sale, reversed by a mirror entry, counts as nothing: W is no longer high_value and Y (240) is the top again', async () => {
      expect(after[who.W.party_id] !== 'high_value' && after[who.Y.party_id] === 'high_value', 'W ' + after[who.W.party_id] + ' · Y ' + after[who.Y.party_id]);
    });
  } finally { await pg.end(); }
  finish('crm-34-cash-value', process.env.TRUTH_JSON || null);
})().catch((e) => { console.error(e); process.exitCode = 1; });
