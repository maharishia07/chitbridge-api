'use strict';
/**
 * tests/au-release-a.realstack.cjs - AU pack release A (AU 1.0.10, 15 Dec 2026) ON REAL POSTGRES through the real routes, HAND figures written before the run (AUD, minor units):
 *   OVERPAY  (returns.overpay = refuse)  cash shop, October 2026, monthly: sale GST 100.00 paid at once (1A 10000) · expense A$110.00 + GST 11.00 with its tax invoice (1B 1100) · a credit sale GST 90.00 unpaid.
 *            Owed = 8900 (the return); the ledger holds output 19000. accrual shop (same entries): owed 17900.
 *     OV-1 pay 8900 accepted · OV-2 pay 8901 refused with the words "You owe A$89.00. This is A$0.01 more." · OV-3 pay 5000 then 3901 refused (3900 accepted)
 *     OV-4 accrual: 17900 accepted, 17901 refused · OV-5 after the whole 8900 is paid, 1 more is refused and says A$0.00 · OV-6 a payment NAMING September (owed 10000) of 10001 is refused though October adds more output to the ledger
 *   G1 LINES (BAS-G1-LINES-1) cash shop, one A$110.00 invoice (GST 10.00): unpaid G1 0 with no lines and NO note; A$20.00 received: G1 2000 = Sales 1818 + GST 182, split_ok true, no note; accrual G1 11000 = 10000 + 1000.
 *   CLOSE IN ORDER (returns.closeInOrder, BAS-CLOSE-SWEEP-1) cash shop, monthly, GST 100.00 collected each month paid at once:
 *     CS-1 October and November open: closing November does NOT close, answers needs_confirm with [OCT 10000, NOV 10000] oldest first and posts nothing
 *     CS-2 confirm { sweep: true, through: NOV }: both months closed, the amounts equal the previewed ones, owed 20000 (a closed unpaid October stays inside the owed figure); the same confirm again changes nothing
 *     CS-3 October carries a credit (input GST 150.00 against output 100.00): the list shows OCT 0 and NOV 5000, and what the confirm posts equals the preview, owed 5000
 *     CS-4 October already closed: closing November goes straight (no list)
 *   CLOSED STATE (BAS-CLOSED-STATE-1) a month closed and paid in full: GET /returns for it says closed, paid 10000 on 2026-11-05, still to pay 0, its 1A and payable_minor as before the close.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/au-release-a.realstack.cjs   (a named SIT box)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const Books = require('../lib/books');

const RUN = 'ar' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = (basis) => ({ country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis, period: 'monthly' } });
let n = 0;
const ref = () => RUN + '-' + ++n;
const chit = (tag) => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + tag;
const PNG = (seed) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, seed)]);
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 500);
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const boxOf = (answer, code) => { const row = (answer.boxes || []).find((b) => String(b.code) === code); return row ? Number(row.amount_minor) : null; };
const noteAbout = (answer, code) => (answer.notes || []).map(String).find((x) => { const hit = x.match(/breakdown by account does not add up to boxes? (.+?), so it is not shown/); return !!hit && hit[1].split(/, | and /).indexOf(String(code)) >= 0; }); /* ONE sentence names every box whose lines were hidden (P1-CLOSE-1217) */

