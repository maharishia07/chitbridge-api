'use strict';
/**
 * routes/books-suspense.js — WHAT IS PARKED IN SUSPENSE (2900), AGED (suspense lane, 29 Nov 2026).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      GET /api/books/suspense/items
 * CALLED BY server.js (mounted beside routes/books.js at /api/books); the Suspense ledger's aged list and the sign-off caveat's "see items" (web public/app/cap-bank-store.js)
 * FLOW      auth → noKey → on → costBlind check → lib/books-suspense.itemsAsAt (the journal lines on the suspense ledgers, a clear linked to its park) → items + total + the 2900 balance
 * CARD      16-finance/README
 * Why its own file: routes/books.js may not grow (filesize ratchet).
 */
const express = require('express');
const router = express.Router();
router.use(require('../middleware/books-grant')); /* ACC-176: a request that names a member's books (X-Books-For) is read through the grant; no header, no effect */
const auth = require('../middleware/auth');
const { problem } = require('../lib/problem');
const { refusalOf } = require('../lib/books-contract');
const { moneyReader, on, checked } = require('./books').gates;
const Books = require('../lib/books');

/** GET /suspense/items?as_at&limit&page (default 100, at most 500: the open items first, then the cleared, oldest first) → { currency, as_at, parked: [{ ref, entry_no, date, side, amount_minor, cleared_minor, open_minor, state (open | partly_cleared | cleared), line, days_open, narration }], count, total_minor (credit minus debit), oldest, balance_minor (the ledger read the other way), balanced, items_total, limit } — `parked` is the first page; the figures (count, total_minor, balance_minor) are always over ALL items */
// @does A day in -> we read the Suspense ledger's postings and link each clear to its park -> the aged items and their total (which must equal the 2900 balance).
router.get('/suspense/items', auth, moneyReader, on, ...checked('GET /suspense/items'), async (req, res) => {
  try {
    const entity = auth.entityOf(req);
    if (await require('../lib/cost').isCostBlind(req, entity)) return problem(req, res, { status: 403, code: 'COST_BLIND', detail: require('../lib/cost').COST_BLIND_READ_SAY, legacy: { error: 'Not permitted', message: require('../lib/cost').COST_BLIND_READ_SAY } });
    const asAt = require('../lib/books-period').dateGiven(req.query.as_at, null, require('../lib/shop-clock').today(req.books));
    const out = await require('../db').withEntity(entity, async (handle) => require('../lib/books-suspense').itemsAsAt(handle, entity, (await Books.chartOf(handle, entity)).chart, asAt, Books.curOf(req.books)));
    const { items, ...figures } = out; /* the list goes out as `parked` (not `items`: the web's api() would collapse the answer to the bare array) */
    res.json(Object.assign({ currency: Books.curOf(req.books), may_clear: require('../lib/books-suspense').mayClear(req) }, figures, require('../lib/books-suspense').pageOf(items, require('../lib/page-limit').limitOf(req.query.limit, 100, 500), require('../lib/page-limit').pageOf(req.query.page)))); /* a list is paginated: the open items first, a server maximum, the total beside */
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
module.exports = router;
