// @stage tested
// @stage-note [BOOKS · PARTY ITEMS · STAMP] a posting that must say HOW its party rows came about (an assumed payment link) names it once, and the store's rows carry the word.
'use strict';
/**
 * lib/books-item-stamp.js — THE WORD A POSTING PUTS ON THE PARTY ROWS IT WRITES (CASH-BAS-LINKS-1218: "assumed:<rule>" on an assumed payment-to-invoice allocation).
 * OWNS      within(note, run) → run() with that note named for the rows it writes · current() → the note named right now (null outside `within`)
 * CALLED BY lib/move-in-ledger.js allocateTo (within) · lib/books-engines.js itemRow (current, when the caller gave the row no note of its own)
 * FLOW      within('assumed:b', post) ──▶ Books.postEntry (allocation) ──▶ itemRow stamps each half of the allocation with the note ──▶ party_item.note (insert-only, never edited)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * OWNER     cb-accounting
 * RISK      money
 * A side channel because the allocation door (books.js writeAllocation) hands the row writer no note; the same shape as books-line-tax-code. Nothing here reads or changes an amount.
 */
const { AsyncLocalStorage } = require('async_hooks');
const named = new AsyncLocalStorage();
const MAX = 300; /* the same cut as a document's own word (books.js noteOf) */

/** run `run` with `note` named for the party rows it writes (a blank note names nothing) */
const within = (note, run) => named.run(note ? String(note).slice(0, MAX) : null, run);

/** the note named for the rows being written right now, or null */
const current = () => named.getStore() || null;

module.exports = { within, current };
