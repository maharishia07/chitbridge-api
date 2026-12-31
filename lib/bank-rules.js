// @stage tested
// CALLED BY lib/bank-rules-route.js (the door), mounted from routes/books.js
// @stage-note [BOOKS · PAYEE MEMORY] The payee rules of one book: the owner's answers for a payee, insert-only on bank_rec_log (b949, kind rule).
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules.js - REQ-BANK-PAYEE-MEMORY B3 · B8 · B9: answer a payee once and the book remembers it, whichever device or seat comes next.
 * OWNS      write(db, e, body, by, acting) · read(db, e, { page, limit }) · the key and answer checks (what a rule row may hold)
 * FLOW      POST { rules: [{ act, side, key, answer?, pack?, max_minor? }] } ──▶ checked ──▶ the newest row of each key compared ──▶ one INSERT of the NEW acts ──▶ the book's rules
 *           GET ──▶ the newest row of each key (DISTINCT ON line_key) ──▶ forget rows dropped ──▶ a page of rules, key order, with total/page/limit
 * ⭐ ONE BOOK ONLY (B8): every row carries the book's entity_id from the session (RLS on bank_rec_log); a firm seat acting for a client reads and writes THAT client's book and no other.
 * ⭐ KEY WORDS AND ANSWER IDS ONLY (B9): the key is what the engine's one keyOf made (upper-case words, or a handle); never a narration, a name typed by a person, a note or an amount of one line.
 *   The key is refused when it holds a digit (outside a handle), a second sentence of words (more than 8) or a character a payee word never has; the answer is a FLAT object of ids and kind words.
 * ⭐ NEWEST WINS, ONE RULE PER KEY AND SIDE: a teach for a key that already holds the same answer and a largest amount at least as high writes nothing; a higher largest amount, a changed answer or a switch is a new row.
 * ⭐ THE SERVER STAMPS WHO AND WHEN (made_by from the session, made_at from its clock); a body that names by or at is refused. The rule never changes an entry already posted.
 * OWNER     cb-finance (the routes are signed by cb-api)
 * RISK      money (the answer a later line is proposed with; nothing is posted by a rule)
 * ⚠️ NOT MIGRATED (before b949) → BOOKS_NOT_MIGRATED (503) in words on a write; a read answers an empty list with kept:false, and the page keeps its rules on the device.
 */
const Log = require('./bank-rec-log');
const RuleRows = require('./bank-rules-rows');
const Conditions = require('./bank-rule-conditions');
const { waiting } = require('./not-migrated');
const { refuse } = Log;

const NO_MINOR = 0; /* the smallest largest-amount a rule may hold */
const ACTS = ['teach', 'off', 'on', 'forget'];
const SIDES = ['in', 'out'];
const MAX_RULES = 100; /* rules in one write */
const MAX_PAGE = 500, DEFAULT_PAGE = 200;
const BODY_KEYS = ['rules'];
const RULE_KEYS = ['act', 'side', 'key', 'answer', 'pack', 'max_minor'];
const FORBIDDEN_ANSWER_KEYS = ['narration', 'note', 'text', 'memo', 'description', 'name', 'party_name', 'label', 'reference', 'ref', 'amount', 'amount_minor', 'by', 'at'];
const WAIT = waiting('Payee rules', true, 'Your answers stay on this device only; nothing was sent to the server and nothing was lost.');
const ready = () => require('./schema').hasColumn('bank_rec_log', 'rule_answer');

