'use strict';
/**
 * books-memory-kind.js — the in-memory twin of lib/books-store-kind.js statedKindLines (ACC-290), split out of books-memory.cjs because its size row may not grow (the text is moved, not changed).
 * OWNER     cb-accounting
 * CALLED BY tests/support/books-memory.cjs statedExportLines
 */
function statedKindRows(T, e, from, to, salesRole, kind) {
    const day = (x) => String(x.posting_date).slice(0, 10), acct = (l) => T.accounts.find((a) => a.account_id === l.account_id) || {}, out = new Map();
    T.entries.filter((x) => x.entity_id === e && day(x) >= from && day(x) <= to && !x.is_opening && !(x.source_chit_ids && x.source_chit_ids.length > 1)).forEach((h) => {
      const c = T.chits.find((x) => x.entity_id === e && x.chit_id === h.source_chit_id), inv = (c && c.business_json && c.business_json.invoice) || null;
      if (!inv || (inv._cb && inv._cb.export === 'stated')) return;
      const zero = (inv.ItemList || []).map((it, n) => ({ n, z: Number(it.GstRt || 0) === 0 })).filter((x) => x.z);
      if (!zero.length || !zero.every((x) => ((inv._cb && inv._cb.kinds) || []).some((k) => Number(k.line) === x.n && k.kind === kind))) return;
      T.lines.filter((l) => l.entry_id === h.entry_id && acct(l).role === salesRole && /^0+([.]0+)?$/.test(String(l.tax_rate == null ? '' : l.tax_rate))).forEach((l) => { const r = out.get(acct(l).code) || { code: acct(l).code, dr_minor: 0, cr_minor: 0 }; r.dr_minor += Number(l.dr_minor); r.cr_minor += Number(l.cr_minor); out.set(r.code, r); });
    });
    return Array.from(out.values());
}
module.exports = { statedKindRows };
