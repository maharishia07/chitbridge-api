/**
 * tools/seed/full-year.cjs — ONE CAFE, ONE WHOLE FINANCIAL YEAR, THROUGH THE API'S OWN DOORS (AU or NZ; the walk's "fully loaded shop").
 * OWNS      the loader: sign the shop in, set up the country, open the books, then post tools/seed/full-year-plan.cjs's year day by day with the shop clock on that day; month-end bank statements,
 *           one GST return closed, an auditor firm with its questions, and a read-back that must balance. Nothing is written by SQL (reads only).
 * CALLED BY by hand, on a SIT box (tools/seed/full-year.sh) · never the laptop's stack for a walk (it is a loader for ANY local or SIT database that localOnly accepts)
 * FLOW      args ──▶ localOnly (a docker service name or localhost) ──▶ api in this process (tools/sim-load-api.cjs) ──▶ shop · country setup · books on · opening · parties · shelf
 *           ──▶ per day: bills (chits/send) · day summary chit · supplier bills · invoices · events batch · payments ──▶ month end: bank statement ──▶ the first return closed ──▶ firm + questions ──▶ read-back
 * CARD      qa/sim-load
 *   node tools/seed/full-year.cjs --db <owner url> --api-db <cb_app url> --country AU|NZ --shop <8-20 letters/digits> --name "Shop name" [--seed 11] [--firm <handle>] [--dry]
 * Reuse: tools/sim-load-api.cjs (the api in-process, the clock, the hook drain) · tools/sim-load.cjs localOnly · tools/seed/seed-e.cjs firmPhase (the firm's edge, grants and marks) · tools/sim-plan.cjs rng.
 * ⚠️ LOCAL / SIT ONLY. Add-only: a shop that already holds this year is left alone ("already loaded").
 */
'use strict';
const path = require('path');
const API = path.join(__dirname, '..', '..');
const Plan = require('./full-year-plan.cjs');
const { dayAdd } = require('../sim-plan.cjs');

const arg = (name, fallback) => {
  const at = process.argv.indexOf('--' + name);
  return at > 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback;
};
const COUNTRY = String(arg('country', 'AU')).toUpperCase(), SHOP = String(arg('shop', '')).toLowerCase(), SEED = Number(arg('seed', 11));
const NAME = String(arg('name', 'Demo Cafe')).replace(/( - demo)?$/, ' - demo');
const TO = arg('to', ''), CONTINUE = process.argv.includes('--continue'); /* --to <day>: run the plan on to that day · --continue: the shop exists, post only what comes after its financial year */
const DB = arg('db', ''), API_DB = arg('api-db', DB), FIRM = arg('firm', ''), DRY = process.argv.includes('--dry');
const MAIL = process.env.SEED_MAIL_DOMAIN || 'test.chitbridge', CODE_RAW = process.env.TESTER_CODE || process.env.DEV_OTP || '123456';
/** the sign-in code: a tester code may carry a {yymmdd}/{yyyymmdd} slot the api fills with the SHOP CLOCK's day (lib/dev-otp), and the loader's clock is back-dated, so it is filled the same way */
const codeNow = () => {
  const clock = require(path.join(API, 'lib', 'shop-clock')), day = clock.bizDay(clock.nowMs(), process.env.TESTER_CODE_TZ || 'Asia/Kolkata');
  return CODE_RAW.replace(/{(yymmdd|yyyymmdd)}/, (_, form) => (form === 'yymmdd' ? day.slice(2) : day).replace(/-/g, ''));
};
const say = (text) => console.log('  · ' + text);
const refuse = (text) => { console.error('\n  REFUSED: ' + text + '\n'); process.exit(3); };

/** a valid sample tax number for the pack: scan from a prefix until the pack's own check says yes (an ABN or an IRD number) */
function taxNumberFor(pack, prefix, width, skip) {
  let found = 0;
  for (let n = 0; n < 100000; n++) {
    const text = prefix + String(n).padStart(width - prefix.length, '0');
    if (pack.taxId.check(text).ok && found++ >= (skip || 0)) return text;
  }
  return null;
}
const major = (c) => Math.round(c) / 100;

