'use strict';
/**
 * lib/books-grant-posting.js — WHO POSTS UNDER AN ADVISER GRANT, AND UP TO WHAT AMOUNT (ACC-176b): the owner's two choices judged.
 * OWNER     cb-network
 * RISK      money
 * OWNS      postingDoor(door) → { postingOf, capOf, postingAfter }: the two ways of posting, the optional ceiling per entry, and the columns after a later change.
 * CALLED BY lib/books-grant.js (giveOn, changePosting; postingOf is re-exported there).
 * FLOW      what the owner sent → judged here → written by lib/books-grant; a refusal is the grant module's own (handed in as `refusal`, so there is no cycle).
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 */
/** postingDoor({ refusal }) → { postingOf, capOf, postingAfter } */
function postingDoor({ refusal }) {
  /** who posts under an adviser grant is the OWNER'S choice, made when the grant is given and asked there (nothing is pre-selected): the adviser posts for the owner, or the owner approves each post */
  const POSTINGS = ['owner_approves', 'adviser_posts'];
  /** postingOf(input, required) → the chosen posting, or undefined when none was sent and none is required */
  function postingOf(input, required) {
    const given = input.posting;
    if (given === undefined || given === null) {
      if (required) throw refusal('BOOKS_GRANT_POSTING_NEEDED', 422, 'Say who posts: your adviser posts for you, or you approve each post.');
      return undefined;
    }
    if (!POSTINGS.includes(given)) throw refusal('BOOKS_GRANT_POSTING_INVALID', 422, 'Pick: your adviser posts for you, or you approve each post.');
    return given;
  }
  /** the optional ceiling per entry above which the owner still accepts: a whole number of minor units WITH its currency, both or none; null = no ceiling */
  function capOf(input) {
    const minor = input.posting_cap_minor, currency = input.posting_cap_currency;
    if ((minor == null) !== (currency == null)) throw refusal('BOOKS_GRANT_CAP_INVALID', 422, 'Give the limit and its currency together.');
    if (minor == null) return null;
    if (!Number.isInteger(minor) || minor <= 0 || !/^[A-Z]{3}$/.test(String(currency))) throw refusal('BOOKS_GRANT_CAP_INVALID', 422, 'The limit is a positive amount with its currency.');
    return { minor, currency };
  }
  /** the posting columns after a change: what the owner sent, else what the row holds (a ceiling of null clears it, undefined leaves it) */
  function postingAfter(now, posting, ceiling) {
    const keepCeiling = ceiling === undefined;
    return {
      posting: posting === undefined ? now.posting : posting,
      minor: keepCeiling ? now.posting_cap_minor : ceiling && ceiling.minor,
      currency: keepCeiling ? now.posting_cap_currency : ceiling && ceiling.currency
    };
  }
  return { postingOf, capOf, postingAfter };
}
module.exports = { postingDoor };
