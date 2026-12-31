// @stage tested
// CALLED BY lib/bank-rules.js (read and write of a book's rules go through that one door)
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rule-conditions.js - requirement 10 (the owner, 27 Dec 2026): a rule a person WRITES with several conditions, beside the payee rule the engine learns.
 * OWNS      what a written rule may hold (conditionsOf) · write(db, e, list, by, stamp) · read(db, e)
 * FLOW      POST { conditions: [{ act, id, side?, when?, answer?, pack? }] } ──▶ all checked first ──▶ save / off / on / forget ──▶ the book's written rules
 * ⭐ MATCHING IS NOT HERE: the engine's one reader (bank-recon-match ruled) matches on the device. The server only keeps.
 * ⭐ B9 AS CHANGED 27 Dec: up to 3 phrases of at most 60 characters a person typed, and two amount limits; a phrase holding 6 or more digits (an account or card number) is refused.
 *    No refusal and no log line repeats a phrase. Forget DELETES the row.
 * ⭐ OFF BY DEFAULT: BOOKS_BANK_CONDITIONS=1 and the table of b980, else nothing is kept and the page is told so.
 * ⭐ HELD AGAINST THE OTHERS BEFORE IT IS KEPT (the owner, 30 Dec 2026): the same rule again, the same rule wider or narrower, or another answer for the same lines is refused
 *    (engine bank-rule-compare, the answer the form shows too). `first: true` keeps a rule that goes against another and puts it before all: the order then answers.
 * OWNER     cb-finance (the route is signed by cb-api)
 * RISK      money (the entry a later line is proposed with; nothing is posted by a rule)
 */
const Log = require('./bank-rec-log');
const Rows = require('./bank-rules-rows');
const { refuse } = Log;

