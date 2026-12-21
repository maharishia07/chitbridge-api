'use strict';
/**
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 * policy-books.js — the shop's "owner approves" rule for its own Bookkeeper (SHOPBK slice B, 19 Nov 2026), split out of lib/policy.js so that file does not grow (rule: split, don't raise; the sign-in rows did the same).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the FLAGS rows books_owner_approves · cash_headline_includes (which settlement groups join the headline cash figure; none = cash only, read by books-cashflow.read) and its CARD row. 'on' = the shop's own Bookkeeper seat PREPARES a Day book entry and the OWNER accepts it (lib/books-approval.js); default off = the Bookkeeper posts, as before.
 * CALLED BY lib/policy.js (flagsFor(owner) spread into FLAGS, CARD spread into CARD; the owner-only words stay policy.js's MONEY_TAX_OWNER, passed in, never restated here)
 * FLOW      lib/policy.js FLAGS/CARD ──▶ the one PATCH /api/entities/policy ──▶ lib/books-approval.approvalOn reads it server-side
 * ⚠️ NOT the grant's `posting` owner_approves (lib/books-grant.js): that is a per-grant choice for an OUTSIDE adviser firm; this is the shop's own layer and binds its own staff seat.
 */
/** the FLAGS row; `owner` = policy.js's who-may-change data (the shop's money, tax and books settings are the owner's) */
const flagsFor = (owner) => ({ ...require('./policy-payroll').flagsFor(owner), books_owner_approves: { type: 'enum', options: ['off', 'on'], def: 'off', ...owner }, cash_headline_includes: { type: 'set', max: 8, options: require('./cash-roles').TRANSIT_ROLES.concat('none'), def: [], ...owner },
  /* ACC-514: the rate a new invoice or bill STARTS on for a registered shop, in basis points (0.25% = 25). Unset = the pack's (policy.packDefaultOf, packRate); null = the pack names none. 0 = the shop starts on No tax. The rate on an item always wins (it is typed on the item). */
  default_tax_rate_bp: { type: 'number', def: null, min: 0, max: 10000, packRate: true, ...owner } });

const CARD = {
  ...require('./policy-payroll').CARD /* PPL-59: pay_run_owner_approves rides this module's spread (policy.js is not touched) */,
  cash_headline_includes: {
    label: 'Headline cash figure',
    level: 'entity',
    gov: 'entity',
    labels: { card: 'Card settlements', upi: 'UPI collections' },
    help: 'Cash is your bank accounts and cash on hand. Card, UPI and other settlements not yet in the bank are always shown on their own lines. Pick which of them to add into the headline figure; none = cash alone (the screen stores ["none"] when you untick all). All the figures stay visible.'
  },
  default_tax_rate_bp: {
    label: 'Tax a new invoice or bill starts on',
    level: 'entity',
    gov: 'entity',
    scale: 100,
    suffix: '%',
    step: 0.01,
    help: 'The tax rate a new sales invoice or bill starts on. It starts at the usual rate of your country; change it if you mostly sell at another rate. The rate on an item always wins, and a shop that is not registered starts on no tax. 0 or blank = start on no tax. You can still pick another rate on any document.'
  },
  books_owner_approves: {
    label: 'Bookkeeper entries need your OK',
    level: 'entity',
    gov: 'entity',
    labels: { off: 'Bookkeeper posts', on: 'You OK first' },
    help: 'Off — your Bookkeeper posts Day book entries. On — an entry your Bookkeeper saves waits for your OK and posts only when you accept it. Entries you post yourself are never held.'
  }
};
module.exports = { flagsFor, CARD };
