// @stage tested
// @stage-note [CB ACCOUNTS] The customers-who-owe page: each customer's late amount and band, the tiles over all of them, and the last contact, promise and next step for one page.
'use strict';
/**
 * lib/dues-list-read.js — what GET /dues?list=1 adds. The figures are the rows' own follow_up bands (the ONE ageing); nothing is aged again here.
 *
 * OWNS      lateOf(row, asOf, currency) → { late_minor, days_late, late_band, not_due_minor } | null (no customer side) · withLate(rows, asOf, currency) · tilesOf(rows, currency) → band_totals
 *           · ofBand(rows, band) · nextStep(facts, today) · contactsOf(db, entity, rows, ctx) (ONE read each for the whole page) · page(entity, whole, wanted) · forRoute(req, entity, whole, wanted)
 * CALLED BY routes/books.js duesRoute · lib/books-dues read (addBillNos)
 * FLOW      the dues rows ──▶ late figures, tiles ──▶ the page's own parties get contacts, promise and next step
 * OWNER     cb-finance
 * RISK      money
 * CARD      16-finance/collections
 * ⚠️ A customer counts ONCE, in the band of the oldest late bill, with the whole of what is late; a party that is also a supplier counts its customer half.
 */
const moneyOps = require('./books-money-ops');
const Promises = require('./books-cashflow-promises');

const BANDS = ['not_due', 'd0_30', 'd31_60', 'over60'];
const LATE_KEYS = ['d0_30', 'd31_60', 'd61_90', 'd90_plus'];
const QUIET_DAYS = 14; /* no contact for this long on a late customer: remind */
const BAND_OF_WORST = { d0_30: 'd0_30', d31_60: 'd31_60', d61_90: 'over60', d90_plus: 'over60' };

const dayCount = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
const customerHalf = (row) => (row.side === 'customer' ? row : row.side === 'both' && row.sides ? row.sides.customer : null);

/** what is late for one row's customer side; a bill due today is not late */
function lateOf(row, asOf, currency) {
  const half = customerHalf(row);
  if (!half || !half.follow_up) return null;
  const figures = half.follow_up,
    days = half.oldest_due && half.oldest_due < asOf ? dayCount(half.oldest_due, asOf) : 0,
    late = days > 0 && !!figures.worst;
  return {
    late_minor: late ? moneyOps.sumMinor(LATE_KEYS, currency, (key) => figures[key] || 0) : 0,
    days_late: late ? days : null,
    late_band: late ? BAND_OF_WORST[figures.worst] : 'not_due',
    not_due_minor: figures.not_due || 0
  };
}
const withLate = (rows, asOf, currency) => rows.map((row) => Object.assign({}, row, lateOf(row, asOf, currency)));
/** the days of the oldest late bill on each row of a ?late= list, by the same count as the customers-who-owe page; no other figure of the row changes */
const withDaysLate = (rows, asOf, currency) => rows.map((row) => Object.assign({}, row, { days_late: (lateOf(row, asOf, currency) || {}).days_late || null }));
const owes = (row) => !!row.late_band && moneyOps.signMinor(customerHalf(row).balance_minor, { blank: 'zero' }) > 0; /* a party with a late band and no customer balance figure owes nothing here */

/** the four tiles and what is late in all, over EVERY customer who owes (never over one page): the three late ones add up to what is late in all */
function tilesOf(rows, currency) {
  const mine = rows.filter(owes);
  const tiles = {};
  BANDS.forEach((band) => {
    const here = mine.filter((row) => row.late_band === band);
    tiles[band] = {
      count: here.length,
      minor: band === 'not_due' ? moneyOps.sumMinor(mine, currency, (row) => row.not_due_minor) : moneyOps.sumMinor(here, currency, (row) => row.late_minor)
    };
  });
  const behind = mine.filter((row) => row.late_band !== 'not_due');
  tiles.late = { count: behind.length, minor: moneyOps.sumMinor(behind, currency, (row) => row.late_minor) }; /* the list's foot and heading: every late customer, never the loaded rows */
  return tiles;
}
const ofBand = (rows, band) => (band ? rows.filter((row) => owes(row) && row.late_band === band) : rows);

/** the next step by plain rules: a promise still ahead = wait · a promise passed with money still late = call · late and quiet for 14 days = remind · otherwise nothing */
function nextStep(facts, today) {
  const { days_late, promise, last_day } = facts;
  if (promise && promise.day >= today) return { step: 'wait', day: promise.day };
  if (!days_late) return null;
  if (promise) return { step: 'call' };
  if (!last_day || dayCount(last_day, today) >= QUIET_DAYS) return { step: 'remind' };
  return null;
}

