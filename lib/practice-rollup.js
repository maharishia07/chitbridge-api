// @stage held
// @stage-note The stored client health (REQ-CLIENT-HEALTH-ROLLUP): the core, wired to the route in the paged-read PR of the same stack.
'use strict';
/**
 * lib/practice-rollup.js — THE STORED HEALTH OF THE FIRM CLIENT LIST: what a stored row keeps, its as-of state, the costs gate, the held and q filters, the keyset page of the stored rows.
 * OWNER     cb-accounting
 * RISK      money, access (a stored row is client data shared under a grant; the live grant verdict and the live holder decide who may see it)
 * OWNS      sortKeysOf · storedOf · factsOf · stateOf · isFresh · gateCosts · heldIds · countsOf · matchesQ · pageSql · cursorOf (the refresh writer follows in the next PR)
 * FLOW      shaped practice row (lib/books-practice shape → lib/practice-health) → storedOf / sortKeysOf / factsOf → client_health_summary ; page: live set (grants + holders, in memory) → heldIds → pageSql → rows → stateOf per row
 * CALLED BY lib/books-practice.js (the paged read, when b925 has run) · tests/practice-rollup-core.test.cjs
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * REQ       PM/REQ-CLIENT-HEALTH-ROLLUP-2026-12-03.md
 */
/**
 * ⭐ NO SECOND CALCULATION: nothing here computes a figure. The status, the action count, the stage and every money figure are what lib/practice-health and lib/books-practice returned; this file only keeps them, orders them and says how old they are.
 * ⭐ THE ACCESS DECISION IS NEVER STORED: the set of clients (the live grant verdict) and the holder come in as arguments from the live read; a stored row of a revoked grant is never asked for because its id is not in the live set.
 * ⭐ COSTS: a row computed under another costs flag than the live grant's is withheld (costed figures null, sorted last), on a raise as well as a drop (cb-security 3 Dec).
 * ⭐ AS OF (Q1, coordinator 3 Dec): computed on the client's current shop day = nothing extra; older = "as of <when>"; more than one shop day old = a warning; no row = being prepared.
 */
const health = require('./practice-health');
const booksEngines = require('./books-engines'); /* ymd: the ONE reader of a date */
const cashflow = require('./books-cashflow'); /* day: the ONE day number */

const PENDING_RANK = 9; /* a pending or costs-mismatched row sorts after every real status (practice-health.ORDER is 0..3) */
const COSTED = ['gross_margin_pct', 'profit_quarter_minor', 'loss_months_running', 'loss_since', 'loss_until', 'cash_days', 'bills_due_30_minor', 'receivables_over60_minor', 'receivables_over60_disputed_minor', 'receivables_over60_share_pct']; /* every figure books-practice figuresOf nulls when costs are hidden */

/** SEC-219: what THIS reader is shown of a grant's costs: the client shared them AND the reader's own seat has the right (`reader_blind`, put on the grant by readLiveClients) */
const costsFor = (grant) => grant.can_see_costs === true && !grant.reader_blind;
/** why a figure is not on this reader's row: the client did not share costs ('costs'), or this person's own seat hides them ('seat') */
const hiddenWhy = (grant) => (grant.can_see_costs === true && grant.reader_blind ? 'seat' : 'costs');
/** a health object with the costed figures gone, judged again on what is left, so no status, reason or code carries a hidden figure */
function withoutCosts(figures) {
  const cut = Object.assign({}, figures);
  for (const key of COSTED) cut[key] = null;
  const verdict = health.statusOf(cut);
  return Object.assign(cut, { status: verdict.status, codes: verdict.codes }, 'reasons' in cut ? { reasons: verdict.reasons, words: health.WORDS[verdict.status] } : {});
}

