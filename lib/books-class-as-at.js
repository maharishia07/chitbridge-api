'use strict';
/**
 * lib/books-class-as-at.js — the ONE reader of "a ledger's class AS AT a date" (MOVEIN-RECLASS-1, the owner 16 Dec 2026: a class change applies from the month AFTER it is made; earlier months and lodged returns keep the old class).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      indexOf (the links of a shop, indexed by the ledger's code) · segmentRows (the chart rows the ENGINE sees for the new-class months) · codeAt (the code a dated amount reports under) · balanceRow / lineRow (a stored month row / a journal line, remapped) · stamp (the carry-key part) · reservedCodes (the codes no real ledger may take) · allocate (a virtual code, from the top of the group's range down)
 * CALLED BY lib/books.js (ledgerCtx · yearBalances · lineRows · carryKeyOf · freeCodeUnder's caller) · lib/books-reclass.js (the write path)
 * FLOW      ledger_reclass rows ──▶ indexOf ──▶ segmentRows joins the pack as shop ledgers (E.packWith) ──▶ balanceRow / lineRow give a dated amount its code ──▶ the engine's own statements (TB · P&L · BS · carry · year close)
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 *
 * ⭐ HOW IT WORKS. The ENGINE classifies a ledger by its pack code (a role-less ledger takes its parent group's class). The ledger_account row is never updated, so a closed month never moves. A link gives the ledger a SECOND code
 * (virtual_code, inside the new group's range) for the months from effective_from: the original code keeps every earlier amount in the old class, the virtual code takes the later ones. Whole rows are moved, never split, so Dr = Cr holds.
 * ⭐ NOTHING HERE TOUCHES tax_code OR ROLES: a BAS box reads the posted line's tax code and the ledger's role, so a reclass never moves a box (tests/books-reclass.test.cjs).
 * ⭐ PERIOD 0: a STORED opening row is dated by its fiscal year's FIRST day. A year that starts on or after effective_from takes the segment code; the year holding the move keeps the original. A row the engine's carry MADE is never remapped (its code already is a segment code).
 * ⭐ CLASH: a virtual code lives in no ledger_account row, so a block at the top of a group's range is RESERVED (lib/books-class-reserve.json): no real ledger is given one (reservedCodes feeds freeCodeUnder) and tests/books-reclass-reserve.test.cjs fails when a pack row sits in the block.
 */
/** the blocks (scripts/reclass-reserve.cjs): per country and pack group key, the top codes of the range that NO pack row uses in any version; a pack bump that lands a row there fails tests/books-reclass-reserve.test.cjs */
const RESERVE_TABLE = require('./books-class-reserve.json');
const NAME_MAX = 120;

