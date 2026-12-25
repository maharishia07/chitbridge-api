// @stage held
// @stage-note The paged read of the stored client health: wired to GET /api/books-grants/practice only when the request asks with a new word (held, cursor, sort, q) and b925 has run.
'use strict';
/**
 * lib/practice-rollup-read.js — THE PAGED READ OF THE STORED CLIENT HEALTH: one page of the firm's clients from client_health_summary, filtered by who holds them, with the tab counts and the band from the same live set.
 * OWNER     cb-accounting
 * RISK      money, access (the live grant verdict and the live holder decide who is listed; a stored row is never an access decision)
 * OWNS      storedPractice (the paged answer) · splitFresh (the hybrid of the old answer) · wanted (does this request take the stored path) · limitOf
 * FLOW      readLiveClients (live grants + holders, no ceiling, no list-wide look) → held / q on the live set → pageSql over the live ids → gateCosts + stateOf per row → look logged for the page's clients only → band from the facts of every live client
 * CALLED BY lib/books-practice.js (practice(), when the request carries held, cursor, sort or q)
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * REQ       PM/REQ-CLIENT-HEALTH-ROLLUP-2026-12-03.md
 */
/**
 * ⭐ ONE ORDER, ONE ENGINE: the order is lib/practice-rollup's stored sort keys (the same keys practice-health sorts by), the figures are what the refresh stored; nothing is recomputed here.
 * ⭐ `changed` (entries since THIS person checked) is per caller: the page's rows carry it from ONE grouped read of each client's own books; the band's `changed` tile counts every client, which the stored path does not read, so that tile is left off (never a false 0).
 * ⭐ STALENESS IS SHOWN: each row carries its own as-of state; the answer carries the oldest as-of and how many rows are older than the client's shop day.
 */
const db = require('../db');
const health = require('./practice-health');
const rollup = require('./practice-rollup');
const filters = require('./practice-rollup-filters'); /* the ONE parser and SQL of the column filters and the band tiles */
const grants = require('./books-grant');
const baseline = require('./books-baseline');
const CLOCK = require('./shop-clock');

const PAGE_DEFAULT = 50;
const TOTAL_CAP = 1000; /* REQ-1133 13 point 3: an exact total below 1000, else 1000 with total_capped */
const WORDS = {
  CURSOR_STALE: 'The list changed, starting again',
  SORT_NOT_ALLOWED: 'The list is sorted by health, in your seat\'s own order; no other order is offered',
  HELD_NOT_ALLOWED: 'Show Mine, Unassigned, Everyone, or one colleague'
};
/** a refusal in the route's own shape (routes/books-grants.js answer reads .words, .status, .code) */
const refusal = (status, code) => Object.assign(new Error(WORDS[code]), { status, code, words: WORDS[code] });

/** does this request take the stored path: it carries a paging or filter word only this path honours (the old page / limit callers are unchanged) */
const wanted = (query) => !!query && ['cursor', 'held', 'sort', 'q'].concat(filters.WORD_LIST).some((word) => query[word] !== undefined); /* a filter word alone takes this path too: the old path would drop it silently */
const limitOf = (query, max) => { const n = Math.floor(Number(query.limit)); return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : PAGE_DEFAULT; };

/** a client we cannot show yet: a live grant with no stored row, shown last as "Being prepared" */
const pendingRow = (grant) => ({ entity_id: grant.grantor_entity, name: grant.grantor_name || null, role: grant.preset, grant_id: grant.grant_id, health: { status: 'none', words: health.WORDS.none, reasons: [], codes: [] }, queries: { open: 0, on_us: 0, oldest_days: null }, action_count: 0, rollup: { state: 'pending', code: 'ROLLUP_PENDING' } });