const MOST_RULES = 200; /* written rules one book may hold */
const MOST_PHRASES = 3;
const PHRASE_CHARS = 60;
const MOST_DIGITS = 5;
const MOST_WORDS = 10; /* several words in one condition, any of them */
const MOST_SETS = 5; /* further sets of conditions, "or when" */
const SET_KEYS = ['text', 'amount_from', 'amount_to', 'month_total_to_minor'];
const NOT_A_SIGN = ['match', 'text', 'any_of', 'month_total_to_minor']; /* keys of the conditions that do not by themselves narrow what a line must be */
const ACTS = ['save', 'off', 'on', 'forget', 'up', 'down'];
const WHEN_KEYS = ['match', 'text', 'amount_from', 'amount_to', 'account', 'day_from', 'day_to', 'any_of', 'month_total_to_minor'];
const FIELDS = ['description', 'reference'];
const TEXT_OPS = ['has', 'is', 'starts', 'not'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OFF_SAID = 'Rules with several conditions are not switched on for this book; nothing was kept.';

const ready = async () => process.env.BOOKS_BANK_CONDITIONS === '1' && require('./schema').hasColumn('bank_rule', 'rule_id');
const plain = (given) => !!given && typeof given === 'object' && !Array.isArray(given);

/** refuses an object holding a name outside the list */
function onlyKeys(given, names, what) {
  if (Object.keys(given).some((name) => !names.includes(name))) throw refuse(what + ' takes ' + names.join(', ') + ' and nothing else.', 'UNKNOWN_FIELD');
}
/** one phrase of a condition, or the sentence it is refused with (never repeating the phrase) */
function phraseOf(given) {
  const value = typeof given === 'string' ? given.trim() : '';
  if (!value || value.length > PHRASE_CHARS || /[\r\n\t]/.test(value)) throw refuse('A phrase is 1 to ' + PHRASE_CHARS + ' characters on one line.');
  if ((value.match(/\d/g) || []).length > MOST_DIGITS) throw refuse('A phrase may not hold ' + (MOST_DIGITS + 1) + ' or more digits: an account or card number is never kept in a rule.');
  return value;
}
/** the words of a condition: { value } or { values: [any of these] }, never both; one word in a list is kept as `value`, the shape old rules have */
function wordsOfCondition(given) {
  if (given.values === undefined) return { value: phraseOf(given.value) };
  if (given.value !== undefined || !Array.isArray(given.values) || !given.values.length || given.values.length > MOST_WORDS) throw refuse('A condition holds one value, or values: 1 to ' + MOST_WORDS + ' phrases.');
  const values = given.values.map(phraseOf);
  return values.length === 1 ? { value: values[0] } : { values };
}
/** one text condition, or the sentence it is refused with */
function testOf(given) {
  if (!plain(given)) throw refuse('A text condition is { field, op, value }.');
  onlyKeys(given, ['field', 'op', 'value', 'values'], 'A text condition');
  if (!FIELDS.includes(given.field) || !TEXT_OPS.includes(given.op)) throw refuse('A text condition reads ' + FIELDS.join(' or ') + ' with ' + TEXT_OPS.join(', ') + '.');
  return Object.assign({ field: given.field, op: given.op }, wordsOfCondition(given));
}
/** two ends of a range as whole numbers inside [least, most], from not above to → only the ends given */
function rangeOf(given, from, to, least, most) {
  const kept = {};
  for (const name of [from, to]) {
    if (given[name] == null) continue;
    if (!Number.isSafeInteger(given[name]) || given[name] < least || given[name] > most) throw refuse(name + ' is a whole number from ' + least + ' to ' + most + '.');
    kept[name] = given[name];
  }
  if (kept[from] != null && kept[to] != null && kept[from] > kept[to]) throw refuse(from + ' is not above ' + to + '.');
  return kept;
}
/** the text conditions, at most MOST_PHRASES of them */
function textOf(given) {
  const text = given == null ? [] : given;
  if (!Array.isArray(text) || text.length > MOST_PHRASES) throw refuse('At most ' + MOST_PHRASES + ' text conditions.');
  return text.map(testOf);
}
/** the bank ledger a rule is kept to → { account }, or nothing when none is named */
function accountOf(given) {
  if (given == null) return {}; /* an empty account is refused below: dropped in silence, a rule for one account became a rule for all */
  if (typeof given !== 'string' || !/^[A-Za-z0-9._:-]{1,80}$/.test(given)) throw refuse('Choose the bank account this rule is for.');
  return { account: given };
}
/** refuses a rule that would take almost every line: nothing asked for, or only "has not" */
function mustNarrow(when) {
  const narrows = when.text.some((test) => test.op !== 'not') || Object.keys(when).some((name) => !NOT_A_SIGN.includes(name));
  if (!narrows) throw refuse('Say what the line must have: a rule with nothing, or only "has not", would take almost every line.');
}
/** "total this month up to": minor units of the book's money, at least 1, or nothing when not asked */
function monthTotalOf(given) {
  const total = given.month_total_to_minor;
  if (total == null) return {};
  if (!Number.isSafeInteger(total) || total < 1) throw refuse('month_total_to_minor is a whole number of cents, at least 1.');
  return { month_total_to_minor: total };
}
/** one set of conditions: up to three texts, an amount, a total for the month */
function setOf(given) {
  return Object.assign({ text: textOf(given.text) }, rangeOf(given, 'amount_from', 'amount_to', 0, Number.MAX_SAFE_INTEGER), monthTotalOf(given));
}
/** do these amount ranges together take every amount? */
function takesEveryAmount(ranges) {
  let reached = 0;
  for (const one of ranges.slice().sort((a, b) => (a.amount_from || 0) - (b.amount_from || 0))) {
    if ((one.amount_from || 0) > reached) return false;
    if (one.amount_to == null) return true;
    reached = Math.max(reached, one.amount_to + 1);
  }
  return false;
}
/** "or when": every set must say what the line has (words or an amount), and the sets that say only an amount must not add up to every amount */
function setsOf(given, first) {
  if (!Array.isArray(given) || !given.length || given.length > MOST_SETS) throw refuse('"Or when" holds 1 to ' + MOST_SETS + ' further sets of conditions.');
  if (first.match === 'any') throw refuse('With "or when", each set asks for all its conditions.');
  const sets = given.map((one) => {
    if (!plain(one)) throw refuse('A set of conditions is { text, amount_from, amount_to, month_total_to_minor }.');
    onlyKeys(one, SET_KEYS, 'A set of conditions');
    return setOf(one);
  });
  const all = [first].concat(sets), hasWords = (set) => set.text.some((test) => test.op !== 'not'), hasAmount = (set) => set.amount_from != null || set.amount_to != null;
  if (all.some((set) => !hasWords(set) && !hasAmount(set))) throw refuse('Each set says what the line must have: words or an amount. A set without them would take almost every line.');
  if (takesEveryAmount(all.filter((set) => !hasWords(set)))) throw refuse('Together these sets take a line of any amount: add words to one of them.');
  return sets;
}
/** the conditions of a written rule, or the sentence they are refused with */
function conditionsOf(given) {
  if (!plain(given)) throw refuse('A written rule needs its conditions.');
  onlyKeys(given, WHEN_KEYS, 'The conditions');
  if (given.match != null && !['all', 'any'].includes(given.match)) throw refuse('match is all or any.');
  const when = Object.assign(
    { match: given.match === 'any' ? 'any' : 'all', text: textOf(given.text) },
    rangeOf(given, 'amount_from', 'amount_to', 0, Number.MAX_SAFE_INTEGER),
    rangeOf(given, 'day_from', 'day_to', 1, 31),
    accountOf(given.account),
    monthTotalOf(given)
  );
  mustNarrow(when);
  if (given.any_of !== undefined && given.any_of !== null) when.any_of = setsOf(given.any_of, when);
  return when;
}
/** the item itself, its names, `first`, its act and id */
function refuseHead(given) {
  if (!plain(given)) throw refuse('A written rule is { act, id, side, when, answer, pack }.');
  onlyKeys(given, ['act', 'id', 'side', 'when', 'answer', 'pack', 'first'], 'A written rule');
  if (given.first !== undefined && (typeof given.first !== 'boolean' || given.act !== 'save')) throw refuse('first is true or false, on a save.');
  if (!ACTS.includes(given.act) || !UUID.test(String(given.id || ''))) throw refuse('A written rule names its act (' + ACTS.join(', ') + ') and its id.');
}
/** the pack version a saved rule was written under */
function packOf(given) {
  const pack = String(given.pack == null ? '' : given.pack).trim();
  if (!pack || pack.length > 40) throw refuse('A rule names the pack version it was written under (1 to 40 characters).');
  return pack;
}
/** one item of the list → what is written, or the sentence it is refused with */
function itemOf(given) {
  refuseHead(given);
  if (given.act !== 'save') return { act: given.act, id: given.id };
  if (!['in', 'out'].includes(given.side)) throw refuse('A rule is for money in or money out: side in or out.');
  const pack = packOf(given);
  return { act: 'save', id: given.id, side: given.side, when: conditionsOf(given.when), answer: require('./bank-rules').answerOf(given.answer), pack, first: given.first === true };
}
/** a stored row → the rule as the page and the engine read it */
function shown(row, names) {
  return { id: row.rule_id, side: row.side, when: row.when_json, answer: row.answer, pack: row.pack, on: row.is_on, by: row.made_by || null, by_name: row.by_name || names.get(String(row.made_by)) || null, at: row.made_at, place: row.place || null,
    posts: row.auto_at ? { limit_minor: Number(row.auto_max_minor), by_name: row.auto_by_name || null, at: row.auto_at } : null };
}
/** the book's written rules → { kept, conditions } */
async function read(db, e) {
  if (!(await ready())) return { kept: false, conditions: [] };
  const rows = await Rows.writtenRows(db, e, MOST_RULES);
  const names = await require('./books-store').namesOf(db, e, rows.map((row) => row.made_by).filter(Boolean));
  const posted = await Rows.runCounts(db, e);
  return { kept: true, ordered: await require('./schema').hasColumn('bank_rule', 'place'), conditions: rows.map((row) => Object.assign(shown(row, names), posted ? { posted: posted.get(row.rule_id) || 0 } : null)) };
}
/** one step up or down in the person's order (needs b986) */
async function move(db, e, item) {
  if (!(await require('./schema').hasColumn('bank_rule', 'place'))) throw Object.assign(new Error('The order of rules is not switched on for this book yet. Nothing was changed.'), { code: 'BOOKS_NOT_MIGRATED' });
  return Rows.moveWritten(db, e, item.id, { up: -1, down: 1, first: 'first' }[item.act], MOST_RULES);
}
const STANDS = {
  same: ['BANK_RULE_THERE_ALREADY', 'This rule is there already. Change that one; no second rule was made.'],
  enhanced: ['BANK_RULE_THERE_ALREADY', 'This rule is there already, with other conditions. Change that one; no second rule was made.'],
  against: ['BANK_RULE_AGAINST_ANOTHER', 'This rule goes against another rule: both take the same lines, with different answers. Change one of them, or say that this one comes first. Nothing was kept.']
};
/** refuses a rule that repeats, widens or goes against one that is kept; one save at a time per book, so two at once cannot both pass */
async function mustStandAlone(db, e, item) {
  await require('./xact-lock').lockKeys(db, e, ['bankruleorder']);
  const kept = (await Rows.writtenRows(db, e, MOST_RULES)).map((row) => ({ id: row.rule_id, side: row.side, on: row.is_on, when: row.when_json, answer: row.answer, place: row.place }));
  const own = kept.find((rule) => rule.id === item.id);
  const found = require('./bank-rule-compare').compare(Object.assign({}, item, { place: own && own.place }), kept).find((one) => !(item.first && one.kind === 'against'));
  if (found) throw refuse(STANDS[found.kind][1], STANDS[found.kind][0]);
}
async function save(db, e, item, by, stamp) {
  await mustStandAlone(db, e, item);
  const written = await Rows.saveWritten(db, e, item, by, stamp);
  if (item.first) await move(db, e, { id: item.id, act: 'first' });
  return written;
}
/** a rule that has posted is kept (switch it off); one that never posted is deleted. The row is held first, so a post in flight is finished and counted */
async function forget(db, e, id, by) {
  await Rows.lockedRule(db, e, id);
  const posted = await Rows.runCounts(db, e);
  if (posted && posted.get(id.toLowerCase())) throw refuse('This rule has posted entries, so it is kept. Switch it off instead. Nothing was changed.', 'BANK_RULE_HAS_POSTED');
  return Rows.forgetWritten(db, e, id, by);
}
/** one item of a write: save, forget, move or switch → rows written */
function apply(db, e, item, by, stamp) {
  if (item.act === 'save') return save(db, e, item, by, stamp);
  if (item.act === 'forget') return forget(db, e, item.id, by);
  if (item.act === 'up' || item.act === 'down') return move(db, e, item);
  return Rows.switchWritten(db, e, item.id, item.act === 'on', by);
}
/** save, switch and forget, in the order sent, inside the caller's transaction → { conditions, written } */
async function write(db, e, list, by, stamp) {
  if (!(await ready())) throw Object.assign(new Error(OFF_SAID), { code: 'BOOKS_NOT_MIGRATED' });
  if (!Array.isArray(list) || !list.length || list.length > 50) throw refuse('Send 1 to 50 written rules.');
  let written = 0;
  for (const item of list.map(itemOf)) written += await apply(db, e, item, by, stamp);
  if ((await Rows.countWritten(db, e)) > MOST_RULES) throw refuse('A book keeps at most ' + MOST_RULES + ' written rules: forget one first.');
  return { conditions: (await read(db, e)).conditions, written };
}

module.exports = { read, write, conditionsOf, itemOf, MOST_RULES };
