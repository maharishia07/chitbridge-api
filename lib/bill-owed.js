'use strict';
/**
 * bill-owed.js — the JOIN of my bill chits to the books' per-bill owed, and the verdict "is this bill still on the list" (nothing is netted here)
 * OWNER     cb-finance
 * RISK      money
 * OWNS      the join of my bill chits to the books' per-bill owed (nothing is computed here): Unpaid bills, the folder door count and the bill step read what lib/books-party-bills.owedRows says
 * CALLED BY lib/bill-steps.js (facts, lifecycle)
 * FLOW      chit ids ──▶ the party_item rows that hold them (ref = against_ref = chit id) ──▶ ALL that party's items on that control account (one read) ──▶ books-party-bills.owedRowsOfItems ──▶ owed per chit
 * CARD      16-finance/collections-and-dues
 */
/**
 * REQ-UNPAID-BILLS (docs #181), FABLE-1130-6.
 * ⭐ A BILL IS ON "UNPAID BILLS" WHEN THE BOOKS SAY IT IS OWED, NOT WHEN ITS CHIT STEP IS OPEN. The step (Received → Goods checked → Accepted → Closed) is a goods-and-acceptance
 * fact; payment never closed a received bill, and an accepted bill with the goods in closed with money still owed.
 * ⭐ ONE READER: the owed of a bill is lib/books-party-bills.owedRows (billRow, the netted open bills, REQ-PAYABLES T9). This file only finds which party holds a chit and hands that party's items to it;
 * it never nets, builds a row or reads a bill's owed any other way (the guard in tests/unpaid-bills-one-reader.test.cjs fails if it starts to).
 * The netting is per PARTY (a return journal with no chit link counts), so a per-chit SQL sum would be wrong (548.00 for 218.00).
 */
const Engines = require('./books-engines');
const PartyBills = require('./books-party-bills');
const Store = require('./books-store');
const { withEntity } = require('../db');
const MoneyOps = require('./books-money-ops');
const CLOCK = require('./shop-clock');

/**
 * verdict(facts, side, step) → { open, paid, ...the per-bill figures, waiting_to_post } — is this bill still on the list, from the books' own owed (REQ-UNPAID-BILLS, FABLE-1130-6): a bill the books hold is open while it is owed; a received bill the books do not hold yet is
 * off the list and waiting to post; with no books the step decides, as before. `books` is the per-bill figures the page reads, decided here so no screen compares or sums.
 */
function verdict(facts, side, step) {
  const booksFact = facts.books && facts.books.on ? facts.books : null;
  const held = booksFact && booksFact.in_books ? booksFact.in_books : null;
  return Object.assign({ open: openOf(held, booksFact, side, step), paid: held ? held.owed_minor <= 0 : !!(facts.money && facts.money.settled) }, figuresOf(held), {
    waiting_to_post: !!(booksFact && !held && side === 'received' && step !== 'closed')
  });
}
/** factOf(read result, chit id) → { on, in_books } for lifecycle, or undefined when the books were not read */
function factOf(booksRead, chitId) {
  return booksRead ? { on: booksRead.on, in_books: booksRead.byChit.get(chitId) || null } : undefined;
}
/** a bill the books hold is open while it is owed; a received bill the books do not hold yet is off the list; with no books the step decides */
function openOf(held, booksFact, side, step) {
  if (held) return held.owed_minor > 0;
  return booksFact && side === 'received' ? false : step !== 'closed';
}
/** the per-bill figures the page reads, decided here so no screen compares or sums them (null when the books do not hold the bill) */
function figuresOf(held) {
  if (!held) return { owed_minor: null, of_minor: null, part_paid: false, bill_date: null, party_id: null, party_uncovered_minor: null, from_account_minor: null };
  return {
    owed_minor: held.owed_minor,
    of_minor: held.amount_minor,
    part_paid: held.owed_minor > 0 && held.amount_minor > held.owed_minor && held.status !== 'unpaid' /* the page shows "of <face>" on this flag and compares nothing (STEERING §3 r14); money on account counted against the bill is not a payment on it */,
    from_account_minor: held.from_account_minor || 0,
    bill_date: held.date,
    party_id: held.party_id,
    party_uncovered_minor: held.party_uncovered_minor /* what the books owe this party beyond its open chits: "In your books" carries it */
  };
}