/** a fresh AU shop on `basis` with books on and a customer */
async function newShop(tag, basis) {
  const shop = await freshShop(RUN + tag, 'AU release A ' + tag, AU(basis));
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on ' + tag);
  const made = ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: 'Buyer ' + RUN + tag, phone: '98400' + String(Date.now()).slice(-5) } }), 'customer').b;
  shop.party = made.customer && (made.customer.customer_identity_id || made.customer.party_id || made.customer.id);
  expect(shop.party, 'no customer id');
  shop.post = (event) => Books.postEntry(null, shop.entity, event);
  return shop;
}
/** a sale of `taxable` (GST at 10%) on a day: paid at once in cash, or left on the customer */
async function sale(shop, date, taxable, gst, paidAtOnce, tag) {
  const out = await shop.post({ type: 'sale_bill', date, currency: 'AUD', party: paidAtOnce ? null : shop.party, source_chit_id: chit('00' + (40 + ++n)), by_rate: [{ rate: 10, taxable, gst }], paid: paidAtOnce ? { cash: taxable + gst } : {}, round_off: 0, source_ref: 'bill:' + RUN + tag });
  expect(out && !out.refused && !out.error, 'sale ' + tag + ' not posted: ' + JSON.stringify(out).slice(0, 300));
}
/** an expense paid at once with its tax invoice attached (price ex-GST in major units, GST 10%) */
async function expense(shop, date, price, tag) {
  const made = ok(await j('/api/books/events', { method: 'POST', token: shop.token, body: { kind: 'expense', class: 'sundry_expense', date, paid_from: 'bank', client_ref: ref(), narration: 'Release A ' + tag, bill: { supplier_gstin: '98765432122', my_gstin: AU('cash').tax.number, price_includes_tax: false, lines: [{ name: 'Purchase ' + tag, qty: 1, unit_price: price, gst_rate: 10 }] } } }), 'expense ' + tag).b;
  ok(await j('/api/attachments', { method: 'POST', token: shop.token, body: { entry_id: made.entry_id, name: 'tax-invoice.png', mime: 'image/png', data_base64: PNG(51).toString('base64') } }), 'tax invoice ' + tag);
}
const keyOf = async (shop, day) => { const t = ok(await books(shop.token, '/returns?frequency=monthly&on=' + day), 'periods ' + day).b; const f = (t.periods || []).find((p) => p.start <= day && day <= p.end); expect(f && f.period, 'no monthly period holds ' + day); return f.period; };
const ret = async (shop, key) => ok(await books(shop.token, '/returns?frequency=monthly&period=' + encodeURIComponent(key)), 'return ' + key).b;
const pay = (shop, key, minor, challan, date) => j('/api/books/gst/pay', { method: 'POST', token: shop.token, body: { period: key, frequency: 'monthly', amounts: { gst_minor: minor }, bank: 'bank', challan_no: challan, date: date || '2026-11-05' } });
const closeBody = (key, extra) => Object.assign({ period: key, frequency: 'monthly' }, extra || {});
const close = (shop, key, extra) => j('/api/books/gst/close', { method: 'POST', token: shop.token, body: closeBody(key, extra) });
const wording = (r) => JSON.stringify(r.b || {});
/** the confirm of a list, carrying the figures the person saw (the page sends the list's own periods and amounts) */
const confirm = (shop, key, seen, extra) => close(shop, key, Object.assign({ sweep: true, through: key, previewed: (seen || []).map((p) => ({ period: p.period, amount_minor: p.amount_minor })) }, extra || {}));
/** the October fixture of the overpay cases */
async function octoberShop(tag, basis) {
  const shop = await newShop(tag, basis);
  await sale(shop, '2026-10-05', 1000, 100, true, tag + 's');
  await expense(shop, '2026-10-12', 110, tag + 'e');
  await sale(shop, '2026-10-06', 900, 90, false, tag + 'c');
  shop.oct = await keyOf(shop, '2026-10-15');
  return shop;
}
const closes = async (pg, shop) => Number((await pg.query("SELECT COUNT(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND source_ref LIKE 'gstclose:%'", [shop.entity])).rows[0].n);