/** one stored row as the list shows it: the stored practice row (costs gate applied), who may do what, the holders, its as-of state */
function rowOf(stored, grant, holders, today) {
  if (stored.pending) return Object.assign(pendingRow(grant), { holders: holders.get(String(grant.grantor_entity)) || [], changed: null });
  const gated = cutFor(stored, grant);
  const row = Object.assign({}, gated.row, { role: grant.preset, grant_id: grant.grant_id, changed: null });
  row.grant = Object.assign({}, row.grant, { role: grant.preset });
  row.holders = holders.get(String(grant.grantor_entity)) || [];
  row.rollup = Object.assign(rollup.stateOf(stored, today(grant)), gated.withheld ? { costs_withheld: true } : {});
  return row;
}
/** `changed` of each client of the PAGE: the entries posted since THIS person's check point, ONE grouped read (each client's own books under its own binding, the practice's own slicing, at most six messages whatever the page) */
async function changedOf(pageGrants, live, books) {
  const sinceOf = new Map(pageGrants.map((grant) => [String(grant.grantor_entity), baseline.sinceFor(live.checkPoints, grant.grantor_entity, grant.granted_at)]));
  if (!sinceOf.size) return new Map();
  const text = 'SELECT $1::uuid AS entity_id, (SELECT count(*)::int FROM journal_entry ce WHERE ce.entity_id = $1::uuid AND ' + baseline.changedWhere('ce', '$2') + ') AS n';
  const answer = await books.eachInSlices([...sinceOf.keys()], text, (id) => [id, sinceOf.get(String(id)).at], 6);
  return new Map(answer.rows.map((one) => [String(one.entity_id), { n: Number(one.n), since: sinceOf.get(String(one.entity_id)).at, never: sinceOf.get(String(one.entity_id)).never }]));
}
/** the band without the `changed` tile: that tile counts every client's entries since THIS person checked, which the stored path reads for the page only, so it is left off (never drawn as a false 0) */
const bandWithoutChanged = (band) => Object.assign({}, band, { bands: (band.bands || []).map((one) => Object.assign({}, one, { tiles: (one.tiles || []).filter((tile) => tile.key !== 'changed') })) });
/** the facts of every live client, for the band: one statement over the live set (the band is practice-health's own, over the slim stored facts) */
async function factsOfLive(firm, ids, grantIds, blind) {
  const found = await db.withEntity(firm, (handle) => handle.query('SELECT s.facts, s.pending FROM unnest($2::uuid[], $3::uuid[]) AS l(client, grant_id) JOIN client_health_summary s ON s.firm_entity_id = $1::uuid AND s.client_entity_id = l.client AND s.grant_id = l.grant_id WHERE NOT s.pending', [firm, ids, grantIds]));
  return found.rows.map((one) => Object.assign({ changed: { n: 0 } }, one.facts, blind && one.facts && one.facts.health ? { health: rollup.withoutCosts(one.facts.health) } : {}));
}

