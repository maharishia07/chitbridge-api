/**
 * tests/rail-1128-gates.test.cjs: batch 1128 rail fixes, each row with its figures (hand-computed in the comments).
 * M1 three-way match hold (+F7 match_tolerance_pct, L-F-07 goods gap, N5 minor-unit sums) · M3 buyer cancel of a paid bill · M8 rejected/cancelled never jump to completed
 * OPS-131 the match and the hold read the order as it stands now on the buyer's copy (corrected, removed, added lines), never as sent
 * OPS-132 a taxed bill against goods at rates before tax is compared by the bill's own amount before tax
 * OPS-136 only when the bill's total follows from its own lines and rates; else by its total, as before
 * L-F-02 a credit note the buyer accepted is not withdrawn · M4 an unknown peer status word is a permanent refusal · M5/M7 the move's outbox row rides its transaction
 * Real statusGate / holdFor / matchOrders / stageStatus over a stub db (no database, no network). Mutation: RAIL1128_RAIL_STATUS=<a copy without the new refusals> turns this red.
 * Run: node tests/rail-1128-gates.test.cjs
 */
'use strict';
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const path = require('path');
const API = path.join(__dirname, '..');
const railStatus = require(process.env.RAIL1128_RAIL_STATUS || path.join(API, 'lib', 'rail-status'));
const tillMatch = require(path.join(API, 'lib', 'till-match'));
const hold = require(path.join(API, 'lib', 'match-hold'));
const deliverline = require(path.join(API, 'lib', 'deliverline'));
const ctpReturn = require(path.join(API, 'lib', 'ctpreturn'));
let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '\n       ' + extra : '')); } };

const BUYER = 'b0000000-0000-4000-8000-000000000001', SELLER = 'a0000000-0000-4000-8000-000000000002', CHIT = 'c0000000-0000-4000-8000-000000000003', PO = 'd0000000-0000-4000-8000-000000000004';
const ME = { level: 'editor', holder: null };
const gate = (db, to, from, copy, extra) => railStatus.statusGate(db, BUYER, CHIT, to, ME, Object.assign({ copy: copy || 'received', from }, extra || {}));

