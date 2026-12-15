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
const R = require('./books-class-as-at');
const S = require('./books-store');
const E = require('./books-engines');
const CLOCK = require('./shop-clock');
const books = () => require('./books'); /* lazy: books.js reads this module's reader */
/** the capability flag: off until slice B has moved the SQL readers (the critic's change 6) */
const enabled = () => process.env.CB_RECLASS === 'on';
/** the first day of the month AFTER `today`, by the pack's own calendar */
function effectiveDay(pack, today) {
  const packs = E.packs();
  return E.addDays(packs.periodRange(packs.fiscalYearOf(today, pack), packs.periodOf(today, pack), pack).end, 1);
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** '2027-01-01' → '1 January 2027' */
const dayWords = (day) => Number(day.slice(8, 10)) + ' ' + MONTHS[Number(day.slice(5, 7)) - 1] + ' ' + day.slice(0, 4);
/** what the owner is told: when it takes effect, and what does NOT change */
const wordsOf = (name, group, day) =>
  'From ' + dayWords(day) + ', ' + name + ' counts as ' + group.name + '. Months before that, and any return already lodged, keep the old class, and what the ledger holds today stays where it is; only what is posted from ' + dayWords(day) + ' on moves. To correct the past as well, post a dated correcting journal.';
/** the refusal for a ledger that cannot move, or null */
function whyNot(account, group, now) {
  if (!account || account.active === false) return 'There is no such ledger.';
  if (account.is_group) return 'A group cannot be moved; move its ledgers.';
  if (account.role) return 'This ledger is how the books find a ' + account.role + ' account, so it cannot be moved to another group.';
  if (!group || !group.is_group) return 'Pick the group it should move to.';
  if (String(group.account_id) === String(now.parent_id)) return 'It is already in that group.';
  return null;
}
/**
 * reclass(handle, entity, { account_id, to_group_id, why, by, statement_change }) → { ok, effective_from, code, words }
 * `handle` is the shop's transaction (the route passes withEntity's). Everything refused is said in words (BOOKS_REFUSED); never a 500.
 */
async function reclass(handle, entity, input) {
  const B = books();
  if (!enabled()) throw B.refuse('Moving a ledger to another group is not switched on yet.', 'RECLASS_OFF');
  const why = String((input && input.why) || '').trim().slice(0, 300);
  if (!why) throw B.refuse('Say why the ledger is moving.');
  const [setting, chart, rows] = await Promise.all([B.settingOf(handle, entity), S.accounts(handle, entity), S.reclassLinks(handle, entity)]);
  const links = R.indexOf(rows);
  const pack = B.packOf(setting);
  const day = effectiveDay(pack, require('./books-hooks').dayOf(CLOCK.now(), setting));
  const account = chart.find((x) => String(x.account_id) === String(input.account_id));
  const group = chart.find((x) => String(x.account_id) === String(input.to_group_id));
  const now = account ? R.classAsAt(links, account, day) : {};
  const stop = whyNot(account, group, now);
  if (stop) throw B.refuse(stop);
  if (group.nature !== now.nature && input.statement_change !== true) throw B.refuse('That moves ' + account.name + ' between ' + now.nature + ' and ' + group.nature + '. Say so (statement_change) if that is what you mean.', 'RECLASS_STATEMENT_CHANGE');
  if (await namedByRecurring(handle, entity, account.code)) throw B.refuse('A recurring entry names this ledger; change that first.');
  const open = (await S.periods(handle, entity, E.packs().fiscalYearOf(day, pack))).find((x) => Number(x.period) === Number(E.packs().periodOf(day, pack)));
  if (open && open.status && open.status !== 'open') throw B.refuse('The month it would start in is locked.');
  const key = (pack.groups || []).find((item) => E.groupCode(item) === group.code);
  const code = key ? R.allocate(pack.country, key.code, new Set(chart.map((x) => String(x.code)).concat(Array.from(links.taken)))) : null;
  if (!code) throw B.refuse('The group "' + group.name + '" cannot take a moved ledger (no room kept for it).');
  const link = { account_id: account.account_id, effective_from: day, to_parent_id: group.account_id, nature: group.nature, role: null, sch3_line: group.sch3_line, saft_grouping: group.saft_grouping, virtual_code: code, by: input.by, why };
  const id = await S.insertReclass(handle, entity, link);
  await S.logChange(handle, entity, { by: input.by, table_name: 'ledger_reclass', row_id: id, field: 'moved', new: account.code + ' ' + account.name + ' → ' + group.name + ' from ' + day + ' (' + why + ')' });
  return { ok: true, effective_from: day, code, words: wordsOf(account.name, group, day) };
}
/** does an active recurring entry carry this ledger's code (b-baseline recurring_entry.event)? false when the table is absent */
async function namedByRecurring(handle, entity, code) {
  if (!(await require('./schema').hasTable('recurring_entry'))) return false;
  const result = await handle.query(`SELECT 1 FROM recurring_entry WHERE entity_id = $1 AND active AND event::text LIKE $2 LIMIT 1`, [entity, '%"' + String(code).replace(/[\\%_]/g, '\\$&') + '"%']);
  return result.rows.length > 0;
}
module.exports = { reclass, enabled, effectiveDay, wordsOf, dayWords };
