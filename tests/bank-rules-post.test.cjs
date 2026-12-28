/**
 * tests/bank-rules-post.test.cjs - lib/bank-rules-post.js and lib/bank-rules-post-route.js, requirement 7: the rules that need no database, and that everything is closed until it is switched on.
 * No database: every case stops before a query. The posting path on a real Postgres is tests/bank-rules-post.realstack.cjs.
 */
// @guard
'use strict';
const assert = require('./support/counted-assert.cjs');
const Post = require('../lib/bank-rules-post');
const mountRoute = require('../lib/bank-rules-post-route');

delete process.env.BOOKS_BANK_AUTOPOST;

const chart = [{ code: '6040', role: 'office', name: 'Office supplies', nature: 'expense' }, { code: '6070', role: 'wages', name: 'Wages', nature: 'expense' }, { code: '6080', role: 'bank_charges', name: 'Bank charges', nature: 'expense' }];
const rule = (answer, when, side) => ({ side: side || 'out', answer: Object.assign({ type: 'expense', class: 'office' }, answer), when: Object.assign({ match: 'all', text: [{ field: 'description', op: 'has', value: 'paperco' }] }, when) });
const line = (extra) => Object.assign({ ref: 'bank:' + 'a'.repeat(24) + '-1', date: '2026-01-10', amount_minor: 4500, side: 'out', description: 'PAPERCO', reference: '' }, extra);

/** the route mounted on a stand-in router → the handler and what it answered */
async function askRoute(deps) {
  let handler = null;
  const answered = [];
  const gates = { auth: null, noKey: null, editor: null, bankWriter: null, on: null, declaresStatuses: () => null, checked: () => [] };
  const all = Object.assign(gates, { ctx: () => 'book', problem: (req, res, spec) => answered.push(spec), refusalOf: (failure) => ({ status: 503, code: failure.code, detail: failure.message, legacy: 'x' }) }, deps);
  mountRoute({ post: (...parts) => { handler = parts[parts.length - 1]; } }, all);
  await handler({ body: {}, identity: {} }, { json: (body) => answered.push(body) });
  return answered;
}

