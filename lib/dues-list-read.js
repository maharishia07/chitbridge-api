// @stage tested
// @stage-note [CB ACCOUNTS] The customers-who-owe page: each customer's late amount and band, the tiles over all of them, and the last contact, promise and next step for one page.
'use strict';
/**
 * lib/dues-list-read.js — what GET /dues?list=1 adds. The figures are the rows' own follow_up bands (the ONE ageing); nothing is aged again here.
 *
 * OWNS      lateOf(row, asOf, currency) → { late_minor, days_late, late_band, not_due_minor } | null (no customer side) · withLate(rows, asOf, currency) · withDaysLate(rows, asOf, currency) · tilesOf(rows, currency) → band_totals
 *           · ofBand(rows, band) · nextStep(facts, today) · contactsOf(db, entity, rows, ctx) (ONE read each for the whole page) · page(entity, whole, wanted) · forRoute(req, entity, whole, wanted)
 * CALLED BY routes/books.js duesRoute · lib/books-dues read (addBillNos)
 * FLOW      the dues rows ──▶ late figures, tiles ──▶ the page's own parties get contacts, promise and next step
 * OWNER     cb-finance
 * RISK      money
 * CARD      16-finance/collections
 * ⚠️ A box's money and its count go by each BILL's own age (a customer can stand in two boxes); the late total counts each customer once; a party that is also a supplier counts its customer half.
 */
const moneyOps = require('./books-money-ops');
const Promises = require('./books-cashflow-promises');

const Late = require('./books-dues-late');
const Engines = require('./books-engines');

const BANDS = Late.PAGE_BANDS;
const QUIET_DAYS = 14; /* no contact for this long on a late customer: remind */

const dayCount = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
const customerHalf = (row) => (row.side === 'customer' ? row : row.side === 'both' && row.sides ? row.sides.customer : null);
const isMoney = (minor) => moneyOps.signMinor(minor, { blank: 'zero' }) > 0; /* blank zero: a row with no figure of this kind has nothing to show under it; no balance is worked out from the blank */

/** what is late for one row's customer side is the ONE overdue figure (books-dues-late: a bill due today is not late); the rest of the open bills is not due */
function lateOf(row, asOf, currency) {
  const half = customerHalf(row);
  if (!half || !half.follow_up) return null;
  const figures = half.follow_up,
    late_minor = Late.overdueOn(row, 'customer'),
    late = isMoney(late_minor),
    open_minor = Late.oneTotal(Engines.followKeys(), (key) => figures[key] || 0, currency),
    rest = moneyOps.diffMinor(open_minor, late_minor, currency);
  return {
    late_minor,
    days_late: late && half.oldest_due && half.oldest_due < asOf ? dayCount(half.oldest_due, asOf) : null,
    late_band: late ? Late.pageBandOf(figures.worst) : BANDS[0],
    not_due_minor: isMoney(rest) ? rest : 0,
    age_minor: Late.pageMoney(figures, currency) /* this customer's money in each age box, each bill by its own age */
  };
}
const withLate = (rows, asOf, currency) => rows.map((row) => Object.assign({}, row, lateOf(row, asOf, currency)));
/** the days of the oldest late bill on each row of a ?late= list, by the same count as the customers-who-owe page; no other figure of the row changes */
const withDaysLate = (rows, asOf, currency, late) =>
  rows.map((row) => Object.assign({}, row, { days_late: (lateOf(row, asOf, currency) || {}).days_late || null }, late && late !== 'any' ? { age_minor: Late.ageShare(row, late, currency) } : {}));

/** what opens behind a box: every customer with money of that age. A late age is Late.lateOnly's own rule (Risk & Compliance counts by it too); "not due" has no late name */
const LATE_AGE = { d0_30: 'up_to_30', d31_60: '31_60', over60: 'over_60' };
const ofBand = (rows, band) => {
  if (!band) return rows;
  if (LATE_AGE[band]) return Late.lateOnly(rows, LATE_AGE[band]);
  return rows.filter((row) => row.age_minor != null && isMoney(row.age_minor[band]));
};