/** the order: the one asked, else the seat's; SEC-219: the urgency order is made of costed judgements, so a person whose seat hides costs gets the name order */
function sortFor(query, given, seat) {
  const wanted = query.sort === undefined || query.sort === 'health' ? rollup.seatSort(seat) : query.sort;
  const blind = !!given.actor && given.sees_costs !== true;
  return blind && wanted === rollup.SORTS.urgency ? rollup.SORTS.name : wanted;
}
/** what the request asks, checked: the seat's sort, the held filter, the search words and the cursor bound to them (a word this path cannot honour is refused, never ignored: 422 for a value we understand and refuse, 400 CURSOR_STALE for a cursor that no longer fits, API-STANDARD S4) */
function askOf(query, given, roles) {
  if (query.sort !== undefined && !['health', 'name', 'oldest', 'due', 'ends'].includes(query.sort)) throw refusal(422, 'SORT_NOT_ALLOWED');
  const filtered = filters.parse(query);
  const seat = health.seatOf(given.seats || roles);
  const held = String(query.held === undefined ? 'all' : query.held).slice(0, 80);
  if (!/^[A-Za-z0-9_-]+$/.test(held)) throw refusal(422, 'HELD_NOT_ALLOWED');
  const sort = sortFor(query, given, seat), bound = { sort, held, q: String(query.q || '').slice(0, 100), seat, f: filtered.key };
  return { seat, held, sort, bound, filtered, text: bound.q, cursor: rollup.decode(query.cursor, bound), limit: limitOf(query, require('./bounds').LIMIT_MAX) };
}
/** the live set of the firm: every client the grants open (no ceiling), the tab counts over all of them, and the ones the held filter and the search leave */
function liveSetOf(live, given, asked, matching) {
  const oneHolder = new Map([...(live.holders || new Map())].map(([id, list]) => [id, list[0] ? list[0].actor_id : null]));
  const everyone = live.kept.map((grant) => ({ client_entity_id: grant.grantor_entity, name: grant.grantor_name, grant }));
  const candidates = everyone.filter((client) => (!asked.filtered.role || client.grant.preset === asked.filtered.role) && (!matching || matching.has(String(client.client_entity_id))) && rollup.matchesQ(client, asked.text));
  return { everyone, shown: rollup.heldIds(candidates, oneHolder, asked.held, given.actor), counts: rollup.countsOf(candidates, oneHolder, given.actor) };
}
/** the live clients whose stored row passes every column filter: ONE statement over the live set (the filters are SQL over the stored facts); null when no column filter is asked */
async function matchingOf(firm, live, asked) {
  if (!asked.filtered.fragments.length) return null;
  const grantsLive = live.kept.filter((grant) => !asked.filtered.role || grant.preset === asked.filtered.role);
  const found = await db.withEntity(firm, (handle) => handle.query(filters.matchSql(asked.filtered.fragments), [firm, grantsLive.map((g) => g.grantor_entity), grantsLive.map((g) => g.grant_id), grantsLive.map(rollup.costsFor)]));
  return new Set(found.rows.map((row) => String(row.client_entity_id)));
}
/** the last page also lists the clients with no stored row yet, as "Being prepared" (never missing, never first) */
function withPending(clients, rows, shown, asked, more) {
  if (more || asked.cursor) return clients;
  const stored = new Set(rows.map((row) => String(row.client_entity_id)));
  const still = shown.filter((client) => !stored.has(String(client.client_entity_id))).map((client) => pendingRow(client.grant));
  return clients.concat(still.slice(0, Math.max(0, asked.limit - clients.length)));
}
/** the stored-path answer of GET /api/books-grants/practice: { rule, today, band, clients, more, next, total, counts, ... } */
async function storedPractice(firm, given, roles, present) {
  const books = require('./books-practice');
  const asked = askOf(given.query || {}, given, roles);
  const live = await books.readLiveClients(firm, Object.assign({}, given, { noLog: true, uncapped: true }), roles, present[baseline.TABLE]);
  const { everyone, shown, counts } = liveSetOf(live, given, asked, await matchingOf(firm, live, asked));
  const dayOf = (grant) => given.today || CLOCK.today({ timezone: grant.grantor_timezone, country: grant.grantor_country });
  const page = rollup.pageSql(asked.sort, asked.cursor, asked.limit);
  const found = await db.withEntity(firm, (handle) => handle.query(page.text, [firm, shown.map((c) => c.client_entity_id), shown.map((c) => c.grant.grant_id), shown.map((c) => rollup.costsFor(c.grant))].concat(page.params)));
  const rows = found.rows.slice(0, asked.limit), more = found.rows.length > asked.limit;
  const grantOf = new Map(shown.map((c) => [String(c.client_entity_id), c.grant]));
  const holders = live.holders || new Map();
  const clients = withPending(rows.map((stored) => rowOf(stored, grantOf.get(String(stored.client_entity_id)), holders, dayOf)), rows, shown, asked, more);
  const pageGrants = rows.map((row) => grantOf.get(String(row.client_entity_id))).filter(Boolean);
  const changed = await changedOf(pageGrants, live, books);
  clients.forEach((row) => { if (changed.has(String(row.entity_id))) row.changed = changed.get(String(row.entity_id)); });
  await logLooks(firm, given, pageGrants);
  const band = bandWithoutChanged(health.bandOf(await factsOfLive(firm, everyone.map((c) => c.client_entity_id), everyone.map((c) => c.grant.grant_id), live.blind), { seat: asked.seat }));
  const asOf = clients.map((row) => row.rollup && row.rollup.as_of).filter(Boolean).sort();
  return {
    rule: health.RULE, words: books.stageWords(books.filingVerbOf(clients, live.zone)), today: given.today || CLOCK.today(live.zone), band, clients, counts, held: asked.held,
    more, next: more ? rollup.cursorOf(asked.sort, asked.bound, rows[rows.length - 1]) : null, limit: asked.limit,
    total: Math.min(shown.length, TOTAL_CAP), total_capped: shown.length > TOTAL_CAP,
    ...rollup.staleSummary(clients), truncated: false, ended: live.ended, own_trade: live.own_trade
  };
}

/**
 * ⭐ THE HYBRID READ OF THE OLD ANSWER (A0-13): the firm's list serves the stored row of each client whose row is exactly fresh (practice-rollup.isFresh), in the old shape, and leaves the rest to the live computation.
 * Access is LIVE (the grants and holders come from readLiveClients; the stored grant must equal the live one or the row is stale); `changed`, the last look, the role and read_only are put on from the live read.
 * → { served: Map(client id → the shaped row, per-caller parts still to add), rest: the live grants to compute }. Before b955 (or with `given.noStored`, the proof's own live reference) nothing is served and the whole list is `rest`.
 */