async function main() {
  const sim = require('../sim-load.cjs'); /* required (not run): localOnly */
  if (!DRY && !DB) refuse('say the database: --db postgres://…');
  if (!DRY && !sim.localOnly(DB).ok) refuse(sim.localOnly(DB).why);
  if (!/^[a-z][a-z0-9]{7,19}$/.test(SHOP) && !DRY) refuse('--shop is 8–20 lowercase letters or digits');
  const P = Plan.plan(COUNTRY, SEED, TO || undefined), cfg = P.cfg;
  if (DRY) return console.log(JSON.stringify({ country: COUNTRY, fy: cfg.fyStart + '..' + cfg.fyEnd, expect: P.expect }, null, 1));
  const h = await start();
  await h.run(P);
}

/** the api, the clock, the pool: everything a run needs, read once */
async function start() {
  const { create } = require('../sim-load-api.cjs');
  const door = create({ API, API_DB, LOGIN_CODE: CODE_RAW, stopWith: refuse });
  await door.startApi();
  door.trackHooks();
  const { Pool } = require(path.join(API, 'node_modules', 'pg'));
  const pool = new Pool({ connectionString: DB, max: 2 });
  pool.on('connect', (client) => client.query("SET TimeZone = 'UTC'"));
  require('../../lib/tax-packs');
  const pack = require(path.join(API, 'lib', 'regulation')).packFor(COUNTRY);
  return { door, pool, pack, run: (P) => run({ door, pool, pack, P }) };
}

async function run(x) {
  const { door, pool, pack, P } = x, cfg = P.cfg;
  const CLOCK = require(path.join(API, 'lib', 'shop-clock'));
  const at = (day, hh, mm) => day + 'T' + String(hh).padStart(2, '0') + ':' + String(mm || 0).padStart(2, '0') + ':00' + cfg.offset;
  const sql = (text, params) => pool.query(text, params);
  const email = SHOP + '@' + MAIL;
  CLOCK.set(at(cfg.fyStart, 8, 0));
  const found = (await sql(`SELECT identity_id FROM identities WHERE LOWER(user_id) = $1`, [SHOP])).rows[0];
  if (CONTINUE) return resume(x, { at, email, sql, CLOCK });
  if (found && (await sql(`SELECT 1 FROM journal_entry WHERE entity_id = $1 AND source_ref LIKE 'opening:fullyear/%' LIMIT 1`, [found.identity_id])).rows.length) {
    say(SHOP + ' already holds its full year: nothing written');
    return process.exit(0);
  }
  const shop = await openShop(x, { at, email, sql, CLOCK });
  await postYear(x, shop, { at, sql, CLOCK });
  await closing(x, shop, { at, sql, CLOCK });
  await pool.end();
  say('DONE · sign in as ' + email + ' (tester code)');
  process.exit(0);
}

/** the shop already holds its year (a first run): post the days after the year, from the plan's own state, and read back */
async function resume(x, k) {
  const shop = await resumeShop(x, k);
  const from = x.P.cfg.fyEnd;
  await postYear(x, shop, k, { after: from });
  await door_drain(x);
  await readBack(x, shop, k);
  await x.pool.end();
  say('DONE (continued to ' + x.P.last + ') · ' + k.email);
  process.exit(0);
}

const door_drain = (x) => x.door.drain();

/** sign in as the shop (login mode, the tester code) and read back its handles: parties, items, the chart, the seller */
async function resumeShop(x, k) {
  const { door, pack, P } = x, cfg = P.cfg, { must, callApi } = door;
  k.CLOCK.set(k.at(dayAdd(cfg.fyEnd, 1), 8, 0));
  await callApi('/api/signin/ask', { method: 'POST', body: { user_id: SHOP, mode: 'login' } });
  const verified = must(await callApi('/api/signin/verify', { method: 'POST', body: { user_id: SHOP, mode: 'login', otp: codeNow() } }), 'sign in').b;
  const token = verified.token, shopId = String((verified.entity && verified.entity.identity_id) || (verified.identity && verified.identity.identity_id));
  const accounts = must(await callApi('/api/books/accounts', { token }), 'chart').b.accounts;
  const parties = await mintParties(x, token, shopId, k);
  const listed = must(await callApi('/api/products?limit=200', { token }), 'products').b, rows = listed.items || listed.products || listed.rows || [];
  const items = rows.map((r) => ({ id: r.item_id || r.id, name: String((r.item_data || r).name || '') }));
  return shopHandles(x, { token, shopId, accounts, parties, items, k });
}

