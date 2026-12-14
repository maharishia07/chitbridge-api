'use strict';
/**
 * lib/books-grant-looks.js — THE MEMBER'S LIST OF LOOKS, ONE PAGE (ACC-176): who looked at my books, newest first, with the page's total and the cursor of the next.
 * OWNER     cb-network
 * OWNS      looksPageOf(door) → looksPage(grantor, { limit, grant_id, after }) → { looks, total, next }: the cursor (microsecond moment + log_id, base64url), the page statement (limit + 1 rows, the count in the same statement), the 400 CURSOR_INVALID.
 * CALLED BY lib/books-grant.js (looksPage and looks: the one door, re-exported) · routes/books-grants.js GET /log.
 * FLOW      ?limit ?grant_id ?after → asEntity(grantor) → ONE SELECT (at DESC, log_id DESC, tuple cursor, grantor_entity = $1 on the rows AND the count) → page-limit.peek → { looks, total, next }.
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * RISK      plain · the SAME shop and filter on the count and on every next page as on the first; the order is total (log_id breaks a tie on the moment).
 * The grant module hands in its own door (asEntity: the typed NOT_ON refusal, refusal, UUID) so there is one reader of books_access_log and no cycle.
 */
/** looksPageOf({ asEntity, refusal, UUID }) → looksPage */
function looksPageOf({ asEntity, refusal, UUID }) {
  /** the cursor of a looks page: the moment of the last row kept (to the microsecond) and its log_id, as ONE text the caller sends back as ?after= */
  const lookCursorOf = (row) => Buffer.from(row.cursor_at + 'Z|' + row.log_id, 'utf8').toString('base64url');
  /** the cursor back to { at, id }; none asked = null; a text that is not one this list gave is the one 400 CURSOR_INVALID */
  function lookAfterOf(text) {
    if (text == null || text === '') return null;
    const hit = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|(\d{1,18})$/.exec(Buffer.from(String(text), 'base64url').toString('utf8'));
    if (!hit || Number.isNaN(Date.parse(hit[1]))) throw refusal('CURSOR_INVALID', 400, 'That page marker is not one this list gave. Start again from the newest.');
    return { at: hit[1], id: hit[2] };
  }
  /** the columns that are not part of a look: the cursor's two parts and the count that rides on every row */
  const LOOK_EXTRAS = ['log_id', 'cursor_at', 'total_rows'];
  const withoutExtras = (row) => Object.fromEntries(Object.entries(row).filter(([name]) => !LOOK_EXTRAS.includes(name)));

  /**
   * the member's list of looks at its own books, newest first, one page: { looks: [{ at, grant_id, grantee_entity, actor_identity_id, route_pattern, query_shape, status, outcome }], total, next }.
   * total = the looks under the same grant_id filter (the whole log when none), counted in the SAME statement; next = the ?after= of the following page, null on the last (page-limit.peek). The order is at DESC, log_id DESC, so a tie on the moment never loses or repeats a row.
   */
  async function looksPage(grantor, { limit, grant_id: grantId, after } = {}) {
    const pager = require('./page-limit'), rowCap = pager.limitOf(limit, 50, 200); /* the one pager (REQ-1133a): 50 when nothing is asked, at most 200 */
    const cursor = lookAfterOf(after);
    /* the role, the person's name and the firm were kept AT THE LOOK (b866): read through to_jsonb so the same statement is right before and after the file runs, with no schema trip */
    const named = "to_jsonb(l) ->> 'preset' AS preset, to_jsonb(l) ->> 'actor_name' AS actor_name, to_jsonb(l) ->> 'actor_entity_name' AS actor_entity_name";
    const filter = 'grantor_entity = $1 AND ($2::uuid IS NULL OR grant_id = $2)';
    return asEntity(grantor, async (transaction) => {
      const wanted = grantId && UUID.test(String(grantId)) ? grantId : null;
      const rows = await transaction.query(
        `SELECT at, grant_id, grantee_entity, actor_identity_id, ${named}, route_pattern, query_shape, status, outcome, log_id,
                to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS cursor_at, (SELECT count(*) FROM books_access_log WHERE ${filter})::int AS total_rows
           FROM books_access_log l WHERE ${filter} AND ($4::timestamptz IS NULL OR (at, log_id) < ($4::timestamptz, $5::bigint)) ORDER BY at DESC, log_id DESC LIMIT $3`,
        [grantor, wanted, rowCap + 1, cursor && cursor.at, cursor && cursor.id]
      );
      const again = async () => (await transaction.query(`SELECT count(*)::int AS total_rows FROM books_access_log WHERE ${filter}`, [grantor, wanted])).rows; /* a page past the end has no row to carry the count */
      const page = pager.peek(rows.rows, rowCap, lookCursorOf);
      return { looks: page.rows.map(withoutExtras), total: await pager.totalOf(rows.rows, { page: cursor ? 2 : 1 }, again), next: page.next };
    });
  }
  return looksPage;
}
module.exports = { looksPageOf };
