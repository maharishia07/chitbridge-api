'use strict';
/* HAND, written before any run. A Suspense item is cleared by a journal written from the item.
 * First shop: A$440.00 on the card parked on 12 Nov. On 3 Dec a journal of 330.00: Electricity 300.00, GST paid 30.00.
 *   open before 440.00, a preview posts nothing, open after 110.00, the same press again is the same entry
 *   no file on it: 1B 30.00 in Oct to Dec, and 30.00 of it claimed with no tax invoice (330.00 is above 82.50)
 *   refused: more than is left, a statement line's client_ref, a date before the item, no clears_suspense,
 *            another kind of event, a batch
 * Second shop: A$88.00 parked on 20 Nov, an outside firm whose journals the owner approves.
 *   two journals of 50.00 wait; the first is accepted, the second is then more than is left; open 38.00
 *   the firm against Suppliers: refused, in words that name the way out */
const path = require('path');
const H = require('./lib/honeycomb-shop.cjs').honeycomb('clr', 17, ['books-suspense.js', 'books-events-batch.js']);
const { API } = require('./lib/in-realstack-shop.cjs');

const park = (M, n, date, from, cents) => H.event(M, { kind: 'contra', date, from, to: M.acct.suspense, amount_minor: cents, narration: 'parked ' + n, client_ref: H.ref(n) });
const items = async (M) => H.get(M, '/suspense/items');
const open = async (M, item) => ((await items(M)).parked.find((one) => one.entry_no === item.entry_no) || {}).open_minor;
const says = (got) => String((got.body && (got.body.detail || got.body.error || got.body.message)) || '');
const refused = (got, words) => [got.status, words.test(says(got)), /A\$/.test(says(got))];
const NO = [422, true, false]; /* refused in words, and no figure of the item in them */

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
  H.is('a preview reads right and posts nothing', [seen.body.ok, seen.body.refusals, await open(M, item)], [true, [], 44000]);

  const first = await send(journal('bill', '2026-12-03', lines(30000, 3000)));
  const tb = await H.trial(M, '2026-12-31');
  H.is('cleared 330.00: 110.00 left, the ledgers say the same', [first.status, await open(M, item), H.netOf(tb, C.suspense), H.netOf(tb, C.power), H.netOf(tb, gstPaid)], [200, 11000, 11000, 30000, 3000]);
  const again = await send(journal('bill', '2026-12-03', lines(30000, 3000)));
  H.is('the same press again is the same entry', [again.body.duplicate, again.body.entry_no === first.body.entry_no, await open(M, item)], [true, true, 11000]);

  const bas = await H.get(M, '/returns?frequency=quarterly&on=2026-12-05&simpler=0');
  const box = (bas.boxes || []).find((x) => x.code === '1B') || {};
  const loose = bas.unsupported_input || {};
  H.is('1B 30.00, claimed with no tax invoice 30.00', [box.tax_minor || box.amount_minor || 0, loose.count, loose.tax_minor], [3000, 1, 3000]);

  H.is('200.00 with 110.00 left is refused', refused(await send(journal('over', '2026-12-04', lines(20000, 0).filter((l) => l.dr_minor || l.cr_minor))), /more than is left/), NO);
  H.is('a statement line\'s client_ref is refused', refused(await send(journal('x', '2026-12-04', lines(1000, 100), { client_ref: H.ref(9) })), /client_ref of its own/), NO);
  H.is('a date before the item is refused', refused(await send(journal('early', '2026-11-11', lines(1000, 100))), /on or after its item/), NO);
  H.is('Suspense lines without clears_suspense are refused', refused(await send(journal('bare', '2026-12-04', lines(1000, 100), { clears_suspense: undefined })), /not keyed by hand/), NO);
  const other = await send({ kind: 'expense', class: 'electricity', amount_minor: 1000, date: '2026-12-04', paid_from: 'bank', clears_suspense: item.entry_no, client_ref: 'exp-' + H.RUN });
  H.is('another kind of event does not take the field', refused(other, /journal written from the item/), NO);
  const batch = await H.call(M.own, 'POST', '/api/books/events/batch', { events: [journal('batch', '2026-12-04', lines(1000, 100))] });
  H.is('a batch does not take it, nothing moves', [((batch.body.results || [])[0] || {}).ok, await open(M, item)], [false, 11000]);

  const N = await H.shopOf('n'), D = N.acct;
  const theirs = await H.get(N, '/accounts');
  const A = await H.firmFor(N, 'owner_approves');
  const held = await park(N, 2, '2026-11-20', 'bank', 8800);
  const firm = (method, route, body) => H.call(A, method, route, body, N.id);
  const body = (rows) => ({ date: '2026-12-10', narration: 'said what it is', lines: rows, clears_suspense: held.entry_no });
  const fees = [{ code: D.fees, dr_minor: 5000 }, { code: D.suspense, cr_minor: 5000 }];
  const prepare = (ref, rows, kind) => firm('POST', '/api/books-actions', { store_id: N.id, kind: kind || 'journal', body: body(rows), client_ref: ref + '-' + H.RUN });

  const supplier = await prepare('sup', [{ code: byRole(theirs, 'creditors'), dr_minor: 8800 }, { code: D.suspense, cr_minor: 8800 }]);
  H.is('the firm against Suppliers: refused with the way out', refused(supplier, /settle it against the bill/), NO);
  const draft = await firm('POST', '/api/books-actions/drafts', Object.assign({ store_id: N.id }, body(fees)));
  H.is('a draft keeps what it clears', [draft.status, draft.body.clears_suspense], [201, held.entry_no]);
  const one = await prepare('one', fees), two = await prepare('two', fees);
  const review = await H.call(N.own, 'GET', '/api/books-actions/' + one.body.action_id);
  const accept = (action) => H.call(N.own, 'POST', '/api/books-actions/' + action.body.action_id + '/accept', { store_id: N.id, body_hash: action.body.body_hash, total_minor: action.body.total_minor, currency: action.body.currency });
  H.is('two wait; the owner is shown the item and what is open', [one.status, two.status, (review.body.clears || {}).entry_no, (review.body.clears || {}).open_minor], [201, 201, held.entry_no, 8800]);
  const took = await accept(one), late = await accept(two);
  H.is('the first is posted, the second is more than is left, 38.00 open', [took.status, late.status, /more than is left/.test(says(late)), await open(N, held)], [200, 422, true, 3800]);
  const asEvent = await firm('POST', '/api/books-actions', { store_id: N.id, kind: 'event', body: Object.assign({ kind: 'journal', client_ref: H.ref(7) }, body(fees)), client_ref: 'ev-' + H.RUN });
  H.is('the firm cannot send it as a Day book event', asEvent.status, 422);
  let auditor = null;
  try {
    await require(path.join(API, 'lib', 'books-action.js')).prepareAction(N.id, { auditor: true, grant_id: null }, { kind: 'journal', body: body(fees), client_ref: 'aud-' + H.RUN }, {});
  } catch (err) {
    auditor = err.code;
  }
  H.is('an auditor proposes no clear', auditor, 'ACTION_KIND_NOT_FOR_AUDITOR');
});
