'use strict';
/**
 * books-memory-asset-sale.cjs — the in-memory books store's reading of a sold asset (ACC-620), the same meaning as lib/books-store-source-tax.js assetSaleSql / assetSaleLines.
 * OWNS      assetSaleSql (the real predicate text) · assetSaleLines(db, e, q) → every line of an asset's disposal, and of the entry that reverses one, by ids or by days { entry_id, code, role, dr_minor, cr_minor }; nothing sold = none.
 * CALLED BY tests/support/books-memory.cjs (one line).
 * CARD      16-finance/fixed-assets
 */
module.exports = (T) => ({
  assetSaleSql: require('../../lib/books-store-source-tax').assetSaleSql,
  async assetSaleLines(db, e, q) {
    const day = (x) => String(x.posting_date).slice(0, 10), acct = (l) => T.accounts.find((a) => a.account_id === l.account_id) || {};
    const sold = (h) => h.event_type === 'asset_disposal' || T.entries.some((o) => o.entity_id === e && o.entry_id === h.reverses_entry_id && o.event_type === 'asset_disposal');
    const among = (h) => (q.ids ? q.ids.indexOf(h.entry_id) >= 0 : day(h) >= q.from && day(h) <= q.to && !h.is_opening);
    return T.entries.filter((h) => h.entity_id === e && among(h) && sold(h))
      .flatMap((h) => T.lines.filter((l) => l.entry_id === h.entry_id).map((l) => ({ entry_id: h.entry_id, code: acct(l).code, role: acct(l).role, dr_minor: l.dr_minor, cr_minor: l.cr_minor })));
  }
});
