// OWNS      the month lock / unlock trail read (ACC-240) and the FIRM beside the person who locked (W-RH1-P1-9: "Locked by Priya Shah · Coolabah Advisers")
// OWNER     cb-accounting (books) with cb-people (who the person is)
// RISK      personal-data
// CALLED BY lib/books-store.js lockTrail (delegates here) → lib/books-month-advice.js lockTrailOf
// FLOW      books_change_log rows of table fiscal_period → + by_name (identities) + by_firm (the grantee of the grant the change was made under, same shop only)
// CARD      16-finance/month-lock
'use strict';
/** lib/books-lock-trail.js — THE MONTH LOCK TRAIL, WITH THE FIRM BESIDE THE PERSON (W-RH1-P1-9). */
const schema = require('./schema');
/** the firm's name sits on the same row when the change was made under a grant: the join carries the TENANT KEY (grantor_entity = this shop), so a stray grant id never resolves across shops; b866 not run = no firm, never an error */
async function lockTrail(db, e, fiscalYear) {
  const withFirm = await schema.hasColumn('books_change_log', 'grant_id');
  const firm = withFirm
    ? `, f.display_name AS by_firm FROM books_change_log l LEFT JOIN books_access_grant g ON g.grant_id = l.grant_id AND g.grantor_entity = l.entity_id LEFT JOIN identities f ON f.identity_id = g.grantee_entity`
    : `, NULL::text AS by_firm FROM books_change_log l`;
  const queryResult = await db.query(
    `SELECT l.at, l.by, i.display_name AS by_name, l.row_id, l.old, l.new${firm}
       LEFT JOIN identities i ON i.identity_id = l.by
       WHERE l.entity_id = $1 AND l.table_name = 'fiscal_period' AND l.field = 'status' AND ($2::text IS NULL OR l.row_id LIKE $2 || '/%') ORDER BY l.at, l.id`,
    [e, fiscalYear ? String(fiscalYear).replace(/[\\%_]/g, (char) => '\\' + char) : null]
  );
  return queryResult.rows;
}
module.exports = { lockTrail };