(async () => {
  /* which rule may be switched on: money out, to an expense ledger, all conditions, a real word, a limit */
  assert.strictEqual(Post.notSwitchable(rule(), 10000, chart), null);
  assert.strictEqual(Post.notSwitchable(rule({ class: 'bank_charges' }), 10000, chart), null);
  assert.match(Post.notSwitchable(rule({}, {}, 'in'), 10000, chart), /Only money out/);
  assert.match(Post.notSwitchable(rule({}, { match: 'any' }), 10000, chart), /all conditions/);
  assert.match(Post.notSwitchable(rule({}, { text: [{ op: 'not', value: 'paperco' }] }), 10000, chart), /3 letters/);
  assert.match(Post.notSwitchable(rule(), 0, chart), /most one line/);
  assert.match(Post.notSwitchable(rule({ class: 'wages' }), 10000, chart), /does not post to that account/);

  /* what the words of a line, or an open bill, hold back: the tax office words are the pack's */
  const wordsOf = (country) => Post.taxOfficeWords(require('../lib/regulation').resolve({ country }));
  const au = wordsOf('AU');
  assert.strictEqual(Post.wordsWait(line({ description: 'ATO BAS PAYMENT' }), au), 'RULE_WAIT_TAX_OFFICE');
  assert.strictEqual(Post.wordsWait(line({ description: 'GST PAYMENT' }), au), 'RULE_WAIT_TAX_OFFICE');
  assert.strictEqual(Post.wordsWait(line({ description: 'TFR TO SAVINGS' }), au), 'RULE_WAIT_OWN_TRANSFER');
  assert.strictEqual(Post.wordsWait(line(), au), null);
  /* a country whose pack carries no tax office words: a rule still takes the line, and it waits for that reason */
  const taken = { side: 'out', when: rule().when, id: 'one', has: '', event: { type: 'expense', class: 'office' }, source: { at: '2026-01-01' }, row: { rule_id: 'one', answer: { type: 'expense', class: 'office' }, auto_at: '2026-01-02', auto_max_minor: 10000, auto_max_currency: 'NZD' } };
  for (const country of ['IN', 'NZ']) {
    assert.deepStrictEqual(wordsOf(country), []);
    const done = await Post.oneLine({}, line(), [taken], { taxWords: wordsOf(country), currency: 'NZD' }, { account: '1500' }, {});
    assert.strictEqual(done.reason, 'RULE_WAIT_COUNTRY');
  }
  const book = { bills: [{ open_minor: 9900, party: 'p1' }], parties: [{ id: 'p1', name: 'Paperco Supplies' }] };
  assert.strictEqual(Post.fitsOpenBill(line({ amount_minor: 9900, description: 'EFTPOS' }), book), true);
  assert.strictEqual(Post.fitsOpenBill(line({ description: 'PAPERCO 123' }), book), true);
  assert.strictEqual(Post.fitsOpenBill(line({ description: 'EFTPOS' }), book), false);

  /* no rule, nothing to say */
  assert.strictEqual(Post.ruleFor(line(), [], '1500'), null);

  /* two rules that both fit and answer differently: with no order they ask; the person's order decides, and moving the second up changes the answer (engine 1.180.0) */
  const stored = (id, ledger, place) => ({ id, place, side: 'out', when: rule().when, has: '', event: { type: 'expense', class: ledger }, source: { at: '2026-01-01' }, row: { rule_id: id, answer: { type: 'expense', class: ledger }, auto_at: '2026-01-02', auto_max_minor: 10000 } });
  const winner = (first, second) => Post.ruleFor(line(), [stored('one', 'office', first), stored('two', 'bank_charges', second)], '1500');
  assert.strictEqual(winner(null, null).reason, 'RULE_WAIT_TWO_RULES');
  assert.strictEqual(winner(1, 2).rule.rule_id, 'one');
  assert.strictEqual(winner(2, 1).rule.rule_id, 'two');

  /* a rule that only suggests, placed above a switched-on one: when they answer differently the line waits for a person, never posts the other answer */
  const suggests = (id, ledger, place) => { const kept = stored(id, ledger, place); kept.row.auto_at = null; return kept; };
  assert.strictEqual(Post.ruleFor(line(), [suggests('one', 'office', 1), stored('two', 'bank_charges', 2)], '1500').reason, 'RULE_WAIT_TWO_RULES');
  assert.strictEqual(Post.ruleFor(line(), [suggests('one', 'office', 1), stored('two', 'office', 2)], '1500').rule.rule_id, 'two');
  assert.strictEqual(Post.ruleFor(line(), [stored('one', 'office', 1), suggests('two', 'bank_charges', 2)], '1500').rule.rule_id, 'one');

  /* a limit given in another money than the book's posts nothing: the line is left for a person */
  const inAud = () => { const kept = stored('one', 'office', 1); kept.row.auto_max_currency = 'AUD'; return kept; };
  assert.strictEqual(Post.ruleFor(line(), [inAud()], '1500', 'NZD').reason, 'RULE_WAIT_LIMIT_CURRENCY');
  assert.strictEqual(Post.ruleFor(line(), [inAud()], '1500', 'AUD').rule.rule_id, 'one');

  /* the body of a post is facts of lines and nothing else: anything more is refused */
  const body = { account: '1500', currency: 'AUD', lines: [line()] };
  assert.strictEqual(Post.askOf(body), body);
  assert.throws(() => Post.askOf(Object.assign({ post_to: '6070' }, body)), /Send \{ account/);
  assert.throws(() => Post.askOf({ account: '1500', currency: 'AUD', lines: [line({ narration: 'typed' })] }), /Send \{ account/);
  assert.throws(() => Post.askOf({ account: '1500', currency: 'AUD', lines: [] }), /Send \{ account/);
  assert.throws(() => Post.askOf(Object.assign({ statement_refs: ['x'] }, body)), /Send \{ account/);

  /* who: never a key, never nobody */
  assert.strictEqual(Post.mayPostByRules({ api_key: 'k', identity: {} }), false);
  assert.strictEqual(Post.mayPostByRules(null), false);

  /* closed until the server says so: nothing is switched and nothing posts */
  assert.strictEqual(await Post.isOn(), false);
  await assert.rejects(Post.switchRule('book', { act: 'post_on', id: 'r', limit_minor: 1 }, {}), (failure) => failure.code === 'BOOKS_NOT_MIGRATED');
  await assert.rejects(Post.postLines({}, body, { ctx: () => 'book' }), (failure) => failure.code === 'BOOKS_NOT_MIGRATED');

  /* the door: a seat that may not see costs is stopped, and a refusal is the problem body alone */
  assert.deepStrictEqual(await askRoute({ costBlindStops: async () => true }), []);
  const refused = await askRoute({ costBlindStops: async () => false });
  assert.strictEqual(refused.length, 1);
  assert.strictEqual(refused[0].code, 'BOOKS_NOT_MIGRATED');
  assert.strictEqual(refused[0].legacy, undefined);

  /* requirement 21: a rule switched on by a manager with no whole-business flag of their own goes on posting where the business has no branch, and waits where it has one */
  const database = require('../db'), policy = require('../lib/policy'), kept = { query: database.query, get: policy.get };
  const manager = { identity_id: 'p', parent_entity_id: 'shop', identity_type: 'actor', hat: 'manager', access_level: 'editor', whole_entity: false, can_see_costs: true, break_status: 'active' };
  let branches = false;
  database.query = async (text) => ({ rows: [/AS no_branch/.test(text) ? { no_branch: !branches } : Object.assign({}, manager)] });
  policy.get = async () => ({});
  try {
    assert.strictEqual(await Post.stillAllowed({}, 'shop', { auto_by: 'p' }), true, 'no branch: the rule goes on posting');
    branches = true;
    assert.strictEqual(await Post.stillAllowed({}, 'shop', { auto_by: 'p' }), false, 'a branch and no flag: it waits');
  } finally {
    database.query = kept.query;
    policy.get = kept.get;
  }
  await assert.rejects(require('../lib/owner').noBranch('shop'), /pass the query and the bound reader/, 'a call without its reader throws, never answers false');

  console.log('bank-rules-post: all cases passed');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
