// tests/support/books-memory-movedin.cjs — the in-memory twin of books-store-movedin.movedInLines: the same window and prefix as the SQL, opening entries left out.
'use strict';
function movedInLines(T, e, from, to, prefix) {
  const day = (x) => String(x.posting_date).slice(0, 10);
  return T.entries.filter((x) => x.entity_id === e && day(x) >= from && day(x) <= to && !x.is_opening && String(x.source_ref || '').startsWith(prefix))
    .flatMap((h) => T.lines.filter((l) => l.entry_id === h.entry_id).map((l) => { const a = T.accounts.find((y) => y.account_id === l.account_id) || {}; return { entry_id: h.entry_id, code: a.code, role: a.role || null, nature: a.nature || null, dr_minor: l.dr_minor, cr_minor: l.cr_minor, is_money: ['cash', 'bank', 'upi', 'card', 'bank_od'].includes(a.role) || (!!a.parent_id && T.accounts.some((m) => m.entity_id === e && m.parent_id === a.parent_id && ['cash', 'bank', 'upi', 'card', 'bank_od'].includes(m.role))), is_document: T.items.some((i) => i.entity_id === e && i.entry_id === h.entry_id && i.ref_kind === 'bill' && i.ref === i.against_ref) }; }));
}
module.exports = { movedInLines };
