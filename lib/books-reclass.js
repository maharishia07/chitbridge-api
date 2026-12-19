'use strict';
/**
 * lib/books-reclass.js — move a ledger to another group AFTER move-in (MOVEIN-RECLASS-1, Athi 16 Dec 2026: "it can be corrected as well, we never know"; applies from the month AFTER it is made).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      reclass (the one write: checks, the effective day, a virtual code, one insert, one change-log line) · enabled (the capability flag) · effectiveDay · wordsOf
 * CALLED BY routes/books.js POST /accounts/:id/reclass (owner only, the same gate as POST /accounts)
 * FLOW      owner's press ──▶ reclass ──▶ ledger_reclass (insert-only) ──▶ every report through books-class-as-at (the ONE reader)
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 *
 * ⭐ WHAT IT DOES NOT DO: it never edits the ledger row, never reaches back, never posts. The balance the ledger holds today STAYS in its old class; only what is posted from the effective day on reports in the new group.
 *    A person who wants the past corrected posts a dated correcting journal (said in the answer). A closed month, a locked month and a lodged return can never change.
 * ⭐ DARK: the route answers RECLASS_OFF unless CB_RECLASS=on. Slice B (the SQL readers the practice page and the exports use, the screen) lands first; then the flag is turned on.
 * ⭐ REFUSED: a group; a ledger holding a ROLE (posting finds it by role); a ledger an active recurring entry names by code; a target that is no group; a different statement unless statement_change is said; a target that is the class it already has; a group with no reserved code left.
 */
