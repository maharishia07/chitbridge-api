'use strict';
/**
 * lib/books-pack-clear.js — a pack row a later version ADDED (`since_version`) never collides with a ledger the shop already has: the pack row moves, the shop's own number and name never do.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      clear(pack, chart) (the pack as this shop reads it) · movedNotes(pack, chart) (the one plain sentence per moved ledger, by ledger code)
 * CALLED BY lib/books-engines.js packWith · lib/books.js ledgerOnFirstUse · lib/books-store-pack.js addChartAdditions · routes/books.js GET /accounts
 * FLOW      the shop's chart holds the row's role ──▶ that written ledger counts, nothing is worked out · else a clash on the code ──▶ next free code of the group · on the name ──▶ a plain ending
 * CARD      16-finance/books-posting
 * ⭐ FIXED ONCE: the first posting that needs the row writes it (lib/books.js ledgerOnFirstUse, same transaction); from then on the written row is read by its ROLE, so a ledger added later moves nothing.
 *   Rows without `since_version` are untouched: a clash there is refused by the engine as before.
 */
const LISTS = ['ledgers', 'expense_classes', 'income_classes'];
const ENDING = ' (country list)';
const lower = (text) => String(text || '').trim().toLowerCase();
/** every row of the pack's three ledger lists */
const rowsOf = (pack) => LISTS.reduce((all, list) => all.concat((pack && pack[list]) || []), []);
/** the ledgers the shop made itself: no role, not a group, still in use */
const ownLedgers = (chart) => (chart || []).filter((item) => !item.role && !item.is_group && item.active !== false);

/** the next number of the row's group that no ledger of the shop and no pack row uses; the row's own number when the group is full (the engine then refuses in words) */
function freeCode(pack, row, taken) {
  const group = (pack.groups || []).find((one) => one.code === row.group);
  const [first, last] = (group && group.range) || [0, -1], span = last - first + 1;
  for (let step = 1; step < span; step++) {
    const code = String(first + ((Number(row.code) - first + step) % span));
    if (!taken.has(code)) return code;
  }
  return row.code;
}

/** one added row as this shop reads it: the written ledger of its role, else moved off the shop's own number or name */
function laidRow(pack, row, shop) {
  const written = shop.chart.find((item) => item.role === row.role && !item.is_group);
  if (written) return String(written.code) === String(row.code) && written.name === row.name ? row : Object.assign({}, row, { code: String(written.code), name: written.name });
  const codeHeld = shop.ownRows.some((item) => String(item.code) === String(row.code)), nameHeld = shop.ownRows.some((item) => lower(item.name) === lower(row.name));
  if (!codeHeld && !nameHeld) return row;
  const code = codeHeld ? freeCode(pack, row, shop.taken) : row.code;
  shop.taken.add(code);
  return Object.assign({}, row, { code, name: nameHeld ? row.name + ENDING : row.name });
}

/** → the pack with every added row clear of the shop's own ledgers; the pack itself when nothing moves */
function clear(pack, chart) {
  if (!rowsOf(pack).some((row) => row.since_version && row.role)) return pack;
  const shop = { chart: chart || [], ownRows: ownLedgers(chart), taken: new Set((chart || []).map((item) => String(item.code)).concat(rowsOf(pack).concat(pack.retired || []).map((row) => String(row.code)))) };
  const moved = new Map();
  for (const row of rowsOf(pack).filter((one) => one.since_version && one.role)) {
    const laid = laidRow(pack, row, shop);
    if (laid !== row) moved.set(row.code, laid);
  }
  if (!moved.size) return pack;
  const relaid = {};
  for (const list of LISTS) if (pack[list]) relaid[list] = pack[list].map((row) => (row.since_version && moved.get(row.code)) || row);
  return Object.assign({}, pack, relaid);
}

/** → Map(ledger code → sentence) for each WRITTEN ledger that stands where it does because the shop uses the country list's number or name itself */
function movedNotes(pack, chart) {
  const notes = new Map(), ownRows = ownLedgers(chart);
  for (const row of rowsOf(pack).filter((one) => one.since_version && one.role)) {
    const written = (chart || []).find((item) => item.role === row.role && !item.is_group);
    if (!written) continue;
    const plain = lower(row.name).replace(/\s*\([^)]*\)$/, '');
    if (String(written.code) !== String(row.code) && ownRows.some((item) => String(item.code) === String(row.code)))
      notes.set(String(written.code), 'The country list uses ' + row.code + ' for ' + plain + '. You use ' + row.code + ' yourself, so ours is at ' + written.code + '.');
    else if (written.name !== row.name && ownRows.some((item) => lower(item.name) === lower(row.name)))
      notes.set(String(written.code), 'The country list has a ledger called "' + row.name + '". You use that name yourself, so ours is called "' + written.name + '".');
  }
  return notes;
}

module.exports = { clear, movedNotes };