/** the key a rule row holds, or the sentence it is refused with: upper-case payee words (no digit) up to 8, or a handle (name@bank); never a sentence */
function keyOf(given) {
  const key = String(given == null ? '' : given).trim();
  if (!key || key.length > 80) throw refuse('A payee rule names its payee: 1 to 80 characters of key words.');
  if (key.indexOf('@') >= 0) {
    if (!/^[a-z0-9._]{2,}@[a-z][a-z0-9.]{1,}$/.test(key)) throw refuse('A handle key is lower case, like name@bank.');
    return key;
  }
  if (!/^[A-Z&]+( [A-Z&]+){0,7}$/.test(key)) throw refuse('The key words are upper-case words without digits (at most 8): the payee, never the whole line.');
  return key;
}
/** one field of an answer, or the sentence it is refused with: a lower-case name that is not a typed-text name, holding null, a flag or a short id */
function answerFieldOf(name, value) {
  if (!/^[a-z][a-z_]{0,30}$/.test(name) || FORBIDDEN_ANSWER_KEYS.includes(name)) throw refuse('The answer may not hold ' + name + ': ids and kind words only.', 'UNKNOWN_FIELD');
  if (value !== null && typeof value !== 'boolean' && typeof value !== 'string') throw refuse('The answer field ' + name + ' is an id or a kind word.');
  if (typeof value === 'string' && (value.length > 80 || /[\r\n]/.test(value))) throw refuse('The answer field ' + name + ' is at most 80 characters.');
}
/** the answer a rule holds, or the sentence it is refused with: a flat object of ids and kind words; no name, narration, note or amount */
function answerOf(given) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw refuse('A taught rule needs its answer: an object of ids and kind words.');
  const names = Object.keys(given);
  if (!names.length || names.length > 12) throw refuse('The answer holds 1 to 12 fields.');
  names.forEach((name) => answerFieldOf(name, given[name]));
  return given;
}
/** what a teach carries besides its key: the answer, the pack version it was taught under and the largest amount, or the sentence it is refused with */
function taughtOf(given) {
  const pack = String(given.pack == null ? '' : given.pack).trim();
  if (!pack || pack.length > 40) throw refuse('A taught rule names the pack version it was taught under (1 to 40 characters).');
  if (!Number.isSafeInteger(given.max_minor) || require('./books-money-ops').signMinor(given.max_minor) < NO_MINOR) throw refuse('max_minor is a whole number of minor units, the largest amount this rule has decided.');
  return { answer: answerOf(given.answer), pack, max: given.max_minor };
}
/** one rule as the page sends it → the row's values, or the sentence it is refused with */
function ruleOf(given) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw refuse('A rule is an object: { act, side, key, answer, pack, max_minor }.');
  const unknown = Object.keys(given).filter((name) => !RULE_KEYS.includes(name));
  if (unknown.length) throw refuse('A rule does not take ' + unknown.join(', ') + ' (who and when are set by the server).', 'UNKNOWN_FIELD');
  if (!ACTS.includes(given.act)) throw refuse('A rule act is one of: ' + ACTS.join(', ') + '.');
  if (!SIDES.includes(given.side)) throw refuse('A rule is for money in or money out: side in or out.');
  const out = { act: given.act, line_key: given.side + ':' + keyOf(given.key), answer: null, pack: null, max: null };
  return given.act === 'teach' ? Object.assign(out, taughtOf(given)) : out;
}
/** the newest row of each of these keys, by key */
async function newestOf(db, e, keys) {
  return new Map((await RuleRows.ruleRowsNewest(db, e, keys)).map((row) => [row.line_key, row]));
}
const same = (left, right) => JSON.stringify(Object.keys(left || {}).sort().map((name) => [name, left[name]])) === JSON.stringify(Object.keys(right || {}).sort().map((name) => [name, right[name]]));
/** does this act change what the newest row says? a repeat writes nothing (an equal teach with no higher largest amount, a second off, a forget of nothing) */
function changes(rule, newest) {
  const live = newest && newest.act !== 'forget',
    wasOn = live && newest.act !== 'off';
  if (rule.act === 'teach') return !(wasOn && same(newest.rule_answer, rule.answer) && newest.rule_pack === rule.pack && Number(newest.rule_max) >= rule.max);
  if (rule.act === 'forget') return !!live;
  if (rule.act === 'off') return !!wasOn;
  return !!(live && newest.act === 'off'); /* on */
}
/** a stored row → the rule as the page reads it */
function shown(row) {
  const cut = row.line_key.indexOf(':');
  return { id: row.line_key, side: row.line_key.slice(0, cut), key: row.line_key.slice(cut + 1), answer: row.rule_answer || null, pack: row.rule_pack || null, max_minor: row.rule_max == null ? null : Number(row.rule_max), on: row.act !== 'off', by: row.made_by || null, at: row.made_at };
}
/** the acts that change something, each carrying the answer of the row it follows (off, on and forget keep it, so the page reads one row per key) */
function freshActs(rules, newest) {
  const fresh = [];
  rules.forEach((rule) => {
    const before = newest.get(rule.line_key);
    if (!changes(rule, before)) return;
    if (rule.act !== 'teach' && before) {
      rule.answer = before.rule_answer || null;
      rule.pack = before.rule_pack || null;
      rule.max = before.rule_max == null ? null : Number(before.rule_max);
    }
    fresh.push(rule);
    newest.set(rule.line_key, { line_key: rule.line_key, act: rule.act, rule_answer: rule.answer, rule_pack: rule.pack, rule_max: rule.max });
  });
  return fresh;
}
/** the body must be { rules: [...] } of 1 to MAX_RULES; the sentence it is refused with otherwise */
function rulesIn(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((name) => !BODY_KEYS.includes(name))) throw refuse('Send { rules: [...] }.', 'UNKNOWN_FIELD');
  if (!Array.isArray(body.rules) || !body.rules.length || body.rules.length > MAX_RULES) throw refuse('Send 1 to ' + MAX_RULES + ' rules.');
  return body.rules;
}
/** write: the NEW acts, in one INSERT → the rules those keys now hold (a forgotten key is left out) */
async function write(db, e, body, by, acting) {
  if (body && body.conditions !== undefined) { /* written rules (several conditions): the same door, their own table */
    if (body.rules !== undefined) throw refuse('Send rules or conditions, one of the two.');
    return Object.assign({ rules: [] }, await Conditions.write(db, e, body.conditions, by, await Log.actingStamp(acting)));
  }
  if (!(await ready())) throw Object.assign(new Error(WAIT), { code: 'BOOKS_NOT_MIGRATED' });
  const given = rulesIn(body),
    stamp = await Log.actingStamp(acting),
    rules = given.map(ruleOf),
    newest = await newestOf(db, e, rules.map((rule) => rule.line_key)),
    fresh = freshActs(rules, newest);
  if (fresh.length) await RuleRows.insertRuleRows(db, e, fresh, by, stamp);
  return { rules: await readKeys(db, e, rules.map((rule) => rule.line_key)), written: fresh.length };
}
/** the live rules of these keys (forgotten ones leave) */
async function readKeys(db, e, keys) {
  const newest = await newestOf(db, e, Array.from(new Set(keys)));
  return Array.from(newest.values()).filter((row) => row.act !== 'forget').map(shown);
}
/** ?posted=1: what the rules posted, one page → { rows, total, page, limit }; the figures and names as recorded */
async function postedRuns(db, e, page, limit) {
  const found = (await RuleRows.runPage(db, e, limit, (page - 1) * limit)) || [];
  const rows = found.map(({ total_rows: _count, ...row }) => Object.assign(row, { amount_minor: Number(row.amount_minor) }));
  return { rows, total: found[0] ? Number(found[0].total_rows) : 0, page, limit };
}
/** read: a page of the book's live rules, key order → { kept, rules, total, page, limit } */
async function read(db, e, query) {
  const limit = Math.min(MAX_PAGE, Math.max(1, Number.parseInt((query || {}).limit, 10) || DEFAULT_PAGE)),
    page = require('./page-limit').pageOf((query || {}).page); /* clamped: a page past the database's reach answered 500 */
  const written = await Conditions.read(db, e);
  await require('./bank-rules-post').markWaiting(db, e, written.conditions);
  const extra = { conditions_kept: written.kept, conditions: written.conditions, ordered: !!written.ordered, posting: await require('./bank-rules-post').isOn() };
  const pager = require('./page-limit'), asked = query || {};
  if (asked.posted) extra.posted_runs = await postedRuns(db, e, pager.pageOf(asked.page), pager.limitOf(asked.limit, DEFAULT_PAGE, MAX_PAGE));
  if (!(await ready())) return Object.assign({ kept: false, rules: [], total: 0, page, limit }, extra);
  const rows = await RuleRows.ruleRowsPage(db, e, limit, (page - 1) * limit);
  let total = rows[0] ? rows[0].total : 0;
  if (!rows.length && page > 1) total = await RuleRows.ruleRowsCount(db, e);
  const names = await require('./books-store').namesOf(db, e, rows.map((row) => row.made_by).filter(Boolean));
  return Object.assign({ kept: true, rules: rows.map((row) => Object.assign(shown(row), { by_name: names.get(String(row.made_by)) || null })), total, page, limit }, extra);
}

module.exports = { postedRuns, write, read, ruleOf, keyOf, answerOf, changes, ACTS, SIDES, MAX_RULES, MAX_PAGE };