const STORED_ROWS = 'SELECT s.client_entity_id, s.grant_id, s.pending, s.computed_at, s.computed_for_day, s.computed_today, s.costs_ok, s.row_json FROM unnest($2::uuid[], $3::uuid[]) AS l(client, grant_id) JOIN client_health_summary s ON s.firm_entity_id = $1::uuid AND s.client_entity_id = l.client AND s.grant_id = l.grant_id';
const readyForHybrid = () => require('./schema').hasColumn('client_health_summary', 'computed_snapshot');
/** the live clients split into the ones served from the store and the ones to compute (see the block above): one statement for the stored rows, one for the exact books verdict, then the ONE isFresh per client */
async function splitFresh(firm, live, given, today, books) {
  if (!live.kept.length || given.noStored || !(await readyForHybrid())) return { served: new Map(), rest: live.kept };
  const ids = live.kept.map((grant) => grant.grantor_entity), grantIds = live.kept.map((grant) => grant.grant_id);
  const [rows, flags] = await db.withEntity(firm, async (handle) => [(await handle.query(STORED_ROWS, [firm, ids, grantIds])).rows, (await handle.query('SELECT client_entity, grant_id, books_fresh FROM ops.f_health_fresh()')).rows]);
  const storedOf = new Map(rows.map((row) => [String(row.grant_id), row]));
  const freshOf = new Map(flags.map((row) => [String(row.grant_id), row.books_fresh]));
  const served = new Map(), rest = [];
  for (const grant of live.kept) {
    const stored = storedOf.get(String(grant.grant_id));
    const clientDay = given.today || CLOCK.today({ timezone: grant.grantor_timezone, country: grant.grantor_country });
    const expect = { costsOk: grant.can_see_costs === true, clientDay, firmDay: today, grant };
    if (rollup.isFresh(stored, freshOf.get(String(grant.grant_id)) === true, expect)) served.set(String(grant.grantor_entity), servedRow(seenBy(stored, grant), grant)); else rest.push({ grant, stored, expect });
  }
  return books ? withinBudget(served, rest, books) : { served, rest: rest.map((one) => one.grant) };
}
/** the most journal entries of stale clients ONE request recomputes live (measured on sit-grund: about 0.5 ms an entry, so about 7 s; the request limit is 30 s) */
const ENTRY_BUDGET = 15000;
const ENTRY_COUNT = 'SELECT $1::uuid AS entity_id, (SELECT count(*)::int FROM journal_entry ce WHERE ce.entity_id = $1::uuid) AS n';
/**
 * ⭐ A STALE BIG BOOK NEVER FAILS THE LIST (A0-13, real size: one 41,015-entry client took the whole list past the 30 s limit). The stale clients are computed smallest first until the entry budget is spent; a client that does not fit
 * is shown with its LAST STORED row flagged as refreshing (the stored path's own words: state warn, code ROLLUP_REFRESHING, as_of) when that row was computed under the live costs flag and grant (practice-rollup.mayServeStale),
 * else as "being prepared". The 5-minute sweep (no request limit) recomputes it. Nothing here decides what fresh means: that stays practice-rollup.isFresh.
 */
async function withinBudget(served, rest, books) {
  if (!rest.length) return { served, rest: [] };
  const counted = await books.eachInSlices(rest.map((one) => one.grant.grantor_entity), ENTRY_COUNT, (id) => [id], 6);
  const sizeOf = new Map(counted.rows.map((row) => [String(row.entity_id), Number(row.n)]));
  const sizeFor = (one) => sizeOf.get(String(one.grant.grantor_entity)) || 0;
  const compute = []; let spent = 0;
  for (const one of rest.slice().sort((a, b) => sizeFor(a) - sizeFor(b))) {
    if (spent + sizeFor(one) <= ENTRY_BUDGET) { spent += sizeFor(one); compute.push(one.grant); continue; }
    const id = String(one.grant.grantor_entity);
    if (!rollup.mayServeStale(one.stored, one.expect)) { served.set(id, Object.assign(pendingRow(one.grant), { changed: null })); continue; }
    const asOf = one.stored.computed_at;
    const row = servedRow(seenBy(one.stored, one.grant), one.grant);
    served.set(id, Object.assign(row, { rollup: { state: 'warn', code: 'ROLLUP_REFRESHING', as_of: asOf } }));
  }
  return { served, rest: compute };
}
/** the stored row as this reader may see it: the ONE cost cut (rollup.gateCosts); the stored row itself is never changed */
const cutFor = (stored, grant) => rollup.gateCosts(stored, rollup.costsFor(grant), rollup.hiddenWhy(grant));
const seenBy = (stored, grant) => cutFor(stored, grant).row;
/** a stored row as the old list shows it before the per-caller parts: the client's name and the grant's role and id are the LIVE grant's, the last look is this person's own */
const servedRow = (stored, grant) => Object.assign(JSON.parse(JSON.stringify(stored)), { name: grant.grantor_name || null, role: grant.preset, grant_id: grant.grant_id, last_look: grant.last_look || null });
/** one look per client of the PAGE (not of the whole firm): the list read's own log row, written in the firm's own transaction */
async function logLooks(firm, given, pageGrants) {
  if (!pageGrants.length) return;
  const withRole = await grants.roleColumnsReady();
  await grants.asEntity(firm, (transaction) => grants.writeLogRows(transaction, withRole, pageGrants, firm, { actor: given.actor, actor_name: given.actor_name, pattern: baseline.LIST_READ, query_shape: null }, { status: 200, outcome: 'allowed' }));
}
module.exports = { storedPractice, splitFresh, ENTRY_BUDGET, changedOf, readyForHybrid, wanted, limitOf, WORDS };
