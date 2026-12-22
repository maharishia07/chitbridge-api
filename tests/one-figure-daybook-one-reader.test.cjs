// @guard
// @type: contract
/**
 * one-figure-daybook-one-reader.test.cjs - DAYBOOK ONE READER (10 Dec 2026): a second count or sum of the Day book's needs / entry total fails here.
 *  - the open-query read (`queryIds`, class 'open' only) lives ONCE, in lib/books-needs.js rangeNeeds; routes/books.js defines none and both GET /attention and GET /daybook call rangeNeeds
 *  - the per-day needs / quiet split and their totals are written ONLY in lib/books-evidence.js attentionIn (one grouped statement)
 *  - the entry total is journal_entry.total_minor selected in books-store entryLinesSql and read by books-daybook entryOf: no line is added up for it
 *  - `nothing_waiting` comes from Needs.nothingWaiting only (a pure boolean; no kind list)
 * Source guard, offline.
 */
'use strict';
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const routes = src('routes/books.js'), needs = src('lib/books-needs.js'), ev = src('lib/books-evidence.js'), store = src('lib/books-store.js'), day = src('lib/books-daybook.js');
const count = (text, re) => (text.match(re) || []).length;
ok('queryIds is defined once, in books-needs rangeNeeds, and not in the routes', count(needs, /const queryIds = /g) === 1 && count(routes, /queryIds/g) === 0);
ok('GET /attention and GET /daybook both call Needs.rangeNeeds, neither calls attentionIn itself', count(routes, /Needs\.rangeNeeds\(/g) === 1 && count(routes, /Needs\.rangeNeedsSafely\(/g) === 1 && count(routes, /attentionIn\(/g) === 0);
ok('the counter day not closed (W-21) joins needs once, in Needs.withDayClose from books-missed-close.unclosedDaysBefore (a MISSED close, never today); GET /attention and daybookKeys call it, no second check', count(needs, /unclosedDaysBefore\(/g) === 1 && count(needs, /waitingWalkIns\(/g) === 0 && count(routes, /Needs\.withDayClose\(/g) === 1 && count(needs, /withDayClose\(/g) >= 2 && count(routes, /waitingWalkIns/g) === 0);
ok('the open-query rule is class open only', /mark\.class === 'open'/.test(needs));
ok('needs_by_day and quiet_by_day are built once, in attentionIn, from one grouped statement', count(ev, /needsByDay\[/g) === 1 && count(ev, /quietByDay\[/g) === 1 && /GROUP BY je\.posting_date/.test(ev));
ok('no other lib file writes needs_by_day', fs.readdirSync(path.join(__dirname, '..', 'lib')).filter((f) => f.endsWith('.js') && f !== 'books-evidence.js' && f !== 'books-needs.js').every((f) => !/needs_by_day\s*[:=]/.test(src('lib/' + f))));
ok('entry total_minor is the stored column: selected in entryLinesSql, read in entryOf, never summed', /h\.period, h\.total_minor,/.test(store) && /total_minor: Number\(line\.total_minor\)/.test(day) && !/total_minor \+=/.test(day));
const home = src('lib/home-facts.js');
ok('nothing_waiting is read from Needs.nothingWaiting only (through nothingWaitingFor, the one seat read the Day book and Home both ask)', count(routes, /nothing_waiting/g) === 0 && count(needs, /nothing_waiting: await nothingWaitingFor\(/g) === 1 && count(needs, /const nothingWaiting = /g) === 1 && count(needs, /return nothingWaiting\(/g) === 1);
ok("Home's Accounts card state (all done / needs you) is that same boolean (Needs.cardState -> Needs.nothingWaiting), never a test of its own lines", count(home, /require\('\.\/books-needs'\)\.cardState/g) === 1 && /nothing \? 'in_use' : 'needs_you'/.test(needs) && count(home, /nothingWaiting\(/g) === 0);
ok("Home reads its open queries through the Day book's reader (evidenceCounts -> Needs.rangeNeeds), over the To do's own year-so-far range (books-todo.yearToDate, defined once)", count(src('lib/books-todo.js'), /function yearToDate\(/g) === 1 && /books-needs'\)\.rangeNeeds\(handle, entity, req/.test(src('lib/books-todo.js')) && /todo\.evidenceCounts\([^)]*req\)/.test(home));
ok('an OPENING entry is no evidence work, but an open query on it is still an ask (the Day book lists it, "0 of n" counts it): the FROM lets a queried opening entry in, every evidence state and the total keep it out', /je\.is_opening IS NOT TRUE OR je\.entry_id = ANY\(\$5::uuid\[\]\)/.test(ev) && count(ev, /\$\{NOT_OPENING\}/g) === 3);
ok("FW4-07: the To do's evidence row counts the open queries the Day book and Home count: todoRowsFor hands its request to todo(), todo() to readTodoFacts(), and that to evidenceCounts() (without it open_queries was null and an auditor's question never reached the owner's To do)", /isOwner\(req\), await lateAskFor\(req, setting\), req\)/.test(needs) && /readTodoFacts\(h, entity, setting, pack, shopDay, bookkeeperId, mayOk, req\)/.test(src('lib/books-todo.js')) && /evidenceCounts\(handle, entity, settings, pack, shopDay, req\)/.test(src('lib/books-todo.js')));
console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
