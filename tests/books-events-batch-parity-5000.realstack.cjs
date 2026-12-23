'use strict';
/**
 * tests/books-events-batch-parity-5000.realstack.cjs - the batch parity proof at STATEMENT SIZE: 5,000 bank lines one by one and in batches of 100 make the same books (the same checks as
 * tests/books-events-batch-parity.realstack.cjs, which CI runs at 1, 63 and 150 lines). 5,000 single posts take minutes, so this size runs on a booked SIT box only (tests/sit-only.json).
 * HAND RULE: nothing is computed here; the two doors are compared with each other (see the file it runs). CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
process.env.PARITY_SIZES = '5000';
require('./books-events-batch-parity.realstack.cjs');
