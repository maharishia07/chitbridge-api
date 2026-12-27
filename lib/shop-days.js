'use strict';
/**
 * lib/shop-days.js — the shop's OWN list of holidays, closed, busy and special days (REQ-SHOP-HOLIDAYS, table b975 shop_calendar_day).
 *
 * OWNS      list(withEntity, entity) → { kept, entries } · addDay(withEntity, entity, body, actor) → { entry, added } | { refused } · remove(withEntity, entity, id, actor) → boolean; each add and removal is written to the change log · checkEntry(body).
 * CALLED BY routes/shop-days.js.
 * FLOW      route → checkEntry → withEntity (RLS by shop) → shop_calendar_day. With no table yet (b975 not run) the read says kept: false and a write is refused in words.
 * NO DATE RULE reads this list and no figure moves when it changes (H5, H7). Official days are not here: they are read from the country pack by the page (app/shop-days.js).
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * OWNER     cb-finance
 * RISK      plain
 */
const { addDays } = require('./books-engines');
const KINDS = ['holiday', 'closed', 'busy', 'special'];
const MOST = 500; /* one shop's whole list, so the read is one answer */
const NOT_KEPT = '42P01';
const NOT_READY = { status: 503, code: 'SHOP_DAYS_NOT_READY', detail: 'Your own days cannot be kept yet. Nothing was saved.' };

/** a date that exists, as YYYY-MM-DD */
function isDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return !Number.isNaN(Date.parse(value)) && addDays(value, 0) === value; /* the one day reader (books-engines): 29 Feb of a common year rolls over, so it is not itself */
}

/** what was typed, cleaned at the door, or the refusal in words */
function checkEntry(body) {
  const sent = body || {};
  const name = typeof sent.name === 'string' ? sent.name.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '').replace(/ {2,}/g, ' ').trim() : ''; /* a control character (NUL) is dropped: the database refuses it */
  const year = isDay(sent.date) ? Number(sent.date.slice(0, 4)) : 0; /* the list keeps the years 2000 to 2100 */
  if (year < 2000 || year > 2100) return { status: 422, code: 'DAY_NOT_A_DATE', detail: 'Choose a date that exists.' };
  if (!name) return { status: 422, code: 'DAY_NO_NAME', detail: 'Give the day a name.' };
  if ([...name].length > 60) return { status: 422, code: 'DAY_NAME_LONG', detail: 'Keep the name to 60 characters.' };
  if (!KINDS.includes(sent.kind)) return { status: 422, code: 'DAY_KIND_UNKNOWN', detail: 'Choose holiday, closed, busy or special.' };
  return { entry: { date: sent.date, name, kind: sent.kind, every_year: sent.every_year === true } };
}

const COLUMNS = "day_id AS id, to_char(day, 'YYYY-MM-DD') AS date, name, kind, every_year";

async function list(withEntity, entity) {
  try {
    const found = await withEntity(entity, (db) => db.query(`SELECT ${COLUMNS} FROM shop_calendar_day WHERE entity_id = $1 ORDER BY day, kind, name LIMIT ${MOST}`, [entity]));
    return { kept: true, entries: found.rows };
  } catch (err) {
    if (err && err.code === NOT_KEPT) return { kept: false, entries: [] };
    throw err;
  }
}

/** the entry already there answers a second add; asked with the other "every year" it is refused, never silently kept as it was */
function already(row, entry) {
  if (row.every_year === entry.every_year) return { entry: row, added: false };
  return { refused: { status: 409, code: 'DAY_ALREADY_THERE', detail: 'This day is already in your list with a different every-year choice.' } };
}

/** who added or removed which day, in the same transaction, through the one change writer (books_change_log, insert-only): a removal keeps what was removed */
const note = (db, entity, actor, row, field) => {
  const day = JSON.stringify({ date: row.date, name: row.name, kind: row.kind, every_year: row.every_year });
  const change = { by: actor || null, table_name: 'shop_calendar_day', row_id: row.id, field, old: field === 'removed' ? day : null, new: field === 'added' ? day : null };
  return require('./books-store').logChange(db, entity, change);
};

/** the same day, kind and name is one entry, also when two people add it at once */
async function addIn(db, entity, entry, actor) {
  const same = () => db.query(`SELECT ${COLUMNS} FROM shop_calendar_day WHERE entity_id = $1 AND day = $2 AND kind = $3 AND lower(name) = lower($4)`, [entity, entry.date, entry.kind, entry.name]);
  const standing = await same();
  if (standing.rows[0]) return already(standing.rows[0], entry);
  const count = await db.query('SELECT count(*)::int AS n FROM shop_calendar_day WHERE entity_id = $1', [entity]);
  if (count.rows[0].n >= MOST) return { refused: { status: 409, code: 'DAY_LIST_FULL', detail: 'Your list of days is full, so remove one first.' } };
  const made = await db.query(
    `INSERT INTO shop_calendar_day (entity_id, day, name, kind, every_year, added_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (entity_id, day, kind, lower(name)) DO NOTHING RETURNING ${COLUMNS}`,
    [entity, entry.date, entry.name, entry.kind, entry.every_year, actor || null]
  );
  if (made.rows[0]) {
    await note(db, entity, actor, made.rows[0], 'added');
    return { entry: made.rows[0], added: true };
  }
  return already((await same()).rows[0], entry);
}

async function addDay(withEntity, entity, body, actor) {
  const checked = checkEntry(body);
  if (!checked.entry) return { refused: checked };
  try {
    return await withEntity(entity, (db) => addIn(db, entity, checked.entry, actor));
  } catch (err) {
    if (err && err.code === NOT_KEPT) return { refused: NOT_READY };
    throw err;
  }
}

/** takes one day off the list and keeps who did it and what it was → true when there was such a day */
async function remove(withEntity, entity, id, actor) {
  try {
    return await withEntity(entity, async (db) => {
      const gone = await db.query(`DELETE FROM shop_calendar_day WHERE entity_id = $1 AND day_id = $2 RETURNING ${COLUMNS}`, [entity, id]);
      if (gone.rows[0]) await note(db, entity, actor, gone.rows[0], 'removed');
      return !!gone.rows[0];
    });
  } catch (err) {
    if (err && err.code === NOT_KEPT) return false;
    throw err;
  }
}

module.exports = { KINDS, MOST, checkEntry, list, addDay, remove };