/** the four tiles and what is late in all, over EVERY customer (never over one page). MONEY goes by each bill's own age (books-dues agedTotals, the figures How we are doing and Risk & Compliance show); a box COUNTS who opens behind it, the late total each customer once */
function tilesOf(rows, currency) {
  const aged = require('./books-dues').agedTotals(rows, ['debtors'], currency).customer;
  const money = Late.pageMoney(aged, currency);
  const behind = rows.filter((row) => !!row.late_band && row.late_band !== BANDS[0]);
  const tiles = {};
  BANDS.forEach((band) => {
    tiles[band] = { count: ofBand(rows, band).length, minor: money[band] };
  });
  tiles.late = { count: behind.length, minor: Late.oneTotal(behind, (row) => row.late_minor, currency) }; /* the list's foot and heading: every late customer, never the loaded rows */
  const several = Late.inSeveralAges(rows);
  if (several) tiles.late.several_ages = several;
  return tiles;
}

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

/** the items of the bills still owed, as the engine nets them (a paid bill's number is not shown on a row of what is owed) */
function ofOpenBills(items) {
  if (!items.length) return items;
  const owed = Engines.receivables().outstanding(items).by_ref;
  return items.filter((item) => owed[item.ref] && owed[item.ref].kind === 'bill' && moneyOps.signMinor(owed[item.ref].outstanding_minor) === 1);
}
/**
 * the items whose numbers the rows carry: ?list=1 asks the customers' (every bill, for the search); ?bill_nos= asks the OPEN bills, 'all' both sides,
 * 'customer' the customers' only (a seat that may not see supplier costs gets no supplier's number it did not get before)
 */
function numberedItems({ debtorItems, payableItems, asked }) {
  if (!asked) return debtorItems;
  return ofOpenBills(debtorItems).concat(asked === 'all' ? ofOpenBills(payableItems) : []);
}
/** each row gets the numbers of its bills (bill_nos), so the Bills list shows them and the page's one search box finds a bill too */
async function addBillNos(db, entity, rows, wanted) {
  const items = numberedItems(wanted),
    said = await require('./books-bill-ref').shownRefs(db, entity, items);
  (items || []).forEach((item) => {
    const row = rows.get(item.party) || rows.get(String(item.party)),
      number = said[String(item.ref)];
    if (!row || !number) return;
    row.bill_nos = row.bill_nos || [];
    if (!row.bill_nos.includes(number)) row.bill_nos.push(number);
  });
  if (wanted.asked === 'customer') cutNumbers(wanted.payableItems, rows);
}
/** a seat that may not see supplier costs keeps the answer's shape: the key is there on a row that has open supplier bills, with no number */
function cutNumbers(payableItems, rows) {
  ofOpenBills(payableItems).forEach((item) => {
    const row = rows.get(item.party) || rows.get(String(item.party));
    if (row && !row.bill_nos) row.bill_nos = null;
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
    return require('../db').withEntity(entity, async (db) => ({ pay_list: await require('./pay-list-read').read(db, entity, req.books, wanted.asOf, req.query) }));
  };
  /* tiles over a cut set would silently leave parties out: a reader whose rows are hidden gets none */
  return { rows: ofBand(rows, wanted.band), tiles: whole.cost_hidden ? null : tilesOf(rows, wanted.currency), contacts, payList };
}

/** who follows customers up: the owner and the shop's own accountant, never through a firm's grant */
const mayFollowUp = (req) => !req.acting_for_grant && require('./seat-abilities').mayDo('collections', req);

/** GET /dues's steps for ?list=1: whole.parties becomes the rows with their late figures, cut to the band asked (the totals beside the page stay the whole set's);
 * → { fill(answer) } which adds the tiles, the contacts of the answer's own page and the Payables rows. Without list=1 the answer comes back as it was. */
function forRoute(req, entity, whole, wanted) {
  if (req.query.list !== '1') return { fill: async (answer) => answer };
  const listed = page(entity, whole, Object.assign({ band: req.query.band }, wanted));
  whole.parties = listed.rows;
  const parties = async (cut) => (mayFollowUp(req) ? listed.contacts(cut) : cut); /* the auditor and a firm with a grant get no contact, promise or next step: the keys are not there */
  return { fill: async (answer) => Object.assign(answer, { band_totals: listed.tiles, parties: await parties(answer.parties) }, await listed.payList(req)) };
}

/** a ?late= list carries each row's days late; any other list stays as it is */
const daysForLate = (rows, asOf, currency, late) => (late ? withDaysLate(rows, asOf, currency, late) : rows);

module.exports = { daysForLate, BANDS, lateOf, withLate, tilesOf, ofBand, nextStep, contactsOf, addBillNos, page, forRoute, withDaysLate };
