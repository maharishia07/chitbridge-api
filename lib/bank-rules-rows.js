'use strict';
// CALLED BY lib/bank-rules.js (the module that decides what a payee rule is)
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules-rows.js - the SQL of the payee rules (b949: rows of kind 'rule' on bank_rec_log), the rule rows' half of the table's one reader (docs/one-reader/bank_rec_log.json owner_files).
 * OWNS      ruleRowsNewest · ruleRowsPage · ruleRowsCount · insertRuleRows: the only statements that name bank_rec_log for a rule row.
 * FLOW      lib/bank-rules.js (decides) ──▶ these four functions (ask the table) ──▶ rows; every statement names the entity_id of the session (RLS on the table).
 * OWNER     cb-finance
 * RISK      money (the answer a later line is proposed with; nothing is posted by a rule)
 */
const RULE_COLS = 'seq, line_key, act, rule_answer, rule_pack, rule_max, made_by, made_at';
/** the newest row of each of these rule keys: [{ line_key, act, rule_answer, rule_pack, rule_max, ... }] */
async function ruleRowsNewest(db, e, keys) {
  return (await db.query(`SELECT DISTINCT ON (line_key) ${RULE_COLS} FROM bank_rec_log WHERE entity_id = $1 AND kind = 'rule' AND line_key = ANY($2::text[]) ORDER BY line_key, seq DESC`, [e, keys])).rows;
}
/** one page of the live rules (the newest row per key, forget rows left out), each row carrying `total` */
async function ruleRowsPage(db, e, limit, offset) {
  return (await db.query(
    `WITH newest AS (SELECT DISTINCT ON (line_key) ${RULE_COLS} FROM bank_rec_log WHERE entity_id = $1 AND kind = 'rule' ORDER BY line_key, seq DESC)
     SELECT *, count(*) OVER ()::int AS total FROM newest WHERE act <> 'forget' ORDER BY line_key LIMIT $2 OFFSET $3`,
    [e, limit, offset]
  )).rows;
}
/** how many live rules the book holds (for a page past the last one) */
async function ruleRowsCount(db, e) {
  return (await db.query(`SELECT count(*)::int AS n FROM (SELECT DISTINCT ON (line_key) act FROM bank_rec_log WHERE entity_id = $1 AND kind = 'rule' ORDER BY line_key, seq DESC) t WHERE act <> 'forget'`, [e])).rows[0].n;
}
/** the ONE insert of new rule acts [{ line_key, act, answer, pack, max }], stamped with the session's person and, for an adviser firm, the grant */
async function insertRuleRows(db, e, fresh, by, stamp) {
  const args = [],
    width = stamp.on ? 11 : 8,
    values = fresh.map((rule) => {
      const first = args.length;
      args.push(e, 'rule', rule.line_key, rule.act, rule.answer == null ? null : JSON.stringify(rule.answer), rule.pack, rule.max, by || null);
      if (stamp.on) args.push(stamp.grant_id, stamp.name, stamp.firm);
      return '(' + Array.from({ length: width }, (_, offset) => '$' + (first + offset + 1) + (offset === 4 ? '::jsonb' : '')).join(',') + ')';
    });
  await db.query(`INSERT INTO bank_rec_log (entity_id, kind, line_key, act, rule_answer, rule_pack, rule_max, made_by${stamp.on ? ', grant_id, by_name, by_firm' : ''}) VALUES ${values.join(',')}`, args);
}

