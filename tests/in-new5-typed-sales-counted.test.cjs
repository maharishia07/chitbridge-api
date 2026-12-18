/**
 * in-new5-typed-sales-counted.test.cjs - IN-NEW-5 PR 1: a sale invoice typed into the books is COUNTED in GSTR-1, GSTR-3B 3.1(a) and /api/tax/ledger; the notice names only what is still left out.
 * The real tax-copy / offrail-itc / typed-sales / tax-lines / gst-returns on a stubbed db: the ONE statement answers the typed rows (and the purchases), the buyer and place lookups answer from stubs.
 * HAND FIGURES (December 2026, shop and buyers in state 29, 18% included, CGST + SGST; minor units are rupees x 100):
 *   S1 sale to a buyer WITH a GSTIN, INV-1:   taxable 10,000.00, CGST 900.00, SGST 900.00   -> B2B, 3.1(a) 10,000 / 900 / 900
 *   S2 (INV-2) sale to a buyer with NO GSTIN (rate '18.00'): taxable 2,000.00, CGST 180.00, SGST 180.00 -> B2CS pos 29, 3.1(a) adds 2,000 / 180 / 180   (so 12,000 / 1,080 / 1,080 together)
 *   NETTED   a sale 500.00 + 45 + 45 and its reversal the SAME month: nothing supplied, in neither the return nor the notice
 *   NAMED    a credit note whose sale is an earlier month (-90 / -90) · a sale with a line of no rate · a pure 0% sale (500.00, no tax) · an inter-state sale (IGST) with no place · a foreign-currency sale · another kind (bank income)
 *   A month BEFORE the counted-from month (October): nothing is counted, everything is named exactly as the interim said it.
 * THE FIRST TEST (double count): a chit-born entry is never read (the whitelist), a typed sale is counted ONCE, and the notice + the counted documents partition every entry read (counted + netted + named = all, no overlap).
 * Run: node tests/in-new5-typed-sales-counted.test.cjs
 * CARD      14-accounting/gst-returns
 * UNIT      lib/offrail-itc.js (monthFor) · lib/typed-sales.js · lib/tax-copy-words.js · lib/tax-copy.js · lib/tax-lines.js
 */
// @guard
'use strict';
const path = require('path');
const API = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const IDENTITY = { identity_id: SHOP, gstn: '29AABCV7001A1ZT', display_name: 'Shop', country: 'IN', timezone: 'Asia/Kolkata', policy_flags: { price_includes_tax: 'no' } };
const P_GSTIN = 'a0000000-0000-4000-8000-000000000001', P_NONE = 'a0000000-0000-4000-8000-000000000002', BUYER_GSTIN = '29AAKCC1234D1ZP';
const DEC = '2026-12', OCT = '2026-10';

/** one typed row as the ONE statement answers it (the extras the new statement adds) */
const row = (entry, role, rate, minor, extra) => Object.assign({ entry_id: entry, role, is_tax: /^output_/.test(role), rate, minor: String(minor), kind: 'sale_invoice', day: '2026-12-08', reverses: null, entry_no: 'JV-' + entry, doc_ref: null, party_id: null, foreign_money: false }, extra || {});
/** a taxed sale: its sales line, its CGST and SGST lines at one rate (each carries the rate, as posting stamps it), and the debtor line that names the customer */
const sale = (entry, rate, taxable, tax, extra) => [row(entry, 'sales', rate, taxable, extra), row(entry, 'output_cgst', rate, tax, extra), row(entry, 'output_sgst', rate, tax, extra), row(entry, 'debtors', null, -(taxable + 2 * tax), extra)];

function loadWith(typedRows, opts) {
  const o = opts || {};
  const dbPath = require.resolve(path.join(API, 'db')), tcPath = require.resolve(path.join(API, 'lib', 'tax-copy'));
  const seen = { lookups: 0, unions: 0 };
  const handle = { query: async (sql) => {
    if (/UNION ALL/.test(sql)) { seen.unions++; if (o.fails) throw new Error('db down'); return { rows: typedRows }; }
    if (/FROM entity_governance/.test(sql)) return { rows: o.period ? [{ tax_registration: { asked: { period: o.period } } }] : [] }; /* the held answer to the period ask */
    if (/FROM books_change_log/.test(sql)) { seen.lookups++; return { rows: (o.tags || []).map((t) => ({ row_id: t.entry, new: JSON.stringify({ v: 1, state: t.state, source: 'given', assumed: false }) })) }; }
    if (/JOIN identities i/.test(sql)) { seen.lookups++; return { rows: o.parties || [] }; }
    if (/FROM party_tax_id/.test(sql)) { seen.lookups++; return { rows: o.taxIds || [] }; }
    return { rows: [] };
  } };
  require.cache[dbPath] = { exports: { query: async (sql) => ({ rows: /identities/.test(sql) ? [o.identity || IDENTITY] : [] }), withEntity: async (e, fn) => fn(handle), trySavepoint: async (db, fn, fallback) => { try { return await fn(); } catch (_) { return fallback; } } } };
  ['tax-copy', 'offrail-itc', 'tax-copy-words', 'typed-sales', 'books-store', 'books-store-parties', 'party-tax-ids', 'place-of-supply-tag'].forEach((name) => { try { delete require.cache[require.resolve(path.join(API, 'lib', name))]; } catch (_) { /* a module that is not loaded yet */ } });
  const tc = require(tcPath);
  tc.seen = seen;
  return tc;
}
const PARTIES = [{ party_id: P_GSTIN, name: 'Kaveri Traders', nickname: null, gstin: null, legal_name: 'Kaveri Traders', state_code: '29' }, { party_id: P_NONE, name: 'Walk-in Buyer', nickname: null, gstin: null, legal_name: null, state_code: '29' }]; /* the shape books-store.parties() answers */
const TAXIDS = [{ party_id: P_GSTIN, scheme: 'GSTIN', value: BUYER_GSTIN }];
const S1 = sale('s1', '18', 1000000, 90000, { doc_ref: 'INV-1', party_id: P_GSTIN });
const S2 = sale('s2', '18.00', 200000, 18000, { doc_ref: 'INV-2', party_id: P_NONE });
const ledgerOf = async (rows, opts, month) => { const tc = loadWith(rows, opts); const led = await tc.ledgerFor(SHOP, month || DEC); return { led, tc }; };