/** the handles every posting needs, whether the shop was just opened or already there */
async function shopHandles(x, h) {
  const { door, pack, P } = x, cfg = P.cfg, { must, callApi } = door, token = h.token, shopId = h.shopId;
  const code = (role) => (h.accounts.find((a) => a.role === role) || {}).code;
  const me = must(await callApi('/api/entities/me', { token }), 'me').b, meRow = me.entity || me.identity || me;
  const taxNo = meRow.gstn || h.taxNo;
  const taxLines = require(path.join(API, 'lib', 'tax-lines'));
  const seller = taxLines.partyOf({ gstn: taxNo, display_name: meRow.display_name, country: meRow.country || COUNTRY, policy_flags: meRow.policy_flags }, { entity_id: shopId });
  const supNos = [1, 2, 3, 4].map((skip) => taxNumberFor(pack, COUNTRY === 'AU' ? '6412345' : '9200000', COUNTRY === 'AU' ? 11 : 9, skip)); /* the landlord, power, phone and insurer: their own tax numbers, as a claimed credit needs */
  return { supNos, token, shopId, books: require(path.join(API, 'lib', 'books')), bankCode: code('bank'), cashCode: code('cash'), parties: h.parties, items: h.items, taxNo, seller, rate: cfg.rate, currency: pack.currency };
}

/** register, country setup, books on, opening, parties, shelf → the shop's handles */
async function openShop(x, k) {
  const { door, pack, P } = x, cfg = P.cfg, { must, callApi } = door;
  must(await callApi('/api/entities/register', { method: 'POST', body: { email: k.email, display_name: NAME, user_id: SHOP } }), 'register');
  const verified = must(await callApi('/api/entities/verify', { method: 'POST', body: { email: k.email, otp: codeNow() } }), 'verify').b;
  const token = verified.token, shopId = String((verified.entity && verified.entity.identity_id) || (verified.identity && verified.identity.identity_id));
  const taxNo = taxNumberFor(pack, COUNTRY === 'AU' ? '5300408' : '9100000', COUNTRY === 'AU' ? 11 : 9);
  const particulars = COUNTRY === 'AU' ? { period: cfg.period, basis: 'accrual' } : { period: cfg.period };
  must(await callApi('/api/governance/country-setup', { method: 'PUT', token, body: { country: COUNTRY, currency: pack.currency, particulars, fy_start_month: pack.fiscalYear.startMonth, timezone: cfg.zone, tax: { registered: true, number: taxNo }, source: { country: 'full-year', currency: 'the pack', fy_start_month: 'the pack', tax: 'full-year' } } }), 'country setup');
  must(await callApi('/api/entities/profile', { method: 'PATCH', token, body: { address: cfg.address } }), 'profile');
  const books = require(path.join(API, 'lib', 'books'));
  await books.enable(null, shopId, { country: COUNTRY });
  require(path.join(API, 'lib', 'books-hooks')).forget(shopId);
  const accounts = must(await callApi('/api/books/accounts', { token }), 'chart').b.accounts;
  const code = (role) => (accounts.find((a) => a.role === role) || {}).code;
  const open = { cash: 50000, bank: 2500000, capital: 2550000 };
  must(await callApi('/api/books/opening', { method: 'POST', token, body: { date: cfg.fyStart, client_ref: 'opening:fullyear/' + COUNTRY + '/seed-' + SEED, rows: [{ code: code('cash'), dr_minor: open.cash }, { code: code('bank'), dr_minor: open.bank }, { code: code('capital'), cr_minor: open.capital }] } }), 'opening');
  const parties = await mintParties(x, token, shopId, k);
  const items = await shelf(x, token);
  say('shop ' + SHOP + ' · ' + COUNTRY + ' ' + pack.currency + ' · ' + cfg.fyStart + ' to ' + P.last + ' · tax no ' + taxNo);
  return shopHandles(x, { token, shopId, accounts, parties, items, taxNo, k });
}

