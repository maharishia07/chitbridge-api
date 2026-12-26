'use strict';
/**
 * lib/books-store-page.js — THE PAGE OF ENTRIES, AS SQL (split out of books-store.js, whose size row may not grow; the text is moved, not changed).
 * OWNER     cb-accounting
 * RISK      plain
 * OWNS      the keyset filter and its direction · pageAfterOf (?page=N → the cursor of page N-1, ACC-316) · pageSql (the one page statement fragment).
 * CALLED BY lib/books-store.js (which states the page sizes PAGE_MAX and PAGE_DEFAULT and hands them in: every caller asks the store) · tests/books-paged-rest.test.cjs
 * FLOW      a page (limit, after, page, desc, noOpening, entries) + an account / party → the WHERE fragment and its args → the entry ids of the page, or the cursor of the page before it (ONE row-number read).
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * Nothing here writes: the ONE journal writer stays lib/books-store.js.
 */
/** ' DESC' when the page runs newest first (pg.desc), else nothing */
const directionOf = (pg) => (pg && pg.desc ? ' DESC' : '');
/** the keyset part of a page's WHERE: after the cursor (pushes its two args), and not the opening period when the page says so */
function keysetWhere(args, pg) {
  let where = '';
  if (pg.after && pg.after.date && pg.after.no != null) {
    args.push(pg.after.date, String(pg.after.no));
    where += ` AND (p.posting_date, p.entry_no) ${pg.desc ? '<' : '>'} ($${args.length - 1}::date, $${args.length})`; /* l16-scale: a page can run NEWEST first (pg.desc): the same keyset pair, read the other way */
  }
  if (pg.noOpening) where += ' AND p.period <> 0'; /* a ledger's period 0 is IN its opening (WX-R2R) — never a page row */
  return where;
}
/** a line on the account / the party asked, as a filter on the entries under `alias` ('' when neither is asked); $4 is the account, $5 the party. ONE text for every read that finds entries first.
 *  The account's / party's entries are read ONCE (one pass of its lines), never per entry passed (an EXISTS read the whole account again for each, 26 Dec 2026). */
function onAccountSql(alias, account_id, party_id) {
  return account_id || party_id
    ? ` AND ${alias}.entry_id = ANY(ARRAY(SELECT q.entry_id FROM journal_line q WHERE q.entity_id = $1 AND ($4::uuid IS NULL OR q.account_id = $4) AND ($5::uuid IS NULL OR q.party_id = $5)))`
    : '';
}
/** the filter of a page's entries beyond the date range: after the cursor, no opening period, and (when asked) a line on the account / the party. ONE text for the page and for the page-number lookup (pageAfterOf), so they can never read different sets. */
function entryFilterSql(args, pg, account_id, party_id) {
  return keysetWhere(args, pg) + onAccountSql('p', account_id, party_id);
}
/**
 * ACC-316 · ?page=N on a keyset list: page N starts after the LAST entry of page N-1, so the cursor it needs is that entry's (posting_date, entry_no). One statement reads it from the SAME filtered, SAME ordered set the page reads
 * (row number N-1 times the page size); a page past the end takes the last entry, so it answers an empty page, never page 1. A cursor the caller sent (?after=) wins; page 1 needs none. Returns { date, no } or null.
 */
async function pageAfterOf(db, e, from, to, account_id, party_id, pg, limit) {
  if (pg.after || !(pg.page > 1) || Array.isArray(pg.entries)) return pg.after || null;
  const args = account_id || party_id ? [e, from, to, account_id || null, party_id || null] : [e, from, to]; /* Postgres refuses a value no $n names (42P18): the filter names $4 and $5 only for an account or a party */
  const filter = entryFilterSql(args, Object.assign({}, pg, { after: null }), account_id, party_id);
  args.push((pg.page - 1) * limit);
  const order = `p.posting_date${directionOf(pg)}, p.entry_no${directionOf(pg)}`;
  const found = await db.query(
    `SELECT r.posting_date, r.entry_no FROM (SELECT p.posting_date, p.entry_no, row_number() OVER (ORDER BY ${order}) AS rn, count(*) OVER () AS n FROM journal_entry p
        WHERE p.entity_id = $1 AND p.posting_date >= $2::date AND p.posting_date <= $3::date${filter}) r WHERE r.rn = LEAST($${args.length}::bigint, r.n)`,
    args
  );
  return found.rows[0] ? { date: require('./books-engines').ymd(found.rows[0].posting_date), no: String(found.rows[0].entry_no) } : null;
}
/**
 * PERF1 · ONE PAGE of entries, keyset (posting_date, entry_no) — the order every books list is read in. pg = { limit, after: { date, no } | null,
 * entries: [entry_id] | null }: `entries` names the entries outright (≤ the store's PAGE_MAX — a ledger line opening its own journal), else `limit` entries after
 * the cursor, of those with a line on account_id / party_id when given. → the SQL fragment and its args (appended to `args`), used by entryLines.
 */
function pageSql(sizes, args, pg, account_id, party_id) {
  if (Array.isArray(pg.entries)) {
    args.push(pg.entries.slice(0, sizes.max));
    return `AND h.entry_id = ANY($${args.length}::uuid[])`;
  }
  const pageLimit = Math.min(sizes.max, Math.max(1, Math.floor(Number(pg.limit) || sizes.default)));
  const extraWhere = entryFilterSql(args, pg, account_id, party_id);
  args.push(pageLimit + 1); /* one more than asked: entryPage knows there is a next page without a second count */
  /* = ANY(ARRAY(...)), never IN (...): the page's ids are read ONCE, whatever the planner believes about the table. Right after a bulk add its statistics still say the shop has about one entry, and the IN ran the sub-select once for every row (450 entries: 6 s; more: past the 15 s statement limit, a 500; 26 Dec 2026). */
  return `AND h.entry_id = ANY(ARRAY(SELECT p.entry_id FROM journal_entry p WHERE p.entity_id = $1 AND p.posting_date >= $2::date AND p.posting_date <= $3::date${extraWhere}
                                ORDER BY p.posting_date${pg.desc ? ' DESC' : ''}, p.entry_no${pg.desc ? ' DESC' : ''} LIMIT $${args.length}))`;
}

/** the page readers, built once with the store's page sizes { max, default } (DISCIPLINES §2: a server-side maximum, never the client's word) */
module.exports = (sizes) => ({ directionOf, onAccountSql, pageAfterOf, pageSql: (args, pg, account_id, party_id) => pageSql(sizes, args, pg, account_id, party_id) });
