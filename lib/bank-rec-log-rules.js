'use strict';
// CALLED BY lib/bank-rules.js (the module that decides what a payee rule is)
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rec-log-rules.js - the SQL of the payee rules (b949: rows of kind 'rule' on bank_rec_log), the rule rows' half of the table's one reader (docs/one-reader/bank_rec_log.json owner_files).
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

module.exports = { ruleRowsNewest, ruleRowsPage, ruleRowsCount, insertRuleRows };
