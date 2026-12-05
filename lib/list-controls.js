'use strict';
/**
 * lib/list-controls.js — sort, search and "all ids matching" for a list route, beside the one pager (lib/page-limit)
 *
 * ID        LIB011
 * OWNER     cb-speed
 * RISK      plain
 * OWNS      the list controls of the paging contract (REQ-1133 section 14): `sort` (a key from the route's row in docs/contracts/list-sorts.json, `-key` for descending, never a free field name) · `q` (the search text, at most 100 characters,
 *           matched on the route's declared fields) · `ids=1` (the ids of everything matching, never rows, at most ID_LIST_MAX = 5,000, a coded refusal beyond it)
 * CALLED BY a list route that sorts, searches or hands out ids (the marketing audience first: routes/crm.js GET /segments/:key/audience); tests/list-controls-1204.test.cjs · tests/list-controls-guard-1204.test.cjs
 * FLOW      req.query ──▶ sortOf(routeKey) (the register row decides) · searchOf · wantsIds ──▶ apply(rows) = filter by q, order by sort, id as the tiebreak ──▶ the route pages the result (lib/page-limit) or answers idsOf(rows)
 * CARD      28-platform-and-operations/page-limit
 *
 * The register is ONE row per route in docs/contracts/list-sorts.json: { sorts: { key: { field, kind } }, search: [field…], id } with kind text | number | time. A route never spells its own sort list.
 * A refusal is { status: 422, code, message } in a shopkeeper sentence: SORT_NOT_ALLOWED, TOO_MANY_TO_SELECT.
 */
const path = require('path');
const bounds = require('./bounds');

const REGISTER = require(path.join(__dirname, '..', 'docs', 'contracts', 'list-sorts.json')).routes;
const ID_LIST_MAX = bounds.ID_LIST_MAX;
const SEARCH_MAX = 100;

/** a refusal the route's fault mapper answers as it is: a status, a code and the sentence the shopkeeper reads */
const refusal = (spec, message) => Object.assign(new Error(message), spec);

/** the register row of a route, or null when the route has no list controls */
const rowOf = (routeKey) => REGISTER[routeKey] || null;

const textOf = (value) => (typeof value === 'string' ? value : '');

/** the sort asked: { key, desc, field, kind } from the route's register row, null when none was asked; a key the row does not list is refused in a sentence */
function sortOf(routeKey, query) {
  const asked = textOf(query && query.sort).trim();
  if (!asked) return null;
  const row = rowOf(routeKey), desc = asked.charAt(0) === '-', key = desc ? asked.slice(1) : asked;
  if (!row || !Object.prototype.hasOwnProperty.call(row.sorts, key)) throw refusal({ status: 422, code: 'SORT_NOT_ALLOWED' }, 'You cannot sort by that.');
  return { key, desc, field: row.sorts[key].field, kind: row.sorts[key].kind };
}

/** the search text: trimmed, at most SEARCH_MAX characters, '' when none */
const searchOf = (query) => textOf(query && query.q).trim().slice(0, SEARCH_MAX);

/** did the caller ask for the ids of everything matching (ids=1 or ids=true) */
const wantsIds = (query) => !!query && (query.ids === '1' || query.ids === 'true' || query.ids === true);

/** the value a dotted field name (`customer.name`) points at in a row; null the moment a part is missing */
function valueOf(row, field) {
  let value = row;
  for (const part of field.split('.')) {
    if (value == null) return value;
    value = value[part];
  }
  return value;
}
const comparable = (value, kind) => (value == null || value === '' ? null : kind === 'number' ? Number(value) : kind === 'time' ? new Date(value).getTime() : String(value).toLowerCase());

/** one comparison: a missing value goes last whichever way the list runs, ties fall to the id so the order never wobbles between pages */
function compare(a, b, sort, idField) {
  const left = comparable(valueOf(a, sort.field), sort.kind), right = comparable(valueOf(b, sort.field), sort.kind);
  if (left === null && right !== null) return 1;
  if (right === null && left !== null) return -1;
  if (left !== right && left !== null) return (left < right ? -1 : 1) * (sort.desc ? -1 : 1);
  return String(valueOf(a, idField)).localeCompare(String(valueOf(b, idField)));
}

/** the rows that match q on the register's search fields, in the asked order (the id is the tiebreak of a sort; with no sort the route's own order stays) */
function apply(routeKey, rows, query) {
  const row = rowOf(routeKey) || { sorts: {}, search: [], id: 'id' };
  const text = searchOf(query).toLowerCase(), sort = sortOf(routeKey, query);
  const kept = text ? rows.filter((item) => row.search.some((field) => String(valueOf(item, field) == null ? '' : valueOf(item, field)).toLowerCase().includes(text))) : rows.slice();
  return sort ? kept.sort((a, b) => compare(a, b, sort, row.id)) : kept; /* no sort asked: the route's own order stays (the till's rule: never reorder what was not asked) */
}

/** the ids of everything matching, as { ids, total }; more than ID_LIST_MAX is refused in a sentence and nothing is cut */
function idsOf(routeKey, rows) {
  const row = rowOf(routeKey) || { id: 'id' };
  if (rows.length > ID_LIST_MAX) throw refusal({ status: 422, code: 'TOO_MANY_TO_SELECT' }, 'Too many to select at once (' + rows.length + '). Narrow the search.');
  return { ids: rows.map((item) => String(valueOf(item, row.id))), total: rows.length };
}

module.exports = { ID_LIST_MAX, SEARCH_MAX, REGISTER, rowOf, sortOf, searchOf, wantsIds, apply, idsOf };