/* WRITTEN RULES (b980, table bank_rule): rows that can be switched and DELETED, which the log above can not */
/** has b982 run? asked of its NEWEST column, so a test database that ran the first b982 reads as "not there yet" */
const postingColumns = () => require('./schema').hasColumn('bank_rule', 'auto_max_currency');
/** the book's written rules, the one written last first */
async function writtenRows(db, e, limit) {
  const auto = (await postingColumns()) ? ', auto_max_minor, auto_max_currency, auto_by, auto_by_name, auto_grant_id, auto_at' : '';
  const placed = await require('./schema').hasColumn('bank_rule', 'place'); /* b986: the person's order, a rule with none comes last */
  return (await db.query('SELECT rule_id, side, when_json, answer, pack, is_on, made_by, made_at, by_name' + auto + (placed ? ', place' : '') + ' FROM bank_rule WHERE entity_id = $1 AND general = false ORDER BY ' + (placed ? 'place ASC NULLS LAST, ' : '') + 'made_at DESC, rule_id LIMIT $2', [e, limit])).rows;
}
async function countWritten(db, e) {
  return (await db.query('SELECT count(*)::int AS n FROM bank_rule WHERE entity_id = $1 AND general = false', [e])).rows[0].n;
}
/** a rule saved again with other conditions no longer posts by itself (b982): all six columns are emptied; before b982 there are none. A rule switched OFF keeps them (off posts nothing), and "on" checks them again (bank-rules-post postAgain) */
async function clearAuto(db, e, id, by) {
  if (!(await postingColumns())) return 0;
  const before = (await db.query('SELECT auto_max_minor FROM bank_rule WHERE entity_id = $1 AND rule_id = $2 AND general = false AND auto_at IS NOT NULL FOR UPDATE', [e, id])).rows[0];
  if (!before) return 0;
  await db.query('UPDATE bank_rule SET auto_max_minor = NULL, auto_max_currency = NULL, auto_by = NULL, auto_by_name = NULL, auto_grant_id = NULL, auto_at = NULL WHERE entity_id = $1 AND rule_id = $2 AND general = false', [e, id]);
  await logPosting(db, e, id, by, upTo(before.auto_max_minor), 'off');
  return 1;
}
const upTo = (minor) => 'up to ' + minor;
/** the history of the switch: who and when, one insert-only line each time (books_change_log) */
const logPosting = (db, e, id, by, old, now) => require('./books-store').logChange(db, e, { by: by || null, table_name: 'bank_rule', row_id: id, field: 'posts_by_itself', old, new: now });
/** the stored rule as it is now, held for this transaction */
async function lockedRule(db, e, id) {
  return (await db.query('SELECT is_on, auto_at, made_at, auto_max_minor FROM bank_rule WHERE entity_id = $1 AND rule_id = $2 AND general = false FOR UPDATE', [e, id])).rows[0];
}
/** switch posting on for one of the book's own rules: the limit and who allowed it → rows written */
async function startPosting(db, e, id, limit, currency, person) {
  const before = await lockedRule(db, e, id);
  const written = (await db.query('UPDATE bank_rule SET auto_max_minor = $3, auto_by = $4, auto_by_name = $5, auto_grant_id = $6, auto_max_currency = $7, auto_at = now() WHERE entity_id = $1 AND rule_id = $2 AND is_on AND general = false',
    [e, id, limit, person.id, person.name, person.grant, currency])).rowCount;
  if (written) await logPosting(db, e, id, person.id, before && before.auto_at ? upTo(before.auto_max_minor) : 'off', upTo(limit));
  return written;
}
async function stopPosting(db, e, id, by) {
  return clearAuto(db, e, id, by);
}
/** the record of one entry a rule posted (insert only; written in the entry's own transaction). A line already there refuses with 23505. */
async function addRun(db, e, run) {
  const rule = run.rule;
  await db.query(
    `INSERT INTO bank_rule_run (entity_id, entry_id, line_ref, rule_id, rule_made_at, answer, limit_minor, amount_minor, currency, allowed_by, allowed_by_name, allowed_grant, posted_by, posted_by_name, posted_grant)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [e, run.entry_id, run.line_ref, rule.rule_id, rule.made_at, JSON.stringify(rule.answer), rule.auto_max_minor, run.amount_minor, run.currency, rule.auto_by, rule.auto_by_name, rule.auto_grant_id, run.person.id, run.person.name, run.person.grant]
  );
}
/** a page of what rules posted, newest first: the run record with its entry's number and day, and whether a person has reversed it since → rows (each with `total`), or null before b982 */
async function runPage(db, e, limit, offset) {
  if (!(await require('./schema').hasTable('bank_rule_run'))) return null;
  return (await db.query(
    `SELECT r.entry_id, r.rule_id, r.amount_minor, r.currency, r.allowed_by_name, r.posted_by_name, r.at, j.entry_no, j.posting_date::text AS date,
       EXISTS (SELECT 1 FROM journal_entry x WHERE x.entity_id = r.entity_id AND x.reverses_entry_id = r.entry_id) AS reversed, count(*) OVER () AS total_rows
     FROM bank_rule_run r JOIN journal_entry j ON j.entity_id = r.entity_id AND j.entry_id = r.entry_id
     WHERE r.entity_id = $1 ORDER BY r.at DESC, r.entry_id LIMIT $2 OFFSET $3`,
    [e, limit, offset]
  )).rows;
}
/** which of these entries a rule posted: Map(entry_id to rule_id); none before b982 */
async function ruleOfEntries(db, e, ids) {
  if (!ids.length || !(await require('./schema').hasTable('bank_rule_run'))) return new Map();
  const rows = (await db.query('SELECT entry_id, rule_id FROM bank_rule_run WHERE entity_id = $1 AND entry_id = ANY($2::uuid[])', [e, ids])).rows;
  return new Map(rows.map((row) => [String(row.entry_id), row.rule_id]));
}
/** the run record of those of these entries a rule posted: Map(entry_id to { limit_minor, currency }); none before b982 */
async function runsOfEntries(db, e, ids) {
  if (!ids.length || !(await require('./schema').hasTable('bank_rule_run'))) return new Map();
  const rows = (await db.query('SELECT entry_id, limit_minor, currency FROM bank_rule_run WHERE entity_id = $1 AND entry_id = ANY($2::uuid[])', [e, ids])).rows;
  return new Map(rows.map((row) => [String(row.entry_id), row]));
}
/** what this rule has posted in the month of `date` (yyyy-mm-dd), minor units of `currency`; an entry that was reversed no longer counts */
async function monthPosted(db, e, ruleId, date, currency) {
  const rows = (await db.query(
    `SELECT COALESCE(SUM(r.amount_minor), 0)::text AS total
     FROM bank_rule_run r JOIN journal_entry j ON j.entity_id = r.entity_id AND j.entry_id = r.entry_id
     WHERE r.entity_id = $1 AND r.rule_id = $2 AND r.currency = $3
       AND j.posting_date >= date_trunc('month', $4::date) AND j.posting_date < date_trunc('month', $4::date) + interval '1 month'
       AND NOT EXISTS (SELECT 1 FROM journal_entry x WHERE x.entity_id = r.entity_id AND x.reverses_entry_id = r.entry_id)`,
    [e, ruleId, currency, date]
  )).rows;
  return Number(rows[0].total);
}
/** how many entries each rule posted, as recorded → Map(rule_id → n), or null before b982 */
async function runCounts(db, e) {
  if (!(await require('./schema').hasTable('bank_rule_run'))) return null;
  const rows = (await db.query('SELECT rule_id, count(*)::int AS n FROM bank_rule_run WHERE entity_id = $1 GROUP BY rule_id', [e])).rows;
  return new Map(rows.map((row) => [row.rule_id, row.n]));
}
/** one rule one step up or down, or `first` of all, and the WHOLE order written again (1, 2, 3 ...) in the caller's transaction, one move at a time per book → rules whose place changed */
async function moveWritten(db, e, id, step, limit) {
  await require('./xact-lock').lockKeys(db, e, ['bankruleorder']);
  const ids = (await writtenRows(db, e, limit)).map((row) => row.rule_id);
  const from = ids.indexOf(id), to = step === 'first' ? 0 : from + step;
  if (from < 0 || to < 0 || to >= ids.length) return 0;
  ids.splice(to, 0, ids.splice(from, 1)[0]);
  return (await db.query('UPDATE bank_rule r SET place = o.place::int FROM unnest($2::uuid[]) WITH ORDINALITY AS o(rule_id, place) WHERE r.entity_id = $1 AND r.rule_id = o.rule_id AND r.general = false AND r.place IS DISTINCT FROM o.place::int', [e, ids])).rowCount;
}
/** save one written rule; the same id saved again replaces it → rows written */
async function saveWritten(db, e, item, by, stamp, keepPosting) {
  const acting = stamp.on && stamp.grant_id ? [stamp.grant_id, stamp.name, stamp.firm] : [null, null, null];
  if (!keepPosting) await clearAuto(db, e, item.id, by); /* kept only for a change that can take fewer lines (bank-rule-narrows) */
  return (await db.query(
    `INSERT INTO bank_rule (entity_id, rule_id, side, when_json, answer, pack, made_by, grant_id, by_name, by_firm) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10)
     ON CONFLICT ON CONSTRAINT bank_rule_pkey DO UPDATE SET side = EXCLUDED.side, when_json = EXCLUDED.when_json, answer = EXCLUDED.answer, pack = EXCLUDED.pack, is_on = true, made_by = EXCLUDED.made_by, made_at = now(), grant_id = EXCLUDED.grant_id, by_name = EXCLUDED.by_name, by_firm = EXCLUDED.by_firm WHERE bank_rule.general = false`,
    [e, item.id, item.side, JSON.stringify(item.when), JSON.stringify(item.answer), item.pack, by || null].concat(acting)
  )).rowCount;
}
async function switchWritten(db, e, id, on) {
  return (await db.query('UPDATE bank_rule SET is_on = $3 WHERE entity_id = $1 AND rule_id = $2 AND is_on <> $3 AND general = false', [e, id, on])).rowCount;
}
/** forget: the row and its words are gone */
async function forgetWritten(db, e, id, by) {
  await clearAuto(db, e, id, by);
  return (await db.query('DELETE FROM bank_rule WHERE entity_id = $1 AND rule_id = $2 AND general = false', [e, id])).rowCount;
}

/* GENERAL RULES (requirement 9): rows of the same table under an accounting FIRM, general = true. Every statement above says general = false, so a firm's own books never read them. */
async function generalRows(db, firm, limit) {
  return (await db.query('SELECT rule_id, side, when_json, answer, pack, is_on, made_at, by_name FROM bank_rule WHERE entity_id = $1 AND general = true ORDER BY made_at DESC, rule_id LIMIT $2', [firm, limit])).rows;
}
async function countGeneral(db, firm) {
  return (await db.query('SELECT count(*)::int AS n FROM bank_rule WHERE entity_id = $1 AND general = true', [firm])).rows[0].n;
}
/** keep one rule for all the firm's clients; the same id shared again replaces it → rows written */
async function saveGeneral(db, firm, item, seat) {
  return (await db.query(
    `INSERT INTO bank_rule (entity_id, rule_id, side, when_json, answer, pack, general, made_by, by_name, by_firm) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, true, $7, $8, $9)
     ON CONFLICT ON CONSTRAINT bank_rule_pkey DO UPDATE SET side = EXCLUDED.side, when_json = EXCLUDED.when_json, answer = EXCLUDED.answer, pack = EXCLUDED.pack, is_on = true, made_by = EXCLUDED.made_by, made_at = now(), by_name = EXCLUDED.by_name, by_firm = EXCLUDED.by_firm WHERE bank_rule.general = true`,
    [firm, item.id, item.side, JSON.stringify(item.when), JSON.stringify(item.answer), item.pack, seat.by, seat.name, seat.firm]
  )).rowCount;
}
async function forgetGeneral(db, firm, id) {
  return (await db.query('DELETE FROM bank_rule WHERE entity_id = $1 AND rule_id = $2 AND general = true', [firm, id])).rowCount;
}

/** switch off the shop's own rules that name this ledger → how many (Bank settings, retiring an account) */
async function switchOffNaming(db, e, accountId) {
  if (!(await require('./schema').hasColumn('bank_rule', 'is_on'))) return 0;
  return (await db.query('UPDATE bank_rule SET is_on = false WHERE entity_id = $1 AND general = false AND is_on AND (strpos(answer::text, $2) > 0 OR strpos(when_json::text, $2) > 0)', [e, String(accountId)])).rowCount;
}
module.exports = { switchOffNaming, monthPosted, ruleOfEntries, runsOfEntries, postingColumns, ruleRowsNewest, ruleRowsPage, ruleRowsCount, insertRuleRows, writtenRows, countWritten, saveWritten, switchWritten, forgetWritten, startPosting, stopPosting, addRun, runPage, runCounts, lockedRule, moveWritten, generalRows, countGeneral, saveGeneral, forgetGeneral };
