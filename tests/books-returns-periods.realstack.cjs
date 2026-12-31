'use strict';
/**
 * tests/books-returns-periods.realstack.cjs — requirement 17 on REAL Postgres: GET /returns?count= adds by_period, the last returns side by side. AU, NZ, AE (India has no return from the books).
 *   RP-1 an open period's column is the return read alone · RP-2 a closed period nothing was posted into: boxes from the books, agreeing with the close (net 6,000 by hand: 10,000 collected - 4,000 paid)
 *   RP-4 a GST-free sale posted into the closed period (a return's close does not hard-lock the months): no boxes, although the net did not move · RP-5 the page's own answer is the same with and without count
 *   RP-6 a credit carried in, as the close before is stored as holding over: the boxes agree
 *   NOT HERE, and not provable on a server: a stored net that cannot be tied to the worked one with nothing posted since (the books are insert-only, so a stored close cannot be altered).
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/books-returns-periods.realstack.cjs   LOCAL OR A NAMED SIT BOX ONLY (the harness refuses anything else)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
/* the NZ and AE cases are dated from the shop's own today, so they stay in "last year" on any day */
const CLOCK = require('../lib/shop-clock'), REGULATION = require('../lib/regulation'), ENGINES = require('../lib/books-engines'), YEARS = require('../lib/books-year-past');
const RUN = 'rp' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const said = (value) => JSON.stringify(value).slice(0, 900);
(async () => {
  console.log('\n══ GET /returns?count= on real Postgres · ' + RUN + ' ══\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN, 'Returns Periods', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016' } });
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    await pg.query("UPDATE books_setting SET enabled_at = '2025-07-02T05:00:00Z' WHERE entity_id = $1", [shop.entity]);
    const code = {};
    (await pg.query("SELECT role, code FROM ledger_account WHERE entity_id = $1 AND role IN ('cash','sales','gst_collected','gst_paid')", [shop.entity])).rows.forEach((row) => (code[row.role] = row.code));
    const journal = (lines, ref, date) => j('/api/books/events', { method: 'POST', token: shop.token, body: { event: { kind: 'journal', narration: 'GST ' + ref, date, lines, client_ref: RUN + ref } } });
    const read = async (query) => (await j('/api/books/returns?' + query, { token: shop.token })).b;
    /* a sale and a purchase, not money against GST alone: that shape is a payment to the tax office and is left out of the boxes */
    const bought = async (shopId) => (await pg.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND nature = 'expense' AND NOT is_group ORDER BY (role = 'purchases') DESC NULLS LAST, code LIMIT 1", [shopId])).rows[0].code;
    const spent = await bought(shop.entity);
    ok(await journal([{ code: code.cash, dr_minor: 110000 }, { code: code.sales, cr_minor: 100000 }, { code: code.gst_collected, cr_minor: 10000 }], 'out', '2025-08-10'), 'a sale with GST');
    ok(await journal([{ code: spent, dr_minor: 40000 }, { code: code.gst_paid, dr_minor: 4000 }, { code: code.cash, cr_minor: 44000 }], 'in', '2025-08-10'), 'a purchase with GST');
    ok(await journal([{ code: code.cash, dr_minor: 22000 }, { code: code.sales, cr_minor: 20000 }, { code: code.gst_collected, cr_minor: 2000 }], 'q2', '2025-11-10'), 'a sale with GST in Q2');
    const columns = async () => { const reply = await read('period=2025-Q2&count=2'); return ((reply.by_period || {}).columns) || []; };
    await kase('RP-1', 'an open period: its column is the return read alone', async () => {
      const [first, second] = await columns(), alone = await read('period=2025-Q2');
      expect(first && first.period === '2025-Q1' && second && second.period === '2025-Q2', said([first, second]));
      expect(second.lodged === null && second.net_minor === alone.net_minor && JSON.stringify(second.boxes) === JSON.stringify(alone.boxes), said(second));
      return said(second.net_minor);
    });
    /* by hand: 1A goes 100.00 -> 20.00 (-80.00, -80%), the net 60.00 -> 20.00 (-40.00); the first column has no change */
    await kase('RP-7', 'every box and the net say the change from the period before', async () => {
      const [first, second] = await columns(), box = (second.box_changes || {})['1A'] || {};
      expect(first.net_change_minor === undefined && box.change_minor === -8000 && box.change_bp === -8000 && second.net_change_minor === -4000, said([first.net_change_minor, box, second.net_change_minor]));
      return said(box);
    });
    ok(await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { fy: '2025-26', period: '2025-Q1' } }), 'gst close');
    await kase('RP-2', 'closed and untouched: net 6,000 from the close, boxes agree with the return read alone', async () => {
      const [first] = await columns(), alone = await read('period=2025-Q1');
      expect(first.boxes_note === 'agreed' && first.net_minor === 6000 && first.lodged && first.lodged.net_minor === 6000 && JSON.stringify(first.boxes) === JSON.stringify(alone.boxes), said({ alone_net: alone.net_minor, all_boxes: (alone.boxes || []).length, notes: alone.notes, code: alone.code || alone.error || null, alone_boxes:(alone.boxes || []).filter((box) => box.amount_minor || box.tax_minor).map((box) => [box.code, box.amount_minor, box.tax_minor]), column: first }));
      return said(first.lodged);
    });
    await kase('RP-4', 'a GST-free sale posted into the closed period: no boxes although the net is the same', async () => {
      ok(await j('/api/books/periods/2025-26/3/unlock', { method: 'POST', token: shop.token, body: { reason: 'a sale was missed', amend_tax: true } }), 'September opened again');
      ok(await journal([{ code: code.cash, dr_minor: 700 }, { code: code.sales, cr_minor: 700 }], 'late', '2025-09-20'), 'late sale');
      const [first] = await columns();
      expect(first.boxes_note === 'changed' && first.boxes === null && first.net_minor === 6000, said(first));
      return said(first);
    });
    await kase('RP-8', 'year on year: the same quarter of each year held, the one before the books said so', async () => {
      const cols = ((await read('period=2025-Q2&count=5&every=year')).by_period || {}).columns || [];
      /* the period table holds last year and this one, so 2024-Q2 is not there to stand beside it */
      expect(cols.length === 1 && cols[0].period === '2025-Q2' && cols[0].net_change_minor === undefined, said(cols.map((column) => column.period)));
      const two = ((await read('period=2026-Q2&count=5&every=year')).by_period || {}).columns || [];
      expect(two.length === 2 && two[0].period === '2025-Q2' && two[1].period === '2026-Q2', said(two.map((column) => column.period)));
      return said(cols.map((column) => column.period));
    });
    await kase('RP-5', 'the page itself is the same with count', async () => {
      const bare = await read('period=2025-Q2'), counted = await read('period=2025-Q2&count=4');
      delete counted.by_period;
      expect(JSON.stringify(bare) === JSON.stringify(counted), said([bare.net_minor, counted.net_minor]));
      return said(bare.net_minor);
    });
    /* a credit carried in: Q1 collected 10.00, paid 40.00 (held over 30.00); Q2 collected 50.00, so its close owes 20.00 while its boxes, worked, make 50.00 */
    const two = await freshShop(RUN + 'c', 'Returns Carried', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016' } });
    ok(await j('/api/books/enable', { method: 'POST', token: two.token }), 'books on (second shop)');
    await pg.query("UPDATE books_setting SET enabled_at = '2025-07-02T05:00:00Z' WHERE entity_id = $1", [two.entity]);
    const codes = {};
    (await pg.query("SELECT role, code FROM ledger_account WHERE entity_id = $1 AND role IN ('cash','sales','gst_collected','gst_paid')", [two.entity])).rows.forEach((row) => (codes[row.role] = row.code));
    const spentTwo = await bought(two.entity);
    const post = async (lines, ref, date) => ok(await j('/api/books/events', { method: 'POST', token: two.token, body: { event: { kind: 'journal', narration: 'GST ' + ref, date, lines, client_ref: RUN + 'c' + ref } } }), ref);
    await post([{ code: codes.cash, dr_minor: 11000 }, { code: codes.sales, cr_minor: 10000 }, { code: codes.gst_collected, cr_minor: 1000 }], 'out1', '2025-08-10');
    await post([{ code: spentTwo, dr_minor: 40000 }, { code: codes.gst_paid, dr_minor: 4000 }, { code: codes.cash, cr_minor: 44000 }], 'in1', '2025-08-10');
    ok(await j('/api/books/gst/close', { method: 'POST', token: two.token, body: { fy: '2025-26', period: '2025-Q1' } }), 'close Q1');
    await post([{ code: codes.cash, dr_minor: 55000 }, { code: codes.sales, cr_minor: 50000 }, { code: codes.gst_collected, cr_minor: 5000 }], 'out2', '2025-11-10');
    ok(await j('/api/books/gst/close', { method: 'POST', token: two.token, body: { fy: '2025-26', period: '2025-Q2' } }), 'close Q2');
    const second = async () => (((await j('/api/books/returns?period=2025-Q2&count=2', { token: two.token })).b.by_period || {}).columns || [])[1] || {};
    await kase('RP-6', 'a carried-in credit that the close before is stored as holding over: the boxes agree, net 20.00', async () => {
      const column = await second();
      expect(column.boxes_note === 'agreed' && column.net_minor === 2000 && Array.isArray(column.boxes), said(column));
      return said(column.lodged);
    });
    /* NZ, AE: the periods are the return's own; 100.00 collected and 40.00 paid in the first, 20.00 collected in the second. India is not here: its GST return is made from the bills, not from these books (RETURN_FROM_RAIL), so GET /returns has nothing to set side by side */
    const OTHERS = [
      { country: 'NZ', currency: 'NZD', fy_start_month: 4, timezone: 'Pacific/Auckland', number: '49091850', out: 'output_gst', input: 'input_gst', extra: { frequency: 'monthly' },particulars: { basis: 'invoice', period: 'monthly' }, sale: 60000, buy: 20000 },
      { country: 'AE', currency: 'AED', fy_start_month: 1, timezone: 'Asia/Dubai', number: '100000000000003', out: 'output_vat', input: 'input_vat', extra: { stagger: '1' }, sale: 180000, buy: 60000 }
    ];
    for (const item of OTHERS) {
      await kase(item.country + '-1', 'open period equals the return alone; closed and untouched agrees at 60.00; a later entry says changed', async () => {
        const other = await freshShop(RUN + item.country.toLowerCase(), 'Returns ' + item.country, { country: item.country, currency: item.currency, fy_start_month: item.fy_start_month, timezone: item.timezone, tax: { registered: true, number: item.number }, particulars: item.particulars });
        ok(await j('/api/books/enable', { method: 'POST', token: other.token }), 'books on');
        if (item.particulars) { /* the return period is an ask the switch-on does not require, so the harness does not save it */
          const profile = ok(await j('/api/governance/country-setup', { token: other.token }), 'country profile').b;
          ok(await j('/api/governance/country-setup', { method: 'PUT', token: other.token, body: { country: profile.country.code, currency: profile.currency, fy_start_month: profile.fy_start_month, timezone: profile.timezone, tax: profile.tax, particulars: Object.assign({}, profile.asked, item.particulars) } }), 'return period saved');
        }
        /* August and November of the last financial year of the pack (the years the return list itself takes), and the books on from that July */
        const pack = REGULATION.packFor(item.country), packs = ENGINES.packs();
        const [lastYear] = YEARS.returnYears(pack, CLOCK.today(item.timezone), []);
        const startYear = ENGINES.ymd(packs.fyRange(lastYear, pack).start).slice(0, 4);
        const august = startYear + '-08-10', november = startYear + '-11-10';
        await pg.query('UPDATE books_setting SET enabled_at = $2 WHERE entity_id = $1', [other.entity, startYear + '-07-02T05:00:00Z']);
        const roles = {};
        (await pg.query('SELECT role, code FROM ledger_account WHERE entity_id = $1 AND role = ANY($2::text[])', [other.entity, ['cash', 'sales', item.out, item.input]])).rows.forEach((row) => (roles[row.role] = row.code));
        const send = async (lines, ref, date) => ok(await j('/api/books/events', { method: 'POST', token: other.token, body: { event: { kind: 'journal', narration: 'tax ' + ref, date, lines, client_ref: RUN + item.country + ref } } }), ref);
        const ask = (more) => new URLSearchParams(Object.assign({}, item.extra, more)).toString();
        const get = async (more) => (await j('/api/books/returns?' + ask(more), { token: other.token })).b;
        /* a sale and a purchase at the country's rate, never money against tax alone (that is a payment to the tax office, left out of the boxes): 90.00 collected - 30.00 paid */
        const spentHere = await bought(other.entity);
        await send([{ code: roles.cash, dr_minor: item.sale + 9000 }, { code: roles.sales, cr_minor: item.sale }, { code: roles[item.out], cr_minor: 9000 }], 'out', august);
        await send([{ code: spentHere, dr_minor: item.buy }, { code: roles[item.input], dr_minor: 3000 }, { code: roles.cash, cr_minor: item.buy + 3000 }], 'in', august);
        await send([{ code: roles.cash, dr_minor: item.sale + 9000 }, { code: roles.sales, cr_minor: item.sale }, { code: roles[item.out], cr_minor: 9000 }], 'next', november);
        const table = await get({});
        const holds = (day) => (table.periods || []).find((one) => one.start <= day && day <= one.end);
        const p1 = holds(august), p2 = holds(november);
        expect(p1 && p2, 'two ended periods: ' + said(table));
        /* a monthly filer has months between the two: each column is found by its own period */
        const cols = async () => (((await get({ period: p2.period, count: 6 })).by_period || {}).columns) || [];
        const column = async (span) => (await cols()).find((one) => one.period === span.period) || {};
        const open = await column(p2), alone2 = await get({ period: p2.period });
        expect(open.net_minor === alone2.net_minor && JSON.stringify(open.boxes) === JSON.stringify(alone2.boxes), 'open: ' + said([open, alone2.net_minor]));
        ok(await j('/api/books/gst/close', { method: 'POST', token: other.token, body: Object.assign({ period: p1.period }, item.extra) }), 'close ' + p1.period);
        const shut = await column(p1), alone1 = await get({ period: p1.period });
        expect(shut.boxes_note === 'agreed' && shut.net_minor === 6000 && JSON.stringify(shut.boxes) === JSON.stringify(alone1.boxes), 'closed: ' + said(shut));
        /* the month to open again is the one the first period ends in, by the pack's financial year and month number */
        const year = packs.fiscalYearOf(p1.end, pack), number = Number(packs.periodOf(p1.end, pack));
        ok(await j('/api/books/periods/' + year + '/' + number + '/unlock', { method: 'POST', token: other.token, body: { reason: 'a sale was missed', amend_tax: true } }), 'the last month of ' + p1.period + ' opened again');
        await send([{ code: roles.cash, dr_minor: 700 }, { code: roles.sales, cr_minor: 700 }], 'late', p1.end);
        const moved = await column(p1);
        expect(moved.boxes_note === 'changed' && moved.boxes === null && moved.net_minor === 6000, 'after a later entry: ' + said(moved));
        return said([p1.period, p2.period]);
      });
    }
    await kase('IN-0', 'India: no return is read from these books, so there is nothing to set side by side and no compare choice shows', async () => {
      const india = await freshShop(RUN + 'in', 'Returns IN', { country: 'IN', currency: 'INR', fy_start_month: 4, timezone: 'Asia/Kolkata', tax: { registered: true, number: '29AAGCB7383J1Z4' }, particulars: { period: 'monthly' } });
      ok(await j('/api/books/enable', { method: 'POST', token: india.token }), 'books on');
      const answer = (await j('/api/books/returns?count=4', { token: india.token })).b;
      expect(answer.code === 'RETURN_FROM_RAIL' && !answer.form && !answer.period && !answer.by_period, said(answer));
      return said(answer.code);
    });
  } finally { await pg.end(); }
  finish('GET /returns by period');
})().catch((e) => { console.error(e); process.exit(2); });
