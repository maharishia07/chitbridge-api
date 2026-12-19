'use strict';
/**
 * crm-party-money.js — the CRM's party money, split out of lib/crm.js (file-size ratchet): the books' one per-party read, renamed, never added
 * OWNER     cb-crm
 * RISK      money
 * OWNS      the CRM's party money: the books' ONE per-party read for a list of parties (moneyIn), its rename into the `dues` shape the list and record carry (crmDues), and the list's head over the filtered set (headsOf)
 * CALLED BY lib/crm.js (list, one, dues); lib/crm.js re-exports crmDues for the tests and lib/crm-groups
 * FLOW      party ids → books-dues.partyDues (both sides, the shop's own day) → renamed figures → a head summed by the books' own totalsOf; CRM adds nothing (tests/crm-no-money-arithmetic.test.cjs scans this file)
 * CARD      16-finance/collections-and-dues
 * MR        better: one responsibility lifted out of crm.js (filesize ratchet) rather than the list builders trimmed to fit
 */
const trySavepoint = (db, fn, fb) => require('../db').trySavepoint(db, fn, fb);

/** the books' per-party read for these parties, inside the caller's open handle (a failed read is UNKNOWN, savepointed so the list survives); no ids = nothing to read */
async function moneyIn(db, owner, ids) {
  const BooksStore = require('./books-store'),
    Dues = require('./books-dues');
  const setting = await trySavepoint(db, () => BooksStore.setting(db, owner), null);
  if (!setting || !setting.enabled) return { off: true };
  const shopDay = require('./shop-clock').today(setting); /* ONE clock: the books setting's day, the same one GET /dues and markLate use */
  const withCurrency = async (rows) => {
    const currency = await trySavepoint(db, () => require('./books').curOf(setting), null); /* ONE currency reader (the books'), read after the party read and also when there are no parties, so a shop with none still has a head to sum; savepointed: a pack the build cannot read is UNKNOWN, never a 500 on the list */
    return currency ? { rows, day: shopDay, currency } : { unknown: true, day: shopDay };
  };
  if (!ids.length) return withCurrency(new Map());
  const read = await trySavepoint(
    db,
    () => Dues.partyDues(db, owner, { books: setting, asOf: shopDay, sides: ['debtors', 'creditors'], partyIds: ids, partyNames: async () => new Map(), needsOf: null, named: true }),
    null
  );
  return read ? withCurrency(read.rows) : { unknown: true, day: shopDay };
}

/** the keys a party's row adds beside its customer half: the customer's disputed part, the supplier's oldest due and no-terms flag (renamed, never added) */
function supplierAndDisputed(mine) {
  return { customer_disputed_minor: mine.customer_disputed_minor === undefined ? null : mine.customer_disputed_minor, supplier_oldest_due: mine.supplier_oldest_due || null, supplier_no_terms: !!mine.supplier_no_terms };
}

/** the shape the CRM list and record carry as `dues`: the reader's named figures renamed, never added (crm-no-money-arithmetic guards this file); null = the ledger is off */
function crmDues(money, id, roles) {
  if (!money || money.off) return null;
  const side = roles.customer && roles.supplier ? 'both' : roles.customer ? 'customer' : 'supplier';
  if (money.unknown) return { balance_minor: null, net_minor: null, owes_us_minor: null, we_owe_minor: null, net_label: null, side, open_side: false, unknown: true };
  const row = money.rows.get(String(id));
  const mine = row || { owes_us_minor: 0, we_owe_minor: 0, net_minor: 0, net_label: null, customer_oldest_due: null, customer_no_terms: false };
  return {
    balance_minor: mine.net_minor,
    net_minor: mine.net_minor,
    owes_us_minor: mine.owes_us_minor,
    we_owe_minor: mine.we_owe_minor,
    net_label: mine.net_label,
    customer_oldest_due: mine.customer_oldest_due,
    customer_no_terms: !!mine.customer_no_terms,
    ...supplierAndDisputed(mine),
    side,
    open_side: !!mine.owes_us_minor || !!mine.we_owe_minor,
    ...(mine.foreign ? { foreign: mine.foreign } : {})
  };
}

/**
 * CRM-PARTY-MONEY: the list's head over exactly the filtered set (every party the filters left, not the page): the BOOKS' own sum (books-dues totalsOf) over the same rows the list shows, so CRM adds nothing.
 * { owes_us_minor, we_owe_minor, count_customers, count_suppliers, partial } — partial = the list was cut at the cap, so the head covers a cut set and says so. A reader the books refuse gets every money
 * key null; a cost-blind reader gets we_owe_minor null (and owes_us from customer-only parties alone); both carry cost_hidden:true. null when the ledger is off or unread.
 */
function headsOf(parties, options, money, truncated) {
  if (!money || money.off || money.unknown || !money.currency) return null; /* no currency = nothing was read (crm.dues lists no party and hands back no read): no head, never a sum with no currency */
  const view = require('./dues-view');
  const rows = parties.map((item) => item.dues).filter(Boolean).map((dues) => (options.blind || options.no_money ? view.crmDuesView(dues, !!options.no_money) : dues));
  const totals = require('./books-dues').totalsOf(rows, money.currency);
  if (options.no_money) return { owes_us_minor: null, we_owe_minor: null, count_customers: totals.count_customers, count_suppliers: totals.count_suppliers, partial: truncated, cost_hidden: true };
  return Object.assign(totals, { partial: truncated }, options.blind ? { we_owe_minor: null, cost_hidden: true } : {});
}

module.exports = { moneyIn, crmDues, headsOf };
