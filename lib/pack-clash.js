'use strict';
// CALLED BY lib/books.js packOf (every read and posting), lib/books-pack-pin.js restamp, lib/books-store-pack.js chart additions, lib/books-todo.js, lib/books-engines.js packWith
// @stage-note [BOOKS · CORE] the shop's chart joined to a newer pack: a pack ledger that takes a number or name the shop already uses gets another one, for that shop
// CARD  14-accounting/ledger-accounts-day-book-entries-reverse
/**
 * lib/pack-clash.js - ACC-604: a pack version may add a ledger whose NUMBER or NAME a shop's own ledger already has. The shop's ledger never changes; the PACK's ledger
 * is renumbered (the number its role already holds, else the lowest free one in its group) or renamed "<name> (standard)". Rules, returns and reports name ROLES, so
 * they follow the pack's ledger to its new number and never count the shop's own one.
 * OWNS      apply(pack, marks) → { pack, moves, renames, dropped } · todoRows · SUFFIX
 * FLOW      books setting (ledger_marks, read in the setting's own trip) ──▶ packOf ──▶ apply ──▶ every reader of the pack
 * OWNER     cb-accounting
 * RISK      money
 */
const SUFFIX = ' (standard)';
const LISTS = ['ledgers', 'expense_classes', 'income_classes'];
const lower = (name) => String(name || '').trim().toLowerCase();

/** what the shop's chart already uses: every number, the numbers its roles sit on, and its OWN ledgers (no role) by number and name */
function usedBy(pack, marks) {
  const retired = new Set((pack.retired || []).map((item) => String(item.code))); /* F-66: a number the pack itself moved away from is the pack's history, not a clash */
  const used = { codes: new Set(), byCode: new Map(), byRole: new Map(), names: new Map() };
  (marks || []).forEach((mark) => {
    const code = String(mark.code);
    used.codes.add(code);
    used.byCode.set(code, mark);
    if (retired.has(code)) return;
    if (mark.role) used.byRole.set(mark.role, mark);
    else if (mark.active !== false) used.names.set(lower(mark.name), mark);
  });
  return used;
}

/** the next free number after the pack's own (an accountant looks for wages near wages), else the group's lowest; numbers kept for moved ledgers and retired ones are taken */
function freeNumber(pack, row, used) {
  const packs = require('./books-engines').packs(), taken = [...used.codes].concat(require('./books-class-as-at').reservedCodes(pack.country, row.group));
  const group = (pack.groups || []).find((item) => item.code === row.group), from = group && group.range ? group.range[0] : Number(row.code);
  const below = Array.from({ length: Math.max(0, Number(row.code) - from) }, (_, at) => String(from + at));
  return packs.nextCode(pack, row.group, taken.concat(below)) || packs.nextCode(pack, row.group, taken);
}

/** the pack's row under a number that is free for this shop (the one already written under its role, if any); null when its group has none left */
function renumbered(pack, row, used) {
  const held = used.byRole.get(row.role);
  if (held) return Object.assign({}, row, { code: String(held.code) });
  const code = freeNumber(pack, row, used);
  if (!code) return null;
  used.codes.add(code);
  return Object.assign({}, row, { code });
}

/** is the number this pack row wants held by someone else? The shop's own ledger, or another of this pack's standard ledgers (a later version landing on a number given earlier). A role the pack no longer names is the same ledger */
const clashes = (row, atCode, roles) => !!(row.role && atCode && atCode.role !== row.role && (!atCode.role || roles.has(atCode.role)));

/** "<name> (standard)", or the next such name nothing else has */
function standardName(name, used) {
  let shown = name + SUFFIX;
  for (let n = 2; used.names.has(lower(shown)); n++) shown = name + ' (standard ' + n + ')';
  return shown;
}

/** one pack row against the shop's chart → the row to read (null = it cannot be placed), with what was done noted in `out` */
function placed(pack, row, used, out, roles) {
  const atCode = used.byCode.get(String(row.code));
  let next = row;
  if (clashes(row, atCode, roles)) {
    next = renumbered(pack, row, used);
    if (!next) {
      out.dropped.push({ role: row.role, code: String(row.code), name: row.name, own: { code: String(atCode.code), name: atCode.name } });
      return null;
    }
    out.moves.push({ role: row.role, from: String(row.code), to: next.code, name: row.name, own: { code: String(atCode.code), name: atCode.name }, held: used.byRole.has(row.role) });
  }
  const named = used.names.get(lower(next.name));
  if (!named) return next;
  const shown = standardName(row.name, used);
  out.renames.push({ role: row.role, code: String(next.code), name: row.name, shown, own: { code: String(named.code), name: named.name } });
  return Object.assign({}, next, { name: shown });
}