(async () => {
  console.log('\n== AU release A - overpay, G1 lines, close in order, closed state - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    await kase('OV-1', 'cash: the October return owes 8900; paying exactly 8900 is accepted', async () => {
      const shop = await octoberShop('a', 'cash');
      const answer = await ret(shop, shop.oct);
      expect(Number(answer.payable_minor) === 8900, 'payable_minor ' + answer.payable_minor + ', hand 8900');
      const paid = await pay(shop, shop.oct, 8900, 'OV1-' + RUN);
      expect(paid.status === 200 && paid.b.ok !== false, 'pay 8900 ' + said(paid));
      return 'owed 8900, paid 8900';
    });
    await kase('OV-2', 'cash: 8901 is refused in words, "You owe A$89.00. This is A$0.01 more." (develop accepts it: its limit is the whole ledger, 19000)', async () => {
      const shop = await octoberShop('b', 'cash');
      const paid = await pay(shop, shop.oct, 8901, 'OV2-' + RUN);
      expect(paid.status >= 400 && /You owe A\$89\.00\. This is A\$0\.01 more\./.test(wording(paid)), 'answer ' + said(paid));
      expect(!/Run the period close first/.test(wording(paid)), 'the old words are gone');
      return wording(paid).slice(0, 160);
    });
    await kase('OV-3', 'cash: 5000 is accepted, then 3901 is refused and 3900 accepted', async () => {
      const shop = await octoberShop('c', 'cash');
      expect((await pay(shop, shop.oct, 5000, 'OV3a-' + RUN)).status === 200, 'first part');
      const over = await pay(shop, shop.oct, 3901, 'OV3b-' + RUN);
      expect(over.status >= 400 && /You owe A\$39\.00\. This is A\$0\.01 more\./.test(wording(over)), 'answer ' + said(over));
      const last = await pay(shop, shop.oct, 3900, 'OV3c-' + RUN);
      expect(last.status === 200, 'last part ' + said(last));
      return 'owed 8900 = 5000 + 3900';
    });
    await kase('OV-4', 'accrual: the same entries owe 17900; 17900 is accepted, 17901 refused', async () => {
      const shop = await octoberShop('d', 'accrual');
      const over = await pay(shop, shop.oct, 17901, 'OV4a-' + RUN);
      expect(over.status >= 400 && /You owe A\$179\.00\. This is A\$0\.01 more\./.test(wording(over)), 'answer ' + said(over));
      const exact = await pay(shop, shop.oct, 17900, 'OV4b-' + RUN);
      expect(exact.status === 200, 'exact ' + said(exact));
      return 'owed 17900';
    });
    await kase('OV-5', 'cash: once all 8900 is paid, 1 more is refused and the words say A$0.00', async () => {
      const shop = await octoberShop('e', 'cash');
      expect((await pay(shop, shop.oct, 8900, 'OV5a-' + RUN)).status === 200, 'full payment');
      const more = await pay(shop, shop.oct, 1, 'OV5b-' + RUN);
      expect(more.status >= 400 && /You owe A\$0\.00\. This is A\$0\.01 more\./.test(wording(more)), 'answer ' + said(more));
      return wording(more).slice(0, 120);
    });
    await kase('OV-6', 'cash: a payment NAMING September (owed 10000) of 10001 is refused although October puts 5000 more output in the ledger; 10000 is accepted', async () => {
      const shop = await newShop('f', 'cash');
      await sale(shop, '2026-09-10', 1000, 100, true, 'fs');
      await sale(shop, '2026-10-10', 500, 50, true, 'fo');
      const sep = await keyOf(shop, '2026-09-15');
      const over = await pay(shop, sep, 10001, 'OV6a-' + RUN);
      expect(over.status >= 400 && /You owe A\$100\.00\. This is A\$0\.01 more\./.test(wording(over)), 'answer ' + said(over));
      expect((await pay(shop, sep, 10000, 'OV6b-' + RUN)).status === 200, 'exact');
      return 'September owed 10000';
    });

    await kase('G1-UNPAID', 'cash: one unpaid A$110.00 invoice: G1 0 ties to its empty lines: no lines, no count, NO note (16 Dec: a box that is 0 says nothing)', async () => {
      const shop = await newShop('g', 'cash');
      await sale(shop, '2026-10-05', 100, 10, false, 'g');
      const answer = await ret(shop, await keyOf(shop, '2026-10-15')), g1 = (answer.boxes || []).find((b) => b.code === 'G1');
      expect(boxOf(answer, 'G1') === 0, 'G1 ' + boxOf(answer, 'G1') + ', hand 0');
      expect((g1.accounts || []).length === 0 && g1.accounts_n === 0 && g1.split_ok === true, 'G1 must list no ledger and tie: ' + JSON.stringify(g1));
      expect(!noteAbout(answer, 'G1') && !noteAbout(answer, '9'), 'a box that is 0 carries no note: ' + JSON.stringify(answer.notes));
      return 'G1 0, no lines, no note';
    });
    await kase('G1-PART', 'cash: A$20.00 of the A$110.00 received: G1 2000 = Sales 1818 + GST 182, the lines add up, no note', async () => {
      const shop = await newShop('h', 'cash');
      await sale(shop, '2026-10-05', 100, 10, false, 'h');
      ok(await j('/api/books/payments', { method: 'POST', token: shop.token, body: { party_id: shop.party, direction: 'in', amount_minor: 2000, currency: 'AUD', mode: 'bank', allocate: 'oldest_first', received_at: '2026-10-10', client_ref: RUN + 'hp', acknowledge: true } }), 'A$20.00 received');
      const answer = await ret(shop, await keyOf(shop, '2026-10-15')), g1 = (answer.boxes || []).find((b) => b.code === 'G1');
      expect(boxOf(answer, 'G1') === 2000, 'G1 ' + boxOf(answer, 'G1') + ', hand 2000');
      const amounts = (g1.accounts || []).map((a) => Number(a.amount_minor)).filter((x) => x !== 0).sort((x, y) => x - y);
      expect(JSON.stringify(amounts) === '[182,1818]' && g1.split_ok === true && !noteAbout(answer, 'G1'), 'lines ' + JSON.stringify(g1.accounts) + ' split_ok ' + g1.split_ok + ' notes ' + JSON.stringify(answer.notes));
      return 'G1 2000 = ' + amounts.join(' + ');
    });
    await kase('G1-ACCRUAL', 'accrual: the same invoice: G1 11000 = 10000 + 1000, the lines add up', async () => {
      const shop = await newShop('i', 'accrual');
      await sale(shop, '2026-10-05', 100, 10, false, 'i');
      const answer = await ret(shop, await keyOf(shop, '2026-10-15')), g1 = (answer.boxes || []).find((b) => b.code === 'G1');
      const amounts = (g1.accounts || []).map((a) => Number(a.amount_minor)).filter((x) => x !== 0).sort((x, y) => x - y);
      expect(boxOf(answer, 'G1') === 11000 && g1.split_ok === true && amounts.reduce((s, x) => s + x, 0) === 11000, 'G1 ' + boxOf(answer, 'G1') + ' lines ' + JSON.stringify(g1.accounts));
      return 'G1 11000';
    });

    const twoMonths = async (tag) => {
      const shop = await newShop(tag, 'cash');
      await sale(shop, '2026-10-05', 1000, 100, true, tag + 'o');
      await sale(shop, '2026-11-05', 1000, 100, true, tag + 'n');
      shop.oct = await keyOf(shop, '2026-10-15');
      shop.nov = await keyOf(shop, '2026-11-15');
      return shop;
    };
    await kase('CS-1', 'cash, October and November open: closing November asks first with [OCT 10000, NOV 10000] oldest first and posts nothing', async () => {
      const shop = await twoMonths('j');
      const asked = ok(await close(shop, shop.nov), 'close November');
      const list = (asked.b.periods || []).map((p) => [p.period, Number(p.amount_minor)]);
      expect(asked.b.needs_confirm === true && JSON.stringify(list) === JSON.stringify([[shop.oct, 10000], [shop.nov, 10000]]), 'answer ' + said(asked));
      const state = (await ret(shop, shop.oct)).periods.find((p) => p.period === shop.oct);
      expect(!state.closed && (await closes(pg, shop)) === 0, 'something closed: ' + JSON.stringify(state));
      return 'asked, nothing closed';
    });
    await kase('CS-2', 'confirm { sweep, through }: both months closed, amounts equal the preview, owed 20000, a second confirm changes nothing', async () => {
      const shop = await twoMonths('k');
      const asked2 = ok(await close(shop, shop.nov), 'ask').b; expect(asked2.needs_confirm === true && Array.isArray(asked2.periods), 'no list: ' + JSON.stringify(asked2).slice(0, 300));
      const preview = asked2.periods;
      const done = ok(await confirm(shop, shop.nov, preview), 'confirm');
      const answers = done.b.closed || [];
      expect(answers.length === 2 && answers[0].period === shop.oct && answers[1].period === shop.nov, 'closed list ' + said(done));
      expect(answers.every((a, i) => Number(a.amount_minor) === Number(preview[i].amount_minor)), 'the amounts moved between the preview and the close: ' + JSON.stringify([preview, answers]));
      const after = await ret(shop, shop.nov);
      expect(after.periods.filter((p) => p.closed).length >= 2, 'both closed: ' + JSON.stringify(after.periods.map((p) => [p.period, p.closed])));
      const owed = Number(answers[1].still_to_pay_total_minor);
      expect(owed === 20000, 'owed ' + owed + ', hand 20000 (a closed unpaid October stays inside)');
      const again = await confirm(shop, shop.nov, preview);
      expect(again.status === 200, 'retry ' + said(again));
      const before = await closes(pg, shop);
      await confirm(shop, shop.nov, preview);
      expect((await closes(pg, shop)) === before, 'a retry wrote another close');
      return 'owed 20000, retry quiet';
    });
    await kase('CS-3', 'October carries a credit (input GST 150.00 vs output 100.00): list OCT 0, NOV 5000; the confirm posts the same; owed 5000', async () => {
      const shop = await newShop('l', 'cash');
      await sale(shop, '2026-10-05', 1000, 100, true, 'lo');
      await expense(shop, '2026-10-12', 1500, 'le');
      await sale(shop, '2026-11-05', 1000, 100, true, 'ln');
      shop.oct = await keyOf(shop, '2026-10-15');
      shop.nov = await keyOf(shop, '2026-11-15');
      const asked3 = ok(await close(shop, shop.nov), 'ask').b; expect(asked3.needs_confirm === true && Array.isArray(asked3.periods), 'no list: ' + JSON.stringify(asked3).slice(0, 300));
      const preview = asked3.periods.map((p) => [p.period, Number(p.amount_minor)]);
      expect(JSON.stringify(preview) === JSON.stringify([[shop.oct, 0], [shop.nov, 5000]]), 'preview ' + JSON.stringify(preview));
      const done = ok(await confirm(shop, shop.nov, asked3.periods), 'confirm').b.closed || [];
      expect(JSON.stringify(done.map((a) => [a.period, Number(a.amount_minor)])) === JSON.stringify(preview) && Number(done[1].still_to_pay_total_minor) === 5000, 'confirm ' + JSON.stringify(done));
      return 'preview = confirm, owed 5000';
    });
    await kase('CS-4', 'October already closed: closing November goes straight, no list', async () => {
      const shop = await twoMonths('m');
      ok(await close(shop, shop.oct), 'close October (nothing before it)');
      const nov = ok(await close(shop, shop.nov), 'close November');
      expect(nov.b.needs_confirm !== true && nov.b.ok !== false, 'asked again: ' + said(nov));
      return 'straight';
    });

    await kase('CS-5', 'the press and the confirm use the SAME client_ref (as the page does): the press writes nothing under it, the confirm closes both months', async () => {
      const shop = await twoMonths('o');
      const clientRef = 'gstclose-' + shop.nov;
      const asked = ok(await close(shop, shop.nov, { client_ref: clientRef }), 'press').b;
      expect(asked.needs_confirm === true, 'no list: ' + JSON.stringify(asked).slice(0, 200));
      expect((await closes(pg, shop)) === 0, 'the press wrote a close');
      expect((await ret(shop, shop.nov)).periods.every((p) => !p.closed), 'the press closed a month');
      const done = ok(await confirm(shop, shop.nov, asked.periods, { client_ref: clientRef }), 'confirm').b;
      expect(done.needs_confirm !== true && (done.closed || []).length === 2, 'the confirm was answered from the press: ' + JSON.stringify(done).slice(0, 300));
      const states = (await ret(shop, shop.nov)).periods.filter((p) => p.closed).map((p) => p.period);
      expect(states.indexOf(shop.oct) >= 0 && states.indexOf(shop.nov) >= 0, 'closed after the confirm: ' + JSON.stringify(states)); /* a month with nothing to set off posts no entry, so the state is read, not counted */
      const again = ok(await confirm(shop, shop.nov, asked.periods, { client_ref: clientRef }), 'retry');
      expect(again.status === 200 && again.b.needs_confirm !== true && (await closes(pg, shop)) === 0, 'a retry wrote another close: ' + said(again));
      return 'press quiet, confirm closed 2, retry quiet';
    });

    await kase('CS-6', 'an entry is posted between the list and the confirm: the confirm with the OLD figures is refused (BOOKS_CLOSE_CHANGED) with the new list and closes nothing; with the new figures it closes at them', async () => {
      const shop = await twoMonths('r');
      const asked = ok(await close(shop, shop.nov), 'press').b;
      expect(JSON.stringify(asked.periods.map((p) => [p.period, Number(p.amount_minor)])) === JSON.stringify([[shop.oct, 10000], [shop.nov, 10000]]), 'list ' + JSON.stringify(asked.periods));
      await sale(shop, '2026-10-20', 1000, 100, true, 'rlate'); /* October now owes 20000 */
      const stale = ok(await confirm(shop, shop.nov, asked.periods), 'confirm with the old figures').b;
      expect(stale.needs_confirm === true && stale.code === 'BOOKS_CLOSE_CHANGED' && stale.ok === false, 'answer ' + JSON.stringify(stale).slice(0, 300));
      expect(JSON.stringify(stale.periods.map((p) => [p.period, Number(p.amount_minor)])) === JSON.stringify([[shop.oct, 20000], [shop.nov, 10000]]), 'new list ' + JSON.stringify(stale.periods));
      expect((await ret(shop, shop.nov)).periods.every((p) => !p.closed) && (await closes(pg, shop)) === 0, 'the refused confirm closed something');
      const fresh = ok(await confirm(shop, shop.nov, stale.periods), 'confirm with the new figures').b;
      expect(fresh.needs_confirm !== true && JSON.stringify((fresh.closed || []).map((p) => [p.period, Number(p.amount_minor)])) === JSON.stringify([[shop.oct, 20000], [shop.nov, 10000]]), 'closed at ' + JSON.stringify(fresh).slice(0, 300));
      return 'old figures refused, new figures closed';
    });
    await kase('CS-7', 'a confirm that sends no figures is refused the same way and closes nothing', async () => {
      const shop = await twoMonths('s');
      ok(await close(shop, shop.nov), 'press');
      const bare = ok(await close(shop, shop.nov, { sweep: true, through: shop.nov }), 'confirm without figures').b;
      expect(bare.code === 'BOOKS_CLOSE_CHANGED' && bare.needs_confirm === true, 'answer ' + JSON.stringify(bare).slice(0, 300));
      expect((await ret(shop, shop.nov)).periods.every((p) => !p.closed), 'it closed something');
      return 'refused';
    });

    await kase('CS-8', 'the running month cannot be closed on an in-order pack: 422 PERIOD_NOT_ENDED, October (open, earlier) is NOT swept, nothing is written', async () => {
      const shop = await octoberShop('u', 'accrual');
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' }); /* the shop's own day */
      const running = await keyOf(shop, today);
      const before = await closes(pg, shop);
      const r = await close(shop, running);
      expect(r.status === 422 && r.b && r.b.code === 'PERIOD_NOT_ENDED', 'asked for the running month: ' + said(r));
      expect((await closes(pg, shop)) === before, 'a close was written');
      const states = (await ret(shop, shop.oct)).periods.filter((p) => p.closed).map((p) => p.period);
      expect(states.length === 0, 'October (or another month) was closed by the refused request: ' + JSON.stringify(states));
      return 'refused before any sweep, October still open';
    });
    await kase('CL-1', 'a month closed and paid in full reads closed, paid 10000 on 2026-11-05, still to pay 0, its figures as they were before the close', async () => {
      const shop = await newShop('n', 'cash');
      await sale(shop, '2026-10-05', 1000, 100, true, 'no');
      const key = await keyOf(shop, '2026-10-15');
      const before = await ret(shop, key);
      ok(await close(shop, key), 'close');
      ok(await pay(shop, key, 10000, 'CL1-' + RUN, '2026-11-05'), 'pay');
      const after = await ret(shop, key), c = after.closed_state || {};
      expect(c.closed === true && Number(c.paid_minor) === 10000 && c.paid_on === '2026-11-05' && Number(c.still_to_pay_minor) === 0, 'closed_state ' + JSON.stringify(c));
      expect(boxOf(after, '1A') === boxOf(before, '1A') && Number(after.payable_minor) === Number(before.payable_minor), 'figures moved: ' + JSON.stringify([boxOf(before, '1A'), boxOf(after, '1A'), before.payable_minor, after.payable_minor]));
      return 'closed_state ' + JSON.stringify(c);
    });
    const closedMonth = async (tag, paidMinor) => {
      const shop = await newShop(tag, 'cash');
      await sale(shop, '2026-10-05', 1000, 100, true, tag + 'o');
      const key = await keyOf(shop, '2026-10-15');
      ok(await close(shop, key), 'close');
      if (paidMinor) ok(await pay(shop, key, paidMinor, 'CL-' + tag + RUN, '2026-11-05'), 'pay');
      return (await ret(shop, key)).closed_state || {};
    };
    await kase('CL-2', 'part paid: owed 10000, paid 4000 on 2026-11-05 reads paid 4000, still to pay 6000 (paid + still = the owed figure)', async () => {
      const c = await closedMonth('p', 4000);
      expect(c.closed === true && Number(c.paid_minor) === 4000 && c.paid_on === '2026-11-05' && Number(c.still_to_pay_minor) === 6000, 'closed_state ' + JSON.stringify(c));
      return JSON.stringify(c);
    });
    await kase('CL-3', 'closed and unpaid: reads closed, paid 0, still to pay 10000', async () => {
      const c = await closedMonth('q', 0);
      expect(c.closed === true && Number(c.paid_minor) === 0 && Number(c.still_to_pay_minor) === 10000, 'closed_state ' + JSON.stringify(c));
      return JSON.stringify(c);
    });
  } finally {
    await pg.end();
  }
  finish('au-release-a');
})().catch((error) => { console.error(error); process.exit(1); });