/** the newest contact per party of this page, one read ([] before b276) */
async function lastContacts(db, entity, ids) {
  const followups = require('./crm-followups');
  if (!ids.length || !(await followups.migrated(db))) return [];
  const found = await db.query(
    `SELECT DISTINCT ON (party_id) party_id, kind, at FROM party_interaction WHERE owner_entity_id = $1 AND party_id = ANY($2::uuid[]) ORDER BY party_id, at DESC`,
    [entity, ids]
  );
  return found.rows;
}

/** → the page's rows with last_contact { kind, day } · promise { day, amount_minor } · next_step. ctx: { asOf, currency, zone } */
async function contactsOf(db, entity, rows, ctx) {
  const { dayOf } = require('./books-hooks');
  const contacts = new Map(
    (await lastContacts(db, entity, rows.map((row) => row.party_id))).map((item) => [String(item.party_id), { kind: item.kind, day: dayOf(item.at, ctx.zone) }])
  );
  const promises = new Map();
  (await Promises.read(db, entity, ctx.currency)).forEach((item) => {
    const held = promises.get(String(item.party_id));
    if (!held || item.due_day > held.day) promises.set(String(item.party_id), { day: item.due_day, amount_minor: item.amount_minor }); /* the latest promised day is the one in force */
  });
  return rows.map((row) => {
    const last = contacts.get(String(row.party_id)) || null,
      promise = promises.get(String(row.party_id)) || null;
    return Object.assign({}, row, { last_contact: last, promise, next_step: nextStep({ days_late: row.days_late, promise, last_day: last && last.day }, ctx.asOf) });
  });
}

/** each customer row gets the numbers of its open bills (bill_nos), so the page's one search box finds a bill too */
async function addBillNos(db, entity, rows, items) {
  const said = await require('./books-bill-ref').shownRefs(db, entity, items);
  (items || []).forEach((item) => {
    const row = rows.get(item.party) || rows.get(String(item.party)),
      number = said[String(item.ref)];
    if (!row || !number) return;
    row.bill_nos = row.bill_nos || [];
    if (!row.bill_nos.includes(number)) row.bill_nos.push(number);
  });
}

/** the route's one call: { rows (every party with its late figures, cut to the band asked), tiles (over all), contacts(pageRows) }. wanted: { asOf, currency, band } */
function page(entity, whole, wanted) {
  const rows = withLate(whole.parties, wanted.asOf, wanted.currency);
  const contacts = (cut) =>
    require('../db').withEntity(entity, async (db) =>
      contactsOf(db, entity, cut, { asOf: wanted.asOf, currency: wanted.currency, zone: await require('./crm-followups').zoneOfShop(db, entity) })
    );
  /* the Payables page's bill rows and cash figure: only for a seat that may see what the shop owes; a cost-blind seat is told the money is hidden and nothing is read for it */
  const payList = async (req) => {
    if (req.query.side === 'customer' || !require('./seat-abilities').mayDo('collections', req)) return {};
    if (await require('./cost').isCostBlind(req, entity)) return { cost_hidden: true };
    return require('../db').withEntity(entity, async (db) => ({ pay_list: await require('./pay-list-read').read(db, entity, req.books, wanted.asOf) }));
  };
  return { rows: ofBand(rows, wanted.band), tiles: tilesOf(rows, wanted.currency), contacts, payList };
}

/** GET /dues's steps for ?list=1: whole.parties becomes the rows with their late figures, cut to the band asked (the totals beside the page stay the whole set's);
 * → { fill(answer) } which adds the tiles, the contacts of the answer's own page and the Payables rows. Without list=1 the answer comes back as it was. */
function forRoute(req, entity, whole, wanted) {
  if (req.query.list !== '1') return { fill: async (answer) => answer };
  const listed = page(entity, whole, Object.assign({ band: req.query.band }, wanted));
  whole.parties = listed.rows;
  return { fill: async (answer) => Object.assign(answer, { band_totals: listed.tiles, parties: await listed.contacts(answer.parties) }, await listed.payList(req)) };
}

module.exports = { BANDS, lateOf, withLate, tilesOf, ofBand, nextStep, contactsOf, addBillNos, page, forRoute, withDaysLate };