const classAt = require('./books-class-as-at');
const store = require('./books-store');
const engines = require('./books-engines');
const CLOCK = require('./shop-clock');
const books = () => require('./books'); /* lazy: books.js reads this module's reader */
/** the capability flag: off until slice B has moved the SQL readers (the critic's change 6) */
const enabled = () => process.env.CB_RECLASS === 'on';
/** the first day of the month AFTER `today`, by the pack's own calendar */
function effectiveDay(pack, today) {
  const packs = engines.packs();
  return engines.addDays(packs.periodRange(packs.fiscalYearOf(today, pack), packs.periodOf(today, pack), pack).end, 1);
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** '2027-01-01' → '1 January 2027' */
const dayWords = (day) => Number(day.slice(8, 10)) + ' ' + MONTHS[Number(day.slice(5, 7)) - 1] + ' ' + day.slice(0, 4);
/** what the owner is told: when it takes effect, and what does NOT change */
const wordsOf = (name, group, day) =>
  'From ' + dayWords(day) + ', ' + name + ' counts as ' + group.name + '. Months before that, and any return already lodged, keep the old class, and what the ledger holds today stays where it is; only what is posted from ' + dayWords(day) + ' on moves. To correct the past as well, post a dated correcting journal.';
/** the refusal for a ledger that cannot move, or null */
function whyNot(account, group, current) {
  if (account.is_group) return 'A group cannot be moved; move its ledgers.';
  if (account.role) return 'This ledger is how the books find a ' + account.role + ' account, so it cannot be moved to another group.';
  if (!group || !group.is_group) return 'Pick the group it should move to.';
  if (String(group.account_id) === String(current.parent_id)) return 'It is already in that group.';
  return null;
}
/** what the shop holds for the move: its setting, chart, links, pack and the day the move would start */
async function readShop(handle, entity) {
  const booksModule = books();
  const [setting, chart, rows] = await Promise.all([booksModule.settingOf(handle, entity), store.accounts(handle, entity), store.reclassLinks(handle, entity)]);
  const pack = booksModule.packOf(setting);
  return { setting, chart, pack, links: classAt.indexOf(rows), day: effectiveDay(pack, require('./books-hooks').dayOf(CLOCK.now(), setting)) };
}
/** the refusals that need the shop's state (statement change, recurring entry, locked month) → throws, or returns */
async function checkMove(handle, entity, shop, input, picked) {
  const { refuse } = books();
  const { account, group, current } = picked;
  if (group.nature !== current.nature && input.statement_change !== true) throw refuse('That moves ' + account.name + ' between ' + current.nature + ' and ' + group.nature + '. Say so (statement_change) if that is what you mean.', 'RECLASS_STATEMENT_CHANGE');
  if (await namedByRecurring(handle, entity, account.code)) throw refuse('A recurring entry names this ledger; change that first.');
  const packs = engines.packs();
  const months = await store.periods(handle, entity, packs.fiscalYearOf(shop.day, shop.pack));
  const month = months.find((row) => Number(row.period) === Number(packs.periodOf(shop.day, shop.pack)));
  if (month && month.status && month.status !== 'open') throw refuse('The month it would start in is locked.');
}
/** a free virtual code in the new group's reserved block, or a refusal in words */
function codeFor(shop, group) {
  const key = (shop.pack.groups || []).find((item) => engines.groupCode(item) === group.code);
  const taken = new Set(shop.chart.map((row) => String(row.code)).concat(Array.from(shop.links.taken)));
  const code = key ? classAt.allocate(shop.pack.country, key.code, taken) : null;
  if (!code) throw books().refuse('The group "' + group.name + '" cannot take a moved ledger (no room kept for it).');
  return code;
}
/**
 * reclass(handle, entity, { account_id, to_group_id, why, by, statement_change }) → { ok, effective_from, code, words }
 * `handle` is the shop's transaction (the route passes withEntity's). Everything refused is said in words (BOOKS_REFUSED); never a 500.
 */
async function reclass(handle, entity, input) {
  const { refuse } = books();
  if (!enabled()) throw refuse('Moving a ledger to another group is not switched on yet.', 'RECLASS_OFF');
  const reason = require('./books-reason').keep(input && input.why, refuse).text || ''; /* ACC-210b: never cut; over the one length it is refused in words */
  if (!reason) throw refuse('Say why the ledger is moving.');
  const shop = await readShop(handle, entity);
  const account = shop.chart.find((row) => String(row.account_id) === String(input.account_id));
  const group = shop.chart.find((row) => String(row.account_id) === String(input.to_group_id));
  const current = account ? classAt.classAsAt(shop.links, account, shop.day) : {};
  if (!account || account.active === false) throw refuse('There is no such ledger.', 'BOOKS_NOT_FOUND'); /* another shop's id answers the unknown id's 404, byte for byte */
  const stop = whyNot(account, group, current);
  if (stop) throw refuse(stop);
  await checkMove(handle, entity, shop, input, { account, group, current });
  const code = codeFor(shop, group);
  const link = { account_id: account.account_id, effective_from: shop.day, to_parent_id: group.account_id, nature: group.nature, role: null, sch3_line: group.sch3_line, saft_grouping: group.saft_grouping, virtual_code: code, by: input.by, why: reason };
  const linkId = await store.insertReclass(handle, entity, link);
  await store.logChange(handle, entity, { by: input.by, table_name: 'ledger_reclass', row_id: linkId, field: 'moved', new: account.code + ' ' + account.name + ' → ' + group.name + ' from ' + shop.day + ' (' + reason + ')' });
  return { ok: true, effective_from: shop.day, code, words: wordsOf(account.name, group, shop.day) };
}
/** does an active recurring entry carry this ledger's code (baseline recurring_entry.event)? false when the table is absent */
async function namedByRecurring(handle, entity, code) {
  if (!(await require('./schema').hasTable('recurring_entry'))) return false;
  const result = await handle.query('SELECT 1 FROM recurring_entry WHERE entity_id = $1 AND active AND event::text LIKE $2 LIMIT 1', [entity, '%"' + String(code).replace(/[\\%_]/g, '\\$&') + '"%']);
  return result.rows.length > 0;
}
module.exports = { reclass, enabled, effectiveDay, wordsOf, dayWords };
