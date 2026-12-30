'use strict';
/* HAND, written before any run. A Suspense item is cleared by a journal written from the item.
 * First shop: A$440.00 on the card parked on 12 Nov. On 3 Dec a journal of 330.00: Electricity 300.00, GST paid 30.00.
 *   open before 440.00, a preview posts nothing, open after 110.00, the same press again is the same entry
 *   no file on it (330.00 is above 82.50): 1B 0.00, 30.00 of credit waiting on that entry, the GST paid ledger 30.00,
 *   the entry marked "no tax invoice"; the owner then says the invoice is held: 1B 30.00 once, nothing waiting
 *   refused: more than is left, a statement line's client_ref, a date before the item, no clears_suspense,
 *            another kind of event, a batch
 * Across a quarter end: cleared in September, the quarter closed, the invoice held later: 30.00 once in the next quarter. A
 * quarter closed before the rule had claimed it: it stays there, and nothing comes again.
 * Third shop: the same clear, then reversed: 1B 0.00 and nothing waiting; a clear of 330.00 with no GST line: nothing
 * waits; a journal that debits GST and clears nothing: claimed at once, as before. Fourth shop, cash basis: 1B 0.00, 30.00 waiting.
 * Second shop: A$88.00 parked on 20 Nov, an outside firm whose journals the owner approves.
 *   two journals of 50.00 wait; the first is accepted, the second is then more than is left; open 38.00
 *   the firm against Suppliers: refused, in words that name the way out
 * A firm that posts clears 10.00 of the 110.00 at once (100.00), the shop's bookkeeper 10.00 more once the owner accepts (90.00).
 * An item of 7.00 that came from no statement line is refused. A supplier's bill of 50.00 is open: a clear of 50.00 into a cost
 * warns, with the name for the owner. The firm is matched on the item's whole 88.00 only (a second bill of 88.00), with no
 * name; a firm without cost sight is told nothing. */
const path = require('path');
const H = require('./lib/honeycomb-shop.cjs').honeycomb('clr', 33,['books-suspense.js', 'books-events-batch.js']);
const { API } = require('./lib/in-realstack-shop.cjs');

const park = (M, n, date, from, cents) => H.event(M, { kind: 'contra', date, from, to: M.acct.suspense, amount_minor: cents, narration: 'parked ' + n, client_ref: H.ref(n) });
const items = async (M) => H.get(M, '/suspense/items');
const open = async (M, item) => ((await items(M)).parked.find((one) => one.entry_no === item.entry_no) || {}).open_minor;
const says = (got) => String((got.body && (got.body.detail || got.body.error || got.body.message)) || '');
const refused = (got, words) => [got.status, words.test(says(got)), /A\$/.test(says(got))];
const NO = [422, true, false]; /* refused in words, and no figure of the item in them */
/** the BAS of the quarter a day is in: 1B, and the credit waiting for a tax invoice */
const credit = async (M, on) => {
  const bas = await H.get(M, '/returns?frequency=quarterly&on=' + on + '&simpler=0');
  const box = (bas.boxes || []).find((x) => x.code === '1B') || {}, wait = bas.credit_waiting || {};
  return { oneB: box.tax_minor || box.amount_minor || 0, count: wait.count, tax: wait.tax_minor, ids: (wait.items || []).map((i) => i.entry_id) };
};