/** the suppliers and customers: through the one party list, then their ids */
async function mintParties(x, token, shopId, k) {
  const { callApi } = x.door;
  const said = (reply, what) => { if (reply.status >= 300) console.log('   RED  ' + what + ' ' + reply.status + ' ' + JSON.stringify(reply.b).slice(0, 220)); };
  if (!CONTINUE) for (const s of x.P.suppliers) said(await callApi('/api/relationships/suppliers', { method: 'POST', token, body: { name: s.name } }), 'supplier ' + s.name);
  if (!CONTINUE) for (const [n, c] of x.P.customers.entries()) said(await callApi('/api/relationships/customers', { method: 'POST', token, body: { name: c.name, phone: x.P.cfg.phone.slice(0, -2) + String(10 + n + Number(SEED % 7) * 8) } }), 'customer ' + c.name); /* one phone per customer: the party list refuses a number it already holds */
  const rows = (await k.sql(`SELECT identity_id, display_name FROM identities WHERE parent_entity_id = $1`, [shopId])).rows;
  const idOf = (name) => (rows.find((r) => r.display_name === name) || {}).identity_id;
  const sup = x.P.suppliers.map((s) => idOf(s.name)), cus = x.P.customers.map((c) => idOf(c.name));
  if (sup.some((v) => !v) || cus.some((v) => !v)) refuse('parties were not minted: ' + JSON.stringify(rows.map((r) => r.display_name)));
  return { sup, cus };
}

/** the menu as catalogue items (best effort: each item the till sells) → [{ id, name, price(cents) }] */
async function shelf(x, token) {
  const { callApi } = x.door, cfg = x.P.cfg, out = [];
  for (const [name, price] of x.P.menu) {
    const reply = await callApi('/api/products', { method: 'POST', token, body: { item_data: { name, unit: 'each', price: major(price), category: 'Cafe', tax_slab: COUNTRY + '-' + x.pack.tax.scheme + '-' + cfg.rate, gst_rate: cfg.rate } } });
    const made = reply.b.item || reply.b;
    out.push({ id: made.item_id || reply.b.item_id, name, price });
  }
  return out;
}

/** the year, day by day, in the order a shop lives it */
async function postYear(x, shop, k, opt) {
  const after = opt && opt.after;
  const state = Object.assign({ cashSince: 0, cardSince: 0, bills: 0, entries: 0, refused: 0, closedReturn: !!after, statements: 0 }, after ? bankingStateAt(x.P.days, after) : {});
  for (const row of x.P.days.filter((r) => !after || r.day > after)) {
    k.CLOCK.set(k.at(row.day, 9, 0));
    if (row.open) await tillDay(x, shop, row, state, k);
    await bookDay(x, shop, row, state, k);
    if (weekdayOf(row.day) === 1) await weeklyBanking(x, shop, row, state, k);
    if (nextDay(row.day).slice(8) === '01') await monthEnd(x, shop, row.day, state, k);
    if (row.index % 60 === 0) say(row.day + ' · ' + state.entries + ' entries · ' + state.bills + ' bills · ' + state.refused + ' refused');
  }
  say('year posted: ' + state.entries + ' door posts, ' + state.bills + ' bills, ' + state.refused + ' refused, ' + state.statements + ' statements');
  shop.state = state;
}
/** the weekly banking's running sums as they stood at the end of a day (the same rule the loop applies), so a continuation banks what the first run left in the till */
function bankingStateAt(days, lastDay) {
  let cashSince = 0, cardSince = 0;
  for (const r of days.filter((d) => d.day <= lastDay)) {
    cashSince += r.cash - r.petty.reduce((n, p) => n + p.amount, 0);
    cardSince += r.card;
    if (weekdayOf(r.day) === 1) {
      if (cardSince > 0) cardSince = 0;
      if (cashSince > 50000) cashSince = 30000;
    }
  }
  return { cashSince, cardSince };
}
const weekdayOf = (day) => Plan.weekday(day);
const nextDay = (day) => dayAdd(day, 1);

/** one invoice the till carries for lines (cents, tax inclusive): the tax engine's own invoice (lib/tax-lines) */
function invoiceFor(shop, lines, atText, buyerName) {
  const taxLines = require(path.join(API, 'lib', 'tax-lines'));
  const rows = lines.map((l) => ({ particulars: l.name, quantity: l.qty, unit: 'each', price: major(l.price), total: major(l.price * l.qty), gst_rate: shop.rate, item_id: (shop.items.find((i) => i.name === l.name) || {}).id }));
  const invoice = taxLines.invoiceFor({ lines: rows, seller: shop.seller, buyer: { LglNm: buyerName, Gstin: null, State: null, Country: COUNTRY, RegType: 'unregistered', Ph: null, Em: null, entity_id: null, Pos: shop.seller.State }, currency: shop.currency, at: atText, priceIncludesTax: true }).invoice;
  return { invoice, rows, total: Number(invoice.ValDtls && invoice.ValDtls.TotInvVal) || 0 };
}