/** the sort keys of a shaped row: the two orders of practice-health (urgency, oldest wait) as typed columns */
function sortKeysOf(row) {
  const oldest = row.queries && row.queries.oldest_days != null ? Number(row.queries.oldest_days) : null;
  return { status_rank: health.ORDER[row.health.status], action_count: Number(row.action_count || 0), oldest_days: oldest, name_key: health.nameKeyOf(row.name) };
}
/** the shaped row minus every per-caller part (R2): who checked last (changed), the last look, the seat's role and read_only, the holder */
function storedOf(row) {
  const copy = JSON.parse(JSON.stringify(row));
  delete copy.changed; delete copy.last_look; delete copy.holder; delete copy.held_by;
  if (copy.grant) { delete copy.grant.role; delete copy.grant.read_only; }
  return copy;
}
/** the slim copy practice-health.bandOf reads (its own `r.` keys), so the band reads one small object per client; a grant without costs drops the costed fields */
function factsOf(row, costsOk) {
  const h = row.health || {};
  const keep = { status: h.status, codes: h.codes || [], withheld: h.withheld };
  for (const [, input] of [['cash_low', 'cash_days'], ['sales_down', 'sales_trend_pct'], ['loss', 'loss_months_running'], ['late_debtors', 'receivables_over60_share_pct']]) keep[input] = costsOk || !COSTED.includes(input) ? (h[input] === undefined ? null : h[input]) : null;
  return { health: keep, bas: row.bas, bank: { state: row.bank && row.bank.state }, queries: row.queries, checked: row.checked, grant: { can_see_costs: !!costsOk, ends_in_days: row.grant && row.grant.ends_in_days }, months_unlocked: row.months_unlocked, stage: row.stage, to_check: row.to_check, year_end: row.year_end ? { checked: row.year_end.checked } : null, action_count: row.action_count, name: row.name, entity_id: row.entity_id };
}

const dayNumber = (day) => cashflow.day(booksEngines.ymd(day));
/** the as-of state of a stored row against the client's own shop day: current | older | warn | pending (the words and codes live with the route's words register) */
function stateOf(stored, clientToday, touchedAfterCompute) {
  if (!stored || stored.pending || !stored.computed_at || !stored.computed_for_day) return { state: 'pending', code: 'ROLLUP_PENDING' };
  const age = dayNumber(clientToday) - dayNumber(stored.computed_for_day);
  if (age > 1) return { state: 'warn', code: 'ROLLUP_REFRESHING', as_of: stored.computed_at, day: booksEngines.ymd(stored.computed_for_day) };
  if (age === 1 || touchedAfterCompute) return { state: 'older', code: 'ROLLUP_STALE', as_of: stored.computed_at };
  return { state: 'current', code: null, as_of: stored.computed_at };
}
/**
 * ⭐ THE ONE "HOW STALE IS WHAT IS SHOWN" (both list paths ask it): stale_n = the shown rows that are not current (older, warn, pending), as_of_oldest = the oldest as-of among them (null when none or none has one).
 * An owner reads: how many rows are not current, and how old the oldest figure shown is.
 */
function staleSummary(rows) {
  const behind = rows.filter((row) => row.rollup && row.rollup.state !== 'current');
  const asOf = behind.map((row) => row.rollup.as_of).filter(Boolean).sort();
  return { stale_n: behind.length, as_of_oldest: asOf[0] || null };
}
/** the live grant and the stored row's grant agree on what the figures depend on: granted, expires, and whether costs are shown (a renewed or narrowed grant moves ends_in_days, the status and the action count) */
const sameGrant = (stored, live) => !!stored && !!live && String(new Date(stored.granted_at).getTime()) === String(new Date(live.granted_at).getTime()) && String(new Date(stored.expires_at).getTime()) === String(new Date(live.expires_at).getTime()) && !!stored.can_see_costs === (live.can_see_costs === true);
/** the database's verdict on the books; undefined (a pair from b925's enumeration, no b955 yet) falls back to the old stamp: touched after computed */
const booksSaysFresh = (stored, booksFresh) => (booksFresh === undefined ? !(stored.touched_at && new Date(stored.touched_at) > new Date(stored.computed_at)) : booksFresh === true);
/** the row is no older than the daily floor the sweep names (nothing named = any age) */
const youngEnough = (stored, wanted) => wanted.maxAgeMs == null || (wanted.now || Date.now()) - new Date(stored.computed_at).getTime() <= wanted.maxAgeMs;
/** the row was computed under the same costs flag as the live grant's (nothing named = not asked) */
const sameCosts = (stored, wanted) => wanted.costsOk === undefined || !!stored.costs_ok === !!wanted.costsOk;
/** the stored shop day is the wanted one (no day wanted = not asked; a wanted day with none stored = not the same) */
const sameDay = (storedDay, wantedDay) => !wantedDay || (!!storedDay && dayNumber(storedDay) === dayNumber(wantedDay));
/**
 * ⭐ THE ONE "IS THIS STORED ROW STILL THE ANSWER" (A0-13; the list read and the refresh sweep both ask it, never a second test).
 * `booksFresh` is the database's exact verdict (b955: the last books writer was visible in the snapshot taken before the row was computed); the rest is what the books cannot say:
 *   expect.costsOk (the live grant's costs flag) · expect.clientDay / expect.firmDay (the shop days the figures were shaped on) · expect.grant (the live grant) · expect.maxAgeMs + expect.now (the sweep's daily floor).
 * Only what is named is checked. `booksFresh` undefined = the pair came from b925's enumeration (no b955 yet): the old stamp, touched after computed, is used; delete that branch once b955 has run everywhere.
 */
