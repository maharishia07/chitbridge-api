/**
 * lib/sql-one-statement.js — IS THERE MORE THAN ONE STATEMENT IN THIS SQL TEXT. A ';' followed by more text, outside a quoted literal, says yes; an SQL comment is text too.
 * OWNER     cb-db
 * OWNS      moreThanOneStatement(sql)
 * FLOW      sql text -> quoted literals taken out -> is there anything after a ';' -> true / false
 * RISK      low: a wrong yes refuses a statement in words, a wrong no is refused by Postgres itself
 * CALLED BY db/index.js inlineSql (readBatch refuses such a statement) · tests/sql-one-statement-guard.test.cjs (the same rule over the SQL written in lib/)
 * STAGE     @stage tested: every readBatch of db/index.js runs it (the stage check reads routes, middleware and lib, not db)
 * CARD      28-platform-and-operations/migrations-and-schema
 */
'use strict';

/** @param {string} sql one statement's text @returns {boolean} true when more SQL, or comment words, follow a ';' outside single quotes */
const moreThanOneStatement = (sql) => /;\s*\S/.test(String(sql).replace(/'[^']*'/g, ''));

module.exports = { moreThanOneStatement };