/** noteGroup(byChit, party, billRows, asked, currency): one party's bill rows into the chit map, each with what the books owe that party beyond the open chits asked for (whole minor units through MoneyOps) */
function noteGroup(byChit, party, billRows, asked, currency) {
  const open = billRows.filter((bill) => bill.owed_minor > 0);
  const chitOwed = MoneyOps.sumMinor(open.filter((bill) => asked.has(String(bill.against_ref))), currency, (bill) => bill.owed_minor);
  const uncovered = Math.max(0, MoneyOps.diffMinor(MoneyOps.sumMinor(open, currency, (bill) => bill.owed_minor), chitOwed, currency));
  billRows.forEach((bill) =>
    byChit.set(String(bill.against_ref), { owed_minor: bill.owed_minor, amount_minor: bill.amount_minor, date: bill.date, party_id: party, party_uncovered_minor: uncovered, from_account_minor: bill.from_account_minor, status: bill.status })
  );
}

/**
 * read(db, entity_id, chitIds, asOf?) → { on, byChit: Map(chit_id → { owed_minor, amount_minor, date, party_id, party_uncovered_minor }) }
 * on = the shop keeps books at all (a party_item exists): with none, the caller keeps the chit step. A chit with no party_item (an unaccepted received bill) is simply absent.
 * asOf = the SHOP's day (the books' own zone: the shop's zone setting, else the country's), never the server's.
 * party_uncovered_minor = what the books owe that party on bills beyond the open chits asked for: > 0 means "In your books" carries the rest (a moved-in bill with no chit). Decided HERE, once, so the page sums nothing.
 */
async function read(db, entityId, chitIds, asOf) {
  const out = { on: false, byChit: new Map() };
  if (!chitIds || !chitIds.length) return out;
  const anyItem = await db.query(`SELECT 1 FROM party_item WHERE entity_id = $1 LIMIT 1`, [entityId]);
  out.on = anyItem.rows.length > 0;
  if (!out.on) return out;
  const holders = await db.query(
    `SELECT DISTINCT i.ref, i.party_id, i.account_id
       FROM party_item i
      WHERE i.entity_id = $1 AND i.ref = i.against_ref AND i.ref_kind = 'bill' AND i.ref = ANY($2::text[])`,
    [entityId, chitIds.map(String)]
  );
  if (!holders.rows.length) return out;
  const setting = await Store.setting(db, entityId);
  const shopDay = asOf || CLOCK.today({ country: setting && setting.country, timezone: setting && setting.timezone });
  const currency = setting && setting.functional_currency; /* the shop's books currency (always set): only the whole-minor operators need it */
  const parties = [...new Set(holders.rows.map((row) => String(row.party_id)))];
  const inAccounts = new Set(holders.rows.map((row) => String(row.account_id)));
  const rows = await Store.items(db, entityId, parties, null);
  /* one reader call per (party, control account): the netting never crosses a party or a side */
  const groups = new Map();
  rows
    .filter((row) => inAccounts.has(String(row.account_id)))
    .forEach((row) => {
      const key = row.party_id + '|' + row.account_id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(Engines.itemOf(row));
    });
  const asked = new Set(holders.rows.map((row) => String(row.ref)));
  groups.forEach((list, key) => noteGroup(out.byChit, key.split('|')[0], PartyBills.owedRowsOfItems(list, shopDay), asked, currency));
  return out;
}

/** readOwn(entityId, chitIds) → read() inside the shop's own transaction (withEntity: the one handle) */
const readOwn = (entityId, chitIds) => withEntity(entityId, (db) => read(db, entityId, chitIds));

/**
 * settledOf(firstMoney, held, post) → { settled: true, at } | null — is nothing left on this bill (the Bills folder's `money.settled`, and so `owed`). The books' per-bill owed decides when they hold the bill
 * (net of a receipt left on account, ONE-FIGURE drift 8); the per-chit SUM of party_item (`firstMoney`: bill_minor, open_minor, at) is the fallback for a bill the books do not hold; a bill posted with no money row was paid at the counter.
 */
function settledOf(firstMoney, held, post) {
  if (!firstMoney || firstMoney.bill_minor == null || Number(firstMoney.bill_minor) === 0) return post ? { settled: true, at: post.at } : null;
  const nothingLeft = held ? held.owed_minor <= 0 : Math.sign(Number(firstMoney.bill_minor)) * Number(firstMoney.open_minor) <= 0;
  return nothingLeft ? { settled: true, at: firstMoney.at } : null;
}

module.exports = { read, readOwn, verdict, factOf, settledOf };