/** the shop's links → the one index: byCode (original code → its links, oldest first; of two links with the same day the LATER made one wins), taken (every virtual code ever given), rows */
function indexOf(rows) {
  const list = (rows || []).map((x) => ({ ...x, effective_from: (x.effective_from instanceof Date ? x.effective_from.toISOString() : String(x.effective_from)).match(/^\d{4}-\d\d-\d\d/)[0] }));
  const byCode = new Map();
  const ordered = list.slice().sort((a, b) => a.effective_from.localeCompare(b.effective_from) || String(a.made_at).localeCompare(String(b.made_at)));
  for (const link of ordered) {
    const chain = byCode.get(String(link.code)) || [];
    if (chain.length && chain[chain.length - 1].effective_from === link.effective_from) chain.pop(); /* two moves in one month: the later one is the class from the next month; the first never reports */
    chain.push(link);
    byCode.set(String(link.code), chain);
  }
  return { rows: list, byCode, taken: new Set(list.map((x) => String(x.virtual_code))) };
}
/** the link in force for a ledger code on a day, or null (the original class) */
function linkAt(index, code, day) {
  const chain = index && index.byCode.get(String(code));
  if (!chain) return null;
  let found = null;
  for (const link of chain) if (link.effective_from <= day) found = link;
  return found;
}
/** the code a ledger's amount of `day` reports under: the segment's code from effective_from, else its own */
const codeAt = (index, code, day) => {
  const link = linkAt(index, code, day);
  return link ? String(link.virtual_code) : String(code);
};
/** the whole classification of a ledger as at a day (the five columns and the group): the link's, else the row's own */
function classAsAt(index, account, day) {
  const link = linkAt(index, account.code, day);
  if (!link) return { code: String(account.code), parent_id: account.parent_id, nature: account.nature, role: account.role || null, sch3_line: account.sch3_line || null, saft_grouping: account.saft_grouping || null, virtual: false };
  return { code: String(link.virtual_code), parent_id: link.to_parent_id, nature: link.nature, role: link.role || null, sch3_line: link.sch3_line || null, saft_grouping: link.saft_grouping || null, virtual: true };
}
/** the chart rows the engine sees for the new-class months: one shop ledger per LIVE link, named after the ledger and its day (unique, capped) */
function segmentRows(index, chart) {
  const byId = new Map((chart || []).map((x) => [String(x.account_id), x]));
  const names = new Set((chart || []).map((x) => String(x.name).toLowerCase()));
  const out = [];
  for (const chain of index.byCode.values()) {
    for (const link of chain) {
      const base = byId.get(String(link.account_id)) || { name: link.code };
      const group = byId.get(String(link.to_parent_id)) || {};
      let name = (String(base.name).slice(0, NAME_MAX - 24) + ' (from ' + link.effective_from + ')').slice(0, NAME_MAX);
      for (let n = 2; names.has(name.toLowerCase()); n++) name = name.slice(0, NAME_MAX - 6) + ' #' + n;
      names.add(name.toLowerCase());
      out.push({ account_id: link.reclass_id, code: String(link.virtual_code), name, parent_id: link.to_parent_id, is_group: false, nature: link.nature, role: null, tally_group: group.tally_group || null, sch3_line: link.sch3_line, saft_grouping: link.saft_grouping, active: true, virtual_of: link.account_id, effective_from: link.effective_from });
    }
  }
  return out;
}
/** an engine balance row ({ fiscal_year, period, code }) → the same row under its dated code; `startOf(fiscal_year, period)` is the day the month starts (period 0: the year's first day) */
function balanceRow(index, row, startOf) {
  if (!index || !index.byCode.size || !index.byCode.has(String(row.code))) return row;
  const code = codeAt(index, row.code, startOf(row.fiscal_year, Number(row.period)));
  return code === row.code ? row : { ...row, code };
}
/** an engine journal line → the same line under its dated code (a line is dated by its own posting day) */
function lineRow(index, line) {
  if (!index || !index.byCode.size || !index.byCode.has(String(line.code))) return line;
  const code = codeAt(index, line.code, line.date);
  return code === line.code ? line : { ...line, code };
}
/** the part of the engine's carry key that moves when a link is added: how many links and the newest made_at (a reversal is a link, so it moves it too) */
const stamp = (index) => (index && index.rows.length ? index.rows.length + ':' + index.rows.map((x) => String(x.made_at)).sort().pop() : 'none');
/** the codes no REAL ledger may take in a group: its block in lib/books-class-reserve.json (country + the pack's group key); a group with no block takes no moved ledger → [] */
function reservedCodes(country, groupKey) {
  const row = RESERVE_TABLE[String(country)] && RESERVE_TABLE[String(country)][groupKey];
  return row ? row.block.slice() : [];
}
/** a free virtual code in the group's block, from the top down: not given to a link and not a chart code → the code or null (the block is full, or the group has none) */
function allocate(country, groupKey, used) {
  const busy = used instanceof Set ? used : new Set((used || []).map(String));
  return reservedCodes(country, groupKey).find((code) => !busy.has(code)) || null;
}
module.exports = { RESERVE_TABLE, NAME_MAX, indexOf, linkAt, codeAt, classAsAt, segmentRows, balanceRow, lineRow, stamp, reservedCodes, allocate };
/** the codes one ledger reports under, its own first (the account screen's figure is the whole ledger: every part added) */
const codesOf = (index, code) => [String(code)].concat(((index && index.byCode.get(String(code))) || []).map((x) => String(x.virtual_code)));
/** the day a stored month row starts, by the pack's own calendar (period 0 = its fiscal year's first day) */
const startOfFn = (packs, pack) => (fiscalYear, period) => (Number(period) === 0 ? packs.fyRange(fiscalYear, pack).start : packs.periodRange(fiscalYear, Number(period), pack).start);
Object.assign(module.exports, { codesOf, startOfFn });
