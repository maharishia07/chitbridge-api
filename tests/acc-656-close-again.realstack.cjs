'use strict';
/**
 * tests/acc-656-close-again.realstack.cjs — ACC-656 on REAL Postgres: an AU quarter (or month) opened as an amendment is closed again.
 * HAND (AUD minor units), Jul-Sep 2026: GST collected 1,320.00 on 10 Jul, GST paid 500.00 on 10 Aug → first close sets off 500.00, owes 820.00.
 *   A  late sale GST 100.00          → no new entry, owes 920.00, September locked again; a third Close posts nothing.
 *   A2 the same with 820.00 paid first → owes 100.00.
 *   B  late purchase GST 40.00       → new set-off 40.00, owes 780.00.
 *   C  sales credit note GST 100.00  → no new entry, owes 720.00.
 *   D  (monthly) July's input all used by August's close → July closed again sets off nothing; the input ledger never goes below 0.
 *   E  820.00 paid, then a credit note GST 100.00 → closed again, 100.00 shown as paid too much (AU posts no entry for it); then a sale GST 50.00 → 50.00 too much.
 *      (A surplus HELD in advance, which refuses a second close, needs a pack with an advance account: the rule is in books-period-again.test.cjs.)
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/acc-656-close-again.realstack.cjs   (a named SIT box)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'ca' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 900);
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'accrual', period: 'monthly' } };

let serial = 0;
/** one journal: output > 0 = GST collected (negative: a credit note), paid > 0 = GST paid on a purchase */
async function gst(shop, date, output, paid) {
  const { code } = shop,
    lines = output > 0 ? [{ code: code.cash, dr_minor: output }, { code: code.gst_collected, cr_minor: output }] : output < 0 ? [{ code: code.gst_collected, dr_minor: -output }, { code: code.cash, cr_minor: -output }] : paid < 0 ? [{ code: code.cash, dr_minor: -paid }, { code: code.gst_paid, cr_minor: -paid }] : [{ code: code.gst_paid, dr_minor: paid }, { code: code.cash, cr_minor: paid }]; /* paid < 0: a supplier credit note */
  serial += 1;
  ok(await j('/api/books/events', { method: 'POST', token: shop.token, body: { event: { kind: 'journal', narration: 'GST ' + serial, date, lines, client_ref: RUN + '-' + serial } } }), 'journal ' + serial);
}

async function newShop(pg, tag) {
  const shop = await freshShop(RUN + tag, 'Close again ' + tag, AU);
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  await pg.query("UPDATE books_setting SET enabled_at = '2025-07-02T05:00:00Z' WHERE entity_id = $1", [shop.entity]);
  shop.code = {};
  (await pg.query("SELECT role, code FROM ledger_account WHERE entity_id = $1 AND role IN ('cash','gst_collected','gst_paid')", [shop.entity])).rows.forEach((row) => (shop.code[row.role] = row.code));
  for (let m = 1; m <= 12; m++) ok(await j('/api/books/periods/2025-26/' + m + '/lock', { method: 'POST', token: shop.token, body: { reason: 'month done' } }), 'lock ' + m);
  ok(await j('/api/books/year/2025-26/close', { method: 'POST', token: shop.token, body: { returns_lodged: true } }), 'FY26 close');
  return shop;
}
const periodOn = async (shop, frequency, day) => {
  const table = ok(await j('/api/books/returns?frequency=' + frequency + '&on=' + day, { token: shop.token }), frequency + ' table').b;
  const row = (table.periods || []).find((p) => p.start <= day && day <= p.end);
  expect(row, 'no ' + frequency + ' period holds ' + day);
  return { period: row.period, frequency };
};
const close = (shop, period) => j('/api/books/gst/close', { method: 'POST', token: shop.token, body: period });
const pay = async (shop, period, amount, date) => ok(await j('/api/books/gst/pay', { method: 'POST', token: shop.token, body: Object.assign({ payment_ref: RUN + '-p' + ++serial, amounts: { gst_minor: amount }, bank: 'bank', date }, period) }), 'pay ' + amount);
const open = async (shop, month) => ok(await j('/api/books/periods/2026-27/' + month + '/unlock', { method: 'POST', token: shop.token, body: { reason: 'a late paper came', amend_tax: true } }), 'open month ' + month);
const entries = async (pg, shop) => Number((await pg.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [shop.entity])).rows[0].n);
const balance = async (pg, shop, role) => Number((await pg.query('SELECT COALESCE(SUM(l.dr_minor - l.cr_minor),0)::bigint AS n FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.role = $2', [shop.entity, role])).rows[0].n);
const monthStatus = async (pg, shop, month) => (await pg.query("SELECT status FROM fiscal_period WHERE entity_id = $1 AND fiscal_year = '2026-27' AND period = $2", [shop.entity, month])).rows[0].status;