function isFresh(stored, booksFresh, expect) {
  const wanted = expect || {};
  if (!stored || stored.pending || !stored.computed_at) return false;
  return booksSaysFresh(stored, booksFresh) && youngEnough(stored, wanted) && sameCosts(stored, wanted) && sameDay(stored.computed_for_day, wanted.clientDay) && sameDay(stored.computed_today, wanted.firmDay) && sameGrantAsked(stored, wanted);
}
/** the live grant, when one is named, equals the grant the stored row was computed under */
const sameGrantAsked = (stored, wanted) => !wanted.grant || sameGrant(stored.row_json && stored.row_json.grant, wanted.grant);
/** a stale row may still be SHOWN (flagged) only when it was computed under the live costs flag and the live grant: anything else is computed or shown as being prepared, never served */
const mayServeStale = (stored, wanted) => !!stored && !stored.pending && !!stored.computed_at && !!stored.row_json && sameCosts(stored, wanted) && sameGrantAsked(stored, wanted);
/** the costs gate: a stored row under another costs flag than the live grant keeps its non-costed figures and loses the costed ones; it sorts last */
function gateCosts(stored, liveCostsOk, why) {
  if (!stored || stored.costs_ok === !!liveCostsOk) return { row: stored && stored.row_json, withheld: false };
  const copy = JSON.parse(JSON.stringify(stored.row_json || {}));
  if (copy.health) { copy.health = withoutCosts(copy.health); copy.health.withheld = Object.assign({}, copy.health.withheld, { costs: why || 'costs' }); }
  return { row: copy, withheld: true };
}

/** held = mine | unassigned | all | <holder id>: the live holders decide (REQ 5), so a reassign moves both views at once. `holders` is Map(client id → holder actor id | null) */
function heldIds(clients, holders, held, me) {
  const holderOf = (id) => { const found = holders.get(String(id)); return found == null ? null : String(found); };
  if (!held || held === 'all') return clients;
  const want = held === 'mine' ? (test) => holderOf(test) === String(me) : held === 'unassigned' ? (test) => holderOf(test) === null : (test) => holderOf(test) === String(held);
  return clients.filter((client) => want(client.client_entity_id));
}
/** the tab counts from the SAME live set (a server figure, never a sum of the page): Mine, Unassigned, Everyone, and held by others */
function countsOf(clients, holders, me) {
  let mine = 0, unassigned = 0;
  for (const client of clients) {
    const holder = holders.get(String(client.client_entity_id));
    if (holder == null) unassigned++; else if (String(holder) === String(me)) mine++;
  }
  return { everyone: clients.length, mine, unassigned, held_by_others: clients.length - mine - unassigned };
}
/** q: the name search on the server, by the same key the sort uses */
const matchesQ = (client, q) => !q || health.nameKeyOf(client.name).includes(health.nameKeyOf(q));

