'use strict';
/**
 * tests/bank-money-in-business.realstack.cjs - one quarter of an Australian shop run through its bank deposits, on a REAL Postgres through the real routes (cash basis, GST registered).
 * HAND FIGURES (GST 10% inside every taxed figure = gross / 11)
 *   till day by card 330.00 (GST 30.00), its deposit cleared card to bank · invoice 220.00 (20.00) paid by the bank · plain taxable deposit 1,100.00 (100.00) as Sale · GST-free deposit 200.00 as Sale
 *   · the owner's 5,000.00 into a second bank account · a refund of 110.00 (10.00) to the invoice customer.
 *   BAS: G1 = 330 + 220 + 1,100 + 200 - 110 = 1,740.00 · 1A = 30 + 20 + 100 - 10 = 140.00 · G3 = 200.00 · sales without GST = 1,740 - 140 = 1,600.00 · capital 5,000.00 · the two bank accounts up 6,740.00.
 *   "Sale" on the 330.00 deposit is held before and after the takings are cleared · the 1,100.00 pressed twice posts once · every entry reversed returns every figure to nothing.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-money-in-business.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const S = require('./lib/in-realstack-shop.cjs');
const R = S.rig('au');
const { RUN, ok } = R;
const DATE = '2026-11-10';
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 500);

async function main() {
  const M = await R.business('mib', { country: 'AU', currency: 'AUD' });
  await R.serve({ '/api/books': 'books.js', '/api/relationships': 'relationships.js' });
  try {
    await R.setup(M, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } });
    const own = (method, route, body) => R.call(S.ownerOf(M), method, route, body);
    ok('the books are on', (await own('POST', '/api/books/enable', {})).status === 200);
    const rows = async (sql, args) => (await S.withEntity(M.id, (h) => h.query(sql, [M.id].concat(args || [])))).rows;
    const bank = (await rows("SELECT code, parent_id FROM ledger_account WHERE entity_id = $1 AND role = 'bank' AND is_group = false ORDER BY code LIMIT 1"))[0];
    const second = (await own('POST', '/api/books/accounts', { name: 'Second bank ' + RUN, parent_id: bank.parent_id })).body.account.code;
    let n = 0;
    const line = () => 'bank:' + RUN.replace(/[^0-9a-f]/g, 'c').padEnd(24, 'c').slice(0, 24) + '-' + ++n;
    const event = (body) => own('POST', '/api/books/events', Object.assign({ date: DATE, client_ref: line() }, body));

    /* balances in minor units: the two bank accounts together, the owner's capital, and the BAS boxes of the quarter */
    const balance = async (where, args) => Number((await rows('SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS minor FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND ' + where, args))[0].minor);
    const figures = async () => {
      const table = await own('GET', '/api/books/returns?on=' + DATE);
      const holding = ((table.body && table.body.periods) || []).find((q) => q.start <= DATE && DATE <= q.end);
      const back = holding ? await own('GET', '/api/books/returns?simpler=0&period=' + encodeURIComponent(holding.period)) : table; /* G3 is on the full form only */
      const box = (code) => Number((((back.body && back.body.boxes) || []).find((one) => one.code === code) || {}).amount_minor || 0);
      return { g1: box('G1'), a1: box('1A'), g3: box('G3'), capital: -(await balance("a.role = 'capital'")), bank: await balance("(a.role = 'bank' OR a.code = $2)", [second]) };
    };

    const customer = await own('POST', '/api/relationships/customers', { name: 'Hartwell Cafe ' + RUN });
    const buyer = customer.body && customer.body.customer && customer.body.customer.customer_identity_id;
    const till = await event({ kind: 'bank_sale', amount_minor: 30000, output_tax_minor: 3000, into: 'card', client_ref: 'till-' + RUN });
    const invoice = await event({ kind: 'sale_invoice', customer: buyer, doc_no: 'INV-1', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: 220, gst_rate: 10 }], client_ref: 'inv-' + RUN });
    ok('the till day by card and the invoice are on the books', till.status === 200 && invoice.status === 200, said(till) + said(invoice));

    const asSale = (net, tax) => event({ kind: 'bank_sale', amount_minor: net, output_tax_minor: tax });
    const held330 = await asSale(30000, 3000);
    ok('the 330.00 deposit answered Sale is stopped: the takings are on the card account', held330.status === 409 && held330.body.existing[0].way === 'clear_takings', said(held330));
    const cleared = await event({ kind: 'contra', from: 'card', to: 'bank', amount_minor: 33000 });
    const again330 = await asSale(30000, 3000);
    ok('cleared card to bank; "Sale" for the same 330.00 is stopped again: it is in the bank', cleared.status === 200 && again330.status === 409 && again330.body.code === 'BANK_MONEY_STANDS', said(cleared) + said(again330));
    const held220 = await asSale(20000, 2000);
    ok('the 220.00 deposit answered Sale is stopped: the invoice is open', held220.status === 409 && held220.body.existing[0].way === 'match_invoice', said(held220));
    const paid = await own('POST', '/api/books/payments', { party_id: buyer, direction: 'in', amount_minor: 22000, mode: 'bank', received_at: DATE, allocate: 'oldest_first', client_ref: line() });
    ok('the invoice is paid from the bank', paid.status === 200, said(paid));

    const plain = { kind: 'bank_sale', amount_minor: 100000, output_tax_minor: 10000, client_ref: line() };
    const first = await event(plain), pressedAgain = await event(plain);
    ok('1,100.00 pressed twice posts once', first.status === 200 && pressedAgain.body.entry_id === first.body.entry_id, said(first) + said(pressedAgain));
    const free = await event({ kind: 'bank_sale', amount_minor: 20000, supply_kind: 'gst_free' });
    const capital = await event({ kind: 'capital', amount_minor: 500000, into: second });
    const refund = await event({ kind: 'bank_sales_return', party_id: buyer, against_ref: 'INV-1', amount: 110 });
    ok('GST-free 200.00, the owner\'s 5,000.00 to the second account and the refund of 110.00 post', free.status === 200 && capital.status === 200 && refund.status === 200, said(free) + said(capital) + said(refund));

    const got = await figures();
    ok('G1 1,740.00', got.g1 === 174000, JSON.stringify(got));
    ok('1A 140.00', got.a1 === 14000, JSON.stringify(got));
    ok('G3 200.00', got.g3 === 20000, JSON.stringify(got));
    ok('sales without GST 1,600.00 (G1 less 1A)', got.g1 - got.a1 === 160000, JSON.stringify(got));
    ok('capital 5,000.00', got.capital === 500000, JSON.stringify(got));
    ok('the bank accounts are up 6,740.00', got.bank === 674000, JSON.stringify(got));

    const entries = await rows('SELECT entry_id FROM journal_entry WHERE entity_id = $1 ORDER BY entry_no DESC');
    const failed = [];
    for (const one of entries) {
      const undone = await own('POST', '/api/books/entries/' + one.entry_id + '/reverse', { reason: 'run again' });
      if (undone.status !== 200) failed.push(said(undone));
    }
    const after = await figures();
    ok('every entry taken back: every figure returns to nothing', ['g1', 'a1', 'g3', 'capital', 'bank'].every((key) => after[key] === 0), JSON.stringify(after) + failed.join(' ').slice(0, 600));
  } catch (failure) {
    ok('the run reaches its end', false, failure.stack);
  }
  return R.finish();
}
main().catch((failure) => { console.error(failure); process.exit(1); });
