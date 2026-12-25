'use strict';
/**
 * lib/books-store-pack.js — the ONE statement that moves a shop's rules version (pack pinning; split out of books-store.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      addPackHistory(db, entity, rows, version) · addChartAdditions(db, entity, pack, version, by) (the ADDITIVE chart step: a newer pack version adds ledgers to a posted shop, never changes or removes one)
 * FLOW      restamp (books-pack-pin) → addPackHistory → one UPDATE of books_setting (history rows appended, stamp moved) → the caller writes the audit row
 * CALLED BY lib/books-pack-pin.js restamp (the audit row is written by the caller, books-store.logChange)
 * CARD      14-accounting/README
 */
/** append dated version rows to books_setting.pack_history and move the stamp to the newest, in the one statement (needs b914) */
async function addPackHistory(db, e, rows, version) {
  await db.query(`UPDATE books_setting SET pack_history = COALESCE(pack_history, '[]'::jsonb) || $2::jsonb, pack_version = $3, updated_at = now() WHERE entity_id = $1`, [e, JSON.stringify(rows), version]);
}

/** `a` is at or before `b`, both x.y.z */
const atOrBefore = (a, b) => {
  const left = String(a).split('.').map(Number), right = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] < right[i];
  return true;
};
/** the chart rows of a pack that a version ADDS (their `since_version` is at or before it), each with the row chartRows lays for it */
function additionsOf(pack, version) {
  const since = new Map([].concat(pack.ledgers || [], pack.expense_classes || [], pack.income_classes || []).filter((item) => item.since_version).map((item) => [item.code, item.since_version]));
  const rows = require('./books-engines').chartRows(pack);
  return { rows, want: rows.filter((row) => since.has(row.code) && atOrBefore(since.get(row.code), version)).map((row) => Object.assign({ since_version: since.get(row.code) }, row)) };
}
/** one pack row into the shop's chart unless its code or role is already held → true when written */
async function addOne(db, entity, row, held, ctx) {
  if (!row.nature || held.codes.has(row.code) || (row.role && held.roles.has(row.role))) return false; /* no nature = the pack has no accounts entry for it: the INSERT would abort the restamp, so it is reported partial */
  const parent = row.parent ? held.codes.get(ctx.keyToCode.get(row.parent)) : null;
  const id = await require('./books-store').insertAccount(db, entity, { code: row.code, name: row.name, parent_id: parent || null, is_group: false, nature: row.nature, role: row.role, pack_code: ctx.country, pack_version: row.since_version, tally_group: row.tally_group, sch3_line: row.sch3_line, saft_grouping: row.saft_grouping, by: ctx.by });
  if (id) { held.codes.set(row.code, id); if (row.role) held.roles.add(row.role); }
  return !!id;
}
/**
 * ⭐ THE ADDITIVE CHART STEP (bank-fee split, cb-db shape): a pack row that carries `since_version` (the version that added the ledger) is INSERTED into a posted shop's ledger_account when the shop
 * is restamped to a version at or after it. Adds rows only: a code the shop already holds, or a role it already holds on another code, is left exactly as it is and reported in `partial` (never
 * overwritten, never a 23505). The role's existence is the once-per-shop guard, so a re-run adds 0. The row is stamped with the version that added it. The shop's own pin is not touched here.
 * Door: books-pack-pin.restamp only. A shop never stamped never passes it and gets a new ledger from enable() or the backfill file. → { added: [codes], partial: [codes] }
 */
async function addChartAdditions(db, entity, pack, version, by) {
  const have = await require('./books-store').accounts(db, entity), out = { added: [], partial: [] };
  const joined = require('./pack-clash').apply(pack, have.filter((item) => !item.is_group)); /* ACC-604: a number the shop uses moves the pack's ledger, and it is written where it moved */
  const { rows, want } = additionsOf(joined.pack, version);
  joined.moves.filter((move) => !want.some((row) => row.code === move.to)).forEach((move) => want.push(...rows.filter((row) => row.code === move.to).map((row) => Object.assign({ since_version: version }, row))));
  if (!want.length) return out;
  const held = { codes: new Map(have.map((item) => [item.code, item.account_id])), roles: new Set(have.map((item) => item.role).filter(Boolean)) };
  const ctx = { keyToCode: require('./books-chart-rows').groupCodeByKey(rows), country: pack.country || null, by };
  for (const row of want) (await addOne(db, entity, row, held, ctx) ? out.added : out.partial).push(row.code);
  return out;
}
/** restamp's one call: the step for the new version of the shop's country, then ONE audit row naming the ledgers it added */
async function addChartAdditionsFor(db, entity, country, version, opt) {
  const by = opt && opt.by, done = await addChartAdditions(db, entity, require('./regulation').packFor(country, version), version, by);
  if (done.added.length) await require('./books-store').logChange(db, entity, { by, table_name: 'ledger_account', row_id: entity, field: 'chart_additions', old: null, new: done.added.join(',') + ' (pack ' + version + ')' });
  return done;
}
module.exports = { addPackHistory, addChartAdditions, addChartAdditionsFor };
