'use strict';
// @guard
/**
 * crm-heads-currency.test.cjs — GET /parties?heads=1 on a shop with NO parties answered 422 MONEY_CURRENCY_MISSING: moneyIn's empty-ids early return
 * carried no currency, so the head's sum (books-dues.totalsOf → MoneyOps.sumMinor) had none. The currency is now the books' one reader (books.curOf) taken before the return.
 * Pure node (db null: trySavepoint runs the function bare; the books setting read is stubbed). Both directions: no parties → zero head; a party with an owed amount → that amount.
 * Run: node tests/crm-heads-currency.test.cjs
 */
const BooksStore = require('../lib/books-store');
const PM = require('../lib/crm-party-money');
let pass = 0, bad = 0;
const ok = (name, cond) => { if (cond) pass++; else { bad++; console.log('   FAIL ' + name); } };
const setting = { enabled: true, country: 'AU', functional_currency: 'AUD', fy_start_month: 7 };
BooksStore.setting = async () => setting;

(async () => {
  const none = await PM.moneyIn(null, 'owner', []);
  ok('no parties: the read still carries the shop currency (the books reader), not a literal', none.currency === require('../lib/books').curOf(setting) && none.currency === 'AUD');
  let head, refused = null;
  try { head = PM.headsOf([], {}, none, false); } catch (e) { refused = e.code || String(e); }
  ok('no parties: heads answers (no MONEY_CURRENCY_MISSING)', refused === null);
  ok('no parties: both halves are zero, no counts', head && head.owes_us_minor === 0 && head.we_owe_minor === 0 && head.count_customers === 0 && head.count_suppliers === 0);
  const customer = PM.crmDues({ rows: new Map([['c1', { owes_us_minor: 33000, we_owe_minor: 0, net_minor: 33000 }]]), day: '2026-12-10', currency: 'AUD' }, 'c1', { customer: true });
  const supplier = PM.crmDues({ rows: new Map([['s1', { owes_us_minor: 0, we_owe_minor: 22000, net_minor: -22000 }]]), day: '2026-12-10', currency: 'AUD' }, 's1', { supplier: true });
  const settled = PM.crmDues({ rows: new Map(), currency: 'AUD' }, 'z', { customer: true });
  const both = PM.headsOf([{ dues: customer }, { dues: supplier }, { dues: settled }], {}, none, false);
  ok('a party owing 330.00 and a supplier owed 220.00 show those in the head; a party with none adds zero', both.owes_us_minor === 33000 && both.we_owe_minor === 22000 && both.count_customers === 1 && both.count_suppliers === 1);
  BooksStore.setting = async () => ({ enabled: true, country: 'ZZ', pack_version: 'nope' });
  const unreadable = await PM.moneyIn(null, 'owner', []);
  ok('a pack the build cannot read is unknown (null head), never a throw', unreadable.unknown === true && PM.headsOf([], {}, unreadable, false) === null);
  let bare = null, bareHead;
  try { bareHead = PM.headsOf([], { heads: true }, { rows: new Map() }, false); } catch (e) { bare = e.code || String(e); } /* the shape lib/crm.js dues() hands back for a shop with no party listed: no currency */
  ok('crm.dues empty-shop shape (money with no currency): no head, never MONEY_CURRENCY_MISSING', bare === null && bareHead === null);
  console.log('  ' + pass + ' passed, ' + bad + ' failed');
  process.exitCode = bad ? 1 : 0;
})();
