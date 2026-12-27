#!/usr/bin/env node
// @type: contract
// @guard
/**
 * books-grant-posting.test.cjs — lib/books-grant-posting: who posts under an adviser grant, and up to what amount (ACC-176b).
 * OWNS      one check per rule of postingOf, capOf and postingAfter.
 * CALLED BY scripts/guards.cjs · CI. No database: the refusal is a stand-in that keeps the code and status.
 * FLOW      what was sent → the judge → the answer or the refusal compared
 * MIN       unit-per-rule - each rule has its own check; refusal-path - every refusal is named by its code; fail-closed - a choice that is missing or unknown is refused, never filled in
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 */
'use strict';
const path = require('path');
const { postingDoor } = require(path.join(__dirname, '..', 'lib', 'books-grant-posting'));

const { postingOf, capOf, postingAfter } = postingDoor({ refusal: (code, status, words) => Object.assign(new Error(words), { code, status }) });
let failed = 0;
const check = (name, holds) => {
  if (!holds) failed++;
  console.log((holds ? 'ok   ' : 'FAIL ') + name);
};
/** refusedAs(work) → the code of the refusal, or 'answered' */
const refusedAs = (work) => {
  try {
    work();
    return 'answered';
  } catch (error) {
    return error.code;
  }
};

check('a named way of posting is kept', postingOf({ posting: 'adviser_posts' }, true) === 'adviser_posts');
check('no way of posting is refused when one is required', refusedAs(() => postingOf({}, true)) === 'BOOKS_GRANT_POSTING_NEEDED');
check('no way of posting is left alone when none is required', postingOf({ posting: null }, false) === undefined);
check('an unknown way of posting is refused', refusedAs(() => postingOf({ posting: 'zz' }, false)) === 'BOOKS_GRANT_POSTING_INVALID');
check('no ceiling is no ceiling', capOf({}) === null);
check('a ceiling is its amount and its currency', capOf({ posting_cap_minor: 500, posting_cap_currency: 'AUD' }).minor === 500);
check('an amount without a currency is refused', refusedAs(() => capOf({ posting_cap_minor: 500 })) === 'BOOKS_GRANT_CAP_INVALID');
check('a ceiling of nothing or less is refused', refusedAs(() => capOf({ posting_cap_minor: 0, posting_cap_currency: 'AUD' })) === 'BOOKS_GRANT_CAP_INVALID');
const row = { posting: 'owner_approves', posting_cap_minor: 900, posting_cap_currency: 'AUD' };
check('what was not sent is kept', JSON.stringify(postingAfter(row, undefined, undefined)) === JSON.stringify({ posting: 'owner_approves', minor: 900, currency: 'AUD' }));
check('a ceiling of null clears it', postingAfter(row, 'adviser_posts', null).minor === null && postingAfter(row, 'adviser_posts', null).posting === 'adviser_posts');
process.exitCode = failed ? 1 : 0;