/** the day's two counter bills (cash · card) and the day summary the hook posts the walk-in day from */
async function tillDay(x, shop, row, state, k) {
  const { callApi, drain } = x.door, rollup = require(path.join(API, 'lib', 'rollup')), todays = [];
  for (const [how, lines, seq] of [['cash', row.cashLines, 1], ['card', row.cardLines, 2]]) {
    const atText = k.at(row.day, 10 + seq * 3, row.index % 60), no = 'C1/' + row.day.slice(2, 4) + '/' + String(row.index * 2 + seq).padStart(5, '0'); /* one number per bill from its day's place in the plan: a continuation never repeats one */
    state.bills++;
    const made = invoiceFor(shop, lines, atText, 'Walk-in');
    const body = { recipients: [{ self: true, name: 'self' }], purpose: 'order', subject: 'Counter sale ' + no, manual_subject: 'Counter sale ' + no, client_ref: no,
      business_json: { customer: { name: 'Walk-in' }, till: { id: 'C1', name: 'Counter 1', host: 'full-year', by: null }, bill_no: no, billed_at: atText, catalogue_version: null,
        payment: { mode: how, paid: made.total, change: 0, parts: [{ how, amount: made.total }] }, slip: how, terms: null, credit_override: null, invoice: made.invoice }, line_items: made.rows };
    k.CLOCK.set(atText);
    const reply = await callApi('/api/chits/send', { method: 'POST', token: shop.token, body });
    if (reply.status >= 300) { state.refused++; if (state.refused <= 5) console.log('   RED  bill ' + no + ' ' + reply.status + ' ' + JSON.stringify(reply.b).slice(0, 240)); continue; }
    todays.push({ no, total: made.total, kind: how, payments: [{ how, amount: made.total }], at: atText });
    if (how === 'cash') state.cashSince += Math.round(made.total * 100); else state.cardSince += Math.round(made.total * 100);
  }
  await drain();
  k.CLOCK.set(k.at(row.day, 21, 0));
  const sum = rollup.summary('day', row.day, rollup.totals(todays), { till: { id: 'C1', name: 'Counter 1' }, bills_from: todays[0] && todays[0].no, bills_to: todays[todays.length - 1] && todays[todays.length - 1].no, at: k.CLOCK.now().toISOString() });
  const reply = await callApi('/api/chits/send', { method: 'POST', token: shop.token, body: rollup.chitOf(sum) });
  if (reply.status >= 300) console.log('   RED  day summary ' + row.day + ' ' + reply.status + ' ' + JSON.stringify(reply.b).slice(0, 200));
  else state.entries++;
}

/** everything the books take that day besides the till: supplier bills · invoices · petty cash · the fixed money events · then the payments */
async function bookDay(x, shop, row, state, k) {
  k.CLOCK.set(k.at(row.day, 16, 0));
  for (const bill of row.bills) await supplierBill(x, shop, row, bill, state);
  const events = [];
  row.invoices.forEach((inv) => events.push(invoiceEvent(x, shop, row, inv)));
  row.petty.forEach((p, n) => { state.cashSince -= p.amount; events.push({ event: 'expense', class: p.class, amount: major(p.amount), paid_from: 'cash', date: row.day, client_ref: 'fy:petty:' + row.day + ':' + n, narration: 'Cash purchase (' + p.class.replace('_', ' ') + ')' }); }); /* the till's cash paid out is not there to bank */
  row.events.forEach((e, n) => { const ev = fixedEvent(x, shop, row, e, n); if (ev) events.push(ev); });
  if (events.length) await batch(x, shop, events, state);
  for (const pay of row.pays) await payment(x, shop, row, 'out', shop.parties.sup[pay.s], pay.cents, 'supplier ' + pay.s, state);
  for (const rec of row.receipts) await payment(x, shop, row, 'in', shop.parties.cus[rec.c], rec.cents, 'customer ' + rec.c, state);
  for (const e of row.events.filter((v) => v.kind === 'loan' || v.kind === 'loan_emi')) await loanDoor(x, shop, row, e, state);
}