const nothing = (pack) => ({ pack, moves: [], renames: [], dropped: [] });
/** the pack as THIS shop reads it. `marks` = its ledgers [{ code, name, role, active }]; none, or no clash → the pack itself */
function apply(pack, marks) {
  if (!marks || !marks.length) return nothing(pack);
  const used = usedBy(pack, marks), out = nothing(pack), lists = {};
  const roles = new Set(LISTS.flatMap((key) => (pack[key] || []).map((row) => row.role)).filter(Boolean));
  let changed = false;
  LISTS.filter((key) => Array.isArray(pack[key])).forEach((key) => {
    lists[key] = pack[key].map((row) => {
      const next = placed(pack, row, used, out, roles);
      changed = changed || next !== row;
      return next;
    }).filter(Boolean);
  });
  if (changed) out.pack = Object.assign({}, pack, lists);
  return out;
}

const both = (item) => 'your ledger ' + item.own.code + ' ' + item.own.name + ' and the standard ledger ' + (item.from || item.code) + ' ' + item.name;
/** one sentence per clash for the accountant: `now` = apply() of the version in force, `newest` = apply() of the newest version held */
function sentences(now, newest) {
  const moved = now.moves.filter((item) => !item.held).map((item) => 'Your ledger ' + item.own.code + ' ' + item.own.name + ' keeps its number. The standard ledger ' + item.name + ' uses ' + item.to + '.');
  const renamed = now.renames.map((item) => 'Your ledger ' + item.own.code + ' ' + item.own.name + ' has the name of a standard ledger, shown as ' + item.shown + ' (' + item.code + '). Rename yours to settle it.');
  const stuck = newest.dropped.map((item) => 'There is no free number for ' + both(item) + '. Entries that need the standard one are refused.');
  return moved.concat(renamed, stuck);
}
/** what is wrong with an own ledger's number, or null */
function numberFault(code, group) {
  if (!/^\d{4}$/.test(code)) return 'its number is not 4 digits';
  const range = group && group.range;
  return range && (Number(code) < range[0] || Number(code) > range[1]) ? 'its number is outside ' + group.name : null;
}
/** what is wrong with an own ledger's name, or null; `seen` = the names already read */
function nameFault(name, seen) {
  if (!name) return 'it has no name';
  return seen.has(name) ? 'another of your ledgers has the same name' : null;
}
/** an own ledger that breaks the chart's own rules is still read (lib/books-engines packWith); it is told here, never a stopped book */
function oddOwn(pack, marks) {
  const engines = require('./books-engines'), seen = new Set(), said = [];
  marks.filter((mark) => !mark.role && mark.active !== false).forEach((mark) => {
    const code = String(mark.code), name = lower(mark.name), group = (pack.groups || []).find((item) => String(engines.groupCode(item)) === String(mark.group_code));
    const wrong = [numberFault(code, group), group ? null : 'it is under no group the reports know, so it is in no total', nameFault(name, seen)].filter(Boolean);
    seen.add(name);
    if (wrong.length) said.push('Check your ledger ' + code + ' ' + (mark.name || '') + ': ' + wrong.join(', ') + '.');
  });
  return said;
}
/** the To do row "ledger_clash": told here until the standard ledger is in the chart (number) or the own one is renamed (name); nothing stored */
function addClashRows(addRow, setting) {
  if (!setting || !setting.ledger_marks || !setting.country) return;
  const registry = require('./regulation');
  const inForce = require('./books-pack-pin').packAt(setting);
  const said = sentences(apply(inForce, setting.ledger_marks), apply(registry.packFor(setting.country) || inForce, setting.ledger_marks)).concat(oddOwn(inForce, setting.ledger_marks));
  if (said.length) addRow('ledger_clash', said.length, said.join(' '), { label: 'Ledger accounts', screen: 'ledgers', call: 'GET /api/books/accounts' });
}

module.exports = { SUFFIX, apply, sentences, addClashRows };