const SORTS = { urgency: 'urgency', oldest: 'oldest', name: 'name', due: 'due', ends: 'ends' }; /* the whitelist (REQ-1133 13): the caller's seat picks the default, never a column name from the client */
const seatSort = (seat) => (seat === 'accountant' ? SORTS.oldest : SORTS.urgency);
const encode = (object) => Buffer.from(JSON.stringify(object)).toString('base64url');
const STALE_WORDS = 'The list changed, starting again';
const staleError = () => Object.assign(new Error(STALE_WORDS), { code: 'CURSOR_STALE', status: 400, words: STALE_WORDS }); /* .words: routes/books-grants.js answer() turns only a refusal with words into a problem answer, never a 500 */
function decode(cursor, bound) {
  if (!cursor) return null;
  let value = null;
  try { value = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8')); } catch (failure) { throw staleError(); }
  if (!value || value.sort !== bound.sort || value.held !== bound.held || value.q !== bound.q || value.seat !== bound.seat || value.f !== bound.f) throw staleError();
  return value;
}
/** the sorts that order by ONE stored value, then the name key, then the client: the column or fact, its direction, nulls last (the return due day and the access end read the stored facts) */
const VALUE_SORTS = {
  oldest: { expr: 's.oldest_days', dir: 'DESC', cmp: '<', of: (row) => row.oldest_days },
  due: { expr: "NULLIF(s.facts #>> '{bas,due_in_days}', '')::int", dir: 'ASC', cmp: '>', of: (row) => factOf(row, 'bas', 'due_in_days') },
  ends: { expr: "NULLIF(s.facts #>> '{grant,ends_in_days}', '')::int", dir: 'ASC', cmp: '>', of: (row) => factOf(row, 'grant', 'ends_in_days') }
};
const factOf = (row, group, key) => { const value = row.facts && row.facts[group] ? row.facts[group][key] : null; return value == null ? null : Number(value); };
/** the keyset page of the stored rows of the live clients (cb-db 3 Dec: one statement, the live set joined in with its costs flag; pending rows are not paged here, the reader appends them after the last stored page). $1 firm, $2 client ids, $3 grant ids, $4 live costs flags, $5 limit + 1 (peek), then the cursor tuple */
function pageSql(sort, cursor, limit) {
  const select = 'SELECT s.*, (s.costs_ok = l.costs) AS costs_match FROM unnest($2::uuid[], $3::uuid[], $4::boolean[]) AS l(client, grant_id, costs) JOIN client_health_summary s ON s.firm_entity_id = $1::uuid AND s.client_entity_id = l.client AND s.grant_id = l.grant_id WHERE TRUE'; /* a pending row (live grant, nothing computed) is paged too: it sorts last (status_rank 9, no name key) and the reader shows it as "Being prepared"; a client is never unreachable */
  const afterName = '(s.name_key > $6 OR (s.name_key = $6 AND s.client_entity_id > $7::uuid))';
  if (sort === SORTS.name) {
    const order = ' ORDER BY s.name_key, s.client_entity_id LIMIT $5';
    return cursor ? { text: select + ' AND ' + afterName + order, params: [limit + 1, cursor.key[0], cursor.key[1]] } : { text: select + order, params: [limit + 1] };
  }
  const by = VALUE_SORTS[sort];
  if (by) {
    const order = ' ORDER BY ' + by.expr + ' ' + by.dir + ' NULLS LAST, s.name_key, s.client_entity_id LIMIT $5';
    if (!cursor) return { text: select + order, params: [limit + 1] };
    if (cursor.key[0] === null) return { text: select + ' AND ' + by.expr + ' IS NULL AND ' + afterName + order, params: [limit + 1, cursor.key[1], cursor.key[2]] };
    return { text: select + ' AND (' + by.expr + ' ' + by.cmp + ' $8::int OR (' + by.expr + ' = $8::int AND ' + afterName + ') OR ' + by.expr + ' IS NULL)' + order, params: [limit + 1, cursor.key[1], cursor.key[2], cursor.key[0]] };
  }
  const order = ' ORDER BY s.status_rank, s.action_count DESC, s.name_key, s.client_entity_id LIMIT $5';
  if (!cursor) return { text: select + order, params: [limit + 1] };
  const where = ' AND (s.status_rank > $6::smallint OR (s.status_rank = $6::smallint AND (s.action_count < $7::int OR (s.action_count = $7::int AND (s.name_key > $8 OR (s.name_key = $8 AND s.client_entity_id > $9::uuid))))))';
  return { text: select + where + order, params: [limit + 1, cursor.key[0], cursor.key[1], cursor.key[2], cursor.key[3]] };
}
/** the cursor of the last row of a page, bound to (sort, held, q, seat) */
const cursorOf = (sort, bound, row) => encode(Object.assign({}, bound, { sort, key: cursorKeyOf(sort, row) }));
function cursorKeyOf(sort, row) {
  const id = String(row.client_entity_id);
  if (sort === SORTS.name) return [row.name_key, id];
  if (VALUE_SORTS[sort]) { const value = VALUE_SORTS[sort].of(row); return [value == null ? null : Number(value), row.name_key, id]; }
  return [Number(row.status_rank), Number(row.action_count), row.name_key, id];
}

module.exports = { hiddenWhy, costsFor, withoutCosts, PENDING_RANK, COSTED, SORTS, seatSort, sortKeysOf, storedOf, factsOf, stateOf, isFresh, mayServeStale, staleSummary, gateCosts, heldIds, countsOf, matchesQ, decode, encode, pageSql, cursorOf };