/** a supplier bill through the one writer (lib/books.postEntry, as the counter's hook does): Dr purchases + tax · Cr the supplier, due in 30 days */
async function supplierBill(x, shop, row, bill, state) {
  const rate = x.P.cfg.rate, taxable = major(bill.taxable), tax = Math.round(bill.taxable * rate) / 10000;
  const head = (x.pack.taxHeads || ['gst'])[0], line = { rate, taxable }; line[head] = tax;
  const out = await shop.books.postEntry(null, shop.shopId, { type: 'purchase_bill', party: shop.parties.sup[bill.s], date: row.day, currency: shop.currency, source_ref: 'fy:bill:' + bill.ref, ref: bill.ref, by_rate: [line], paid: {}, round_off: 0, due_date: dayAdd(row.day, 30), by: null, narration: x.P.suppliers[bill.s].name + ' ' + bill.ref }).catch((e) => ({ ok: false, why: String(e && e.message) }));
  if (out && out.ok) state.entries++; else { state.refused++; console.log('   RED  supplier bill ' + bill.ref + ' ' + JSON.stringify(out).slice(0, 200)); }
}

/** the keyed customer invoice (kind sale_invoice): one line per menu-style row, prices tax-inclusive */
function invoiceEvent(x, shop, row, inv) {
  const terms = x.P.customers[inv.c].terms;
  return { event: 'sale_invoice', customer: shop.parties.cus[inv.c], date: row.day, due_date: dayAdd(row.day, terms), doc_no: inv.no, price_includes_tax: true, client_ref: 'fy:inv:' + inv.no,
    lines: inv.lines.map((l) => ({ name: l.name, particulars: l.name, qty: l.qty, quantity: l.qty, unit_price: major(l.price), price: major(l.price), total: major(l.price * l.qty), gst_rate: x.P.cfg.rate })) };
}

/** a fixed money event of the plan as the ＋ Entry door's body (loans go through their own route) */
function fixedEvent(x, shop, row, e, n) {
  const ref = 'fy:' + e.kind + ':' + row.day + ':' + n;
  if (e.kind === 'expense') return Object.assign({ event: 'expense', class: e.class, amount: e.amount, paid_from: e.from, date: row.day, client_ref: ref, narration: e.name }, e.tax ? { tax_rate: e.tax, supplier_gstin: shop.supNos[['rent', 'power', 'phone', 'insurance'].indexOf(e.name)], supplier_name: e.name } : {});
  if (e.kind === 'drawings') return { event: 'drawings', amount: e.amount, from: e.from, date: row.day, client_ref: ref, narration: e.name };
  if (e.kind === 'capital') return { event: 'capital', amount: e.amount, into: 'bank', date: row.day, client_ref: ref, narration: e.name };
  return null;
}

/** up to 100 events in one request; a refusal is said and counted */
async function batch(x, shop, events, state) {
  for (let from = 0; from < events.length; from += 100) {
    const chunk = events.slice(from, from + 100).map((e) => Object.assign({ kind: e.event }, e));
    const reply = await x.door.callApi('/api/books/events/batch', { method: 'POST', token: shop.token, body: { events: chunk } });
    const results = (reply.b && reply.b.results) || [];
    state.entries += results.filter((r) => r.ok).length;
    results.filter((r) => !r.ok).forEach((r) => { state.refused++; if (state.refused <= 8) console.log('   RED  ' + chunk[r.index].kind + ' ' + (chunk[r.index].client_ref || '') + ' ' + r.status + ' ' + r.code + ' ' + String(r.detail).slice(0, 200)); });
    if (reply.status >= 300 && !results.length) { state.refused += chunk.length; console.log('   RED  batch ' + reply.status + ' ' + JSON.stringify(reply.b).slice(0, 240)); }
  }
}

/** a payment through the api's own payment door, oldest bill first */
async function payment(x, shop, row, direction, party, amountCents, what, state) {
  const key = 'fy:pay:' + direction + ':' + what.replace(' ', '') + ':' + row.day;
  const reply = await x.door.callApi('/api/books/payments', { method: 'POST', token: shop.token, headers: { 'Idempotency-Key': key }, body: { party_id: party, direction, amount_minor: amountCents, currency: shop.currency, mode: 'bank', reference: 'fy ' + what, received_at: row.day, client_ref: key, allocate: 'oldest_first', acknowledge: ['same_again', 'just_settled'] } });
  if (reply.status === 200 || reply.status === 201) state.entries++;
  else { state.refused++; if (state.refused <= 8) console.log('   RED  payment ' + what + ' ' + row.day + ' ' + reply.status + ' ' + JSON.stringify(reply.b).slice(0, 220)); }
}

