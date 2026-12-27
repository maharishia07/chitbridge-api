#!/usr/bin/env node
// @type: unit
// @guard
'use strict';
/**
 * ops-142-one-handover.test.cjs - OPS-142: one handover takes stock out once, however many papers name it.
 *
 * OWNS      the cases over lib/stock-handover, with lib/stock-from-chit's own reading of each paper: the netting, the family read, the delivery rows written for a bill. Stock 20, order 8;
 *           the figure in each case is the stock left, worked by hand.
 * CALLED BY CI. No database, no network: a stand-in that keeps papers, rows and movements and answers the helper's reads.
 * CARD      13-inventory-stock-and-traceability/on-hand-and-movements
 * Run: node tests/ops-142-one-handover.test.cjs
 */
const { ok, done } = require('./lib/cat-proof-kit.cjs');
const handover = require('../lib/stock-handover');
const fromChit = require('../lib/stock-from-chit');
const sweep = require('../lib/stock-sweep');
const oversell = require('../lib/stock-oversell');
/* has b978 run? true, false, or 'unread' (the look failed). The cases run as after it, then the same papers as before it */
let links = true;
require('../lib/schema').hasColumns = async () => {
  if (links === 'unread') throw new Error('the columns could not be read');
  return { order_from: links, against_chit: links };
};

/* a chit's id as the server gives one: a name that is no id names no order */
const uid = (name) => '00000000-0000-4000-8000-' + Buffer.from(name).toString('hex').padStart(12, '0').slice(-12);
const ORDER = uid('order');
const ITEM = 'item-rice';
const line = (qty, unit) => ({ line_id: 'l' + qty, particulars: 'Rice', quantity: qty, unit: unit || 'kg', item_data: { item_id: ITEM } });
const bill = (no, qty, over) => Object.assign({ chit_id: uid(no), purpose: 'order', business_json: { bill_no: no, order: { from: ORDER } }, line_items: [line(qty)], live: true }, over || {});
const note = (no, qty, against) => ({ chit_id: uid(no), purpose: 'delivery_note', business_json: { doc: 'despatch', doc_no: no, against: { chit_id: against ? uid(against) : ORDER } }, line_items: [line(qty)], live: true });
/* a real return: a credit note against a bill, read by the post's own reader as goods coming back */
const returned = (no, qty) => ({ chit_id: uid(no), purpose: 'credit_note', business_json: { doc: 'credit_note', doc_no: no, against: { chit_id: uid('B1') } }, line_items: [line(qty)], live: true });

function shop() {
  const world = { papers: [{ chit_id: ORDER, purpose: 'order', business_json: {}, line_items: [Object.assign(line(8), { line_id: 'o1' })], live: true }], rows: [], moves: [], locks: [], amendments: [] };
  world.db = {
    query: async (sql, params) => {
      if (/FROM chit_header h JOIN chit_detail d/.test(sql)) { /* the sweep's count of bills with a line that has no movement, newest first: the first page, then older ones */
        const all = world.open || [];
        const before = params[4];
        return { rows: (before ? all.filter((one) => one.created_at < before) : all).slice(0, world.page || 200) };
      }
      if (/AS root FROM chit_header/.test(sql)) return { rows: world.papers.filter((one) => params[1].includes(one.chit_id)).map((one) => ({ chit_id: one.chit_id, root: ((one.business_json.order || {}).from) || one.chit_id })) };
      if (/AS live/.test(sql) && world.unreadable) { world.unreadable = false; throw new Error('the family read timed out'); }
      if (/AS live/.test(sql)) return { rows: world.papers };
      if (/FROM chit_line_amendment/.test(sql)) return { rows: world.amendments };
      if (/FROM chit_line_delivery/.test(sql)) return { rows: world.rows };
      if (/FROM stock_movement/.test(sql)) return { rows: world.moves.filter((move) => move.reason === 'sale' && params[1].includes(move.ref)).map((move) => ({ ref: move.ref, item_id: move.item_id, unit: move.unit, qty: move.qty })) };
      if (/pg_advisory_xact_lock/.test(sql)) world.locks.push(params[0]);
      return { rows: [] };
    }
  };
  world.post = async (wanted) => {
    const out = await handover.netMoves(world.db, 'me', wanted);
    for (const move of out.filter((one) => !one.skip)) {
      if (!world.moves.some((kept) => kept.ref === move.ref && kept.line_ref === move.line_ref)) world.moves.push({ ref: move.ref, line_ref: move.line_ref, item_id: move.item_id, unit: move.unit, qty: move.qty, reason: move.reason });
    }
    return out;
  };
  world.send = async (paper) => {
    if (!world.papers.some((one) => one.chit_id === paper.chit_id)) world.papers.push(paper);
    return world.post(fromChit.movementsFor(paper));
  };
  /* "Bill it": the rows are recorded on the order AFTER the bill has posted */
  world.rowsFor = async (no, qty) => {
    world.rows.push({ chit_id: ORDER, delivery_id: 'd' + world.rows.length,line_id: 'o1', quantity: qty, unit: 'kg', client_ref: 'billed:' + no });
    return world.post(handover.rowMovements(ORDER, world.rows, world.papers[0]));
  };
  world.left = () => 20 - world.moves.reduce((sum, move) => sum + (move.reason === 'sale_return' ? -move.qty : move.qty), 0);
  return world;
}

