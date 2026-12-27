'use strict';
/**
 * tests/support/books-memory-close-again.cjs — the in-memory answers to lib/books-store-again's four tagged reads (ACC-656), from the stand-in's own entries and change-log rows.
 */
const dayOf = (value) => require('../../lib/books-engines').ymd(value);

function answer(T, text, v) {
  const mine = (rows) => (rows || []).filter((row) => row.entity_id === v[0]);
  if (text.includes('close-again:entries'))
    return { rows: mine(T.entries).filter((h) => h.source_ref === v[1] || String(h.source_ref || '').startsWith(v[1] + ':')).map((h) => ({ ref: h.source_ref, entry_id: h.entry_id, entry_no: h.entry_no, at: h.created_at, carry: h.tax_close ? JSON.parse(JSON.stringify(h.tax_close)) : null })) };
  if (text.includes('close-again:marks'))
    return { rows: mine(T.changes).filter((c) => c.table_name === v[1] && c.field === v[2] && String(c.row_id).startsWith(v[3])).map((c) => ({ ref: c.row_id, at: c.at, new: c.new })) };
  if (text.includes('close-again:opened')) {
    const prefix = String(v[2]).replace(/%$/, '');
    return { rows: mine(T.changes).filter((c) => c.table_name === 'fiscal_period' && c.field === 'status' && v[1].indexOf(String(c.row_id)) >= 0 && String(c.new).startsWith(prefix) && new Date(c.at) > new Date(v[3])) };
  }
  return { rows: [...new Set(mine(T.entries).filter((h) => String(h.source_ref || '').startsWith('gstclose:') && h.event_type !== 'tax_advance' && dayOf(h.posting_date) > v[1]).map((h) => dayOf(h.posting_date)))].map((day) => ({ day })) };
}
module.exports = { answer };
