// @guard
/**
 * tests/fw4-07-query-turn-1223.test.cjs — FW4-07: ONE rule for "whose turn is an open Query", ONE wording for its count (offline; the real-Postgres proof is fw4-07-answered-query-1223.realstack.cjs).
 *
 * OWNS      the turn rule both directions: an unanswered Query waits on the owner; once the record's own business has replied since it was raised it waits on whoever raised it; a reply by the OTHER business does not answer it;
 *           the seat rule: the checker is asked only once answered, every other seat only until then; a hold or a clear is never about the turn; the owner's Needs-you reason 'query' leaves an answered Query;
 *           the one word table (books-needs queryWordsOf) read by the To do row and the Home card, so no screen words the count its own way.
 * CALLED BY the test library (api T1). Run: node tests/fw4-07-query-turn-1223.test.cjs
 * FLOW      review-mark waitingOnOf / askedOf -> books-needs reasonsOf / queryWordsOf -> the two readers of the words (source check)
 * CARD      capability/MARK-AND-QUERY-CAPABILITY
 */
'use strict';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };

const Mark = require(path.join(API, 'lib', 'review-mark'));
const Needs = require(path.join(API, 'lib', 'books-needs'));
const SHOP = 'shop-1', FIRM = 'firm-1';

/* the turn rule */
ok('no reply yet: waits on the owner', Mark.waitingOnOf({ class: 'open', entity_id: SHOP, last_reply_entity_id: null }) === 'owner');
ok('the owner (the record\'s own business) replied: waits on the raiser', Mark.waitingOnOf({ class: 'open', entity_id: SHOP, last_reply_entity_id: SHOP }) === 'raiser');
ok('the raiser\'s own follow-up is not an answer: waits on the owner', Mark.waitingOnOf({ class: 'open', entity_id: SHOP, last_reply_entity_id: FIRM }) === 'owner');

ok('an item that is not open has no turn', Mark.waitingOnOf({ class: 'clear', entity_id: SHOP, last_reply_entity_id: SHOP }) === null);
/* ACC-467b: the line under an entry says what was asked LAST */
const asked = { class: 'open', entity_id: SHOP, last_reply_entity_id: FIRM, last_reply_text: 'And the receipt?' };
ok('the raiser asked again: that message is the latest', Mark.latestMessageOf(asked) === 'And the receipt?');
ok('the owner spoke last, or nobody has: no latest message (the note is the question)', Mark.latestMessageOf({ class: 'open', entity_id: SHOP, last_reply_entity_id: SHOP, last_reply_text: 'Here' }) === null && Mark.latestMessageOf({ class: 'open', entity_id: SHOP, last_reply_entity_id: null }) === null);

/* the seat rule: an open Query is asked of the owner until answered, then of the checker */
const open = (waiting) => ({ class: 'open', waiting_on: waiting });
ok('unanswered: the owner is asked, the checker is not', Mark.askedOf(open('owner'), false) === true && Mark.askedOf(open('owner'), true) === false);
ok('answered: the checker is asked, the owner is not', Mark.askedOf(open('raiser'), true) === true && Mark.askedOf(open('raiser'), false) === false);
ok('a hold and a clear are never about the turn (asked for every seat)', ['hold', 'clear'].every((cls) => Mark.askedOf({ class: cls, waiting_on: 'raiser' }, false) && Mark.askedOf({ class: cls, waiting_on: 'owner' }, true)));

/* the owner's Needs-you reason */
const reasons = (mark) => Needs.reasonsOf({ owed_minor: 100, mark });
ok('an unanswered Query is the owner\'s reason "query"', reasons({ class: 'open', asked: true }).includes('query'));
ok('an answered Query is no longer the owner\'s reason', !reasons({ class: 'open', asked: false }).includes('query'));
ok('a mark read before this change (no asked key) still raises "query"', reasons({ class: 'open' }).includes('query'));

/* ONE wording of the count, read by both readers */
ok('open words and answered words differ and name the checker\'s ask', Needs.queryWordsOf({ queries_are: 'open' }).todo === 'with an open query' && Needs.queryWordsOf({ queries_are: 'answered' }).todo === 'answered: check it');
ok('no queries_are key reads as open', Needs.queryWordsOf({}).todo === 'with an open query' && Needs.queryWordsOf(null).one === 'open query');
const todoSrc = fs.readFileSync(path.join(API, 'lib', 'books-todo.js'), 'utf8'), homeSrc = fs.readFileSync(path.join(API, 'lib', 'home-facts.js'), 'utf8');
ok('the To do row and the Home card both read queryWordsOf (no second wording)', /queryWordsOf\(gaps\)\.todo/.test(todoSrc) && /queryWordsOf\(needs\.gaps\)/.test(homeSrc) && !/'with an open query'/.test(todoSrc) && !/'open query'/.test(homeSrc));
const evidence = require(path.join(API, 'lib', 'books-todo')).evidenceWords;
ok('the To do row says the checker\'s ask in words', /answered: check it/.test(evidence({ open_queries: 2, queries_are: 'answered' })) && /with an open query/.test(evidence({ open_queries: 2, queries_are: 'open' })));
const needsSrc = fs.readFileSync(path.join(API, 'lib', 'books-needs.js'), 'utf8');
ok('the open-query ids of a seat are the asked ones (the one filter in rangeNeeds)', /mark\.class === 'open' && mark\.asked !== false/.test(needsSrc));

/* the To do LIST reads the open queries through the request (the seat's own turn), never the request-less count that left them out */
ok('the To do list hands its request to the evidence read (todoRowsFor -> todo -> readTodoFacts -> evidenceCounts)', /lateAskFor\(req, setting\), req\)/.test(needsSrc) && /readTodoFacts\(h, entity, setting, pack, shopDay, bookkeeperId, mayOk, req\)/.test(todoSrc) && /evidenceCounts\(handle, entity, settings, pack, shopDay, req\)/.test(todoSrc));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
