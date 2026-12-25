// @stage held
// @stage-note The filter words of the paged firm client list (the stored client health): one whitelist, one parser, one SQL builder; wired by lib/practice-rollup-read.js.
'use strict';
/**
 * lib/practice-rollup-filters.js — THE FILTER WORDS OF THE PAGED FIRM CLIENT LIST: status · stage · advice · role · bank · queries · bas · checked · unlocked · ending, each a whitelisted value, parsed once and turned into SQL over the stored facts.
 * OWNER     cb-accounting
 * RISK      money, access (a filter only narrows the live set the grants already open; it never widens it)
 * OWNS      FILTERS (the words and their values, the ONE definition) · parse · matchSql · TILE_FILTER (which filter each band tile is)
 * FLOW      query words → parse (a value outside the whitelist is 422, a word given twice is 422) → { fragments, role, key } → matchSql over the live set's stored rows → client ids → the paged read
 * CALLED BY lib/practice-rollup-read.js · tests/practice-rollup-filters.test.cjs · tests/practice-rollup-filters.realstack.cjs
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * REQ       PM/REQ-CLIENT-HEALTH-ROLLUP-2026-12-03.md
 */
/**
 * ⭐ ONE DEFINITION: the web's column filters (public/app/books-practice.js filters()) and the band tiles are these words; the SQL reads the slim facts the refresh stored (lib/practice-rollup factsOf), never a second calculation.
 * ⭐ NO USER TEXT IN SQL: a value is looked up in its whitelist and the fragment is built from the whitelisted constant, so nothing a caller typed is ever spliced.
 * ⭐ NOT A FILTER: `changed` (entries since THIS person checked) is per caller and stays the per-row mark; a pending row (nothing computed) matches no filter.
 */
const WORDS = { FILTER_VALUE_NOT_ALLOWED: 'That is not a filter this list offers; pick one from the list' };
/** a refusal in the route's own shape (routes/books-grants.js answer() reads .words, .status, .code) */
const refusal = (status, code) => Object.assign(new Error(WORDS[code]), { status, code, words: WORDS[code] });

const text = (path) => "(s.facts #>> '{" + path + "}')";
const number = (path) => "NULLIF(s.facts #>> '{" + path + "}', '')::numeric";
const flag = (path, value) => text(path) + " = '" + value + "'";

/** word → { values (the whitelist), sql(value) → a fragment over s (the stored row) and l (the live grant: costs) } ; `live` words are decided on the live set, not in SQL */
const FILTERS = {
  status: { values: ['good', 'watch', 'help', 'none'], sql: (value) => '((l.costs OR NOT s.costs_ok) AND ' + flag('health,status', value) + ')' }, /* SEC-219: a status judged with costs is not matched for a reader who may not see them */
  stage: { values: ['books_in', 'complete', 'checked', 'ready', 'lodged'], sql: (value) => flag('stage', value) },
  advice: { values: ['cash_low', 'sales_down', 'loss', 'late_debtors'], sql: (value) => "(s.costs_ok AND l.costs AND (s.facts #> '{health,codes}') ? '" + value + "')" }, /* advice reads costs: only for a grant that shows them, as the screen did */
  role: { values: ['adviser', 'auditor'], live: true },
  bank: { values: ['unexplained', 'reconciled', 'no_run', 'none'], sql: (value) => flag('bank,state', value) },
  queries: { values: ['open', 'us', 'over14', 'client', 'none'], sql: (value) => ({ open: number('queries,open') + ' > 0', us: number('queries,on_us') + ' > 0', over14: flag('queries,waiting_over_14', 'true'), client: number('queries,on_client') + ' > 0', none: number('queries,open') + ' = 0' })[value] },
  bas: { values: ['overdue', 'soon', 'later', 'none'], sql: (value) => ({ overdue: flag('bas,overdue', 'true'), soon: number('bas,due_in_days') + ' <= 30', later: number('bas,due_in_days') + ' > 30', none: number('bas,due_in_days') + ' IS NULL' })[value] },
  checked: { values: ['behind', 'done'], sql: (value) => (value === 'behind' ? 'COALESCE(' + number('checked,of') + ', 0) > COALESCE(' + number('checked,n') + ', 0)' : 'COALESCE(' + number('checked,of') + ', 0) <= COALESCE(' + number('checked,n') + ', 0)') },
  unlocked: { values: ['yes', 'no'], sql: (value) => number('months_unlocked') + (value === 'yes' ? ' > 0' : ' = 0') },
  ending: { values: ['soon', 'later'], sql: (value) => number('grant,ends_in_days') + (value === 'soon' ? ' <= 30' : ' > 30') }
};
const WORD_LIST = Object.keys(FILTERS);

/** which filter each band tile of practice-health.bandOf is (the tile's count and the list under it are the SAME rule: a tile click sends this word); a tile not here is not a filter (said, never guessed) */
const TILE_FILTER = {
  books_in: ['stage', 'books_in'], complete: ['stage', 'complete'], checked: ['stage', 'checked'], ready: ['stage', 'ready'], lodged: ['stage', 'lodged'],
  return_overdue: ['bas', 'overdue'], return_due_30: ['bas', 'soon'], bank_unexplained: ['bank', 'unexplained'],
  queries_on_us: ['queries', 'us'], queries_over_14: ['queries', 'over14'],
  cash_low: ['advice', 'cash_low'], sales_down: ['advice', 'sales_down'], loss: ['advice', 'loss'], late_debtors: ['advice', 'late_debtors']
};

/** the filter words of a query → { fragments (SQL over the stored facts), role (decided on the live set), key (stable text, binds the cursor) } ; an unknown VALUE, or a word given twice, is 422 in words, never ignored */
function parse(query) {
  const fragments = [], given = [];
  let role = null;
  for (const word of WORD_LIST) {
    const value = query ? query[word] : undefined;
    if (value === undefined) continue;
    if (typeof value !== 'string' || !FILTERS[word].values.includes(value)) throw refusal(422, 'FILTER_VALUE_NOT_ALLOWED');
    given.push(word + '=' + value);
    if (FILTERS[word].live) role = value; else fragments.push(FILTERS[word].sql(value));
  }
  return { fragments, role, key: given.join('&') };
}
/** the statement that answers which of the live set's stored rows pass every fragment: $1 the firm, $2 client ids, $3 grant ids, $4 live costs flags */
function matchSql(fragments) {
  return 'SELECT s.client_entity_id FROM unnest($2::uuid[], $3::uuid[], $4::boolean[]) AS l(client, grant_id, costs) JOIN client_health_summary s ON s.firm_entity_id = $1::uuid AND s.client_entity_id = l.client AND s.grant_id = l.grant_id WHERE NOT s.pending AND ' + fragments.join(' AND ');
}
module.exports = { FILTERS, WORD_LIST, TILE_FILTER, WORDS, refusal, parse, matchSql };
