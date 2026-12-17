// tests/support/books-memory-movedin.cjs — the in-memory twin of books-store-movedin.movedInLines: the same window and prefix as the SQL, opening entries left out.
'use strict';
function movedInLines(T, e, from, to, prefix) {
  const day = (x) => String(x.posting_date).slice(0, 10);
  return T.entries.filter((x) => x.entity_id === e && day(x) >= from && day(x) <= to && !x.is_opening && String(x.source_ref || '').startsWith(prefix))
    .flatMap((h) => T.lines.filter((l) => l.entry_id === h.entry_id).map((l) => { const a = T.accounts.find((y) => y.account_id === l.account_id) || {}; return { entry_id: h.entry_id, tax_rate: l.tax_rate == null ? null : String(l.tax_rate), code: a.code, role: a.role || null, nature: a.nature || null, dr_minor: l.dr_minor, cr_minor: l.cr_minor, is_money: ['cash', 'bank', 'upi', 'card', 'bank_od'].includes(a.role) || (!!a.parent_id && T.accounts.some((m) => m.entity_id === e && m.parent_id === a.parent_id && ['cash', 'bank', 'upi', 'card', 'bank_od'].includes(m.role))), is_document: T.items.some((i) => i.entity_id === e && i.entry_id === h.entry_id && i.ref_kind === 'bill' && i.ref === i.against_ref) }; }));
}
/** the twin of books-store-movedin.postedPurchaseLines: the lines of entries posted AFTER the move-in (source_ref without the prefix, not opening) that carry a line on the tax INPUT role and a line on a role-less expense or asset ledger */
function postedPurchaseLines(T, e, from, to, prefix, inputRole, moneyRoles) {
  const day = (x) => String(x.posting_date).slice(0, 10),
    acc = (l) => T.accounts.find((y) => y.account_id === l.account_id) || {};
  return T.entries.filter((x) => x.entity_id === e && day(x) >= from && day(x) <= to && !x.is_opening && !String(x.source_ref || '').startsWith(prefix))
    .filter((h) => { const mine = T.lines.filter((l) => l.entry_id === h.entry_id); return (mine.some((l) => acc(l).role === inputRole) && mine.some((l) => !acc(l).role && ['expense', 'asset'].includes(acc(l).nature))) || mine.some((l) => !acc(l).role && acc(l).nature === 'expense' && /^0+([.]0+)?$/.test(String(l.tax_rate == null ? '' : l.tax_rate))); })
    .flatMap((h) => T.lines.filter((l) => l.entry_id === h.entry_id).map((l) => { const a = acc(l); return { entry_id: h.entry_id, tax_rate: l.tax_rate == null ? null : String(l.tax_rate), code: a.code, name: a.name, role: a.role || null, nature: a.nature || null, dr_minor: l.dr_minor, cr_minor: l.cr_minor, is_money: moneyRoles.includes(a.role) || (!!a.parent_id && T.accounts.some((m) => m.entity_id === e && m.parent_id === a.parent_id && moneyRoles.includes(m.role))), is_document: T.items.some((i) => i.entity_id === e && i.entry_id === h.entry_id && i.ref_kind === 'bill' && i.ref === i.against_ref) }; }));
}
module.exports = { movedInLines, postedPurchaseLines };