/** the loan taken and its monthly instalments, through the loan routes */
async function loanDoor(x, shop, row, e, state) {
  const call = x.door.callApi, token = shop.token;
  const reply = e.kind === 'loan'
    ? await call('/api/books/loans', { method: 'POST', token, body: { ref: e.ref, lender: e.lender, amount: major(e.amount), into: 'bank', rate: 7.5, kind: 'secured', date: row.day, client_ref: e.ref } })
    : await call('/api/books/loans/LOAN-001/emi', { method: 'POST', token, body: { principal: major(e.principal), interest: major(e.interest), from: 'bank', date: row.day, client_ref: e.ref } });
  if (reply.status === 200 || reply.status === 201) state.entries++;
  else { state.refused++; console.log('   RED  ' + e.kind + ' ' + row.day + ' ' + reply.status + ' ' + JSON.stringify(reply.b).slice(0, 220)); }
}

/** Mondays: the card takings clear into the bank, the cash (less the float) is banked */
async function weeklyBanking(x, shop, row, state, k) {
  const moves = [];
  if (state.cardSince > 0) moves.push({ event: 'contra', from: 'card', to: 'bank', amount: major(state.cardSince), date: row.day, client_ref: 'fy:card:' + row.day, narration: 'Card takings paid out to the bank' });
  if (state.cashSince > 50000) moves.push({ event: 'contra', from: 'cash', to: 'bank', amount: major(Math.floor((state.cashSince - 30000) / 100) * 100), date: row.day, client_ref: 'fy:cash:' + row.day, narration: 'Cash banked' });
  if (!moves.length) return;
  state.cardSince = 0; state.cashSince = 30000;
  await batch(x, shop, moves, state);
}

/** the first of the month: the month's bank statement (kept as a file; signed when every line is answered) and, once, the first GST return closed */
async function monthEnd(x, shop, lastDay, state, k) {
  await x.door.drain();
  k.CLOCK.set(k.at(nextDay(lastDay), 8, 0));
  await bankStatement(x, shop, lastDay, state, k);
  if (!state.closedReturn) await closeFirstReturn(x, shop, lastDay, state);
}

/** the month's statement: its lines are the bank ledger's (so they are all answered); the last two months carry three lines the books do not have, and stay open */
async function bankStatement(x, shop, lastDay, state, k) {
  const call = x.door.callApi, token = shop.token, from = lastDay.slice(0, 8) + '01', crypto = require('crypto');
  const ledger = (await call('/api/books/ledger/' + shop.bankCode + '?from=' + from + '&to=' + lastDay, { token })).b;
  const lines = (ledger.lines || []).map((l) => [l.date, String(l.what || '').replace(/[,\n]/g, ' '), l.cr_minor || 0, l.dr_minor || 0]);
  const open = lastDay >= dayAdd(x.P.last, -45); /* the last two months of the run */
  const extra = open ? [[lastDay, 'Account keeping fee', 1200, 0], [lastDay, 'Direct credit ref 4471 unknown', 0, 24550], [lastDay, 'Interest', 0, 317]] : [];
  const rows = lines.concat(extra);
  const closing = Number(ledger.closing_minor) + extra.reduce((n, r) => n + r[3] - r[2], 0);
  const csv = 'Date,Description,Debit,Credit\n' + rows.map((r) => [r[0], r[1], (r[2] / 100).toFixed(2), (r[3] / 100).toFixed(2)].join(',')).join('\n') + '\n';
  const kept = await call('/api/books/bank/statement-files', { method: 'POST', token, body: { account: 'bank', name: 'bank-' + lastDay.slice(0, 7) + '.csv', text: csv, sha256: crypto.createHash('sha256').update(csv, 'utf8').digest('hex'), period_from: from, period_to: lastDay, currency: shop.currency, closing_minor: closing } });
  if (kept.status >= 300) { console.log('   RED  statement file ' + lastDay.slice(0, 7) + ' ' + kept.status + ' ' + JSON.stringify(kept.b).slice(0, 200)); return; }
  if (open) return say('statement ' + lastDay.slice(0, 7) + ' kept with 3 open lines (not signed)');
  const signed = await call('/api/books/bank/statements', { method: 'POST', token, body: { account: 'bank', period_from: from, period_to: lastDay, statement_end: lastDay, opening_minor: Number(ledger.opening_minor), closing_bank_minor: Number(ledger.closing_minor), closing_books_minor: Number(ledger.closing_minor), difference_minor: 0, exceptions_minor: 0, unmatched_lines: 0, currency: shop.currency, file_hash: crypto.createHash('sha256').update(csv, 'utf8').digest('hex') } });
  if (signed.status === 201 || signed.status === 202) state.statements++; else console.log('   RED  sign-off ' + lastDay.slice(0, 7) + ' ' + signed.status + ' ' + JSON.stringify(signed.b).slice(0, 220));
}

