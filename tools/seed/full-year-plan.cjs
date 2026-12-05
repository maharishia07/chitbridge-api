/**
 * tools/seed/full-year-plan.cjs — THE PLAN OF ONE FULL FINANCIAL YEAR OF A CAFE (AU or NZ): every day's takings, the suppliers' bills and payments, the customers' invoices
 * and receipts, wages, rent, power, phone, a loan, drawings, capital, the bank's weekly moves. Pure: the same seed gives the same year; nothing here touches a database.
 * OWNS      plan(country, seed) → { cfg, days: [{ day, open, cash, card, bills[], invoices[], pays[], receipts[], events[] }], suppliers, customers, expect }.
 * CALLED BY tools/seed/full-year.cjs (the loader, through the api's own doors) · tests/full-year-plan.test.cjs
 * FLOW      cfg(country) ──▶ one pass over the year's days (rng from tools/sim-plan.cjs) ──▶ day rows in posting order ──▶ expect (the counts a read-back must find)
 * CARD      qa/sim-load
 * Money: whole cents (integers) in the plan; the loader turns them into the doors' major amounts. Dates are the shop's own days (YYYY-MM-DD).
 * Only what the PACK does not say lives here (the shop's name words, the rent, the staff bill); rate, currency and year come from the pack when the loader reads it.
 */
'use strict';
const { rng, dayAdd } = require('../sim-plan.cjs');

/** the two cafes: the year, the tax rate (the pack's standard), the typed figures. Cents. */
const CAFES = {
  AU: { fyStart: '2025-07-01', fyEnd: '2026-06-30', rate: 10, offset: '+10:00', zone: 'Australia/Sydney', phone: '0412345678', address: '12 Market Street, Parramatta NSW 2150', period: 'quarterly', superPct: 12 },
  NZ: { fyStart: '2025-04-01', fyEnd: '2026-03-31', rate: 15, offset: '+12:00', zone: 'Pacific/Auckland', phone: '0211234567', address: '14 Queen Street, Auckland 1010', period: '2-monthly-A', superPct: 0 }
};
/** the café's shelf: name · unit price in cents (tax-inclusive) */
const MENU = [['Flat white', 480], ['Long black', 450], ['Cappuccino', 480], ['Iced latte', 580], ['Chai latte', 520], ['Toasted sandwich', 1150], ['Bacon and egg roll', 1250], ['Smashed avo on toast', 1850], ['Muffin', 480], ['Banana bread slice', 520], ['Fruit juice', 650], ['Granola bowl', 1450]];
/** suppliers: name, class of goods, every how many days, usual bill (ex tax, cents), pays every 14 days unless it stops */
const SUPPLIERS = [
  { name: 'Northside Coffee Roasters', every: 7, base: 115000, paid: true },
  { name: 'Valley Dairy Co', every: 3, base: 42000, paid: true },
  { name: 'Corner Bakehouse', every: 2, base: 31000, paid: true },
  { name: 'Fresh Produce Direct', every: 7, base: 52000, paid: true },
  { name: 'GreenPack Packaging', every: 28, base: 64000, paid: true },
  { name: 'CleanCo Supplies', every: 28, base: 31000, paid: 'stops' } /* its payments stop after month 5: the overdue supplier */
];
/** customers on credit: name, terms in days, who stops paying */
const CUSTOMERS = [
  { name: 'Harbourview Legal', terms: 14, stops: true }, { name: 'Brightside Dental', terms: 30 }, { name: 'Eastgate Accountants', terms: 14 },
  { name: 'Parkside Primary School', terms: 30 }, { name: 'Summit Real Estate', terms: 14 }, { name: 'Riverside Fitness', terms: 30 },
  { name: 'Lakeshore Medical', terms: 30 }, { name: 'Oakwood Co-working', terms: 14 }
];
const HOLIDAYS = ['12-25', '01-01', '12-26'];

const cents = (value) => Math.round(value);
/** the day of the week (0 Sunday) of a plain day */
const weekday = (day) => new Date(day + 'T00:00:00Z').getUTCDay();
/** the tax in a tax-inclusive total at a rate */
const taxIn = (gross, rate) => cents((gross * rate) / (100 + rate));
/** the plain days of the year, first to last */
function daysOf(first, last) {
  const out = [];
  for (let day = first; day <= last; day = dayAdd(day, 1)) out.push(day);
  return out;
}
/** the day's gross takings in cents: weekday shape, a summer lift, noise */
function takingsOf(day, rnd) {
  const base = [2050, 1500, 1550, 1600, 1650, 1900, 2350][weekday(day)] * 100;
  const month = Number(day.slice(5, 7));
  const season = 1 + 0.06 * Math.sin(((month - 1) / 12) * 2 * Math.PI);
  return cents(base * season * (0.88 + rnd() * 0.24));
}
/** one bill's lines: five menu items sized so the lines add up near the target (cents, tax-inclusive) → [{ name, qty, price }] */
function linesFor(target, rnd) {
  const picks = [], pool = MENU.slice();
  while (picks.length < 5) picks.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  return picks.map(([name, price]) => ({ name, price, qty: Math.max(1, Math.round(target / 5 / price)) }));
}
const linesTotal = (lines) => lines.reduce((sum, line) => sum + line.qty * line.price, 0);