(async () => {
  console.log('\n== IN-NEW-5 PR 1: typed sale invoices are in the return ==\n');
  const T = require(path.join(API, 'lib', 'tax-lines'));
  const withS = { parties: PARTIES, taxIds: TAXIDS };

  const both = await ledgerOf(S1.concat(S2), withS);
  const out = both.led.ledger.output;
  ok('S1 + S2: the ledger output is 12,000 taxable, CGST 1,080, SGST 1,080 (hand figures)', out.taxable === 12000 && out.cgst === 1080 && out.sgst === 1080 && out.igst === 0, JSON.stringify(out));
  const g1 = T.gstr1(both.led.ledger, both.led.me, both.led.bounds.period), g3 = T.gstr3b(both.led.ledger, both.led.me, both.led.bounds.period);
  const b2b = (g1.b2b || []), b2cs = (g1.b2cs || []);
  ok('S1 is a B2B document under the buyer GSTIN with its own number INV-1', b2b.length === 1 && b2b[0].ctin === BUYER_GSTIN && JSON.stringify(b2b).includes('INV-1'), JSON.stringify(g1.b2b));
  ok('S2 is B2CS at place 29, rate 18 (the text "18.00" is one rate), taxable 2,000.00', b2cs.length === 1 && b2cs[0].pos === '29' && b2cs[0].rt === 18 && b2cs[0].txval === 2000 && b2cs[0].camt === 180, JSON.stringify(g1.b2cs));
  ok('GSTR-3B 3.1(a) carries each ONCE: 12,000 / CGST 1,080 / SGST 1,080', g3.sup_details.osup_det.txval === 12000 && g3.sup_details.osup_det.camt === 1080 && g3.sup_details.osup_det.samt === 1080, JSON.stringify(g3.sup_details && g3.sup_details.osup_det));
  ok('nothing is left out, so the notice key is ABSENT (it leaves by itself)', !('typed_not_in_return' in both.led.ledger), JSON.stringify(both.led.ledger.typed_not_in_return));
  const counted = both.led.ledger.typed_in_return;
  ok('the return says what it counts: 2 invoices, taxable 1,200,000 minor, CGST and SGST 108,000 minor each, S1 carries no HSN', counted && counted.entries === 2 && counted.taxable_minor === 1200000 && counted.tax_minor.cgst === 108000 && counted.tax_minor.sgst === 108000 && !('no_number' in counted) && counted.b2b_no_hsn === 1 && /December 2026/.test(counted.words), JSON.stringify(counted));
  ok('GSTR-1 and 3B _cb carry the same typed_in_return', g1._cb.typed_in_return && g3._cb.typed_in_return && g1._cb.typed_in_return.entries === 2, JSON.stringify([g1._cb.typed_in_return, g3._cb.typed_in_return]));

  /* trips: the ONE statement; the buyer and place lookups happen only because something is counted */
  ok('the typed rows and the purchases are ONE statement', both.tc.seen.unions === 1, JSON.stringify(both.tc.seen));
  const none = await ledgerOf([], withS);
  ok('a month with no typed sale reads nothing more (no lookup)', none.tc.seen.unions === 1 && none.tc.seen.lookups === 0 && !('typed_in_return' in none.led.ledger), JSON.stringify(none.tc.seen));

  /* netted: a sale and its reversal the same month: neither counted nor named */
  const pair = sale('n1', '18', 50000, 4500, { party_id: P_NONE }).concat(sale('n2', '18', -50000, -4500, { party_id: P_NONE, reverses: 'n1' }));
  const net = await ledgerOf(pair, withS);
  ok('a sale and its same-month reversal are NETTED: no figure, no notice, no counted line', net.led.ledger.output.taxable === 0 && net.led.ledger.output.cgst === 0 && !('typed_not_in_return' in net.led.ledger) && !('typed_in_return' in net.led.ledger), JSON.stringify([net.led.ledger.output, net.led.ledger.typed_not_in_return]));

  /* named: credit note of an earlier month's sale */
  const credit = sale('c1', '18', -100000, -9000, { party_id: P_NONE, reverses: 'earlier-sale' });
  const cn = (await ledgerOf(credit, withS)).led.ledger;
  ok('a credit note whose sale is an earlier month is NAMED (net -9000 each), not counted: 3.1(a) stays 0', cn.output.cgst === 0 && cn.typed_not_in_return && cn.typed_not_in_return.credit_notes === 1 && cn.typed_not_in_return.tax_minor.cgst === -9000 && /stays in the month it was posted/.test(cn.typed_not_in_return.words), JSON.stringify([cn.output, cn.typed_not_in_return]));

  /* a customer the party list no longer returns (merged or removed) is NAMED, never filed as an unregistered buyer; an unnumbered invoice gets a number the portal takes (16 characters at most) */
  const gone = sale('g1', '18', 100000, 9000, { party_id: 'a0000000-0000-4000-8000-0000000000ff', entry_no: 'JV/2026-27/000007' });
  const goneLed = (await ledgerOf(gone, withS)).led.ledger;
  ok('a party the list no longer returns: the sale is NAMED, not counted', goneLed.output.taxable === 0 && goneLed.typed_not_in_return && goneLed.typed_not_in_return.entries === 1 && !('typed_in_return' in goneLed), JSON.stringify(goneLed.typed_not_in_return));
  /* the buyer's GSTIN as the customer door really stores it: on the party's identity row (books-store.parties answers it as `gstin`), with NO party_tax_id row. Found on sit-au 14 Dec: the reader looked for `gstn` and the sale went out as B2C (the buyer would lose the input credit) */
  const P_ID_ONLY = 'a0000000-0000-4000-8000-000000000003';
  const idOnly = sale('i1', '18', 1000000, 90000, { doc_ref: 'INV-I', party_id: P_ID_ONLY });
  const idOnlyLed = await ledgerOf(idOnly, { parties: [{ party_id: P_ID_ONLY, display_name: 'Kaveri Traders', gstn: BUYER_GSTIN, legal_name: null, state_code: '29' }], taxIds: [] }); /* the database's own row: the column is identities.gstn, books-store.parties names it gstin */
  const idOnlyG1 = T.gstr1(idOnlyLed.led.ledger, idOnlyLed.led.me, idOnlyLed.led.bounds.period);
  ok('a buyer whose GSTIN sits only on the identity row (parties().gstin, no party_tax_id) is B2B under it, with the number INV-I', (idOnlyG1.b2b || []).length === 1 && idOnlyG1.b2b[0].ctin === BUYER_GSTIN && JSON.stringify(idOnlyG1.b2b).includes('INV-I') && !(idOnlyG1.b2cs || []).length, JSON.stringify([idOnlyG1.b2b, idOnlyG1.b2cs]));
  ok('and it is counted as a B2B invoice with no HSN (b2b_no_hsn 1)', idOnlyLed.led.ledger.typed_in_return && idOnlyLed.led.ledger.typed_in_return.b2b_no_hsn === 1, JSON.stringify(idOnlyLed.led.ledger.typed_in_return));

  /* NEVER A MADE-UP NUMBER ON A FILING: a sale with no number of its own is NAMED with its own reason, whether the buyer has a GSTIN (B2B), none (B2CS) or is far away (B2CL); nothing of the kind reaches the return or Table 13 */
  const unB2b = sale('u1', '18', 100000, 9000, { party_id: P_GSTIN, entry_no: 'JV/2026-27/000007' });
  const unB2c = sale('u2', '18', 50000, 4500, { party_id: P_NONE, entry_no: 'JV/2026-27/000008', doc_ref: 'ev:sale_invoice:ref-u2' });
  const un = await ledgerOf(unB2b.concat(unB2c), withS);
  const unRows = un.led.ledger.rows.filter((r) => r.typed), unG1 = T.gstr1(un.led.ledger, un.led.me, un.led.bounds.period);
  ok('two sales with no number of their own (B2B and B2CS): neither is counted, both are NAMED with the reason', unRows.length === 0 && un.led.ledger.output.taxable === 0 && un.led.ledger.typed_not_in_return && un.led.ledger.typed_not_in_return.entries === 2 && un.led.ledger.typed_not_in_return.no_number_entries === 2 && /no invoice number/.test(un.led.ledger.typed_not_in_return.words), JSON.stringify(un.led.ledger.typed_not_in_return));
  ok('no made-up number appears anywhere in the return (no T000007, no JV/, no typed-)', !/T0000|JV\/|typed-/.test(JSON.stringify([unG1, un.led.ledger.rows])), JSON.stringify(unG1).slice(0, 300));
  ok('a sale WITH its own number is counted and its number is the one typed (INV-1), in B2B and in the document list of the ledger rows', both.led.ledger.rows.some((r) => r.typed && r.doc_no === 'INV-1') && both.led.ledger.rows.some((r) => r.typed && r.doc_no === 'INV-2'), JSON.stringify(both.led.ledger.rows.map((r) => r.doc_no)));

  /* named: no rate on a sales line; a pure 0% sale; IGST with no place; foreign money; another kind */
  const noRate = [row('q1', 'sales', null, 100000, { party_id: P_NONE }), row('q1', 'output_cgst', '18', 9000, { party_id: P_NONE }), row('q1', 'output_sgst', '18', 9000, { party_id: P_NONE })];
  const zero = [row('z1', 'sales', '0', 50000, { party_id: P_NONE }), row('z1', 'debtors', null, -50000, { party_id: P_NONE })];
  const inter = [row('i1', 'sales', '18', 100000, { party_id: P_NONE }), row('i1', 'output_igst', '18', 18000, { party_id: P_NONE })];
  const foreign = sale('f1', '18', 100000, 9000, { party_id: P_NONE, foreign_money: true });
  /* PR 1 named a bank income (other_income) here as 'another kind'. PR 2 COUNTS bank income with a rate (Athi 14 Dec, rule 2; the live case below), so this fixture keeps its PR 1 meaning, 'another kind stays named', with the kind that is still named: a bank SALE (its India door is shut until it has its own reader). Same lines, same figures (1,500.00 + 135.00 + 135.00). */
  const bankIncome = [row('b1', 'sundry_income', '18', 150000, { kind: 'bank_sale' }), row('b1', 'output_cgst', '18', 13500, { kind: 'bank_sale' }), row('b1', 'output_sgst', '18', 13500, { kind: 'bank_sale' })];
  const left = (await ledgerOf([].concat(noRate, zero, inter, foreign, bankIncome), withS)).led.ledger;
  const n = left.typed_not_in_return;
  ok('named, never counted: a no-rate line, a pure 0% sale, IGST with no place, foreign money, another kind = 5 entries', n && n.entries === 5 && n.no_tax_entries === 1 && left.output.taxable === 0 && !('typed_in_return' in left), JSON.stringify([n, left.output]));
  ok('  the 0% sale is named with NO tax (count and value), the sentence says so', n && /1 carries no tax \(0% or exempt\)/.test(n.words) && n.tax_minor.igst === 18000, n && n.words);

  /* a counted and a named entry in one month: only the named is in the notice */
  const mixed = (await ledgerOf(S1.concat(zero), withS)).led.ledger;
  ok('one counted + one named: the notice names ONLY the 0% sale, the return counts S1', mixed.output.taxable === 10000 && mixed.typed_not_in_return && mixed.typed_not_in_return.entries === 1 && mixed.typed_in_return.entries === 1, JSON.stringify([mixed.output, mixed.typed_not_in_return]));

  /* the filed-month rule: a month before the counted-from month changes NOTHING */
  const oct = (await ledgerOf(S1.concat(S2), withS, OCT)).led.ledger;
  ok('October (before the counted-from month): nothing counted, both sales NAMED, the words say the month is not changed', oct.output.taxable === 0 && !('typed_in_return' in oct) && oct.typed_not_in_return && oct.typed_not_in_return.entries === 2 && oct.typed_not_in_return.words.includes(require(path.join(API, 'lib', 'tax-copy-words')).EARLIER_MONTH_WORDS) /* Athi 14 Dec 17:52: not changed, goes into the NEXT return, interest may be due, ask the adviser: one constant */ && /count from December 2026/.test(oct.typed_not_in_return.words), JSON.stringify(oct.typed_not_in_return));
  const lib = require(path.join(API, 'lib', 'typed-sales'));
  ok('the constant is one YYYY-MM', /^\d{4}-(0[1-9]|1[0-2])$/.test(lib.COUNTED_FROM), lib.COUNTED_FROM);

  /* ───────── THE START MONTH BY FILING FREQUENCY (Athi 14 Dec 17:52): December 2026 for a shop that files every month; the January 2027 quarter for a shop that files by quarter ───────── */
  const W = require(path.join(API, 'lib', 'tax-copy-words'));
  ok('the earlier-month words are ONE constant: not changed, NEXT return, interest may be due, ask your adviser; no rate, no amount, no digit', /not changed/.test(W.EARLIER_MONTH_WORDS) && /NEXT return/.test(W.EARLIER_MONTH_WORDS) && /interest may be due/.test(W.EARLIER_MONTH_WORDS) && /adviser/.test(W.EARLIER_MONTH_WORDS) && !/[\d%]/.test(W.EARLIER_MONTH_WORDS), W.EARLIER_MONTH_WORDS);
  ok('the start month: monthly (or not said) December 2026; quarterly the first whole quarter on or after it, January 2027; a start already at a quarter stays', lib.countedFromFor('monthly', '2026-12') === '2026-12' && lib.countedFromFor(null, '2026-12') === '2026-12' && lib.countedFromFor('quarterly', '2026-12') === '2027-01' && lib.countedFromFor('quarterly', '2027-01') === '2027-01' && lib.countedFromFor('quarterly', '2026-10') === '2026-10', '');
  const JAN = '2027-01', jan = (rows) => rows.map((r) => Object.assign({}, r, { day: '2027-01-08' }));
  /* hand figures: S1 + S2 = taxable 12,000.00, CGST 1,080.00, SGST 1,080.00 (above) */
  const monthlyDec = (await ledgerOf(S1.concat(S2), Object.assign({ period: 'monthly' }, withS))).led.ledger;
  ok('a MONTHLY shop: December 2026 counts both sales (12,000.00 / 1,080.00 / 1,080.00), nothing named', monthlyDec.output.taxable === 12000 && monthlyDec.output.cgst === 1080 && monthlyDec.typed_in_return.entries === 2 && !('typed_not_in_return' in monthlyDec), JSON.stringify(monthlyDec.output));
  const quarterDec = (await ledgerOf(S1.concat(S2), Object.assign({ period: 'quarterly' }, withS))).led.ledger;
  ok('a QUARTERLY shop: its October to December 2026 return does NOT count them (3.1(a) 0), both are NAMED with the earlier-month words and "count from January 2027"', quarterDec.output.taxable === 0 && !('typed_in_return' in quarterDec) && quarterDec.typed_not_in_return && quarterDec.typed_not_in_return.entries === 2 && quarterDec.typed_not_in_return.words.includes(W.EARLIER_MONTH_WORDS) && /count from January 2027/.test(quarterDec.typed_not_in_return.words), JSON.stringify(quarterDec.typed_not_in_return));
  const quarterJan = (await ledgerOf(jan(S1.concat(S2)), Object.assign({ period: 'quarterly' }, withS), JAN)).led.ledger;
  ok('a QUARTERLY shop: its January to March 2027 return DOES count them (12,000.00 / 1,080.00 / 1,080.00)', quarterJan.output.taxable === 12000 && quarterJan.output.cgst === 1080 && quarterJan.typed_in_return && quarterJan.typed_in_return.entries === 2 && !('typed_not_in_return' in quarterJan), JSON.stringify(quarterJan.output));
  const notSaid = (await ledgerOf(S1.concat(S2), withS)).led.ledger;
  ok('a shop that has NOT said (nothing writes the answer for an India shop yet) is read as monthly: December counts', notSaid.output.taxable === 12000, JSON.stringify(notSaid.output));
  /* a shop that changes: the books hold the answer it gives NOW, so the same December rows read differently before and after the change (the limit, said in typed-sales.js) */
  const switchedToMonthly = (await ledgerOf(S1.concat(S2), Object.assign({ period: 'monthly' }, withS))).led.ledger, stillQuarterly = (await ledgerOf(S1.concat(S2), Object.assign({ period: 'quarterly' }, withS))).led.ledger;
  ok('a shop that changes between monthly and quarterly is read under the answer it holds now: quarterly names December, monthly counts it', stillQuarterly.output.taxable === 0 && switchedToMonthly.output.taxable === 12000, JSON.stringify([stillQuarterly.output, switchedToMonthly.output]));
  const quarterNov = (await ledgerOf(S1.concat(S2).map((r) => Object.assign({}, r, { day: '2026-11-08' })), Object.assign({ period: 'quarterly' }, withS), '2026-11')).led.ledger;
  ok('a quarterly shop: November 2026 is named too (the quarter is never half counted)', quarterNov.output.taxable === 0 && quarterNov.typed_not_in_return && quarterNov.typed_not_in_return.entries === 2, JSON.stringify(quarterNov.typed_not_in_return));

  /* the partition is exhaustive and has no overlap (property over the fixtures above) */
  const wanted = [{ head: 'cgst', role: 'output_cgst' }, { head: 'sgst', role: 'output_sgst' }, { head: 'igst', role: 'output_igst' }];
  const all = [].concat(S1, S2, pair, credit, noRate, zero, inter, foreign, bankIncome);
  const entries = lib.entriesFromRows(all.map((r) => Object.assign({}, r, { minor: Number(r.minor) })), wanted, 'INR');
  const part = lib.classify(entries, DEC);
  const ids = [].concat(part.counted, part.netted, part.named).map((e) => e.id);
  ok('counted + netted + named is EVERY entry read, once each', ids.length === entries.length && new Set(ids).size === entries.length, ids.join());
  ok('counted = the two sales; netted = the pair', part.counted.map((e) => e.id).sort().join() === 's1,s2' && part.netted.map((e) => e.id).sort().join() === 'n1,n2', JSON.stringify([part.counted.map((e) => e.id), part.netted.map((e) => e.id)]));

  /* a lookup that fails names the entries: never a guess, never a silent drop */
  const tcBroken = loadWith(S1, { parties: PARTIES, taxIds: TAXIDS });
  const brokenDb = require.cache[require.resolve(path.join(API, 'db'))].exports;
  const realWith = brokenDb.withEntity;
  brokenDb.withEntity = async (e, fn) => fn({ query: async (sql) => { if (/FROM books_change_log/.test(sql)) throw new Error('lookup down'); if (/UNION ALL/.test(sql)) return { rows: S1 }; return { rows: [] }; } });
  const bad = (await tcBroken.ledgerFor(SHOP, DEC)).ledger;
  brokenDb.withEntity = realWith;
  ok('a failed buyer/place lookup NAMES the entry (not counted, not "could not be checked", not a B2CS guess)', bad.output.taxable === 0 && !('typed_in_return' in bad) && bad.typed_not_in_return && bad.typed_not_in_return.checked === true && bad.typed_not_in_return.entries === 1, JSON.stringify(bad.typed_not_in_return));

  /* the whole statement failing: purchases read again alone, notice says could not be checked, nothing counted */
  const dead = (await ledgerOf(S1, { fails: true })).led.ledger;
  ok('the one statement failing: checked:false, nothing counted', dead.typed_not_in_return && dead.typed_not_in_return.checked === false && !('typed_in_return' in dead), JSON.stringify(dead.typed_not_in_return));

  /* the whitelist: only the four typed doors; a chit-born entry is never selected (the double-count guard) */
  const re = new RegExp(require('fs').readFileSync(path.join(API, 'lib', 'offrail-itc.js'), 'utf8').match(/TYPED_OUTPUT = '([^']+)'/)[1]);
  ok('a chit, a counter bill, a late counter bill, a bill and a journal are never read as typed sales', ['chit:1', 'walkin:C1:2026-12-20', 'walkin-late:1', 'bill:1', 'reverse:1', 'ev:journal:x', 'gstclose:x'].every((ref) => !re.test(ref)) && re.test('ev:sale_invoice:x'));

  /* ───────── PR 2: bank income with GST (other_income, no buyer, no number) is in the return ───────── */
  /* the live case, laptop2 14 Dec (all 18% inside, shop state 29): income and posted heads in minor units. A bank income entry as the books post it: the income line AND the tax lines carry the rate the door asked for; the bank (Dr) line carries none */
  const income = (entry, rate, net, cgst, sgst, igst, extra) => {
    const heads = [['output_cgst', cgst], ['output_sgst', sgst], ['output_igst', igst]].filter((pair) => pair[1] > 0);
    const gross = net + heads.reduce((total, pair) => total + pair[1], 0);
    return [row(entry, 'sundry_income', rate, net, Object.assign({ kind: 'other_income' }, extra))].concat(heads.map((pair) => row(entry, pair[0], rate, pair[1], Object.assign({ kind: 'other_income' }, extra))), [row(entry, 'bank', null, -gross, Object.assign({ kind: 'other_income' }, extra))]);
  };
  const credits = [].concat(income('c1', '18', 100000, 9000, 9000, 0), income('c2', '18', 100000, 0, 0, 18000), income('c3', '18', 84830, 7635, 7635, 0), income('c4', '18', 84831, 0, 0, 15269));
  const tags = [{ entry: 'c1', state: '29' }, { entry: 'c2', state: '27' }, { entry: 'c3', state: '29' }, { entry: 'c4', state: '27' }];
  const live = await ledgerOf(credits, { parties: PARTIES, taxIds: TAXIDS, tags });
  const liveG1 = T.gstr1(live.led.ledger, live.led.me, live.led.bounds.period), liveG3 = T.gstr3b(live.led.ledger, live.led.me, live.led.bounds.period);
  const liveOut = live.led.ledger.output;
  ok('LIVE CASE the ledger output carries the posted heads to the paisa: taxable 3,696.61, CGST 166.35, SGST 166.35, IGST 332.69', liveOut.taxable === 3696.61 && liveOut.cgst === 166.35 && liveOut.sgst === 166.35 && liveOut.igst === 332.69, JSON.stringify(liveOut));
  const lo = liveG3.sup_details && liveG3.sup_details.osup_det;
  ok('LIVE CASE GSTR-3B 3.1(a) is 3,696.61 / IGST 332.69 / CGST 166.35 / SGST 166.35 (it read 0)', lo && lo.txval === 3696.61 && lo.iamt === 332.69 && lo.camt === 166.35 && lo.samt === 166.35, JSON.stringify(lo));
  const cs = (liveG1.b2cs || []).slice().sort((first, second) => String(first.pos).localeCompare(String(second.pos)));
  ok('LIVE CASE GSTR-1 B2CS groups by place and rate from the POSTED figures: pos 27 rt 18 taxable 1,848.31 IGST 332.69 · pos 29 rt 18 taxable 1,848.30 CGST 166.35 SGST 166.35 (rows 3 and 4 are not re-split)', cs.length === 2 && cs[0].pos === '27' && cs[0].rt === 18 && cs[0].txval === 1848.31 && cs[0].iamt === 332.69 && cs[1].pos === '29' && cs[1].txval === 1848.3 && cs[1].camt === 166.35 && cs[1].samt === 166.35, JSON.stringify(liveG1.b2cs));
  ok('LIVE CASE a bank receipt is no issued invoice: Table 13 is empty, no invoice is counted, no warning quotes an internal id, and none of it is in B2B or B2CL', JSON.stringify(liveG1.doc_issue) === JSON.stringify({ doc_det: [] }) && liveG1._cb.summary.invoices === 0 && !/unissued|unnumbered|typed-|JV\//.test(JSON.stringify([liveG1._cb.warnings, liveG1.doc_issue, liveG1.b2b, liveG1.b2cl])) && !(liveG1.b2b || []).length && !(liveG1.b2cl || []).length, JSON.stringify([liveG1.doc_issue, liveG1._cb.summary, liveG1._cb.warnings]));
  const liveIn = live.led.ledger.typed_in_return, liveNot = live.led.ledger.typed_not_in_return;
  ok('LIVE CASE nothing is left out: typed_in_return 4 entries, no notice (books = return, per head)', liveIn && liveIn.entries === 4 && liveIn.tax_minor.cgst === 16635 && liveIn.tax_minor.sgst === 16635 && liveIn.tax_minor.igst === 33269 && liveIn.taxable_minor === 369661 && !liveNot, JSON.stringify([liveIn, liveNot]));

  /* named, each for its own reason */
  const unrated = income('n1', null, 100000, 9000, 9000, 0);
  const big = income('n2', '18', 20000000, 0, 0, 3600000);
  const noFigure = income('n3', '18', 100000, 9000, 9000, 0).map((line) => (line.role === 'output_sgst' ? Object.assign({}, line, { minor: null }) : line));
  const left3 = (await ledgerOf([].concat(credits, unrated, big, noFigure), { parties: PARTIES, taxIds: TAXIDS, tags: tags.concat([{ entry: 'n1', state: '29' }, { entry: 'n2', state: '27' }, { entry: 'n3', state: '29' }]) })).led.ledger;
  const leftNot = left3.typed_not_in_return, leftG1 = T.gstr1(left3, live.led.me, live.led.bounds.period);
  ok('an income saved with NO rate is named with its own reason (no_rate_entries 1) and is not in the return', leftNot && leftNot.no_rate_entries === 1 && /no tax rate/i.test(leftNot.words) /* the notice's own words for the reason (tax-copy-words REASONS no_rate_entries: 'money in with tax but no tax rate on it'); the earlier pattern guessed other words */ && left3.output.cgst === 166.35, JSON.stringify(leftNot));
  ok('an inter-state income over the B2CL limit has no invoice number to list: named (large_unnumbered_entries 1), never in B2CL, never numbered by us', leftNot && leftNot.large_unnumbered_entries === 1 && !(leftG1.b2cl || []).length && left3.output.igst === 332.69, JSON.stringify([leftNot, leftG1.b2cl]));
  ok('a line with a MISSING amount is not read as 0: the entry is named (no_figure_entries 1) and not counted', leftNot && leftNot.no_figure_entries === 1 && leftNot.entries === 3 && left3.output.sgst === 166.35, JSON.stringify(leftNot));
  ok('the words for an unnumbered large sale say its tax is STILL OWED and not in this return', left3.typed_not_in_return && /still owed/.test(left3.typed_not_in_return.words) && /pay too little/.test(left3.typed_not_in_return.words), JSON.stringify(left3.typed_not_in_return && left3.typed_not_in_return.words));
  ok('the three named entries add up: entries 3, and no_rate + large + no_figure = 3 (no entry is in neither list nor in two)', leftNot && leftNot.no_rate_entries + leftNot.large_unnumbered_entries + leftNot.no_figure_entries === leftNot.entries, JSON.stringify(leftNot));

  /* a reversal: the same month nets, a later month names both sides' difference */
  const reversal = (entry, of, rows) => rows.map((line) => Object.assign({}, line, { entry_id: entry, reverses: of, minor: String(-Number(line.minor)) }));
  const sameMonth = (await ledgerOf(credits.concat(reversal('r1', 'c1', income('c1', '18', 100000, 9000, 9000, 0))), { parties: PARTIES, taxIds: TAXIDS, tags })).led.ledger;
  ok('a bank income and its reversal in the SAME month are netted: neither is in the return nor named; the other three stay (CGST 76.35, IGST 332.69)', sameMonth.output.cgst === 76.35 && sameMonth.output.igst === 332.69, JSON.stringify([sameMonth.output, sameMonth.typed_not_in_return]));
  const sameIn = sameMonth.typed_in_return;
  ok('after the same-month reversal 3 entries are counted and nothing is named', sameIn && sameIn.entries === 3 && !sameMonth.typed_not_in_return, JSON.stringify([sameIn, sameMonth.typed_not_in_return]));

  /* ───────── B2CL BOUNDARY: our comparison and the engine's own sorter must give the SAME answer (a drift shows here) ─────────
   * An inter-state bank income with no buyer number is "large" when its total (income + tax) is MORE than the engine's limit for the month (lib/gst-returns B2CL_LIMITS, read in typed-sales.b2clLimitOf: never a number typed in our code):
   * 2,50,000 up to July 2024, 1,00,000 from August 2024. Each case is built once and sorted twice: by typed-sales.documentsOf (demoted = large) and by the engine's gstr1 through tax-lines (a B2CL row = large). Minor units; the total is the net plus the IGST. */
  const offrail = require(path.join(API, 'lib', 'offrail-itc'));
  const boundary = [['2026-12', '2026-12-10', 10000000, false, 'Rs 1,00,000.00 in December 2026 is not large'], ['2026-12', '2026-12-10', 10000001, true, 'Rs 1,00,000.01 is large'], ['2024-07', '2024-07-31', 25000000, false, 'July 2024: Rs 2,50,000.00 is not large'], ['2024-07', '2024-07-31', 25000001, true, 'July 2024: Rs 2,50,000.01 is large'],
    ['2024-07', '2024-07-31', 10000001, false, '31 July 2024: Rs 1,00,000.01 is still under the old limit'], ['2024-08', '2024-08-01', 10000001, true, '1 August 2024: the same Rs 1,00,000.01 is large'], ['2024-08', '2024-08-01', 10000000, false, '1 August 2024: Rs 1,00,000.00 is not large']];
  for (const [bMonth, bDay, bTotal, large, why] of boundary) {
    const igst = 1000000, net = bTotal - igst;
    const bRows = income('bd', '18', net, 0, 0, igst, { day: bDay });
    const bEntry = lib.entriesFromRows(bRows.map((r) => Object.assign({}, r, { minor: Number(r.minor) })), wanted, 'INR')[0];
    const bMe = live.led.me, bCtx = { me: bMe, currency: 'INR', month: bMonth };
    const bBuild = (e, b, p) => offrail.typedSaleRow(e, bCtx, b, p);
    const ours = lib.documentsOf([bEntry], Object.assign({ buyers: new Map(), tags: new Map([[String(bEntry.id), { state: '27' }]]), rowOf: bBuild }, bCtx));
    const ourLarge = ours.demoted.length === 1 && ours.rows.length === 0;
    const theRow = Object.assign({ side: 'output' }, bBuild(bEntry, {}, '27')); /* side: the ledger's own label of an outward invoice, which the engine's document reader asks for */
    const engine = T.gstr1({ rows: [theRow] }, bMe, bMonth.slice(5, 7) + bMonth.slice(0, 4));
    const engineLarge = Array.isArray(engine.b2cl) && engine.b2cl.length > 0;
    ok('B2CL boundary, ' + why + ': we say ' + (large ? 'large' : 'not large') + ' and so does the engine', ourLarge === large && engineLarge === large, JSON.stringify({ ourLarge, engineLarge, b2cl: engine.b2cl, ok: engine.ok, why: engine.why }));
  }
  ok('the limit is the engine table\'s, not typed in our code: no 100000 or 250000 literal in typed-sales.js', !/\b(100000|250000|1,00,000|2,50,000)\b/.test(require('fs').readFileSync(path.join(API, 'lib', 'typed-sales.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), '');


  /* ───────── HAND EXAMPLE: the file's invoice count is LOWER than the documents the engine read (December 2026, shop and buyers in state 29) ─────────
     The books hold SIX typed entries. FOUR are counted: INV-1 (B2B, 10,000.00 + CGST 900 + SGST 900) and INV-2 (B2CS, 2,000.00 + 180 + 180) are issued, numbered invoices; c1 (bank income 1,000.00 + 90 + 90, state 29) and
     c2 (bank income 1,000.00 + IGST 180, state 27) are bank receipts: counted in the tax, but NO issued invoice. TWO are not counted and named: c5 (500.00 + 45 + 45) carries no tax rate; c6 (200,000.00 + IGST 36,000, state 27) is an inter-State
     bank income over the Rs 1 lakh large-sale limit, and Table 5 lists each sale by its invoice number, which a bank receipt has none of.
     Hand figures: taxable 10,000 + 2,000 + 1,000 + 1,000 = 14,000.00 · CGST 900 + 180 + 90 = 1,170.00 · SGST 1,170.00 · IGST 180.00 · tax 2,520.00.
     Invoice count: the engine read 4 documents (INV-1, INV-2, c1, c2); 2 are bank receipts, so the file says 2 invoices (INV-1 to INV-2), and Table 13 lists the 2 issued ones only. */
  const hxRows = [].concat(S1, S2, income('c1', '18', 100000, 9000, 9000, 0), income('c2', '18', 100000, 0, 0, 18000), income('c5', null, 50000, 4500, 4500, 0), income('c6', '18', 20000000, 0, 0, 3600000));
  const hxLed = (await ledgerOf(hxRows, { parties: PARTIES, taxIds: TAXIDS, tags: [{ entry: 'c1', state: '29' }, { entry: 'c2', state: '27' }, { entry: 'c5', state: '29' }, { entry: 'c6', state: '27' }] })).led;
  const hxG1 = T.gstr1(hxLed.ledger, hxLed.me, hxLed.bounds.period);
  const hxOut = hxLed.ledger.output, hxIn = hxLed.ledger.typed_in_return, hxNot = hxLed.ledger.typed_not_in_return;
  ok('HAND EXAMPLE 6 typed entries: 4 counted, 2 named (the return counts 14,000.00 taxable, CGST 1,170.00, SGST 1,170.00, IGST 180.00)', hxIn && hxIn.entries === 4 && hxNot && hxNot.entries === 2 && hxOut.taxable === 14000 && hxOut.cgst === 1170 && hxOut.sgst === 1170 && hxOut.igst === 180, JSON.stringify([hxIn, hxNot, hxOut]));
  ok('HAND EXAMPLE the 2 not counted, each with its own reason: 1 with no tax rate (CGST 45.00 + SGST 45.00), 1 inter-State over the large-sale limit (IGST 36,000.00)', hxNot.no_rate_entries === 1 && hxNot.large_unnumbered_entries === 1 && hxNot.tax_minor.cgst === 4500 && hxNot.tax_minor.sgst === 4500 && hxNot.tax_minor.igst === 3600000, JSON.stringify(hxNot));
  ok('HAND EXAMPLE the file says 2 invoices, not 4: the 2 bank receipts are counted in the tax and are no issued invoice; Table 13 lists INV-1 to INV-2 (2 documents)', hxG1._cb.summary.invoices === 2 && hxG1._cb.summary.taxable === 14000 && hxG1._cb.summary.tax === 2520 && JSON.stringify(hxG1.doc_issue.doc_det[0].docs[0]).indexOf('"totnum":2') > 0, JSON.stringify([hxG1._cb.summary, hxG1.doc_issue]));
  console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
})();