async function left(steps) {
  const world = shop();
  for (const step of steps) await step(world);
  return world.left();
}
const send = (paper) => (world) => world.send(paper);
const rows = (no, qty) => (world) => world.rowsFor(no, qty);

(async () => {
  const cases = [
    ['note 4, then a bill from outside for the other 4 (stock left 16: the bill covers the same 4)', 16, [send(note('n1', 4)), send(bill('B1', 4))]],
    ['Bill it 4 handed over, then a note for the other 4', 12, [send(bill('B1', 4)), rows('B1', 4), send(note('n1', 4))]],
    ['an app bill 4 without rows, then its note 4', 16, [send(bill('B1', 4)), send(note('n1', 4))]],
    ['note 4, then bill 8', 12, [send(note('n1', 4)), send(bill('B1', 8))]],
    ['note 4, bill 4, note 4, bill 4', 12, [send(note('n1', 4)), send(bill('B1', 4)), send(note('n2', 4)), send(bill('B2', 4))]],
    ['note 8 against bill 4', 12, [send(bill('B1', 4)), send(note('n1', 8, 'B1'))]],
    ['the rows of Bill it arrive after a later note', 12, [send(bill('B1', 4)), send(note('n1', 4)), rows('B1', 4)]],
    ['one bill replayed by two tills', 16, [send(bill('B1', 4)), send(bill('B1', 4))]],
    ['the sweep posts one paper of the family again', 16, [send(note('n1', 4)), send(bill('B1', 4)), send(note('n1', 4))]],
    ['a bill withdrawn and issued again is one exit', 16, [send(bill('B1', 4)), async (world) => { world.papers[1].live = false; }, send(bill('B2', 4))]],
    ['note 4, then Bill it twice, 4 each: rows never pass what was ordered', 12, [send(note('n1', 4)), send(bill('B1', 4)), rows('B1', 4), send(bill('B2', 4)), rows('B2', 4)]],
    ['note 4, bill, note 4, bill, both bills with rows', 12, [send(note('n1', 4)), send(bill('B1', 4)), rows('B1', 4), send(note('n2', 4)), send(bill('B2', 4)), rows('B2', 4)]],
    ['note 4, then Bill it the rest', 12, [send(note('n1', 4)), send(bill('B1', 4)), rows('B1', 4)]],
    ['Bill it twice, 2 each, after a note of 4: the second row still posts', 12, [send(note('n1', 4)), send(bill('B1', 2)), rows('B1', 2), send(bill('B2', 2)), rows('B2', 2)]],
    ['note 8, then Bill it', 12, [send(note('n1', 8)), send(bill('B1', 8)), rows('B1', 8)]],
    ['more sent by note than ordered: the notes count', 10, [send(note('n1', 10)), send(bill('B1', 4)), rows('B1', 4)]],
    ['the order line changed to 6: the rows stop at 6', 14, [async (world) => { world.amendments.push({ chit_id: ORDER, line_index: 0, seq: 1, line: Object.assign(line(6), { line_id: 'o1' }) }); }, send(note('n1', 4)), send(bill('B1', 4)), rows('B1', 4)]],
    ['the order line withdrawn: the rows add nothing to the note', 16, [async (world) => { world.amendments.push({ chit_id: ORDER, line_index: 0, seq: 1, line: null }); }, send(note('n1', 4)), send(bill('B1', 4)), rows('B1', 4)]],
    ['no order paper found: note and bill as before', 16, [async (world) => { world.papers.shift(); }, send(note('n1', 4)), send(bill('B1', 4))]],
    ['note 4, bill 4, return 4', 20, [send(note('n1', 4)), send(bill('B1', 4)), send(returned('R1', 4))]],
    ['note 4, return 4, note 4: the return does not enter what has left', 16, [send(note('n1', 4)), send(returned('R1', 4)), send(note('n2', 4))]],
    ['note 3, then a bill of two lines, 3 and 1: only 1 more leaves', 16, [send(note('n1', 3)), send(bill('B1', 3, { line_items: [line(3), line(1)] }))]],
    ['a note against a bill adds nothing to it', 16, [send(bill('B1', 4)), send(note('n1', 4, 'B1'))]],
    ['a bill number used again in a later year: the old sale under it is not this order\'s', 12, [
      async (world) => { world.moves.push({ ref: 'C1', line_ref: 'old', item_id: ITEM, unit: 'kg', qty: 4, reason: 'sale' }); },
      send(bill('B9', 4, { business_json: { bill_no: 'C1', client_ref: 'till-9', order: { from: ORDER } } }))
    ]]
  ];
  for (const [words, expected, steps] of cases) {
    const found = await left(steps);
    ok(words + ': ' + expected, found === expected, 'left ' + found);
  }
  /* the sweep's open count: a bill whose goods a note already took out is no gap; a bill that never posted is one */
  const count = async (shopName, steps, billed) => {
    const world = shop();
    for (const step of steps) await step(world);
    world.open = [billed];
    return (await sweep.countGaps(shopName, (_shop, work) => work(world.db), 30)).n;
  };
  const afterNote = await count('shop-a', [send(note('n1', 4)), send(bill('B1', 4))], bill('B1', 4));
  ok('note, bill, sweep: 0 open', afterNote === 0, 'open ' + afterNote);
  const lost = await count('shop-b', [async (world) => { world.papers.push(bill('B1', 4)); }], bill('B1', 4));
  ok('a bill whose post was lost: 1 open', lost === 1, 'open ' + lost);
  /* a page of 2: three bills gone on a note must not hide an older one that never posted */
  const paged = shop();
  await paged.send(note('n1', 6));
  for (const no of ['B1', 'B2', 'B3']) await paged.send(bill(no, 2));
  const older = bill('B4', 4, { business_json: { bill_no: 'B4' } });
  paged.papers.push(older);
  paged.page = 2;
  paged.open = [bill('B3', 2), bill('B2', 2), bill('B1', 2), older].map((one, at) => Object.assign({ created_at: 40 - at }, one));
  let reads = 0;
  const found = (await sweep.countGaps('shop-f', (_shop, work) => { reads += 1; return work(paged.db); }, 30, 2)).n;
  ok('three bills gone on a note, an older one lost, page of 2: 1 open', found === 1, 'open ' + found);
  ok('one family read for a page, and no lock taken by a count', reads <= 5 && paged.locks.length === 4, 'reads ' + reads + ', locks ' + paged.locks.length);

  /* a failed family read, once */
  const failing = shop();
  failing.unreadable = true;
  const refused = await failing.send(bill('B1', 4)).then(() => false, () => true);
  failing.open = [bill('B1', 4)];
  const openNow = async (name) => (await sweep.countGaps(name, (_shop, work) => work(failing.db), 30)).n;
  const counted = await openNow('shop-c');
  ok('fail-closed: the read fails for a counter bill: nothing posted, 1 open', refused && failing.left() === 20 && counted === 1, 'left ' + failing.left() + ', open ' + counted);
  await failing.send(bill('B1', 4));
  const after = await openNow('shop-d');
  ok('the next pass posts it right: 0 open', failing.left() === 16 && after === 0, 'left ' + failing.left() + ', open ' + after);
  failing.unreadable = true;
  await failing.send(note('n1', 4));
  ok('the read fails for a despatch note: posted as it came', failing.left() === 12, 'left ' + failing.left());

  const billed = shop();
  await billed.send(note('n1', 4));
  await billed.send(bill('B1', 4));
  billed.unreadable = true; /* read, these rows would post 4 more; posted as they came, the same */
  await billed.rowsFor('B1', 4);
  ok('the read fails for delivery rows: they post nothing', billed.left() === 16, 'left ' + billed.left());
  const asked = shop();
  asked.unreadable = true;
  const answer = await oversell.refusalOf('shop-e', bill('B1', 4), { withEntity: (_shop, work) => work(asked.db), flagOf: async () => 'block', onHand: async () => ({ [ITEM]: { qty: 20 } }) });
  ok('a failed read never stops a send: the shelf check answers from the bill as read', answer === null, JSON.stringify(answer));

  const locked = shop();
  await locked.send(bill('B1', 4));
  await locked.send(note('n1', 4, 'B1'));
  ok('a note against a bill takes the lock of the bill\'s order, as the bill does', new Set(locked.locks).size === 1 && locked.locks[0] === 'me:' + ORDER, locked.locks.join(' · '));
  const world = shop();
  await world.send(note('n1', 4));
  const other = await world.send(Object.assign(bill('B1', 2), { line_items: [line(2, 'bag')] }));
  ok('fail-closed: a line in another unit is skipped by name, never added',other[0].skip === true && other[0].code === 'other_unit', JSON.stringify(other[0]));
  const alone = fromChit.movementsFor({ chit_id: 'x', purpose: 'order', business_json: { bill_no: 'C1' }, line_items: [line(3)] });
  ok('a bill naming no order is posted as it came, with no read', (await handover.netMoves({ query: async () => { throw new Error('read'); } }, 'me', alone)) === alone);

  /* before b978: every paper of every case is posted as it came, nothing is read, the count and the rows do what they did */
  links = false;
  const untouched = { query: async () => { throw new Error('read'); } };
  for (const [words, , steps] of cases) {
    const before = shop();
    before.post = async (wanted) => {
      const out = await handover.netMoves(untouched, 'me', wanted);
      if (out !== wanted) throw new Error('netted before b978');
      return out;
    };
    const posted = await (async () => { for (const step of steps) await step(before); return true; })().catch((error) => error.message);
    ok('before b978, ' + words + ': posted as it came', posted === true, String(posted));
  }
  const early = await count('shop-g', [], bill('B1', 4));
  ok('before b978 the count asks about no family: 1 open', early === 1, 'open ' + early);

  /* the look itself fails: no answer, so the family rule, never a silent "not there" */
  links = 'unread';
  const unsure = await handover.netMoves(untouched, 'me', fromChit.movementsFor(bill('B1', 4))).then(() => false, () => true);
  ok('fail-closed: the columns cannot be read: a counter bill posts nothing and stays for the sweep', unsure === true);
  const paper = fromChit.movementsFor(note('n1', 4));
  ok('fail-closed: the columns cannot be read: a despatch note is posted as it came', (await handover.netMoves(untouched, 'me', paper)) === paper);
  ok('a header as answered leaves out the two columns, and nothing else', JSON.stringify(handover.ownColumns({ chit_id: 'x', order_from: 'o', against_chit: null })) === '{"chit_id":"x"}');
  done();
})();