/** the supplier bills of one day (ex tax cents) */
function billsOn(day, index, rnd) {
  const out = [];
  SUPPLIERS.forEach((supplier, s) => {
    if ((index + s * 3) % supplier.every !== 0) return;
    out.push({ s, taxable: Math.round((supplier.base * (0.85 + rnd() * 0.3)) / 100) * 100 /* whole dollars: the tax is exact cents */, ref: 'INV-' + (1000 + s * 100) + '-' + day.slice(2).replace(/-/g, '') });
  });
  return out;
}
/** the customer invoices of one day: about four a week → [{ c, lines, total }] */
function invoicesOn(day, rnd) {
  if (weekday(day) === 0 || rnd() > 0.58) return [];
  const c = Math.floor(rnd() * CUSTOMERS.length);
  const lines = [{ name: 'Catering platter', price: 6500, qty: 2 + Math.floor(rnd() * 8) }, { name: 'Coffee and tea service', price: 1800, qty: 4 + Math.floor(rnd() * 12) }];
  return [{ c, lines, total: linesTotal(lines), no: 'CI-' + day.slice(2).replace(/-/g, '') }];
}
/** the fixed monthly and fortnightly money events of a day (amounts in whole currency units, gross) */
function fixedOn(day, cfg, loan, lastDay) {
  const out = [], dom = day.slice(8), month = Number(day.slice(5, 7));
  const quarterEnd = [3, 6, 9, 12].includes(month) && dom === '28';
  if (dom === '01') out.push({ kind: 'expense', class: 'rent', amount: 4840 + (cfg.rate === 15 ? 220 : 0), from: 'bank', tax: cfg.rate, name: 'rent' });
  if (dom === '08') out.push({ kind: 'expense', class: 'electricity', amount: 640 + (month % 4) * 45, from: 'bank', tax: cfg.rate, name: 'power' });
  if (dom === '12') out.push({ kind: 'expense', class: 'telephone', amount: 189, from: 'bank', tax: cfg.rate, name: 'phone' });
  if (dom === '20') out.push({ kind: 'expense', class: 'bank_charges', amount: 285 + (month % 3) * 20, from: 'bank', tax: 0, name: 'merchant fees' });
  if (quarterEnd) out.push({ kind: 'expense', class: 'insurance', amount: 1320, from: 'bank', tax: cfg.rate, name: 'insurance' });
  if (dom === '15') out.push({ kind: 'drawings', amount: 4500, from: 'bank', name: 'owner drawings' });
  if (dom === loan.day && day >= loan.first && day <= lastDay) out.push(loan.emi(day));
  return out;
}
/** the loan: taken on one day, repaid monthly (a flat principal, interest on what is left) → { day, first, emi(day), amount } */
function loanPlan(cfg) {
  const taken = dayAdd(cfg.fyStart, 40), amount = 6000000, monthly = 100000;
  let left = amount;
  return {
    day: taken.slice(8), first: dayAdd(taken, 30), taken, amount,
    emi(day) {
      const interest = cents((left * 0.075) / 12);
      left -= monthly;
      return { kind: 'loan_emi', principal: monthly, interest, from: 'bank', ref: 'EMI-' + day.slice(0, 7), name: 'loan repayment' };
    }
  };
}
/** one fortnight's pay on a Friday: gross wages, and super on top (AU) */
function payOn(day, cfg, index) {
  if (weekday(day) !== 5 || Math.floor(index / 7) % 2 !== 0) return [];
  const out = [{ kind: 'expense', class: 'wages', amount: 7800, from: 'bank', tax: 0, name: 'wages' }];
  if (cfg.superPct) out.push({ kind: 'expense', class: 'superannuation', amount: cents((780000 * cfg.superPct) / 100) / 100, from: 'bank', tax: 0, name: 'super' });
  return out;
}