/** the quarter of the header, closed once (and `paid` paid before the close) */
async function closedQuarter(pg, tag, paid) {
  const shop = await newShop(pg, tag);
  await gst(shop, '2026-07-10', 132000, 0);
  await gst(shop, '2026-08-10', 0, 50000);
  const q1 = await periodOn(shop, 'quarterly', '2026-08-15');
  if (paid) await pay(shop, q1, paid, '2026-10-05');
  const first = ok(await close(shop, q1), 'first close').b;
  return { shop, q1, first };
}
/** the closed_state the return page reads for the period holding the day */
const closedState = async (shop, frequency, day) => ok(await j('/api/books/returns?frequency=' + frequency + '&on=' + day, { token: shop.token }), frequency + ' return').b.closed_state || {};
const owes = (r, minor) => expect(r.status === 200 && Number(r.b.still_to_pay_total_minor) === minor, 'hand still to pay ' + minor + ': ' + said(r));

(async () => {
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    await kase('CA-A', 'late sale, no input left: no new entry, 920.00 owed, September locked again, a third close posts nothing', async () => {
      const { shop, q1 } = await closedQuarter(pg, 'a');
      await open(shop, 3);
      await gst(shop, '2026-09-20', 10000, 0);
      const before = await entries(pg, shop);
      const again = await close(shop, q1);
      owes(again, 92000);
      expect((await entries(pg, shop)) === before, 'no entry: ' + said(again));
      expect((await monthStatus(pg, shop, 3)) !== 'open', 'September locked again: ' + said(again));
      const third = await close(shop, q1);
      owes(third, 92000);
      expect(third.b.duplicate === true && /Nothing new to set off/.test(third.b.closed_note || ''), said(third));
      expect((await entries(pg, shop)) === before, 'the third close posts nothing');
      return said(third);
    });
    await kase('CA-A2', 'the same with 820.00 already paid: 100.00 owed', async () => {
      const { shop, q1 } = await closedQuarter(pg, 'p');
      await pay(shop, q1, 82000, '2026-10-05');
      await open(shop, 3);
      await gst(shop, '2026-09-20', 10000, 0);
      const again = await close(shop, q1);
      owes(again, 10000);
      return said(again);
    });
    await kase('CA-B', 'late purchase: a new set-off of 40.00 only, 780.00 owed, the first entry unchanged', async () => {
      const { shop, q1, first } = await closedQuarter(pg, 'b');
      await open(shop, 3);
      await gst(shop, '2026-09-20', 0, 4000);
      const before = await entries(pg, shop);
      const again = await close(shop, q1);
      owes(again, 78000);
      expect((await entries(pg, shop)) === before + 1 && again.b.entry_no !== first.entry_no, said(again));
      expect((await balance(pg, shop, 'gst_paid')) === 0, 'input all set off');
      owes(await close(shop, q1), 78000);
      return said(again);
    });
    await kase('CA-B2', 'a supplier credit note in a later quarter nobody has closed does not lower the set-off: 40.00, 780.00 owed', async () => {
      const { shop, q1 } = await closedQuarter(pg, 'n');
      await open(shop, 3);
      await gst(shop, '2026-09-20', 0, 4000);
      await gst(shop, '2026-10-02', 0, -500);
      const again = await close(shop, q1);
      owes(again, 78000);
      return said(again);
    });
    await kase('CA-C','sales credit note: no new entry, 720.00 owed', async () => {
      const { shop, q1 } = await closedQuarter(pg, 'c');
      await open(shop, 3);
      await gst(shop, '2026-09-20', -10000, 0);
      const before = await entries(pg, shop);
      const again = await close(shop, q1);
      owes(again, 72000);
      expect((await entries(pg, shop)) === before, said(again));
      return said(again);
    });
    await kase('CA-D', 'input a later close already used is not used again', async () => {
      const shop = await newShop(pg, 'd');
      await gst(shop, '2026-07-10', 10000, 0);
      await gst(shop, '2026-07-11', 0, 16000);
      await gst(shop, '2026-08-10', 20000, 0);
      const jul = await periodOn(shop, 'monthly', '2026-07-15'),
        aug = await periodOn(shop, 'monthly', '2026-08-15');
      ok(await close(shop, jul), 'July');
      ok(await close(shop, aug), 'August');
      await open(shop, 2);
      await open(shop, 1);
      await gst(shop, '2026-07-20', 3000, 0);
      const before = await entries(pg, shop);
      const again = await close(shop, jul);
      owes(again, 3000);
      expect((await entries(pg, shop)) === before, 'nothing set off twice: ' + said(again));
      expect((await balance(pg, shop, 'gst_paid')) === 0, 'input ledger ' + (await balance(pg, shop, 'gst_paid')));
      /* the whole way back: August was opened so that July could be, so it is closed again too; until then its months stand open */
      expect((await balance(pg, shop, 'gst_collected')) === -17000, 'books owe 170.00: ' + (await balance(pg, shop, 'gst_collected')));
      expect((await monthStatus(pg, shop, 1)) !== 'open' && (await monthStatus(pg, shop, 2)) === 'open', 'half way: July locked, August open');
      await pay(shop, jul, 3000, '2026-08-31');
      const later = await close(shop, aug);
      owes(later, 14000);
      expect(/Closed again/.test(later.b.closed_note || ''), said(later));
      expect((await entries(pg, shop)) === before + 1, 'only the payment was written');
      expect((await monthStatus(pg, shop, 2)) !== 'open', 'August locked again');
      owes(await close(shop, jul), 0);
      expect((await balance(pg, shop, 'gst_collected')) === -14000 && (await balance(pg, shop, 'gst_paid')) === 0, 'books after the payment');
      return said(later);
    });
    await kase('CA-E', 'paid too much after the figure went down: shown, not posted, and the period still closes again', async () => {
      const { shop, q1 } = await closedQuarter(pg, 'e');
      await pay(shop, q1, 82000, '2026-10-05'); /* AU refuses a payment above what is owed, so a surplus comes from the figure going DOWN after the payment */
      await open(shop, 3);
      await gst(shop, '2026-09-20', -10000, 0);
      const held = await close(shop, q1);
      owes(held, 0);
      expect(Number(held.b.excess_paid_minor.gst_minor) === 10000 && !held.b.surplus_entry_no && /not posted/.test(held.b.paid_note || ''), 'AU shows the 100.00 paid too much and posts no entry for it: ' + said(held));
      await open(shop, 3);
      await gst(shop, '2026-09-21', 5000, 0);
      const before = await entries(pg, shop);
      const again = await close(shop, q1);
      owes(again, 0);
      expect(Number(again.b.excess_paid_minor.gst_minor) === 5000 && (await entries(pg, shop)) === before, '50.00 still paid too much, nothing posted: ' + said(again));
      return said(again);
    });
    await kase('CA-F', 'a quarter month locked hard opens only as an amendment, by the reopen door too', async () => {
      const { shop, q1 } = await closedQuarter(pg, 'f');
      ok(await j('/api/books/periods/2026-27/3/lock', { method: 'POST', token: shop.token, body: { reason: 'accountant done', hard: true } }), 'hard lock');
      const bare = await j('/api/books/periods/2026-27/3/reopen', { method: 'POST', token: shop.token, body: { reason: 'a late paper came' } });
      expect(bare.status >= 400 && /amending that return/.test(JSON.stringify(bare.b)) && (await monthStatus(pg, shop, 3)) === 'hard_locked', said(bare));
      await open(shop, 3);
      await gst(shop, '2026-09-20', 10000, 0);
      const again = await close(shop, q1);
      owes(again, 92000);
      return said(again);
    });
    await kase('CA-G', 'ACC-667: a late entry in a closed quarter is said on the return, with close_again; closing again clears it', async () => {
      const { shop, q1 } = await closedQuarter(pg, 'g');
      const quiet = await closedState(shop, 'quarterly', '2026-08-15');
      expect(!quiet.changed_since && !quiet.close_again, 'nothing to say right after the close: ' + JSON.stringify(quiet));
      await open(shop, 3);
      await gst(shop, '2026-09-20', 10000, 0);
      const late = await closedState(shop, 'quarterly', '2026-08-15');
      expect(Number(late.still_to_pay_minor) === 82000 && late.changed_since && Number(late.changed_since.tax_moved_minor) === 10000 && late.close_again === true, 'carried 820.00, changed by 100.00: ' + JSON.stringify(late));
      owes(await close(shop, q1), 92000);
      const after = await closedState(shop, 'quarterly', '2026-08-15');
      expect(Number(after.still_to_pay_minor) === 92000 && !after.changed_since && !after.close_again, 'closed again: ' + JSON.stringify(after));
      return JSON.stringify(late);
    });
    await kase('CA-H', 'ACC-666: a month whose still-to-pay holds the unpaid month before says how much of it', async () => {
      const shop = await newShop(pg, 'h');
      await gst(shop, '2026-07-10', 10000, 0);
      await gst(shop, '2026-08-10', 5000, 0);
      ok(await close(shop, await periodOn(shop, 'monthly', '2026-07-15')), 'July');
      ok(await close(shop, await periodOn(shop, 'monthly', '2026-08-15')), 'August');
      const aug = await closedState(shop, 'monthly', '2026-08-15');
      expect(Number(aug.still_to_pay_minor) === 15000 && aug.earlier_unpaid && Number(aug.earlier_unpaid.minor) === 10000, 'August 150.00 of which July 100.00: ' + JSON.stringify(aug));
      await pay(shop, await periodOn(shop, 'monthly', '2026-07-15'), 10000, '2026-08-20');
      const july = await closedState(shop, 'monthly', '2026-07-15');
      expect(Number(july.still_to_pay_minor) === 0 && !july.earlier_unpaid, 'July paid: ' + JSON.stringify(july));
      return JSON.stringify(aug);
    });
    await kase('CA-I', 'a first close that wrote no claim row: closed again, its 50.00 is not claimed a second time in Oct-Dec', async () => {
      const shop = await newShop(pg, 'i');
      const bill = { supplier_gstin: '98765432122', my_gstin: AU.tax.number, price_includes_tax: false, lines: [{ name: 'September purchase', qty: 1, unit_price: 500, gst_rate: 10 }] };
      const bought = ok(await j('/api/books/events', { method: 'POST', token: shop.token, body: { kind: 'expense', class: 'sundry_expense', date: '2026-09-12', paid_from: 'bank', client_ref: RUN + '-i', narration: 'CA-I purchase', bill } }), 'purchase').b;
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]).toString('base64');
      ok(await j('/api/attachments', { method: 'POST', token: shop.token, body: { entry_id: bought.entry_id, name: 'tax-invoice.png', mime: 'image/png', data_base64: png } }), 'tax invoice');
      await pg.query("UPDATE cb_attachment SET created_at = '2026-09-13T02:00:00Z' WHERE entry_id = $1", [bought.entry_id]); /* held since September */
      const q1 = await periodOn(shop, 'quarterly', '2026-08-15');
      ok(await close(shop, q1), 'first close');
      const rows = "FROM books_change_log WHERE entity_id = $1 AND table_name = 'tax_close' AND field = 'credit_claimed'";
      const claimed = (await pg.query('SELECT new ' + rows, [shop.entity])).rows;
      expect(claimed.length === 1 && JSON.parse(claimed[0].new).ids.length === 1, 'the first close claimed the purchase: ' + JSON.stringify(claimed));
      await pg.query('DELETE ' + rows, [shop.entity]); /* a close that wrote no claim row */
      await open(shop, 3);
      ok(await close(shop, q1), 'closed again');
      const q2 = await periodOn(shop, 'quarterly', '2026-11-15');
      const bas = ok(await j('/api/books/returns?frequency=quarterly&period=' + encodeURIComponent(q2.period), { token: shop.token }), 'Oct-Dec BAS').b;
      const input = (bas.boxes || []).find((b) => [b.code, b.id, b.box, b.key].map(String).includes('1B'));
      expect(input && Number(input.amount_minor != null ? input.amount_minor : input.value_minor) === 0, 'Oct-Dec 1B must be 0, hand: 50.00 was claimed in Jul-Sep: ' + JSON.stringify(input));
      return JSON.stringify(input);
    });
  } finally {
    await pg.end();
  }
  finish('ACC-656');
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
