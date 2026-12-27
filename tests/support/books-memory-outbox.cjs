/**
 * tests/support/books-memory-outbox.cjs — the outbox reads of the in-memory books store (moved out of books-memory.cjs, 21 Nov 2026, filesize ratchet).
 * OWNS      todoOf · nameOf · openRowsOf: the real store's TODO_SQL / NAME_SQL and OPEN_ROWS_SQL, read the same way over the twin's outbox rows
 * CALLED BY tests/support/books-memory.cjs (the in-memory books store)
 * CARD      14-accounting/books-health-to-do-outbox
 */
'use strict';
/* the real store's TODO_SQL / NAME_SQL, read the same way over one in-memory row */ const todoOf = (o) => { const ev = o.event || {}; if (ev.todo) return ev.todo;
  return ev.waiting === 'acceptance' ? 'accept' : ev.waiting === 'party' && /^Who is /.test(String(o.why || '')) ? 'add_supplier' : 'record'; };
const nameOf = (o) => { if (todoOf(o) !== 'add_supplier') return null; const ev = o.event || {}; if (ev.name) return ev.name;
  const m = /^Who is (.+)\? Add them as a supplier/.exec(String(o.why || '')); return m ? m[1] : null; };
/* the real store OPEN_ROWS_SQL over the twin: the newest open row of each chit (or of each source_ref with no chit) */
const openRowsOf = (T, e) => { const kept = new Map(); T.outbox.filter((o) => o.entity_id === e && !o.done_at).forEach((o) => { const k = String(o.source_chit_id || o.source_ref || "id:" + o.id); if (!kept.has(k) || kept.get(k).id < o.id) kept.set(k, o); }); return [...kept.values()]; };
/* STD1: the store's three reads of what waits. `todo` · `name` as the real store reads them — the row's data, else TODO_SQL's reading of a row parked before they existed; one row per bill (OPEN_ROWS_SQL: the newest) */
const oldestTries = (rows) => rows.sort((a, b) => a.tries - b.tries || a.id - b.id);
const waitingReads = (T, clone) => ({
  async waiting(db, e, limit, offset) {
    const rows = oldestTries(openRowsOf(T, e)).slice(offset || 0, (offset || 0) + (limit || 100));
    return clone(rows).map((o) => Object.assign(o, { todo: todoOf(o), name: nameOf(o) }));
  },
  /* ACC-668: the rows that wait for an original to post */
  async waitingOriginal(db, e) {
    const rows = oldestTries(openRowsOf(T, e).filter((o) => o.event && o.event.waiting === 'original')).slice(0, 100);
    return clone(rows).map((o) => ({ id: o.id, event: o.event, why: o.why }));
  },
  async waitingCount(db, e) {
    const out = { total: 0, accept: 0, add_supplier: 0, record: 0 };
    openRowsOf(T, e).forEach((o) => {
      out[todoOf(o)]++;
      out.total++;
    });
    return out;
  }
});
module.exports = { todoOf, nameOf, openRowsOf, waitingReads };