/** the plan: { cfg, days, last, suppliers, customers, loan, expect }; endDay (optional) runs the plan on past the financial year's end (the same seed: the first year is the same days) */
function plan(country, seed, endDay) {
  const cfg = CAFES[country];
  if (!cfg) throw new Error('full-year plan: country ' + country + ' is not AU or NZ');
  const rnd = rng(Number(seed) || 11), loan = loanPlan(cfg), last = endDay || cfg.fyEnd, all = daysOf(cfg.fyStart, last);
  const days = all.map((day, index) => {
    const open = !HOLIDAYS.includes(day.slice(5)) && !(country === 'AU' && day === '2026-04-03') && !(country === 'NZ' && day === '2026-04-03');
    const row = { day, index, open, cash: 0, card: 0, cashLines: null, cardLines: null, bills: [], invoices: [], petty: [], events: [] };
    if (open) {
      const gross = takingsOf(day, rnd), cardShare = 0.58 + rnd() * 0.12;
      row.cashLines = linesFor(cents(gross * (1 - cardShare)), rnd);
      row.cardLines = linesFor(cents(gross * cardShare), rnd);
      row.cash = linesTotal(row.cashLines);
      row.card = linesTotal(row.cardLines);
      row.bills = billsOn(day, index, rnd);
      row.invoices = invoicesOn(day, rnd);
      if (rnd() < 0.45) row.petty.push({ amount: 1200 + Math.floor(rnd() * 5000), class: ['sundry_expense', 'transport', 'repairs', 'sundry_expense'][Math.floor(rnd() * 4)] });
    }
    row.events = fixedOn(day, cfg, loan, last).concat(payOn(day, cfg, index));
    if (day === loan.taken) row.events.push({ kind: 'loan', amount: loan.amount, ref: 'LOAN-001', lender: country === 'AU' ? 'Metro Business Bank' : 'Kauri Business Bank', name: 'loan taken' });
    if (day === dayAdd(cfg.fyStart, 150)) row.events.push({ kind: 'capital', amount: 20000, name: 'owner capital' });
    if (day === dayAdd(cfg.fyStart, 270)) row.events.push({ kind: 'drawings', amount: 8000, from: 'bank', name: 'owner drawings (holiday)' });
    return row;
  });
  settle(days, cfg);
  return { cfg, days, last, suppliers: SUPPLIERS, customers: CUSTOMERS, loan, menu: MENU, expect: expectOf(days) };
}
/** a supplier bill's gross (cents): the taxable plus its tax at the rate */
const grossOf = (bill, rate) => bill.taxable + cents((bill.taxable * rate) / 100);
/**
 * who pays what, when: every 14 days a supplier is paid its bills at least 14 days old (CleanCo stops paying after day 150 so its later bills go overdue);
 * a customer pays each invoice after its terms (Harbourview Legal stops after day 120); what is not yet due stays open. Adds row.pays and row.receipts (cents).
 */
function settle(days, cfg) {
  const owed = SUPPLIERS.map(() => []), due = CUSTOMERS.map(() => []);
  days.forEach((row, at) => {
    row.pays = [];
    row.receipts = [];
    row.bills.forEach((bill) => owed[bill.s].push({ day: row.day, cents: grossOf(bill, cfg.rate) }));
    row.invoices.forEach((inv) => due[inv.c].push({ day: row.day, cents: inv.total }));
    SUPPLIERS.forEach((supplier, s) => {
      if (at % 14 !== 13 || (supplier.paid === 'stops' && at > 150)) return;
      const ready = owed[s].filter((b) => dayAdd(b.day, 14) <= row.day);
      if (!ready.length) return;
      owed[s] = owed[s].filter((b) => !ready.includes(b));
      row.pays.push({ s, cents: ready.reduce((n, b) => n + b.cents, 0) });
    });
    CUSTOMERS.forEach((customer, c) => {
      const ready = due[c].filter((i) => dayAdd(i.day, customer.terms) <= row.day);
      if (!ready.length || (customer.stops && at > 120)) return;
      due[c] = due[c].filter((i) => !ready.includes(i));
      row.receipts.push({ c, cents: ready.reduce((n, i) => n + i.cents, 0) });
    });
  });
}
/** the counts the loader must find again: walk-in days, supplier bills, invoices, and the sales total in cents */
function expectOf(days) {
  const open = days.filter((d) => d.open);
  return {
    openDays: open.length,
    supplierBills: days.reduce((n, d) => n + d.bills.length, 0),
    invoices: days.reduce((n, d) => n + d.invoices.length, 0),
    takings: open.reduce((n, d) => n + d.cash + d.card, 0),
    invoiced: days.reduce((n, d) => n + d.invoices.reduce((m, i) => m + i.total, 0), 0)
  };
}
module.exports = { plan, CAFES, MENU, SUPPLIERS, CUSTOMERS, taxIn, linesTotal, weekday };