H.run(async () => {
  const M = await H.shopOf('m'), C = M.acct;
  const chart = await H.get(M, '/accounts');
  const byRole = (rows, role) => ((rows.accounts || rows.rows || rows).find((a) => !a.is_group && a.role === role) || {}).code;
  const gstPaid = byRole(chart, 'gst_paid');
  const item = await park(M, 1, '2026-11-12', 'card', 44000);
  const list = await items(M);
  H.is('the owner is offered a clear, 440.00 open', [list.may_clear, await open(M, item)], [true, 44000]);

  const lines = (expense, tax) => [{ code: C.power, dr_minor: expense }, { code: gstPaid, dr_minor: tax }, { code: C.suspense, cr_minor: expense + tax }];
  const journal = (ref, date, rows, extra) => Object.assign({ kind: 'journal', date, narration: 'said what it is', lines: rows, clears_suspense: item.entry_no, client_ref: ref + '-' + H.RUN }, extra || {});
  const send = (body) => H.call(M.own, 'POST', '/api/books/events', body);

  const seen = await H.call(M.own, 'POST', '/api/books/preview', journal('bill', '2026-12-03', lines(30000, 3000)));
  const likeBill = (got) => (got.body.flags || []).filter((flag) => /still open/.test(String(flag)));
  H.is('a preview reads right, no bill is like it, and it posts nothing', [seen.body.ok, seen.body.refusals, likeBill(seen), await open(M, item)], [true, [], [], 44000]);

  const first = await send(journal('bill', '2026-12-03', lines(30000, 3000)));
  const tb = await H.trial(M, '2026-12-31');
  H.is('cleared 330.00: 110.00 left, the ledgers say the same', [first.status, await open(M, item), H.netOf(tb, C.suspense), H.netOf(tb, C.power), H.netOf(tb, gstPaid)], [200, 11000, 11000, 30000, 3000]);
  const again = await send(journal('bill', '2026-12-03', lines(30000, 3000)));
  H.is('the same press again is the same entry', [again.body.duplicate, again.body.entry_no === first.body.entry_no, await open(M, item)], [true, true, 11000]);

  const held1 = await credit(M, '2026-12-05');
  const entryId = first.body.entry_id;
  H.is('no tax invoice held: 1B 0.00, 30.00 waiting on that entry', [held1.oneB, held1.count, held1.tax, held1.ids], [0, 1, 3000, [entryId]]);
  const day = await H.get(M, '/daybook?from=2026-12-03&to=2026-12-03');
  H.is('the Day book marks it "no tax invoice"', (((day.entries || []).find((e) => e.entry_id === entryId) || {}).evidence || {}).flag, 'no_tax_invoice');
  const said = await H.call(M.own, 'POST', '/api/books/tax-invoice/confirm', { entry_ids: [entryId] });
  const now = await credit(M, '2026-12-05'), next = await credit(M, '2027-01-05'); /* the entry's own quarter is open: the pack claims it there */
  H.is('the invoice held: 1B 30.00 once, in the entry\'s own quarter', [said.body.confirmed, now.oneB, now.count, next.oneB], [1, 3000, 0, 0]);

  H.is('200.00 with 110.00 left is refused', refused(await send(journal('over', '2026-12-04', lines(20000, 0).filter((l) => l.dr_minor || l.cr_minor))), /more than is left/), NO);
  H.is('a statement line\'s client_ref is refused', refused(await send(journal('x', '2026-12-04', lines(1000, 100), { client_ref: H.ref(9) })), /client_ref of its own/), NO);
  H.is('a date before the item is refused', refused(await send(journal('early', '2026-11-11', lines(1000, 100))), /on or after its item/), NO);
  H.is('Suspense lines without clears_suspense are refused', refused(await send(journal('bare', '2026-12-04', lines(1000, 100), { clears_suspense: undefined })), /not keyed by hand/), NO);
  const other = await send({ kind: 'expense', class: 'electricity', amount_minor: 1000, date: '2026-12-04', paid_from: 'bank', clears_suspense: item.entry_no, client_ref: 'exp-' + H.RUN });
  H.is('another kind of event does not take the field', refused(other, /journal written from the item/), NO);
  const batch = await H.call(M.own, 'POST', '/api/books/events/batch', { events: [journal('batch', '2026-12-04', lines(1000, 100))] });
  H.is('a batch does not take it, nothing moves', [((batch.body.results || [])[0] || {}).ok, await open(M, item)], [false, 11000]);

  /* a firm that may post: its journal waits for a second named person of the firm, who posts it. 10.00 of the 110.00 */
  const B = await H.firmFor(M, 'adviser_posts', 'q');
  const tenth = (extra) => Object.assign({ date: '2026-12-08', narration: 'said what it is', lines: lines(1000, 0).filter((l) => l.dr_minor || l.cr_minor), clears_suspense: item.entry_no }, extra || {});
  const atOnce = await H.call(B, 'POST', '/api/books-actions', { store_id: M.id, kind: 'journal', body: tenth(), client_ref: 'deleg-' + H.RUN }, M.id);
  const waiting = await open(M, item);
  const second = await H.person(B.firm, 'b');
  const passed = await H.call(second, 'POST', '/api/books-actions/' + atOnce.body.action_id + '/approve', { store_id: M.id, body_hash: atOnce.body.body_hash, total_minor: atOnce.body.total_minor, currency: atOnce.body.currency }, M.id);
  H.is('a firm that may post: the journal waits, a second person of the firm posts it, 100.00 open', [atOnce.status, atOnce.body.state, waiting, passed.status, await open(M, item)], [201, 'waiting_review', 11000, 200, 10000]);

  /* the shop's own bookkeeper where the owner asked to approve: held, then the owner accepts. 10.00 of the 100.00 */
  const keeper = await H.person(M, 'bk', true, 'manager');
  await require(path.join(API, 'lib', 'policy.js')).set(M.id, { books_owner_approves: 'on' });
  const held0 = await H.call(keeper, 'POST', '/api/books/events', journal('keeper', '2026-12-09', lines(1000, 0).filter((l) => l.dr_minor || l.cr_minor)));
  const before = await open(M, item);
  const yes = await H.call(M.own, 'POST', '/api/books-actions/' + held0.body.action_id + '/accept', { store_id: M.id, body_hash: held0.body.body_hash, total_minor: held0.body.total_minor, currency: held0.body.currency });
  await require(path.join(API, 'lib', 'policy.js')).set(M.id, { books_owner_approves: 'off' });
  H.is('the bookkeeper\'s clear waits, then posts: 90.00 open', [held0.status, before, yes.status, await open(M, item)], [202, 10000, 200, 9000]);

  /* an item that did not come from a statement line (brought in with the books) */
  const books = require(path.join(API, 'lib', 'books.js'));
  const given = require(path.join(API, 'lib', 'books-manual.js')).givenLines([{ code: C.suspense, dr_minor: 700 }, { code: C.cheque, cr_minor: 700 }], 'AUD');
  const brought = await books.postEntry(null, M.id, { type: 'manual', owner: true, date: '2026-09-01', currency: 'AUD', narration: 'brought in', lines: given, source_ref: 'manual:brought-' + H.RUN });
  const notLine = await send(journal('brought', '2026-12-09', lines(700, 0).filter((l) => l.dr_minor || l.cr_minor), { clears_suspense: brought.entry_no }));
  H.is('an item from no statement line is not cleared from here', refused(notLine, /did not come from a bank statement line/), NO);

  const N = await H.shopOf('n'), D = N.acct;
  const theirs = await H.get(N, '/accounts');
  const A = await H.firmFor(N, 'owner_approves');
  const held = await park(N, 2, '2026-11-20', 'bank', 8800);
  const firm = (method, route, body) => H.call(A, method, route, body, N.id);
  const body = (rows) => ({ date: '2026-12-10', narration: 'said what it is', lines: rows, clears_suspense: held.entry_no });
  const fees = [{ code: D.fees, dr_minor: 5000 }, { code: D.suspense, cr_minor: 5000 }];
  const prepare = (ref, rows, more) => firm('POST', '/api/books-actions', { store_id: N.id, kind: 'journal', body: Object.assign(body(rows), more || {}), client_ref: ref + '-' + H.RUN });

  /* a supplier's bill of 50.00 is open, the amount of the clears below */
  const S = await H.business('s');
  await H.withEntity(N.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [N.id, S.id, 'Aqua Supplies']));
  await H.event(N, { kind: 'expense', class: 'electricity', supplier: S.id, date: '2026-12-01', amount_minor: 5000, narration: 'supplier bill', client_ref: 'bill-' + H.RUN });
  const ask = Object.assign({ kind: 'journal', client_ref: 'pv-' + H.RUN }, body(fees));
  const likeOf = (got) => (got.body.flags || []).filter((flag) => /still open/.test(String(flag)));
  const BLIND = 'A bill of the same amount is still open; ask the owner.';
  const NAMED = 'A bill of A$50.00 from Aqua Supplies is still open. If this is that bill, settle it against the bill, or the cost counts twice.';
  H.is('the owner is told whose bill', likeOf(await H.call(N.own, 'POST', '/api/books/preview', ask)), [NAMED]);
  H.is('the firm that sees costs, clearing part of the 88.00 at a bill\'s figure: no word', likeOf(await firm('POST', '/api/books/preview', ask)), []);
  /* a second bill, of the item's whole open amount: the firm is told when it clears any part into a cost */
  await H.event(N, { kind: 'expense', class: 'electricity', supplier: S.id, date: '2026-12-01', amount_minor: 8800, narration: 'second supplier bill', client_ref: 'bill2-' + H.RUN });
  H.is('the firm is told without name or number, on the item\'s whole open amount', likeOf(await firm('POST', '/api/books/preview', ask)), [BLIND]);
  await H.withEntity(N.id, (h) => h.query('UPDATE books_access_grant SET can_see_costs = false WHERE grantor_entity = $1', [N.id]));
  H.is('a firm without cost sight is told nothing', likeOf(await firm('POST', '/api/books/preview', ask)), []);
  await H.withEntity(N.id, (h) => h.query('UPDATE books_access_grant SET can_see_costs = true WHERE grantor_entity = $1', [N.id]));

  const supplier = await prepare('sup', [{ code: byRole(theirs, 'creditors'), dr_minor: 8800 }, { code: D.suspense, cr_minor: 8800 }]);
  H.is('the firm against Suppliers: refused with the way out', refused(supplier, /settle it against the bill/), NO);
  const draft = await firm('POST', '/api/books-actions/drafts', Object.assign({ store_id: N.id }, body(fees)));
  H.is('a draft keeps what it clears', [draft.status, draft.body.clears_suspense], [201, held.entry_no]);
  const one = await prepare('one', fees), two = await prepare('two', fees, { narration: 'the second of the two' });
  const review = await H.call(N.own, 'GET', '/api/books-actions/' + one.body.action_id);
  const accept = (action) => H.call(N.own, 'POST', '/api/books-actions/' + action.body.action_id + '/accept', { store_id: N.id, body_hash: action.body.body_hash, total_minor: action.body.total_minor, currency: action.body.currency });
  const warned = (one.body.warnings || []).filter((w) => w.code === 'LOOKS_LIKE_OPEN_BILL').map((w) => w.words);
  H.is('two wait, the firm warned without a name; the owner is shown the item, what is open and whose bill', [one.status, two.status, warned, (review.body.clears || {}).entry_no, (review.body.clears || {}).open_minor, (review.body.clears || {}).warning], [201, 201, [BLIND], held.entry_no, 8800, NAMED]);
  const took = await accept(one), late = await accept(two);
  H.is('the first is posted, the second is more than is left, 38.00 open', [took.status, late.status, /more than is left/.test(says(late)), await open(N, held)], [200, 422, true, 3800]);
  const repeat = await prepare('one', fees);
  H.is('the same reference and body, sent again after the accept, is refused', [repeat.status, repeat.body.code, await open(N, held)], [409, 'ACTION_REF_POSTED', 3800]);
  const asEvent = await firm('POST', '/api/books-actions', { store_id: N.id, kind: 'event', body: Object.assign({ kind: 'journal', client_ref: H.ref(7) }, body(fees)), client_ref: 'ev-' + H.RUN });
  H.is('the firm cannot send it as a Day book event', asEvent.status, 422);
  let auditor = null;
  try {
    await require(path.join(API, 'lib', 'books-action.js')).prepareAction(N.id, { auditor: true, grant_id: null }, { kind: 'journal', body: body(fees), client_ref: 'aud-' + H.RUN }, {});
  } catch (err) {
    auditor = err.code;
  }
  H.is('an auditor proposes no clear', auditor, 'ACTION_KIND_NOT_FOR_AUDITOR');

  /* reversed, no GST, and a journal that clears nothing */
  const R = await H.shopOf('r'), rChart = await H.get(R, '/accounts'), rGst = byRole(rChart, 'gst_paid');
  const spent = (ref, rows, extra) => Object.assign({ kind: 'journal', date: '2026-12-03', narration: 'said what it is', lines: rows, client_ref: ref + '-' + H.RUN }, extra || {});
  const withGst = (from) => [{ code: R.acct.power, dr_minor: 30000 }, { code: rGst, dr_minor: 3000 }, { code: from, cr_minor: 33000 }];
  const gone = await park(R, 3, '2026-11-12', 'card', 33000);
  const made = await H.call(R.own, 'POST', '/api/books/events', spent('gone', withGst(R.acct.suspense), { clears_suspense: gone.entry_no }));
  const undone = await H.call(R.own, 'POST', '/api/books/entries/' + made.body.entry_id + '/reverse', { reason: 'entered by mistake' });
  const after = await credit(R, '2026-12-05');
  H.is('the clear reversed: 1B 0.00, nothing waiting', [made.status, undone.status, after.oneB, after.count], [200, 200, 0, 0]);
  const flat = await park(R, 4, '2026-11-13', 'card', 33000);
  const plain = await H.call(R.own, 'POST', '/api/books/events', spent('flat', [{ code: R.acct.power, dr_minor: 33000 }, { code: R.acct.suspense, cr_minor: 33000 }], { clears_suspense: flat.entry_no }));
  const none = await credit(R, '2026-12-05');
  H.is('a clear with no GST: nothing waits', [plain.status, none.oneB, none.count], [200, 0, 0]);
  const hand = await H.call(R.own, 'POST', '/api/books/events', spent('hand', withGst(R.acct.cheque)));
  const free = await credit(R, '2026-12-05');
  H.is('a journal that debits GST and clears nothing is claimed at once, as before', [hand.status, free.oneB, free.count], [200, 3000, 0]);

  const Q = await H.shopOf('c', 'cash'), qGst = byRole(await H.get(Q, '/accounts'), 'gst_paid');
  const cashItem = await park(Q, 5, '2026-11-12', 'card', 33000);
  const cashClear = await H.call(Q.own, 'POST', '/api/books/events', spent('cash', [{ code: Q.acct.power, dr_minor: 30000 }, { code: qGst, dr_minor: 3000 }, { code: Q.acct.suspense, cr_minor: 33000 }], { clears_suspense: cashItem.entry_no }));
  const onCash = await credit(Q, '2026-12-05');
  H.is('cash basis: 1B 0.00, 30.00 waiting', [cashClear.status, onCash.oneB, onCash.count, onCash.tax], [200, 0, 1, 3000]);

  /* across a quarter end: cleared in September, July to September closed, the invoice held only afterwards */
  const clearInSeptember = async (tag, n) => {
    const shop = await H.shopOf(tag), gst = byRole(await H.get(shop, '/accounts'), 'gst_paid');
    const sepItem = await park(shop, n, '2026-09-05', 'card', 33000);
    const cleared = await H.call(shop.own, 'POST', '/api/books/events', { kind: 'journal', date: '2026-09-10', narration: 'said what it is', lines: [{ code: shop.acct.power, dr_minor: 30000 }, { code: gst, dr_minor: 3000 }, { code: shop.acct.suspense, cr_minor: 33000 }], clears_suspense: sepItem.entry_no, client_ref: tag + '-' + H.RUN });
    const table = await H.get(shop, '/returns?frequency=quarterly&on=2026-09-15&simpler=0');
    const quarter = (table.periods || []).find((q) => q.start <= '2026-09-15' && '2026-09-15' <= q.end);
    const close = () => H.call(shop.own, 'POST', '/api/books/gst/close', { period: quarter.period, frequency: 'quarterly' });
    const both = async () => [await credit(shop, '2026-09-15'), await credit(shop, '2026-10-05')];
    return { shop, quarter, close, both, entryId: cleared.body.entry_id, held: () => H.call(shop.own, 'POST', '/api/books/tax-invoice/confirm', { entry_ids: [cleared.body.entry_id] }) };
  };
  const figures = (pair) => [pair[0].oneB, pair[1].oneB, pair[1].count];
  const W = await clearInSeptember('w', 6);
  const shut = await W.close();
  const before2 = figures(await W.both());
  await W.held();
  /* a closed quarter's credit is claimed in the first open quarter that holds the day the invoice is held, the real day: the quarters after the close add to 30.00 once */
  const heldOn = require('./lib/shop-day.cjs').shopDayAt(0, 'Australia/Sydney'), after2 = await W.both();
  const laterStill = heldOn > '2026-12-31' ? (await credit(W.shop, heldOn)).oneB : 0;
  H.is('held after the close: nothing moves in the closed quarter, 30.00 once after it', [shut.status, before2, after2[0].oneB, after2[1].oneB + laterStill, after2[1].count], [200, [0, 0, 1], 0, 3000, 0]);

  /* the same, where the quarter was closed before a clearing journal's credit could wait: it was claimed in that close, which listed no id for it */
  const X = await clearInSeptember('x', 7);
  const evidence = require(path.join(API, 'lib', 'books-evidence.js')), read = evidence.claimingRead;
  evidence.claimingRead = () => ({ events: read().events, refLike: null });
  const older = await X.close();
  evidence.claimingRead = read;
  /* the row the product's own close wrote, under its own key, written again as the older close wrote it: version 1 */
  await H.withEntity(X.shop.id, async (h) => {
    const wrote = (await h.query("SELECT row_id, new FROM books_change_log WHERE entity_id = $1 AND table_name = 'tax_close' AND field = 'credit_claimed' ORDER BY at DESC, id DESC LIMIT 1", [X.shop.id])).rows[0];
    await require(path.join(API, 'lib', 'books-store.js')).logChange(h, X.shop.id, { by: X.shop.id, table_name: 'tax_close', row_id: wrote.row_id, field: 'credit_claimed', old: 'open', new: JSON.stringify(Object.assign(JSON.parse(wrote.new), { v: 1 })) });
  });
  const stood = figures(await X.both());
  await X.held();
  H.is('claimed in a quarter closed before the rule: never waits, never comes again', [older.status, stood, figures(await X.both())], [200, [3000, 0, 0], [3000, 0, 0]]);
});