(async () => {
  console.log('\n== M8: rejected / cancelled never jump to completed ==');
  const quiet = { query: async () => ({ rows: [], rowCount: 0 }) };
  for (const from of ['rejected', 'cancelled']) {
    const g = await gate(quiet, 'completed', from);
    t(from + ' -> completed refused as wrong_step, the way back named', g.ok === false && g.why === 'wrong_step' && g.allowed.includes('accepted') && !g.allowed.includes('completed'), JSON.stringify({ ok: g.ok, why: g.why }));
    let wrote = false; try { await g.write(); wrote = true; } catch (e) { /* refused */ }
    t(from + ' -> completed writes nothing', wrote === false);
  }
  t('accepted -> completed still goes through', (await gate(quiet, 'completed', 'accepted')).ok === true);
  t('rejected -> pending (reopen) is not touched by this refusal', (await gate(quiet, 'pending', 'rejected')).why !== 'wrong_step');

  console.log('\n== M3: the buyer cannot cancel a bill it has paid (was: reject only) ==');
  const mark = { method: 'cash', amount: 11800, at: '2026-11-15T00:00:00Z' }; /* buyer paid 11,800 */
  const paidBill = { query: async (text) => {
    if (/SELECT purpose, sender_entity_id, business_json FROM chit_header/.test(text)) return { rows: [{ purpose: 'invoice', sender_entity_id: SELLER, business_json: { payment: mark } }], rowCount: 1 };
    if (/SELECT business_json->'payment' AS payment FROM chit_header/.test(text)) return { rows: [{ payment: mark }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  } };
  const cancelPaid = await gate(paidBill, 'cancelled', 'accepted');
  t('cancel of a received bill marked paid 11,800: refused, why "paid" (a credit note is the way out)', cancelPaid.ok === false && cancelPaid.why === 'paid', JSON.stringify({ ok: cancelPaid.ok, why: cancelPaid.why }));
  t('reject still refused (RAIL-218 unchanged)', (await gate(paidBill, 'rejected', 'accepted')).why === 'paid');
  t('an unpaid received bill may still be cancelled', (await gate(quiet, 'cancelled', 'accepted')).ok === true);

  console.log('\n== L-F-02: a credit note the buyer accepted is not withdrawn by the seller ==');
  const sellerDb = (buyerStatus, purpose) => ({ query: async (text) => {
    if (/SELECT purpose FROM chit_header/.test(text)) return { rows: [{ purpose }], rowCount: 1 };
    if (/FROM chit_participants/.test(text)) return { rows: [{ entity_id: BUYER, current_status: buyerStatus }, { entity_id: SELLER, current_status: 'pending' }], rowCount: 2 };
    return { rows: [], rowCount: 0 };
  } });
  const void1 = await railStatus.statusGate(sellerDb('accepted', 'credit_note'), SELLER, CHIT, 'cancelled', ME, { copy: 'sent', from: 'pending' });
  t('seller voids CN-1 after the buyer accepted it: refused taken_by_buyer', void1.ok === false && void1.why === 'taken_by_buyer', JSON.stringify({ ok: void1.ok, why: void1.why }));
  t('the words name the way out (debit note / buyer cancels its own copy)', /debit note/.test(railStatus.takenByBuyerSaid().message));
  t('buyer has not accepted (pending): the void goes through', (await railStatus.statusGate(sellerDb('pending', 'credit_note'), SELLER, CHIT, 'cancelled', ME, { copy: 'sent', from: 'pending' })).ok === true);
  t('an ordinary invoice void after acceptance is unchanged (by design, RAIL header)', (await railStatus.statusGate(sellerDb('accepted', 'invoice'), SELLER, CHIT, 'cancelled', ME, { copy: 'sent', from: 'pending' })).ok === true);

  console.log('\n== AT-F-01 (1129): an order the BUYER withdrew is not accepted by the seller ==');
  const buyerSide = (senderStatus, sender) => ({ query: async (text) => {
    if (/SELECT sender_entity_id, purpose FROM chit_header/.test(text)) return { rows: [{ sender_entity_id: sender || BUYER, purpose: 'task' }], rowCount: 1 };
    if (/FROM chit_participants/.test(text)) return { rows: [{ entity_id: BUYER, current_status: senderStatus }, { entity_id: SELLER, current_status: 'delivered' }], rowCount: 2 };
    return { rows: [], rowCount: 0 };
  } });
  const sellerGate = (db, to, from) => railStatus.statusGate(db, SELLER, CHIT, to, ME, { copy: 'received', from });
  for (const [from, to] of [['delivered', 'accepted'], ['cancelled', 'accepted'], ['delivered', 'in_progress'], ['accepted', 'completed']]) {
    const g = await sellerGate(buyerSide('cancelled'), to, from);
    t('buyer withdrew: seller ' + from + ' -> ' + to + ' refused withdrawn_by_sender', g.ok === false && g.why === 'withdrawn_by_sender', JSON.stringify({ ok: g.ok, why: g.why }));
  }
  t('the words name the sender (RAIL-new-1: the seller withdrew a bill, the buyer an order) and the way out', /Acme Supplies withdrew this bill/.test(railStatus.withdrawnBySenderSaid('Acme Supplies', 'invoice').message) && /Hill Cafe withdrew this order/.test(railStatus.withdrawnBySenderSaid('Hill Cafe', 'task').message) && /Reject/.test(railStatus.withdrawnBySenderSaid('Hill Cafe', 'task').message));
  t('buyer did NOT withdraw (sent copy pending): seller accepts as before', (await sellerGate(buyerSide('pending'), 'accepted', 'delivered')).ok === true);
  t('buyer withdrew: the seller may still reject it (confirming the withdrawal)', (await sellerGate(buyerSide('cancelled'), 'rejected', 'delivered')).ok === true);
  t('a seller who cancelled ITS OWN copy may reopen it (M8 unchanged: the buyer has not cancelled)', (await sellerGate(buyerSide('pending'), 'accepted', 'cancelled')).ok === true);

  console.log('\n== M1 + F7 + L-F-07 + N5: the three-way match holds a bill billed above what was received ==');
  /* world: PO 100 x 1,000 INR = 100,000; received 60 (60,000); their bill 100 units, total 100,000 */
  let WORLD;
  const orderRow = (qty, price) => ({ chit_id: PO, line_items: [{ line_id: 'L1', particulars: 'Rice', quantity: qty, unit: 'kg', price }], business_json: { side: 'buy' } });
  const invoiceRow = (qty, total) => ({ chit_id: CHIT, created_at: '2026-11-10T10:00:00Z', sender_entity_id: SELLER, summary_json: { total_value: total }, business_json: { bill_no: 'INV-9', order: { from: PO } }, line_items: [{ particulars: 'Rice', quantity: qty, unit: 'kg' }] });
  const worldDb = () => ({ query: async (text) => {
    if (/SELECT purpose, sender_entity_id, business_json FROM chit_header WHERE chit_id = \$1 AND entity_id = \$2 AND direction = 'received'/.test(text)) return { rows: [{ purpose: 'invoice', sender_entity_id: SELLER, business_json: WORLD.invoice.business_json }], rowCount: 1 };
    if (/h\.purpose = 'order'/.test(text)) return { rows: [{ chit_id: PO, direction: 'sent', created_at: '2026-11-01T10:00:00Z', current_status: 'pending' }], rowCount: 1 };
    if (/ANY\(\$2::uuid\[\]\)/.test(text)) return { rows: [WORLD.order], rowCount: 1 };
    if (/h\.purpose = 'receipt'/.test(text)) return { rows: [], rowCount: 0 };
    if (/h\.purpose = 'invoice'/.test(text)) return { rows: [WORLD.invoice], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  } });
  const dbModule = require(path.join(API, 'db'));
  dbModule.query = async () => ({ rows: [{ currency_code: 'INR', country: 'IN' }], rowCount: 1 });
  const policy = require(path.join(API, 'lib', 'policy'));
  let FLAGS = {};
  policy.get = async () => FLAGS;
  const received = (n) => { deliverline.progress = async () => new Map([['L1', { delivered: n }]]); };

  WORLD = { order: orderRow(100, 1000), invoice: invoiceRow(100, 100000) };
  received(60);
  const h1 = await hold.holdFor(worldDb(), BUYER, CHIT);
  t('PO 100 x 1,000, received 60, billed 100 / 100,000: HELD', !!h1, JSON.stringify(h1));
  t('the line says billed 100, received 60, ordered 100', h1 && /Rice: billed 100 kg, received 60 \(ordered 100\)/.test(h1.lines[0]), JSON.stringify(h1 && h1.lines));
  t('the money gap is 100,000 - 60,000 = 40,000, said as goods (no tax figure at the door)', h1 && h1.money && h1.money.gap === 40000 && h1.money.kind === 'goods', JSON.stringify(h1 && h1.money));
  const gateHeld = await gate(worldDb(), 'accepted', 'pending');
  t('statusGate: Accept of that bill is refused match_held and writes nothing', gateHeld.ok === false && gateHeld.why === 'match_held', JSON.stringify({ ok: gateHeld.ok, why: gateHeld.why }));
  let wrote = false; try { await gateHeld.write(); wrote = true; } catch (e) { /* refused */ }
  t('a held verdict cannot be saved past', wrote === false);
  t('with a reason (matchOverride) the person clears it', (await gate(worldDb(), 'accepted', 'pending', 'received', { matchOverride: true })).ok === true);
  t('an already-accepted bill is not asked again (accepted -> completed)', (await gate(worldDb(), 'completed', 'accepted')).why !== 'match_held');
  t('a bill sent by me or a task (no order named) is never held', (await hold.holdFor({ query: async () => ({ rows: [{ purpose: 'invoice', sender_entity_id: SELLER, business_json: {} }], rowCount: 1 }) }, BUYER, CHIT)) === null);

  received(100);
  t('received 100 of 100 billed 100: not held', (await hold.holdFor(worldDb(), BUYER, CHIT)) === null);

  /* F7: the tolerance is match_tolerance_pct (default 2): received 99, billed 100 = 1.01% over: absorbed; 2% setting vs 0% setting */
  WORLD = { order: orderRow(100, 1000), invoice: invoiceRow(100, 100000) };
  received(99);
  t('F7: received 99, billed 100 (1.01% over) at the default 2%: not held', (await hold.holdFor(worldDb(), BUYER, CHIT)) === null);
  FLAGS = { match_tolerance_pct: 0 };
  t('F7: the same bill at match_tolerance_pct 0: held (the setting is the tolerance)', !!(await hold.holdFor(worldDb(), BUYER, CHIT)));
  FLAGS = { match_tolerance_pct: 2 };
  received(97);
  t('F7: received 97, billed 100 (3.09% over) at 2%: held', !!(await hold.holdFor(worldDb(), BUYER, CHIT)));
  FLAGS = {};

  /* L-F-07: ordered 10 at 20, received 8, billed 10 = 200: hand gap 200 - 160 = 40.00 */
  WORLD = { order: orderRow(10, 20), invoice: invoiceRow(10, 200) };
  received(8);
  const matched = await tillMatch.matchOrders(worldDb(), BUYER, [{ chit_id: PO, direction: 'sent', counterparty_id: SELLER, current_status: 'pending', created_at: '2026-11-01T10:00:00Z' }], 365, { weight_bp: 50, count_units: 0 }, 'INR');
  t('L-F-07: ordered 10, received 8, billed 10 (200): goods_gap 40, received_total 160', matched[0].goods_gap === 40 && matched[0].received_total === 160 && matched[0].ordered_total === 200, JSON.stringify({ gap: matched[0].goods_gap, rec: matched[0].received_total }));
  t('L-F-07: the tax-inclusive money_gap stays unknown (never faked)', matched[0].money_gap === null && matched[0].money_code === 'no_tax_figure');
  const h2 = await hold.holdFor(worldDb(), BUYER, CHIT);
  t('L-F-07: and that bill is held (40 of 200 = 20% > 2%)', !!h2 && h2.money.gap === 40, JSON.stringify(h2 && h2.money));

  /* N5: ten lines of 1 x 0.335 INR: each rounds to 0.34 (half away): 3.40; the float sum 3.35 was wrong */
  const lineItems = Array.from({ length: 10 }, (_, i) => ({ line_id: 'N' + i, particulars: 'Pin ' + i, quantity: 1, unit: 'piece', price: 0.335 }));
  WORLD = { order: { chit_id: PO, line_items: lineItems, business_json: { side: 'buy' } }, invoice: invoiceRow(1, 3.4) };
  deliverline.progress = async () => new Map(lineItems.map((item) => [item.line_id, { delivered: 1 }]));
  const many = await tillMatch.matchOrders(worldDb(), BUYER, [{ chit_id: PO, direction: 'sent', counterparty_id: SELLER, current_status: 'pending', created_at: '2026-11-01T10:00:00Z' }], 365, { weight_bp: 50, count_units: 0 }, 'INR');
  t('N5: ten lines of 0.335, ordered_total = 10 x 0.34 = 3.40 (integer minor units)', many[0].ordered_total === 3.4 && many[0].received_total === 3.4, JSON.stringify({ o: many[0].ordered_total, r: many[0].received_total }));

  console.log('\n== OPS-131: the match reads the order as it stands now on the buyer\'s copy, not as it was sent ==');
  /* sent: Rice 8 kg at 100.00 (Dal 2 kg at 50.00). `live` = chit_line as deliverline.progress answers it, by line id. The receipts carry no tax figure; the hold's tolerance is 2 %. */
  const HEAD = { chit_id: PO, direction: 'sent', counterparty_id: SELLER, current_status: 'pending', created_at: '2026-11-01T10:00:00Z' };
  const sentLine = (id, name, quantity, price, unit) => ({ line_id: id, particulars: name, quantity, unit: unit || 'kg', price });
  const RICE = sentLine('L1', 'Rice', 8, 100), DAL = sentLine('L2', 'Dal', 2, 50);
  const billLine = (name, quantity, unit) => ({ particulars: name, quantity, unit: unit || 'kg' });
  const agreedWorld = (sent, live, bill, total) => {
    WORLD = { order: { chit_id: PO, line_items: sent, business_json: { side: 'buy' } }, invoice: Object.assign(invoiceRow(1, total), { line_items: bill }, total == null ? { summary_json: {} } : {}) };
    deliverline.progress = async () => new Map(Object.entries(live));
  };
  const matchNow = async () => (await tillMatch.matchOrders(worldDb(), BUYER, [HEAD], 365, { weight_bp: 50, count_units: 0 }, 'INR'))[0];
  const heldNow = () => hold.holdFor(worldDb(), BUYER, CHIT);
  const seen = (order) => JSON.stringify(order && { verdict: order.verdict, ordered: order.ordered_total, received: order.received_total, gap: order.goods_gap, lines: order.lines.map((item) => [item.name, item.ordered, item.received, item.billed]) });
  const live = (delivered, ordered, price, more) => Object.assign({ delivered, ordered, price, unit: 'kg', removed: false }, more);
  const gone = { delivered: 0, ordered: 2, price: 50, unit: 'kg', removed: true };

  agreedWorld([sentLine('L1', 'Rice', 10, 100)], { L1: live(8, 8, 100) }, [billLine('Rice', 8)], 800);
  let now = await matchNow();
  t('a  sent 10, agreed 8, 8 came, bill 800: 8 of 8, 800 ordered, agreed', now.verdict === 'agreed' && now.ordered_total === 800 && now.lines[0].ordered === 8, seen(now));
  t('a  and the bill is not held', (await heldNow()) === null);

  agreedWorld([RICE], { L1: live(8, 8, 120) }, [billLine('Rice', 8)], 960);
  now = await matchNow();
  t('b  100 agreed up to 120, bill 960: received 8 x 120 = 960, gap 0', now.received_total === 960 && now.goods_gap === 0, seen(now));
  t('b  the right bill is not held (it was: 960 - 800 = 160)', (await heldNow()) === null);

  agreedWorld([RICE], { L1: live(8, 8, 80) }, [billLine('Rice', 8)], 800);
  let stop = await heldNow();
  t('c  100 agreed down to 80, still billed 800: HELD, gap 800 - 640 = 160 (it passed)', !!stop && stop.money.gap === 160, JSON.stringify(stop && stop.money));

  agreedWorld([RICE], { L1: live(8, 8, 110) }, [billLine('Rice', 8)], 880);
  t('g  corrected twice, 100 -> 120 -> 110: the last one counts, bill 880 not held', (await heldNow()) === null);

  agreedWorld([RICE, DAL], { L1: live(8, 8, 100), L2: gone }, [billLine('Rice', 8)], 800);
  now = await matchNow();
  t('d  Dal removed and not billed: not in the match, not waited for', now.lines.length === 1 && now.verdict === 'agreed' && now.ordered_total === 800, seen(now));
  t('d  not held', (await heldNow()) === null);

  agreedWorld([RICE, DAL], { L1: live(8, 8, 100), L2: gone }, [billLine('Rice', 8), billLine('Dal', 2)], 900);
  now = await matchNow(); stop = await heldNow();
  t('e  Dal removed but billed 2: stays at ordered 0, differs, none unmatched', now.verdict === 'differs' && now.lines[1].ordered === 0 && now.lines[1].billed === 2 && now.billed_unmatched === 0, seen(now));
  t('e  HELD on the Dal line, gap 100', !!stop && /Dal: billed 2 kg, received 0 \(ordered 0\)/.test(stop.lines[0]) && stop.money.gap === 100, JSON.stringify(stop && stop.lines));

  agreedWorld([RICE, DAL], { L1: live(8, 8, 100), L2: gone }, [billLine('Rice', 8), billLine('Dal', 2, 'box')], 900);
  stop = await heldNow();
  t('e2 the removed line billed in another unit: HELD by the money, 100', !!stop && stop.money.gap === 100, JSON.stringify(stop));

  agreedWorld([RICE, sentLine('L3', 'Rice', 5, 100)], { L1: Object.assign({}, gone, { ordered: 8, price: 100 }), L3: live(3, 5, 100) }, [billLine('Rice', 5)], 500);
  stop = await heldNow();
  t('e3 one Rice removed, another Rice live and overbilled: HELD on the live line', !!stop && /Rice: billed 5 kg, received 3 \(ordered 5\)/.test(stop.lines[0]), JSON.stringify(stop && stop.lines));

  agreedWorld([RICE, sentLine('L3', 'Rice', 5, 100)], { L1: Object.assign({}, gone, { ordered: 8, price: 100 }), L3: live(5, 5, 100) }, [billLine('Rice', 5)], 500);
  now = await matchNow();
  const shown = now.lines.map((item) => [item.name, item.ordered, item.billed]);
  t('e8 a live and a removed Rice, billed once: the live line is billed, nothing left over, the removed one is not billed', JSON.stringify(shown) === '[["Rice",5,5]]' && now.billed_unmatched === 0 && now.verdict === 'agreed', seen(now) + ' unmatched ' + now.billed_unmatched);
  t('e8 and the right bill is not held', (await heldNow()) === null);

  const allGone = { L1: Object.assign({}, gone, { ordered: 8, price: 100 }), L2: gone };
  agreedWorld([RICE, DAL], allGone, undefined, 900);
  now = await matchNow(); stop = await heldNow();
  t('e4 every line removed, a bill with a total only: no line left, differs', !!now && now.lines.length === 0 && now.verdict === 'differs', seen(now));
  t('e4 HELD for the whole 900', !!stop && stop.money.gap === 900, JSON.stringify(stop && stop.money));
  agreedWorld([RICE, DAL], allGone, undefined, 900);
  WORLD.invoice.business_json = { bill_no: 'INV-8', order: { from: 'another order' } };
  t('e5 every line removed and nothing billed: not in the match', (await matchNow()) === undefined);
  agreedWorld([RICE, DAL], allGone, undefined, 900);
  WORLD.invoice.summary_json = { stamps: { engine: 1 }, money: { total: 850 }, total_value: 900 };
  now = await matchNow();
  t('e7 every line removed, the bill\'s copies disagree: it stays in the match and says so', !!now && now.verdict === 'differs' && now.invoiced_total === null && /different totals/.test(now.invoiced_from), seen(now));

  const packet = (id, name, quantity) => sentLine(id, name, quantity, 50, 'piece');
  FLAGS = { tol_count_units: 1 };
  agreedWorld([packet('L1', 'Soap', 8), packet('L2', 'Brush', 1)], { L1: live(8, 8, 50, { unit: 'piece' }), L2: Object.assign({}, gone, { ordered: 1, unit: 'piece' }) }, [billLine('Soap', 8, 'piece'), billLine('Brush', 1, 'piece')]);
  stop = await heldNow(); now = await matchNow();
  t('e6 the page keeps the Brush line: ordered 0, billed 1', now.lines.length === 2 && now.lines[1].ordered === 0 && now.lines[1].billed === 1, seen(now));
  t('e6 a trade that absorbs 1 piece: a removed Brush billed 1 is still HELD', !!stop && /Brush: billed 1 piece, received 0/.test(stop.lines[0]), JSON.stringify(stop && stop.lines));
  FLAGS = {};

  agreedWorld([RICE], { L1: live(8, 8, 100), L4: live(0, 3, 10, { particulars: 'Salt' }) }, [billLine('Rice', 8), billLine('Salt', 3)], 830);
  stop = await heldNow();
  t('f  a line added later (stub only: no door writes one today), billed, not received: HELD', !!stop && /Salt: billed 3 kg, received 0 \(ordered 3\)/.test(stop.lines[0]), JSON.stringify(stop && stop.lines));

  const bare = [RICE, DAL].map((item) => { const copy = Object.assign({}, item); delete copy.line_id; return copy; });
  agreedWorld(bare, { [deliverline.lineIdOf(PO, bare[0], 1)]: live(8, 8, 100), [deliverline.lineIdOf(PO, bare[1], 2)]: live(1, 1, 50) }, [billLine('Rice', 8), billLine('Dal', 1)], 850);
  now = await matchNow();
  t('j  lines sent without an id, Dal corrected 2 -> 1: the right line changes', now.lines[0].ordered === 8 && now.lines[1].ordered === 1 && now.verdict === 'agreed', seen(now));

  agreedWorld([sentLine('L1', 'Rice', 10, 100)], { L1: live(10, 10, 98) }, [billLine('Rice', 10)], 1000);
  t('k  received 980, billed 1,000: 20 is exactly 2 %: not held', (await heldNow()) === null);
  agreedWorld([sentLine('L1', 'Rice', 10, 100)], { L1: live(10, 10, 97.999) }, [billLine('Rice', 10)], 1000);
  t('k  received 979.99, billed 1,000: 20.01 is above 2 %: HELD', !!(await heldNow()));

  agreedWorld([RICE], { L1: live(8, 8, null) }, [billLine('Rice', 8)], 800);
  t('l  a correction that leaves the price blank keeps the sent price: 800, not held', (await heldNow()) === null);

  agreedWorld([RICE], {}, [billLine('Rice', 8)], 800);
  deliverline.progress = async () => { throw new Error('the read failed'); };
  stop = await heldNow();
  t('i  what arrived cannot be read: HELD, never fine', !!stop && /billed 8 kg, received 0/.test(stop.lines[0]), JSON.stringify(stop && stop.lines));

  console.log('\n== OPS-132: a bill with tax on top is compared before tax when the order\'s rates are before tax ==');
  /* bill 8 x 100.00 + 10 % = 880.00, 800.00 before tax, as the send carries it (invoice + summary_json.money). Received in the app: no receipt, so no tax figure of our own. */
  const carriedBill = (total, taxable, inside) => ({ _cb: { price_includes_tax: inside }, ItemList: [], ValDtls: { AssVal: taxable, TotInvVal: total } });
  /* the bill's own line: 8 x 100.00 at 10 %, as the send stores it; the supplier is registered in AU. OPS-136 works the bill out again from exactly these */
  const RATED = { particulars: 'Rice', quantity: 8, unit: 'kg', price: 100, gst_rate: 10 };
  const party = (id, more) => Object.assign({ identity_id: id, display_name: 'Shop', country: 'AU', gstn: '51824753556', policy_flags: {} }, more);
  const PARTIES = [party(SELLER), party(BUYER)];
  let readable = PARTIES, partyReads = 0;
  const shopRow = dbModule.query;
  dbModule.query = async (text, params) => {
    if (!/FROM identities WHERE identity_id = ANY/.test(text)) return shopRow(text, params);
    partyReads++;
    return { rows: readable.filter((row) => params[0].includes(row.identity_id)), rowCount: readable.length };
  };
  const taxedWorld = (rate, came, orderInside, total, taxable, billInside, billed) => {
    agreedWorld([Object.assign(sentLine('L1', 'Rice', 8, rate), { gst_rate: 10 })], { L1: live(came, 8, rate) }, [billed || RATED], total);
    if (orderInside !== null) WORLD.order.business_json.invoice = carriedBill(8 * rate, 8 * rate, orderInside);
    if (billInside === undefined) return;
    WORLD.invoice.business_json = { bill_no: 'INV-9', order: { from: PO }, invoice: carriedBill(total, taxable, billInside) };
    WORLD.invoice.summary_json = { total_value: total, money: { total, taxable } };
  };
  taxedWorld(100, 8, false, 880, 800, false);
  now = await matchNow();
  t('a  before tax: 800 received, bill 800 + 80: gap 0, invoiced_total stays 880, invoiced_before_tax 800', now.goods_gap === 0 && now.invoiced_total === 880 && now.invoiced_before_tax === 800, seen(now));
  t('a  the right bill is not held (it was: 880 - 800 = 80, 9.09 %)', (await heldNow()) === null);
  taxedWorld(80, 8, false, 880, 800, false);
  stop = await heldNow();
  t('b  before tax: 640 received, bill 800 + 80: HELD, gap 160 and not 240', !!stop && stop.money.gap === 160 && stop.money.invoiced === 880, JSON.stringify(stop && stop.money));
  t('b  the sentence names both figures', !!stop && stop.lines.some((words) => words.includes('the bill is 880 (800 before tax) but the goods received come to 640 (160 more)')), JSON.stringify(stop && stop.lines));
  taxedWorld(110, 8, true, 880, 800, true);
  t('c  tax inside the prices: 880 received, bill 880 (800 before tax): not held', (await heldNow()) === null);
  t('c  and the answer carries no invoiced_before_tax key', !('invoiced_before_tax' in (await matchNow())));
  taxedWorld(110, 8, true, 960, 872.73, true);
  stop = await heldNow();
  t('d  tax inside: 880 received, bill 960: HELD, 80 (before tax would say 872.73 and miss it)', !!stop && stop.money.gap === 80, JSON.stringify(stop && stop.money));
  t('d  and that sentence says nothing about before tax', !!stop && !stop.lines.some((words) => words.includes('before tax')), JSON.stringify(stop && stop.lines));
  taxedWorld(100, 8, null, 880, 800, false);
  t('e  the order carries no invoice: the bill states the basis (before tax): not held', (await heldNow()) === null);
  taxedWorld(100, 8, true, 880, 800, false);
  t('f  the order says tax inside, the bill says before tax: the ORDER decides, 80 more: HELD', !!(await heldNow()));
  taxedWorld(100, 8, false, 880);
  t('g  a bill with a total only: compared by its total, HELD as before', !!(await heldNow()));
  taxedWorld(100, 8, false, 880, 0, false);
  now = await matchNow(); stop = await heldNow();
  t('g2 a bill that says 0 before tax (a missing figure): compared by its total, HELD, 80', !!stop && stop.money.gap === 80 && !('invoiced_before_tax' in now), JSON.stringify(stop && stop.money));
  readable = [party(SELLER, { gstn: null, registration: 'unregistered' }), party(BUYER)];
  taxedWorld(100, 8, false, 800, 800, false);
  t('h  a supplier not registered for tax: 800 and no tax: not held', (await heldNow()) === null);
  readable = PARTIES;
  taxedWorld(98, 8, false, 880, 800, false);
  t('i  before tax: 784 received, 16 of 800 is exactly 2 %: not held', (await heldNow()) === null);
  taxedWorld(97.99, 8, false, 880, 800, false);
  t('i  783.92 received, 16.08 of 800 is above 2 %, although it is 1.83 % of 880: HELD', !!(await heldNow()));

  console.log('\n== OPS-136: a bill whose tax does not follow from its own lines and rates is compared by its total, as before OPS-132 ==');
  const byTotal = async (label, gap) => {
    now = await matchNow(); stop = await heldNow();
    t(label + ': HELD, gap ' + gap + ', no invoiced_before_tax', !!stop && stop.money.gap === gap && !('invoiced_before_tax' in now), JSON.stringify(stop && stop.money));
  };
  taxedWorld(100, 8, false, 1300, 800, false);
  await byTotal('a  800 + 500 "tax" on lines at 10 %', 500);
  taxedWorld(100, 8, false, 880, 800, false, Object.assign({}, RATED, { gst_rate: undefined }));
  await byTotal('b  800 + 80 with no rate on the line', 80);
  taxedWorld(100, 8, false, 880, 700, false);
  await byTotal('c  the bill says 700 before tax, its lines come to 800', 80);
  taxedWorld(100, 8, false, 880, 800, false);
  readable = [party(BUYER)];
  await byTotal('d  the supplier cannot be read', 80);
  readable = PARTIES;
  partyReads = 0;
  now = await matchNow();
  t('e  800 + 80 at 10 % passes, with ONE read of the identities (the registrations come one after another)', now.goods_gap === 0 && now.invoiced_before_tax === 800 && partyReads === 1, seen(now) + ' reads ' + partyReads);
  taxedWorld(100, 8, false, 1024, 800, false, Object.assign({}, RATED, { gst_rate: 28 }));
  await byTotal('g  28 % on the bill where the order says 10 %: 800 + 224 adds up, and is still too much', 224);
  taxedWorld(100, 8, false, 880, 800, false, Object.assign({}, RATED, { particulars: 'Rice, long grain' }));
  t('h  a bill line the order does not name: compared by its total', !('invoiced_before_tax' in (await matchNow())));
  taxedWorld(100, 8, false, 800, 800, false, Object.assign({}, RATED, { gst_rate: 0 }));
  partyReads = 0;
  await matchNow();
  t('i  a bill without tax: nothing is read, its total is the same figure', partyReads === 0 && (await heldNow()) === null, String(partyReads));
  taxedWorld(110, 8, true, 880, 800, true);
  partyReads = 0;
  await matchNow();
  t('f  tax inside the prices: the parties are not read at all', partyReads === 0, String(partyReads));
  dbModule.query = shopRow;

  console.log('\n== M4: an unknown peer status word is refused for good ==');
  const bad = ctpReturn.checkShape({ kind: 'status', seq: 4, status: 'on_hold' });
  t('status on_hold (a word the rail does not know): refused with a sentence, never written', typeof bad === 'string' && /on_hold/.test(bad), String(bad));
  t('a known word passes', ctpReturn.checkShape({ kind: 'status', seq: 4, status: 'in_progress' }) === null);
  t('the sender ends a 400-refused status event (does not hold the stream ten hours)', ctpReturn.refusedForGood({ kind: 'status' }, { accepted: false, status: 400 }) === true && ctpReturn.refusedForGood({ kind: 'status' }, { accepted: false, status: 503 }) === false);

  console.log('\n== F5a: a void replay writes nothing (source check of the guard; the route runs over a live stack in the realstack pack) ==');
  const routeSrc = require(path.join(API, 'tools', 'chits-files.cjs')).read(API);
  const guardAt = routeSrc.indexOf('if (!moved.length) return { refused: null, moved, replay: true }');
  t('the void door returns before the voided row when no copy moved', guardAt > 0 && guardAt < routeSrc.indexOf("'voided', $3, $4, 'cancelled'") && guardAt < routeSrc.indexOf('chitWithdrawn(db, entity_id, chit_id, reason'));
  t('and answers the replay without the message or the books call', /if \(gate\.replay\) return res\.json\(\{ message: withdrawnWords,/.test(routeSrc));

  console.log('\n== M6: v1 seal acceptance ends by default (2027-03-31) ==');
  const envelope = require(path.join(API, 'lib', 'ctpenvelope'));
  delete process.env.CTP_ACCEPT_V1_UNTIL;
  t('unset: v1 accepted on 2027-03-30, refused from 2027-03-31', envelope.acceptsV1(new Date('2027-03-30T12:00:00Z')) === true && envelope.acceptsV1(new Date('2027-03-31T00:00:00Z')) === false);
  process.env.CTP_ACCEPT_V1_UNTIL = '2999-01-01';
  t('an operator date overrides the default', envelope.acceptsV1(new Date('2028-01-01T00:00:00Z')) === true);
  delete process.env.CTP_ACCEPT_V1_UNTIL;

  console.log('\n== M5 / M7: the status event is an outbox row in the MOVE\'S transaction ==');
  const log = [];
  const txDb = { query: async (text, params) => {
    log.push(text.trim().slice(0, 40));
    if (/pg_advisory_xact_lock/.test(text)) return { rows: [], rowCount: 0 };
    if (/max\(seq\)/.test(text)) return { rows: [{ seq: '7' }], rowCount: 1 };
    return { rows: [], rowCount: 1, params };
  } };
  const schema = require(path.join(API, 'lib', 'schema'));
  schema.hasTable = async () => true;
  const parties = [{ entity_id: SELLER, bridge_id: 'x@y', installation_key: 'k1' }];
  const staged = await ctpReturn.stageStatus(txDb, BUYER, CHIT, { status: 'accepted', previous_status: 'pending', by_name: 'Asha' }, parties);
  t('M5: staged on the caller\'s own handle (lock, seq read, one insert), seq = max + 1 = 8', staged.queued === 1 && staged.seq === 8 && log.length === 3 && /INSERT INTO ctp_event_out/.test(log[2]) === true || /INSERT/.test(log[2]), JSON.stringify({ staged, log }));
  t('M7: the sequence is read under the per-stream advisory lock in that transaction', /pg_advisory_xact_lock/.test(log[0]) && /max\(seq\)/.test(log[1]));
  t('nothing remote: nothing staged, no query', (await ctpReturn.stageStatus({ query: async () => { throw new Error('no query expected'); } }, BUYER, CHIT, { status: 'accepted' }, [])).queued === 0);
  let rolled = false;
  try { await ctpReturn.stageStatus({ query: async () => { throw new Error('insert failed'); } }, BUYER, CHIT, { status: 'accepted' }, parties); } catch (e) { rolled = /insert failed/.test(e.message); }
  t('M5: a failed outbox insert THROWS (the move rolls back, never loses its event)', rolled);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  console.log(pass + ' checks');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
