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
/** the book's written rules, the one written last first */
async function writtenRows(db, e, limit) {
  const auto = (await require('./schema').hasColumn('bank_rule', 'auto_at')) ? ', auto_max_minor, auto_by, auto_by_name, auto_grant_id, auto_at' : '';
  const placed = await require('./schema').hasColumn('bank_rule', 'place'); /* b986: the person's order, a rule with none comes last */
  return (await db.query('SELECT rule_id, side, when_json, answer, pack, is_on, made_by, made_at, by_name' + auto + (placed ? ', place' : '') + ' FROM bank_rule WHERE entity_id = $1 AND general = false ORDER BY ' + (placed ? 'place ASC NULLS LAST, ' : '') + 'made_at DESC, rule_id LIMIT $2', [e, limit])).rows;
}
async function countWritten(db, e) {
  return (await db.query('SELECT count(*)::int AS n FROM bank_rule WHERE entity_id = $1 AND general = false', [e])).rows[0].n;
}
/** a rule that was saved again or switched off no longer posts by itself (b982): all five columns are emptied; before b982 there are none */
async function clearAuto(db, e, id) {
  if (!(await require('./schema').hasColumn('bank_rule', 'auto_at'))) return;
  await db.query('UPDATE bank_rule SET auto_max_minor = NULL, auto_by = NULL, auto_by_name = NULL, auto_grant_id = NULL, auto_at = NULL WHERE entity_id = $1 AND rule_id = $2 AND general = false AND auto_at IS NOT NULL', [e, id]);
}
/** switch posting on for one of the book's own rules: the limit and who allowed it → rows written */
async function startPosting(db, e, id, limit, person) {
  return (await db.query('UPDATE bank_rule SET auto_max_minor = $3, auto_by = $4, auto_by_name = $5, auto_grant_id = $6, auto_at = now() WHERE entity_id = $1 AND rule_id = $2 AND is_on AND general = false',
    [e, id, limit, person.id, person.name, person.grant])).rowCount;
}
async function stopPosting(db, e, id) {
  const before = await db.query('SELECT 1 FROM bank_rule WHERE entity_id = $1 AND rule_id = $2 AND general = false AND auto_at IS NOT NULL', [e, id]);
  await clearAuto(db, e, id);
  return before.rows.length;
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
/** how many entries each rule posted, as recorded → Map(rule_id → n), or null before b982 */
async function runCounts(db, e) {
  if (!(await require('./schema').hasTable('bank_rule_run'))) return null;
  const rows = (await db.query('SELECT rule_id, count(*)::int AS n FROM bank_rule_run WHERE entity_id = $1 GROUP BY rule_id', [e])).rows;
  return new Map(rows.map((row) => [row.rule_id, row.n]));
}
/** one rule one step up or down, and the WHOLE order written again (1, 2, 3 ...) in the caller's transaction, one move at a time per book → rules whose place changed */
async function moveWritten(db, e, id, step, limit) {
  await require('./xact-lock').lockKeys(db, e, ['bankruleorder']);
  const ids = (await writtenRows(db, e, limit)).map((row) => row.rule_id);
  const from = ids.indexOf(id), to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return 0;
  ids.splice(to, 0, ids.splice(from, 1)[0]);
  return (await db.query('UPDATE bank_rule r SET place = o.place::int FROM unnest($2::uuid[]) WITH ORDINALITY AS o(rule_id, place) WHERE r.entity_id = $1 AND r.rule_id = o.rule_id AND r.general = false AND r.place IS DISTINCT FROM o.place::int', [e, ids])).rowCount;
}
/** save one written rule; the same id saved again replaces it → rows written */
async function saveWritten(db, e, item, by, stamp) {
  const acting = stamp.on && stamp.grant_id ? [stamp.grant_id, stamp.name, stamp.firm] : [null, null, null];
  await clearAuto(db, e, item.id);
  return (await db.query(
    `INSERT INTO bank_rule (entity_id, rule_id, side, when_json, answer, pack, made_by, grant_id, by_name, by_firm) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10)
     ON CONFLICT ON CONSTRAINT bank_rule_pkey DO UPDATE SET side = EXCLUDED.side, when_json = EXCLUDED.when_json, answer = EXCLUDED.answer, pack = EXCLUDED.pack, is_on = true, made_by = EXCLUDED.made_by, made_at = now(), grant_id = EXCLUDED.grant_id, by_name = EXCLUDED.by_name, by_firm = EXCLUDED.by_firm WHERE bank_rule.general = false`,
    [e, item.id, item.side, JSON.stringify(item.when), JSON.stringify(item.answer), item.pack, by || null].concat(acting)
  )).rowCount;
}
async function switchWritten(db, e, id, on) {
  if (!on) await clearAuto(db, e, id);
  return (await db.query('UPDATE bank_rule SET is_on = $3 WHERE entity_id = $1 AND rule_id = $2 AND is_on <> $3 AND general = false', [e, id, on])).rowCount;
}
/** forget: the row and its words are gone */
async function forgetWritten(db, e, id) {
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

module.exports = { ruleRowsNewest, ruleRowsPage, ruleRowsCount, insertRuleRows, writtenRows, countWritten, saveWritten, switchWritten, forgetWritten, startPosting, stopPosting, addRun, runCounts, moveWritten, generalRows, countGeneral, saveGeneral, forgetGeneral };