/** the GST return: the first period the shop's own table names, once it has ended — closed (lodged); later periods stay open */
async function closeFirstReturn(x, shop, lastDay, state) {
  const choice = require(path.join(API, 'lib', 'country-asks')).periodChoiceOf(x.pack, x.P.cfg.period) || {}; /* the shop's own answer: { frequency, stagger? } */
  const query = Object.keys(choice).map((key) => key + '=' + encodeURIComponent(choice[key])).join('&');
  let table = [];
  for (let tries = 0; tries < 4 && !table.length; tries++) { table = (await x.door.callApi('/api/books/returns' + (query ? '?' + query : ''), { token: shop.token })).b.periods || []; if (!table.length) await new Promise((ok) => setTimeout(ok, 3000)); } /* a cold shop's first read can be slow: ask again, never take empty for nothing due */
  const due = table.find((p) => !p.closed && String(p.end).slice(0, 10) <= lastDay && String(p.end).slice(0, 10) >= x.P.cfg.fyStart);
  if (!due) return;
  const reply = await x.door.callApi('/api/books/gst/close', { method: 'POST', token: shop.token, body: Object.assign({ period: due.period }, choice) });
  if (reply.status === 200) { state.closedReturn = true; say('return ' + due.period + ' closed (lodged)'); } else console.log('   RED  return close ' + due.period + ' ' + reply.status + ' ' + JSON.stringify(reply.b).slice(0, 240));
}

/** the auditor firm, its grants, and two or three questions on real entries; then the read-back */
async function closing(x, shop, k) {
  k.CLOCK.set(k.at(dayAdd(x.P.cfg.fyEnd, 3), 9, 0)); /* the firm's questions are on the financial year's entries, asked just after it */
  await x.door.drain();
  if (FIRM) {
    const seedE = require('./seed-e.cjs');
    const pick = (await k.sql(`SELECT entry_id FROM journal_entry WHERE entity_id = $1 AND is_opening IS NOT TRUE AND event_type IN ('expense', 'purchase_bill', 'sale_bill') AND posting_date BETWEEN $2::date AND $3::date ORDER BY entry_no`, [shop.shopId, x.P.cfg.fyStart, x.P.cfg.fyEnd])).rows;
    const queries = [0.18, 0.47, 0.81].map((at, n) => ({ entry_id: pick[Math.floor(pick.length * at)].entry_id, note: ['Please send the supplier invoice for this entry.', 'What was this payment for? The narration does not say.', 'The GST on this one looks high for the amount. Please check.'][n] }));
    await seedE.firmPhase({ callApi: x.door.callApi, sql: k.sql, token: shop.token, shopId: shop.shopId, code: codeNow, firm: FIRM, firmName: arg('firm-name', 'Full Year Practice - demo'), say, queries }, 1);
  }
  await readBack(x, shop, k);
}

/** reads only: the books must balance and the counts must be the plan's */
async function readBack(x, shop, k) {
  const call = x.door.callApi, token = shop.token, cfg = x.P.cfg;
  const tb = (await call('/api/books/trial-balance?asOf=' + x.P.last, { token })).b;
  const n = (await k.sql(`SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1`, [shop.shopId])).rows[0].n;
  const walk = (await k.sql(`SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND event_type = 'walkin_day'`, [shop.shopId])).rows[0].n;
  say('read-back · entries ' + n + ' · walk-in days ' + walk + ' (plan ' + x.P.expect.openDays + ') · trial balance ' + JSON.stringify({ balanced: tb.balanced, dr: tb.total_dr_minor || tb.dr_minor, cr: tb.total_cr_minor || tb.cr_minor }));
}

main().catch((e) => { console.error('\n  full-year failed: ' + ((e && e.stack) || e) + '\n'); process.exit(2); });
