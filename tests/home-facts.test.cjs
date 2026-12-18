/**
 * home-facts.test.cjs — GET /api/facts/:card (N18): what each Home card says, from the server, or not at all.
 *
 * Offline: the real route and lib/home-facts over a stand-in db. Held here:
 *   · each card's shape ({ lines:[{text,value?,tone?}] }; rail = { suppliers, customers, in, out, tasks, stuck } — in/out/tasks = Tasks & Orders' folder counts)
 *   · every answer costs at most 3 database trips (the rail: overdue clock + CRM lists + chits, run together) (readBatch = 1, withEntity = 1, query = 1)
 *   · a figure the server cannot compute is OMITTED, never 0 (no summary today -> no bills line; a truncated read -> no in/out/stuck)
 *   · cost never travels: the stand-in returns hostile cost values and none reaches a body; no statement selects item_data
 *   · an actor without can_see_costs gets no no-cost line; takings are NOT cost (GET /api/till/summary never hid them) so they stay
 *   · an unknown card is 404, a key is 403
 *
 * Run: node tests/home-facts.test.cjs
 * CARD      26-reporting-mis-and-bi/home-facts
 */
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log('  ' + (ok ? 'ok  ' : 'FAIL') + '  ' + label.padEnd(78) + (ok ? '' : JSON.stringify(got) + '   want ' + JSON.stringify(want)));
};
const mock = (rel, exports) => { require.cache[require.resolve(API + rel)] = { id: rel, filename: rel, loaded: true, exports }; };

const OWNER = { identity_id: 'e1', identity_type: 'entity' };
const BLIND = { identity_id: 'a1', identity_type: 'actor', parent_entity_id: 'e1' };
const GRANTED = { identity_id: 'a2', identity_type: 'actor', parent_entity_id: 'e1' };
let WHO = OWNER, KEY = false;
mock('/middleware/auth', Object.assign((req, res, next) => { req.identity = WHO; if (KEY) req.api_key = { scopes: ['till'] }; next(); }, {
  entityOf: (req) => (req.identity && (req.identity.parent_entity_id || req.identity.identity_id)) || null,
  requireScope: () => (req, res, next) => next(),
}));

/* ── the stand-in database ── */
const SECRET = 4242.5;
let trips = 0, sent = [];
const DAYS = 86400000;
const H = require(API + '/lib/books-hooks');
const todayKey = H.dayOf(new Date(), 'IN');
const SHUT_AT = new Date().toISOString();
const F = { booksBills: false, c2open: false, booksDay: false, crmSql: [], summary: true, booksOn: true, chits: 'few', stale: false };
const summaryRow = (key) => ({ chit_id: 'c1', created_at: new Date(), business_json: { summary: { period: 'day', key, till: { id: 'C1' }, summarised_at: new Date().toISOString(), totals: { count: 12, returns: 0, gross: 4400, refunds: 79.5, expenseCount: 0, expenses: 0, total: 4320.5, by: {} } } } });
/** the rows soldByDay's ONE statement answers, folded from the stand-in's line rows: one posting day (today), SOLD and TAKEN by role, the reversed entries and the reversals out, bills per entry (a closing names its covers) */
function foldDay(lines) {
  const reversed = new Set(lines.filter((l) => l.reverses_entry_id).map((l) => String(l.reverses_entry_id))), kinds = ['walkin_day', 'sale_bill', 'credit_given', 'return'];
  const tender = ['cash', 'upi', 'card', 'bank'], by = new Map();
  for (const l of lines) {
    if (l.reverses_entry_id || reversed.has(String(l.entry_id)) || kinds.indexOf(l.event_type) < 0) continue;
    const x = by.get(l.entry_id) || { sold: 0, taken: 0, bills: l.covers != null ? l.covers : l.event_type === 'return' ? 0 : 1 };
    const net = l.dr_minor - l.cr_minor;
    if (tender.indexOf(l.account_role) >= 0 || l.account_role === 'debtors') x.sold += net;
    if (tender.indexOf(l.account_role) >= 0) x.taken += net;
    by.set(l.entry_id, x);
  }
  if (!by.size) return [];
  const all = [...by.values()], add = (k) => all.reduce((t, x) => t + x[k], 0);
  return [{ day: todayKey, sold: add('sold'), taken: add('taken'), bills: add('bills'), cur_lo: 'INR', cur_hi: 'INR' }];
}
function chits() {
  if (F.chits === 'many') return Array.from({ length: 5000 }, (_, i) => ({ chit_id: 'x' + i, direction: 'received', current_status: 'completed', created_at: new Date(Date.now() - 40 * DAYS), open_disputes: 0 }));
  const d = (n) => new Date(Date.now() - n * DAYS);
  const own = F.chits === 'own' ? [   /* the shop's own chits: a counter sale (closed by the books, or not yet) and a note to self - never stuck */
    { chit_id: 'cs1', direction: 'received', sender_entity_id: 'e1', current_status: 'pending', created_at: d(20), open_disputes: 0, manual_subject: 'Counter sale C1/26-27/0001' },
    { chit_id: 'cs2', direction: 'received', sender_entity_id: 'e1', current_status: 'completed', created_at: d(20), open_disputes: 0 },
  ] : [];
  if (F.chits === 'advice') return [
    { chit_id: 'adv', direction: 'sent', sender_entity_id: 'e1', current_status: 'pending', created_at: d(1), open_disputes: 0, purpose: 'general', biz_kind: 'payment_advice', alt_value: '1', value: '0',
      counterparty_id: 'e2', counterparty_name: 'cbincroot', all_recipients: [{ display_name: 'Mayur Bhavan' }, { display_name: 'cbincroot' }], manual_subject: 'Payment advice PY/2026-27/000002' },
    { chit_id: 'exp', direction: 'received', sender_entity_id: 'e1', current_status: 'pending', created_at: d(1), open_disputes: 0, purpose: 'expense', alt_value: '90', value: '0', manual_subject: 'Expense - rent' }];
  return own.concat([
    { chit_id: 'a', direction: 'received', current_status: 'pending', created_at: d(10), open_disputes: 0, purpose: 'order' },   /* an order in, and stuck (7-day default) */
    { chit_id: 'b', direction: 'received', current_status: 'pending', created_at: d(1), open_disputes: 0 },    /* a task (came in, not an order) */
    { chit_id: 'c', direction: 'sent', current_status: 'accepted', created_at: d(2), open_disputes: 0, purpose: 'order' },       /* an order out */
    { chit_id: 'd', direction: 'sent', current_status: 'completed', created_at: d(30), open_disputes: 0 },     /* closed */
  ]);
}
function answer(text, params) {
  sent.push(String(text));
  const sql = String(text);
  /* RPT2: the teaser's two statements — the shop's year (identities + books_setting + entity_governance) and the week summaries */
  if (/AS gov\b/.test(sql)) return { rows: F.shopYear ? [F.shopYear] : [] };
  if (/FROM chit_header h/.test(sql) && /'summary'/.test(sql) && params && params[1] === 'week') return { rows: F.weeks || [] };
  if (/FROM chit_header h/.test(sql) && /'summary'/.test(sql)) return { rows: F.summary ? [summaryRow(F.stale ? '2026-01-01' : todayKey)] : [] };
  if (/FROM identities WHERE identity_id = \$1/.test(sql) && /jsonb_agg/.test(sql)) {
    return { rows: [{ country: 'IN', currency_code: 'INR',
      counters: { C1: { id: 'C1', held_by: 'k1' }, C2: { id: 'C2', held_by: 'k2' } },
      keys: [{ jti: 'k1', scopes: ['till'], till: { id: 'C1', closed_at: F.allShut ? SHUT_AT : null } }, { jti: 'k2', scopes: ['till'], till: { id: 'C2', closed_at: F.c2open ? null : '2026-10-01T10:00:00Z' } }] }] };
  }
  /* SET-35: the connectors / governance / plan cards' reads */
  if (/connector_type IS NOT NULL/.test(sql)) return { rows: F.connectors ? [
    { identity_id: 'k1', display_name: 'Tally on OFFICE-PC', site: 'OFFICE-PC', last_seen: new Date(Date.now() - 60000).toISOString(), connector_type: 'erp', connector_config: { kit_id: 'tally@OFFICE-PC', adapter: 'tally' }, status: 'active' },
    { identity_id: 'k2', display_name: 'CSV folder', site: 'BACK-PC', last_seen: new Date(Date.now() - 3 * DAYS).toISOString(), connector_type: 'erp', connector_config: { kit_id: 'csv@BACK-PC', adapter: 'csv' }, status: 'active' }] : [] };
  if (/SELECT country FROM identities WHERE identity_id = \$1/.test(sql)) return { rows: [{ country: F.country === undefined ? 'AU' : F.country }] };
  if (/SELECT plan FROM identities/.test(sql)) return { rows: F.plan === null ? [] : [{ plan: F.plan || 'free' }] };
  if (/FROM platform_constitution pc/.test(sql)) return { rows: F.noMenu ? [] : [{ version: 2, params: {}, plan_menu: { free: { max_entities: 5, chits_per_day: 10, max_networks: 1, public_facing: false } }, root_id: 'r1' }] };
  if (/count\(\*\)::int AS n FROM chit_header/.test(sql)) return { rows: [{ n: F.chitsToday == null ? 4 : F.chitsToday }] };
  if (/can_see_costs FROM identities/.test(sql)) return { rows: [{ can_see_costs: params[0] === 'a2' }] };
  if (/FROM books_setting/.test(sql)) return { rows: [{ entity_id: 'e1', enabled: F.booksOn, country: 'IN', last_check: { at: '2026-10-06T21:00:00Z', ok: true }, terms: F.terms || null }] };
  /* T3-P1-MONEY: the cheques held (books-store.cheques) — a post-dated one for tomorrow, one overdue for deposit, one already deposited, one written OUT */
  /* INT6d-GREEN: the cheque dates are the SHOP's days (country IN above — the same day shop-clock.today(s) gives the card), never the runner's UTC date:
   * between 18:30 and 00:00 UTC (the 04:00 IST batch) "tomorrow" in UTC is already today in India and the post-dated cheque counted as due */
  if (/FROM books_payment p/.test(sql)) { F.chqSql = sql; const d = (n) => require('../lib/books-hooks').dayOf(new Date(Date.now() + n * DAYS).toISOString(), 'IN'); return { rows: F.cheques === 'none' ? [] : [
    { payment_id: 'p1', party_id: 'c1', direction: 'in', amount_minor: 500000, currency: 'INR', cheque_no: '000777', cheque_bank: 'SBI', cheque_date: d(1), received_at: d(-3), status: 'received' },
    { payment_id: 'p2', party_id: 'c2', direction: 'in', amount_minor: 120000, currency: 'INR', cheque_no: '000778', cheque_bank: 'HDFC', cheque_date: d(-2), received_at: d(-5), status: 'received' },
    { payment_id: 'p3', party_id: 'c3', direction: 'in', amount_minor: 90000, currency: 'INR', cheque_no: '000779', cheque_bank: 'HDFC', cheque_date: d(-9), received_at: d(-9), status: 'deposited' },
    { payment_id: 'p4', party_id: 's1', direction: 'out', amount_minor: 70000, currency: 'INR', cheque_no: '110', cheque_bank: 'SBI', cheque_date: d(0), received_at: d(0), status: 'received' }] }; }
  /* STD1: the ONE count — GROUP BY todo over every open row (211 here: more than any page of 50 or 200) */
  if (/FROM books_outbox/.test(sql)) { F.outboxSql = sql; return { rows: F.quietOutbox ? [] : [{ todo: 'accept', n: 120 }, { todo: 'add_supplier', n: 90 }, { todo: 'record', n: 1 }] }; }
  if (/FROM catalogue_items/.test(sql)) return { rows: [{ items: 10, no_cost: 4, cost: SECRET, item_data: { cost: { value: SECRET } } }] };
  if (/FROM combo_templates/.test(sql)) return { rows: [{ n: 2 }] };
  if (/FROM definition WHERE/.test(sql)) return { rows: [{ drafts: 1, live: 5 }] };
  /* RAIL-LAB-SRV1: the population rides the overdue_days statement (to_jsonb: null before b249 = live) */
  if (/policy_flags->'overdue_days'/.test(sql)) { F.railSql = sql; return { rows: [{ overdue_days: null, population: F.population === undefined ? null : F.population }] }; }
  /* CB CRM's two list reads (lib/crm.rows) - the rail counts what CRM lists: the hidden and the merged-away rows are not parties */
  const party = (id, extra) => Object.assign({ party_id: id, display_name: 'P ' + id, user_id: 'u' + id, status: 'active', on_rail: true, same_world: true }, extra);
  if (/FROM customer_list cl JOIN identities/.test(sql)) { F.crmSql.push(sql); return { rows: [party('c1'), party('c2'), party('c3'), party('c4'), party('c5', { hidden_at: '2026-10-01' }), party('b1')] }; }
  if (/FROM supplier_list sl JOIN identities/.test(sql)) { F.crmSql.push(sql); return { rows: [party('s1'), party('s2'), party('s3', { merged_into: 's1' }), party('b1')] }; }
  /* REP-52: the rows books-store.entryLines answers — one row per LINE with its account role (the card sums lines by role; the `tenders` jsonb is the Day book column's) */
  if (/COUNT\(DISTINCT h\.entry_id\) AS n FROM journal_line/.test(sql)) return { rows: [{ n: F.bankPosted || 0 }] };
  if (/SELECT min(h.posting_date)::text AS day FROM journal_entry/.test(sql)) return { rows: [{ day: F.booksDay ? todayKey : null }] };
  /* BD-F-01: the books hold 8 bills on 20 Nov 2026 (Rs 2,71,971.43 sold), none of them a counter closing */
  if (F.booksPast && /GROUP BY x.day/.test(sql)) return { rows: [{ day: '2026-11-20', sold: 27197143, taken: 27081143, bills: 8, cur_lo: 'INR', cur_hi: 'INR' }] };
  if (/FROM journal_line l JOIN journal_entry h|GROUP BY x.day/.test(sql)) { const lines = F.booksDay ? [
    { entry_id: 'd1', event_type: 'walkin_day', covers: 3, source_chit_id: null, account_role: 'cash', dr_minor: 40000, cr_minor: 0, line_no: 1 },   /* a day, closed once (reversed below) */
    { entry_id: 'd1', event_type: 'walkin_day', covers: 3, source_chit_id: null, account_role: 'sales', dr_minor: 0, cr_minor: 40000, line_no: 2 },
    { entry_id: 'r1', event_type: 'reversal', covers: null, reverses_entry_id: 'd1', source_chit_id: null, account_role: 'cash', dr_minor: 0, cr_minor: 40000, line_no: 1 },
    { entry_id: 'd2', event_type: 'walkin_day', covers: 5, source_chit_id: null, account_role: 'cash', dr_minor: 30000, cr_minor: 0, line_no: 1 },
    { entry_id: 'd2', event_type: 'walkin_day', covers: 5, source_chit_id: null, account_role: 'upi', dr_minor: 21000, cr_minor: 0, line_no: 2 },
    { entry_id: 'd2', event_type: 'walkin_day', covers: 5, source_chit_id: null, account_role: 'sales', dr_minor: 0, cr_minor: 51000, line_no: 3 }].concat(F.booksBills ? [
    /* M144: bills posted on their own after a reopen (one cash, one on credit then reversed, one on credit that stands) and a return paid out in cash;
       REP-52: a late walk-in (books-hooks walkin-late: event walkin_day, its chit, covers NULL) is one bill; a payment against dues is none of the card's kinds */
    { entry_id: 'b1', event_type: 'sale_bill', covers: null, source_chit_id: 's1', account_role: 'cash', dr_minor: 9000, cr_minor: 0, line_no: 1 },
    { entry_id: 'b1', event_type: 'sale_bill', covers: null, source_chit_id: 's1', account_role: 'sales', dr_minor: 0, cr_minor: 9000, line_no: 2 },
    { entry_id: 'b2', event_type: 'sale_bill', covers: null, source_chit_id: 's2', account_role: 'debtors', dr_minor: 4000, cr_minor: 0, line_no: 1 },
    { entry_id: 'b3', event_type: 'sale_bill', covers: null, source_chit_id: 's4', account_role: 'debtors', dr_minor: 6000, cr_minor: 0, line_no: 1 },
    { entry_id: 'b3', event_type: 'sale_bill', covers: null, source_chit_id: 's4', account_role: 'sales', dr_minor: 0, cr_minor: 6000, line_no: 2 },
    { entry_id: 'rt', event_type: 'return', covers: null, source_chit_id: 's3', account_role: 'cash', dr_minor: 0, cr_minor: 2000, line_no: 1 },
    { entry_id: 'lt', event_type: 'walkin_day', covers: null, source_chit_id: 's5', account_role: 'cash', dr_minor: 2000, cr_minor: 0, line_no: 1 },
    { entry_id: 'lt', event_type: 'walkin_day', covers: null, source_chit_id: 's5', account_role: 'sales', dr_minor: 0, cr_minor: 2000, line_no: 2 },
    { entry_id: 'py', event_type: 'payment_in', covers: null, source_chit_id: 's6', account_role: 'cash', dr_minor: 4000, cr_minor: 0, line_no: 1 },
    { entry_id: 'x1', event_type: 'reversal', covers: null, reverses_entry_id: 'b2', source_chit_id: 's2', account_role: 'debtors', dr_minor: 0, cr_minor: 4000, line_no: 1 }] : []) : [];
    return { rows: /GROUP BY x.day/.test(sql) ? foldDay(lines) : lines }; }
  if (/FROM chit_status cs/.test(sql)) return { rows: chits() };
  /* T3-DISPUTES-ASSIST: the disputes card's one count (RLS = my copies) and CB Assist's library count */
  if (/FROM chit_disputes WHERE entity_id = [$]1 AND status = 'open'/.test(sql)) return { rows: [F.disputes || { mine: 0, against: 0 }] };
  if (/SELECT 1 FROM chit_header WHERE entity_id = [$]1 LIMIT 1/.test(sql)) return { rows: F.noChits ? [] : [{ '?column?': 1 }] }; /* S-F-03: has the shop done anything */
  if (/FROM assist_qa WHERE active = true/.test(sql)) return { rows: [{ n: F.answers == null ? 0 : F.answers }] };
  if (/SELECT catalogue_visibility/.test(sql)) return { rows: [{ catalogue_visibility: F.visibility || 'private', plan: null, params_override: {}, bridge_id: 'b1', business_status: 'open' }] };
  if (/FROM books_compare_part/.test(sql)) return { rows: F.snapshots || [] };
  return { rows: [] };
}
const db = {
  query: async (s, p) => { trips++; return answer(s, p); },
  withEntity: async (_id, fn) => { trips++; return fn({ query: async (s, p) => answer(s, p) }); },
  trySavepoint: async (h, fn, fb) => { try { return await fn(h); } catch (_) { return fb; } },
  readBatch: async (_e, _a, stmts) => { trips++; return stmts.map((s) => answer(s.text, s.params)); },
  withTransaction: async (fn) => { trips++; return fn({ query: async (s, p) => answer(s, p) }); },
};
mock('/db', db);
require(API + '/lib/policy').get = async () => ({});
/* M168: the orders card asks lib/open-orders - the till's own list - never its own query */
const OO = { calls: [], list: [{ chit_id: 'o1' }, { chit_id: 'o2' }] };
mock('/lib/open-orders', Object.assign({}, require(API + '/lib/open-orders'), { tasks: async (e, kind, limit) => { OO.calls.push([e, kind]); return OO.list; } }));   /* sideOf stays real: lib/work-rows reads it (TOUR-FIX1) */

const get = (port, p) => new Promise((ok) => {
  trips = 0; sent = [];
  http.get({ host: '127.0.0.1', port, path: p }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => { const body = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(body); } catch (_) {} ok({ status: res.statusCode, body, json, trips }); });
  });
});

(async () => {
  const app = express();
  app.use('/api/facts', require(API + '/routes/facts'));
  app.use('/api/work', require(API + '/routes/work'));   /* Tasks & Orders' own reader — the rail must agree with it (TOUR-FIX1) */
  const srv = app.listen(0); const port = srv.address().port;
  const g = (c) => get(port, '/api/facts/' + c);
  console.log('\n-- N18 Home facts --\n');

  /* till */
  let r = await g('till');
  t('till: 200', r.status, 200);
  t('till (REP-52): Sold leads the line, with the bills - the money is worded by the page ({money}), never "INR 4320.50"; the summary fallback is gross − refunds', [r.json.lines[0].text, r.json.lines[0].money], ['Sold today {money} · 12 bills in the books', { amount: 4320.5, currency: 'INR' }]);
  t('till: line value is the bill count', r.json.lines[0].value, 12);
  t('till: one counter open (C1 held by a live key, C2 closed)', r.json.lines[1], { text: 'Counter 1 open', value: 1 });
  F.allShut = true; r = await g('till');
  t('till: every counter closed today -> "Counter 1 closed {time}" with the ISO moment (M144)', [r.json.lines[1].text, r.json.lines[1].at], ['Counter 1 closed {time}', SHUT_AT]);
  F.allShut = false; r = await g('till');
  t('till: figures carry the raw numbers; no books day -> takings is omitted (the summary cannot split tenders), never 0', r.json.figures, { day: todayKey, bills: 12, sales: 4320.5, currency: 'INR', counters_open: 1 });
  t('till: at most 2 trips', r.trips <= 2, true);
  t('till: "bills not sent up" is not invented', /not sent|unsent/i.test(r.body), false);
  /* M144: the day was closed AGAIN with 510 - the card reads the books day entry (the reversed one is left out), not the older summary chit; the counter that closed says so */
  F.booksDay = true; F.allShut = false; r = await g('till');
  t('till (M144): bills, sold and takings are the books live day entry (5 bills, 510.00), the reversed closing left out', [r.json.figures.bills, r.json.figures.sales, r.json.figures.takings], [5, 510, 510]);
  t('till (REP-52): the second line names Takings with its own money', r.json.lines[1], { text: 'Takings {money}', money: { amount: 510, currency: 'INR' } });
  F.booksBills = true; r = await g('till');
  t('till (REP-52): bills = 5 + cash bill + credit bill + late walk-in (the reversed one, the return and a payment against dues are not bills); sold 510 + 90 + 60 − 20 + 20; takings 510 + 90 − 20 + 20 — the credit bill is sold, not taken',
    [r.json.figures.bills, r.json.figures.sales, r.json.figures.takings], [8, 660, 600]);
  F.booksBills = false;
  F.booksDay = false;
  F.allShut = true; F.c2open = true; r = await g('till');
  t('till (M144): C1 closed today while C2 is still open - the closed mark is shown, then the open one', r.json.lines.map((l) => l.text), ['Sold today {money} · 12 bills in the books', 'Counter 1 closed {time}', 'Counter 2 open']);
  F.allShut = false; F.c2open = false;
  F.stale = true; r = await g('till');
  t('till: an older newest day is named by its date ({date}, at the day key), not called today', r.json.lines[0].text, 'Sold {money} · 12 bills in the books on {date}');
  /* BD-F-01: the counters' newest closing is old; the books hold a newer day (bills sent by the api): the card reads the books' day and names it */
  F.booksPast = true; F.shopYear = { country: 'IN', currency_code: 'INR', books: { enabled: true }, gov: null }; r = await g('till');
  t('till (BD-F-01): the books newer day wins over the old counter closing: Sold 2,71,971.43 (27197143 paise) · 8 bills on that date', [r.json.lines[0].text, r.json.lines[0].money, r.json.figures.bills, r.json.figures.day], ['Sold {money} · 8 bills in the books on {date}', { amount: 271971.43, currency: 'INR' }, 8, '2026-11-20']);
  F.booksPast = false; F.shopYear = null; F.stale = false; F.summary = false; r = await g('till');
  t('till: no summary at all -> no bills line (omitted, not 0)', r.json.lines.map((l) => l.text), ['Counter 1 open']);
  t('till: ...and no bills/takings figure', Object.keys(r.json.figures), ['counters_open']);
  F.summary = true;
  /* RPT2 · the teaser: 8 ISO weeks of sales + the newest closed week against the same week last year — rollup.series, in the same trip */
  {
    const R = require(API + '/lib/rollup');
    const wk = (n) => R.weekKey(new Date(Date.now() - n * 7 * DAYS));
    const weekRow = (key, gross) => ({ chit_id: 'w' + key, created_at: new Date(), business_json: { summary: { period: 'week', key, till: { id: 'C1' }, totals: { count: 10, returns: 0, gross, refunds: 0, expenseCount: 0, expenses: 0, total: gross, by: {} } } } });
    const base = (await g('till')).trips;   /* the card's own trips without a teaser (the Day book read may add one) */
    const rows = [];
    for (let i = 1; i <= 7; i++) rows.push(weekRow(wk(i), 1200), weekRow(R.lastYearKey('week', wk(i)), 1000));
    rows.sort((a, b) => (a.business_json.summary.key < b.business_json.summary.key ? 1 : -1));   /* newest first, as the statement orders */
    F.weeks = rows; F.shopYear = { country: 'IN', currency_code: 'INR', books: null, gov: null };
    r = await g('till');
    const tr = r.json.figures.trend || {};
    t('till (RPT2): the teaser is 8 weeks of sales in minor units, oldest first; this week (no summary yet) is null, never 0', tr.spark, [120000, 120000, 120000, 120000, 120000, 120000, 120000, null]);
    t('till (RPT2): vs last year = the engine\'s change for the newest closed week (1200 vs 1000)', tr.vs_last_year_pct, 20);
    t('till (RPT2): ...and adds no trip (it rides in the till card\'s readBatch)', r.trips, base);
    F.weeks = rows.filter((x) => x.business_json.summary.key >= wk(7));   /* no last year at all */
    r = await g('till');
    t('till (RPT2): no last year -> vs_last_year_pct null (omitted, never 0%)', r.json.figures.trend && r.json.figures.trend.vs_last_year_pct, null);
    F.shopYear = { country: null, currency_code: null, books: null, gov: null }; r = await g('till');
    t('till (RPT2): a shop with no country stated gets no teaser (no year guessed)', 'trend' in r.json.figures, false);
    F.weeks = [weekRow(wk(1), 500)]; F.shopYear = { country: 'AU', currency_code: 'AUD', books: null, gov: null }; r = await g('till');
    t('till (RPT2): one week with a figure is not a trend -> no teaser', 'trend' in r.json.figures, false);
    F.weeks = null; F.shopYear = null;
  }
  WHO = BLIND; r = await g('till');
  t('till: an actor without can_see_costs still sees takings (the old read never hid them)', /"amount":4320\.5\b/.test(r.body), true);
  WHO = OWNER;

  /* counters (T3-SETTINGS): CB Settings › Counters & keys - the till card's register read and open rule, one trip */
  r = await g('counters');
  t('counters: 200, "2 counters · 1 open" (C1 held by a live key, C2 closed)', [r.status, r.json.lines[0]], [200, { text: '2 counters · 1 open', value: 2 }]);
  t('counters: till keys are counters, not "keys for other systems" - no keys line', r.json.lines.length, 1);
  t('counters: figures carry the raw numbers', r.json.figures, { counters: 2, counters_open: 1, keys: 0 });
  t('counters: at most 1 trip', r.trips <= 1, true);

  /* ── SET-35: connectors · governance · plan (the CB Settings doors) ── */
  r = await g('connectors');
  t('connectors: none checked in says so in words, state not_started', [r.json.lines, r.json.state], [[{ text: 'No connector has checked in', value: 0 }], 'not_started']);
  F.connectors = true; r = await g('connectors');
  t('connectors: the count + how many are live, then the most recent with {when}', [r.json.lines[0].text, r.json.lines[1].text, typeof r.json.lines[1].at], ['2 connectors · 1 live', 'Tally on OFFICE-PC seen {when}', 'string']);
  t('connectors: figures + one trip (lib/connector-rows, the status route own statement)', [r.json.figures, r.trips], [{ connectors: 2, live: 1 }, 1]);
  F.connectors = false;
  r = await g('governance');
  t('governance: nothing set away from the default says so', r.json.lines, [{ text: 'Every rule at its default', value: 0 }]);
  const P = require(API + '/lib/policy'); const was = P.get;
  P.get = async () => Object.assign(P.defaults(), { trade_side: 'receive', tol_rate_bp: 25 });
  r = await g('governance');
  t('governance: two rules set by the shop, counted against lib/policy.defaults', [r.json.lines[0], r.json.figures.changed], [{ text: '2 rules set by you', value: 2 }, 2]);
  P.get = was;
  r = await g('plan');
  t('plan: the plan + the constitution limit + today chits (the quota own counter)', r.json.lines.map((l) => l.text), ['Free plan', '4 chits today of 10']);
  t('plan: figures carry the declared limits and the use', [r.json.figures.plan, r.json.figures.limits.chits_per_day, r.json.figures.used], ['free', 10, { chits_today: 4 }]);
  F.chitsToday = 10; r = await g('plan');
  t('plan: at the limit the line is marked dn', [r.json.lines[1].tone, r.json.state], ['dn', 'needs_you']);
  F.chitsToday = null; F.plan = 'gold'; r = await g('plan');
  t('plan: a plan the constitution does not declare says so in words - never 0, never unlimited', r.json.lines.map((l) => l.text), ['Gold plan', 'Limits not declared for this plan']);
  /* HOME-MONDAY: the Bank card - the last signed statement as carried; no statement is a plain status, never a zero; no "lines to add" */
  const BL = require(API + '/lib/bank-rec-log'), BS = require(API + '/lib/books-store'); const wasLatest = BL.latest, wasAcc = BS.accounts, wasUns = BL.unsigned; BL.unsigned = async () => null;
  BL.latest = async () => null; r = await g('bank');
  t('bank: no statement says so in words, state not_started, no figure', [r.json.lines, r.json.state, r.json.figures.statement], [[{ text: 'No statement loaded yet' }], 'not_started', null]);
  BS.accounts = async () => [{ account_id: 7, name: 'ANZ Business' }];
  BL.latest = async () => ({ account_id: 7, period_to: '2026-10-31', difference_minor: 12345, currency: 'AUD' }); r = await g('bank');
  t('bank: last statement + the carried difference, in its own currency', [r.json.lines[0].text, r.json.lines[1].money, r.json.state], ['Last statement {when} · ANZ Business', { amount: 123.45, currency: 'AUD' }, 'needs_you']);
  t('bank: figures carry minor units and the currency; nothing about lines to add', JSON.stringify(r.json.figures.statement), JSON.stringify({ date: '2026-10-31', account: 'ANZ Business', difference_minor: 12345, currency: 'AUD' }));
  t('bank: bankfix2 the card also carries the ONE status object (status, why, words, later_statement, moved_*)', Object.keys(r.json.figures.status).sort().join(), 'later_statement,moved_minor,moved_signed_minor,status,why,words');
  BL.latest = async () => ({ account_id: 7, period_to: '2026-10-31', difference_minor: 0, currency: 'AUD' }); r = await g('bank');
  t('bank: nil difference reads as matching', [r.json.lines[1].text, r.json.state], ['Nothing unexplained', 'in_use']);
  BL.latest = async () => null; BL.unsigned = async () => ({ at: new Date('2026-11-14T03:00:00Z') }); r = await g('bank');
  t('bank: loaded and worked on but not signed says so with its day, in_use, never Not started', [r.json.lines, r.json.state], [[{ text: 'Worked on {when} · not signed off yet', at: '2026-11-14' }], 'in_use']);
  BL.latest = async () => null; BL.unsigned = async () => null; F.bankPosted = 6; r = await g('bank');
  t('bank: entries posted to the bank account but no statement yet -> said with the count, in_use, never Not started (l16 home-fix)', [r.json.lines, r.json.state, r.json.figures.posted], [[{ text: '6 bank entries in your books · no statement loaded yet', value: 6 }], 'in_use', 6]);
  F.bankPosted = 0;
  BL.latest = wasLatest; BS.accounts = wasAcc; BL.unsigned = wasUns;
  F.plan = null; r = await g('plan');
  t('plan: no plan row says so', r.json.lines[0].text, 'No plan recorded');
  F.plan = undefined;

  /* orders (M145): a live door with its count - one read, asked for orders that came to the shop, counted by lib/measure's OPEN set */
  r = await g('orders');
  t('orders: 200, one count line, the figure is a number', [r.status, r.json.lines.length, typeof r.json.figures.open, r.json.lines[0].value === r.json.figures.open], [200, 1, 'number', true]);
  t('orders: the count is the till list (lib/open-orders, despatch): 2, not the whole In list', [r.json.figures.open, OO.calls[0] && OO.calls[0][1], r.json.lines[0].text], [2, 'despatch', '2 orders open']);
  OO.list = []; r = await g('orders');
  t('orders: none open says so in words', [r.json.lines[0].text, r.json.lines[0].value], ['No open orders', 0]);
  t('orders: no trip of its own (the helper carries them)', r.trips <= 1, true);

  /* accounts */
  const TDR = require(API + '/lib/books-todo'); TDR.todo = async () => [{ kind: 'bills_to_accept', count: 120 }, { kind: 'months_not_locked', count: 2 }, { kind: 'closing_stock_missing', count: 1 }, { kind: 'gst_due', count: 1 }]; /* hand: 4 rows whatever each count */
  r = await g('accounts');
  t('accounts: checked date + what waits, in To do words (FX-F10W: never "3 posts waiting")', r.json.lines, [{ text: 'Checked {when}', at: '2026-10-06T21:00:00.000Z' },
    { text: '120 supplier bills to accept · 90 suppliers to add · 1 waiting to be recorded', value: 211, tone: 'dn' }]);
  t('accounts: the figures carry each count (books-store waitingCount — the one count, > 200 rows)', [r.json.figures.waiting, r.json.figures.accept, r.json.figures.add_supplier, r.json.figures.record], [211, 120, 90, 1]);
  t('accounts: STD1 — counted by ONE GROUP BY over every open row (no LIMIT, no sentence read)', [/GROUP BY 1/.test(F.outboxSql || ''), /LIMIT/.test(F.outboxSql || ''), /SELECT why FROM/.test(F.outboxSql || '')], [true, false, false]);
  t('accounts: at most 2 trips', r.trips <= 2, true);
  t('accounts: figures.todo_rows is the To do list length (walk row 20: 4 rows, the 120 bills are ONE row)', r.json.figures.todo_rows, 4); const goodTodo = TDR.todo; TDR.todo = async () => { throw new Error('read failed'); }; const failed = await g('accounts'); TDR.todo = goodTodo; t('accounts: a failed To do read leaves todo_rows null, the card still answers', [failed.status, failed.json.figures.todo_rows, failed.json.figures.waiting], [200, null, 211]);
  /* RW3-07: nothing in the outbox but 6 entries with no tax invoice + 17 with no file (hand: 6 + 17 = 23) -> the card says '23 entries to fix' and NEVER 'Nothing waiting' beside it */
  { const TD = require(API + '/lib/books-todo'), wasEv = TD.evidenceCounts; TD.evidenceCounts = async () => ({ no_tax_invoice: 6, no_file: 17, no_source: 0, open_queries: 0 }); F.quietOutbox = true;
    r = await g('accounts');
    t('accounts: 23 entries to fix and no "Nothing waiting" line', [r.json.lines.map((l) => l.text).filter((x) => x !== 'Checked {when}'), r.json.figures.entries_to_fix], [['23 entries to fix'], 23]);
    TD.evidenceCounts = async () => ({ no_tax_invoice: 0, no_file: 0, no_source: 0, open_queries: 0 }); const manyRows = TDR.todo; TDR.todo = async () => []; r = await g('accounts');
    t('accounts: all quiet -> the one "Nothing waiting" line, and the To do pipeline is NOT read (todo_rows null)', [r.json.lines.map((l) => l.text).filter((x) => x !== 'Checked {when}'), r.json.figures.todo_rows], [['Nothing waiting'], null]);
    /* FW-06 (walk 18 Dec): Home never says "nothing" while the To do lists a row. Both ways, on the To do's own rows: a row that asks (advice to send) -> needs_you, nothing_waiting false, the count is the To do's; a counter still trading today (cash_bills_waiting) is no ask */
    TDR.todo = async () => [{ kind: 'advices_to_send', count: 1 }, { kind: 'books_start_outside', count: 1 }, { kind: 'cash_basis_ground', count: 1 }]; r = await g('accounts');
    t('accounts: all quiet but the To do lists 3 rows -> needs_you, never "Nothing waiting", todo_rows 3', [r.json.state, r.json.figures.nothing_waiting, r.json.figures.todo_rows, r.json.lines.map((l) => l.text).filter((x) => x !== 'Checked {when}')], ['needs_you', false, 3, ['3 things on your To do']]);
    TDR.todo = async () => [{ kind: 'cash_bills_waiting', count: 4 }]; r = await g('accounts');
    t('accounts: only a counter still trading today -> still quiet (that row is no ask)', [r.json.state, r.json.figures.nothing_waiting, r.json.figures.todo_rows], ['in_use', true, null]);
    TDR.todo = async () => { throw new Error('read failed'); }; r = await g('accounts');
    t('accounts: a To do read that fails leaves the cheap answer, the card still answers', [r.status, r.json.state, r.json.figures.todo_rows], [200, 'in_use', null]);
    TDR.todo = manyRows;
    TD.evidenceCounts = wasEv; F.quietOutbox = false; }
  F.booksOn = false; r = await g('accounts');
  t('accounts: ledger off -> no lines, and it says why', [r.status, r.json.lines, typeof r.json.unavailable], [200, [], 'string']);
  F.booksOn = true;

  /* finance (T3-P1-MONEY): the cheques to deposit — the engine's pdcReminders over the SAME rows GET /books/cheques reads; money worded by the page */
  r = await g('finance');
  t('finance: 200', r.status, 200);
  t('finance: one cheque is past its date and still received -> "1 cheque to deposit · {money} · 1 overdue", the sum in the pack\'s unit, tone dn', r.json.lines[0],
    { text: '1 cheque to deposit · {money} · 1 overdue', value: 1, tone: 'dn', money: { amount: 1200, currency: 'INR' } });
  t('finance: the figures count what the card says (to_deposit · late · in hand = received + deposited, IN only)', [r.json.figures.to_deposit, r.json.figures.late, r.json.figures.in_hand, r.json.figures.remind_on], [1, 1, 3, true]);
  t('finance: the cheques read is books-store\'s own (mode = cheque, the held ones), one transaction', [/p\.mode = 'cheque'/.test(F.chqSql || ''), r.trips <= 2], [true, true]);
  t('finance: as_of is the shop\'s day', /^\d{4}-\d{2}-\d{2}$/.test(String(r.json.figures.as_of)), true);
  { const wasAccounts = BS.accounts, wasNet = BS.accountNet; BS.accounts = async () => [{ account_id: 'd1', role: 'debtors' }]; BS.accountNet = async () => 357500;
    F.cheques = 'none'; r = await g('finance');
    t('finance: what customers owe is a line, in the unit of the pack, and the card is in_use (it said Not started over A$3,575 to collect)', [r.json.lines[0].text, r.json.lines[0].money.amount, r.json.state, r.json.figures.to_collect_minor], ['Customers owe you {money} net', 3575, 'in_use', 357500]);
    BS.accounts = wasAccounts; BS.accountNet = wasNet; }
  /* E5 (Fable walk 2026-11-17): A$9,284 owed to suppliers and nothing else -> the card is in use and says "To pay", never "Not started" (hand: 928400 credit = A$9,284.00) */
  { const wasAccounts = BS.accounts, wasNet = BS.accountNet; BS.accounts = async () => [{ account_id: 'd1', role: 'debtors' }, { account_id: 'c1', role: 'creditors' }]; BS.accountNet = async (h, e, id) => (id === 'c1' ? -928400 : 0);
    F.cheques = 'none'; r = await g('finance');
    t('finance: what the shop owes is a line, the card is in_use, the figure is the creditors balance', [r.json.lines[0].text, r.json.lines[0].money.amount, r.json.state, r.json.figures.to_pay_minor, r.json.figures.to_collect_minor], ['You owe suppliers {money} net', 9284, 'in_use', 928400, null]);
    BS.accounts = wasAccounts; BS.accountNet = wasNet; }
  /* E-F-03 (walk E, 21 Nov): books on and postings in the ledger, but no cheque and no dues -> in use, never "Not started" */
  { const wasPosted = BS.hasPostings; BS.hasPostings = async () => true; F.cheques = 'none'; r = await g('finance');
    t('finance: postings in the ledger, nothing owed either way -> in_use', r.json.state, 'in_use');
    r = await g('accounts'); t('accounts: postings in the ledger -> never not_started', r.json.state !== 'not_started', true);
    BS.hasPostings = wasPosted; }
  F.cheques = 'none'; r = await g('finance');
  t('finance: no cheque at all -> said in words, value 0, never a blank', r.json.lines, [{ text: 'No cheque waiting', value: 0 }]);
  F.cheques = null; F.booksOn = false; r = await g('finance');
  t('finance: ledger off -> no lines, and it says why', [r.status, r.json.lines, typeof r.json.unavailable], [200, [], 'string']);
  F.booksOn = true;

  /* product-lab */
  r = await g('product-lab');
  t('product-lab: owner gets items + no-cost COUNT', r.json.lines, [{ text: '10 items', value: 10 }, { text: '4 items with no cost', value: 4, tone: 'dn' }]);
  t('product-lab: at most 2 trips (owner)', r.trips <= 2, true);
  t('product-lab: no cost value anywhere in the body', r.body.includes('4242'), false);
  t('product-lab: no statement selects item_data or a cost value', sent.some((s) => /SELECT[\s\S]*\bitem_data\b[\s\S]*FROM/i.test(s.replace(/\(item_data->'cost'->>'value'\) IS NULL/g, ''))), false);
  WHO = BLIND; r = await g('product-lab');
  t('product-lab: an actor WITHOUT can_see_costs gets the item count only', r.json.lines, [{ text: '10 items', value: 10 }]);
  t('product-lab: ...and no no_cost figure', 'no_cost' in r.json.figures, false);
  t('product-lab: at most 2 trips (actor: permission, then count)', r.trips <= 2, true);
  t('product-lab: no cost value in the actor body', r.body.includes('4242'), false);
  WHO = GRANTED; r = await g('product-lab');
  t('product-lab: an actor WITH can_see_costs gets the no-cost line', r.json.lines.length, 2);
  WHO = OWNER;

  /* country-lab (CTRY-1): the shop's own pack and the registry's counts, read from the engines, one trip */
  r = await g('country-lab');
  t('country-lab: the shop pack is named from the registry', /^Australia · GST pack \d/.test(r.json.lines[0].text), true);
  t('country-lab: the counts are the registry list', r.json.figures.packs >= 3 && r.json.figures.checked <= r.json.figures.packs, true);
  t('country-lab: 1 trip', r.trips, 1);
  F.country = 'SA'; r = await g('country-lab'); F.country = undefined;
  t('country-lab: a country with no pack is SAID, never a pack of another country', [r.json.lines[0].text, r.json.lines[0].tone, r.json.figures.shop_pack], ['No pack for SA yet', 'dn', null]);

  /* combo-lab · offer-lab */
  r = await g('combo-lab');
  t('combo-lab: saved sets, no invented combos/modifiers split', r.json.lines, [{ text: '2 saved sets', value: 2 }]);
  t('combo-lab: 1 trip', r.trips, 1);
  r = await g('offer-lab');
  t('offer-lab: drafts waiting + live', r.json.lines, [{ text: '1 draft waiting', value: 1, tone: 'dn' }, { text: '5 offers live', value: 5 }]);
  t('offer-lab: 1 trip', r.trips, 1);

  /* rail */
  r = await g('rail');
  /* RAIL-LAB-SRV1 (G1): may_sample is the SERVER's may/why - a live shop (population null = the default, live) is refused with a code and a sentence */
  const LIVE_NO = { ok: false, why: 'live_shop', say: 'This is a live shop, so a lab chit cannot be sent from it. Try it in a test shop.' };
  t('rail: { suppliers, customers, may_sample, in, out, tasks, stuck } - parties are CRM\'s (hidden and merged rows are not parties); in/out/tasks are the Tasks folders; may_sample the lab rule', r.json, { suppliers: 3, customers: 5, may_sample: LIVE_NO, in: 1, out: 1, tasks: 1, stuck: 1, state: 'needs_you' });
  t('rail: the population rides the overdue_days statement (a plain column, SEC-186 - no second identities read)', /i\.population::text AS population/.test(F.railSql) && sent.filter((q) => /policy_flags->'overdue_days'/.test(q)).length === 1, true);
  /* ⭐ TOUR-FIX1 (Home said 187 in, Tasks › Orders in said 0): the rail and Tasks & Orders answer from ONE reader — the same numbers, asked both ways */
  const wf = await get(port, '/api/work/facts'), wl = await get(port, '/api/work/list?view=orders_in');
  t('rail in / out / tasks === GET /api/work/facts counts (orders_in · orders_out · tasks) === the Orders in list\'s own total', [r.json.in, r.json.out, r.json.tasks, wl.json.total], [wf.json.counts.orders_in, wf.json.counts.orders_out, wf.json.counts.tasks, wf.json.counts.orders_in]);
  t('rail: at most 3 trips', r.trips <= 3, true);
  F.population = 'live'; r = await g('rail');
  t('rail: a shop whose population is stated live is refused the same way', r.json.may_sample, LIVE_NO);
  F.population = 'test'; r = await g('rail');
  t('rail: a lab (test) shop may sample - { ok: true }, the counts unchanged', r.json, { suppliers: 3, customers: 5, may_sample: { ok: true }, in: 1, out: 1, tasks: 1, stuck: 1, state: 'needs_you' });
  t('rail: the answer is lib/istest.maySample - one rule for the card and the send door', JSON.stringify(require(API + '/lib/istest').maySample('test')) === JSON.stringify(r.json.may_sample) && JSON.stringify(require(API + '/lib/istest').maySample(null)) === JSON.stringify(LIVE_NO), true);
  F.population = undefined;
  t('rail: both CRM list reads leave the shop itself out (H3)', F.crmSql.length >= 2 && F.crmSql.every((q) => /<> \$1/.test(q)), true);
  F.chits = 'own'; r = await g('rail');
  t('rail: a chit the shop sent to itself is never stuck - an open one is a task, a closed one is nothing', r.json, { suppliers: 3, customers: 5, may_sample: LIVE_NO, in: 1, out: 1, tasks: 2, stuck: 1, state: 'needs_you' });
  r = await get(port, '/api/facts/rail/chits');
  t('rail/chits: a note to self is listed (In tab) with stuck:false, self:true, no reason; stuck rows still number the rail', [r.json.items.filter((i) => i.stuck).map((i) => i.chit_id), r.json.items.find((i) => i.chit_id === 'cs1').self, r.json.items.find((i) => i.chit_id === 'cs1').why, r.json.items.some((i) => i.chit_id === 'cs2')], [['a'], true, null, false]);
  F.chits = 'few';
  /* small-fixes: a payment advice names the OTHER side (not the shop) and its own amount; an expense carries its amount; own chits are flagged */
  F.chits = 'advice'; r = await get(port, '/api/facts/rail/chits');
  const adv = r.json.items.find((i) => i.chit_id === 'adv'), exp = r.json.items.find((i) => i.chit_id === 'exp');
  t('rail/chits: a payment advice is To the counterparty (not the shop), with the payment amount, kind payment_advice, not own', [adv.who, adv.value, adv.kind, adv.own], ['cbincroot', 1, 'payment_advice', false]);
  t('rail/chits: an expense with no total shows its own amount and is flagged own (the list hides it by default)', [exp.value, exp.own], [90, true]);
  F.chits = 'few';
  F.chits = 'many'; r = await g('rail');
  t('rail: a truncated chit read gives no in/out/stuck (omitted, not a wrong number) - may_sample is still answered', r.json, { suppliers: 3, customers: 5, may_sample: LIVE_NO, state: 'in_use' });
  F.chits = 'few';

  /* the chits behind the numbers (H1/H4/H10) */
  r = await get(port, '/api/facts/rail/chits');
  t('rail/chits: 200', r.status, 200);
  t('rail/chits: only OPEN chits, stuck first', r.json.items.map((i) => [i.chit_id, i.tab, i.stuck]), [['a', 'in', true], ['b', 'in', false], ['c', 'out', false]]);
  t('rail/chits: the stuck rows number the rail\'s stuck; the list holds every open chit (in 2 · out 1 — the rail\'s in/out are the Tasks folders)', [r.json.items.filter((i) => i.stuck).length, r.json.items.filter((i) => i.tab === 'in').length, r.json.items.filter((i) => i.tab === 'out').length], [1, 2, 1]);
  t('rail/chits: a stuck row says why in plain words', r.json.items[0].why, 'They sent it 10 days ago and you have not answered.');
  t('rail/chits: a row that is not stuck has no reason', r.json.items[1].why, null);
  t('rail/chits: at most 2 trips', r.trips <= 2, true);
  F.chits = 'many'; r = await get(port, '/api/facts/rail/chits');
  t('rail/chits: a truncated read lists nothing and says so', [r.json.truncated, r.json.items.length], [true, 0]);
  KEY = true; r = await get(port, '/api/facts/rail/chits');
  t('rail/chits: a key is 403', r.status, 403);
  KEY = false;
  F.chits = 'few';

  /* refusals */
  /* T3-DISPUTES-ASSIST: the Disputes and CB Assist cards — one read each, the work in words, none open said in words (never a bare 0) */
  F.disputes = { mine: 1, against: 2 }; trips = 0; r = await g('disputes');
  t('disputes: against you first (the work to answer), then you raised · one trip', [JSON.parse(r.body).lines, JSON.parse(r.body).figures, trips],
    [[{ text: '2 disputes against you', value: 2, tone: 'dn' }, { text: '1 dispute you raised', value: 1 }], { open: 3, mine: 1, against: 2 }, 1]);
  F.disputes = { mine: 0, against: 0 }; r = await g('disputes');
  t('disputes: none open is said in words', JSON.parse(r.body).lines, [{ text: 'No open disputes', value: 0 }]);
  F.answers = 7; trips = 0; r = await g('assist');
  t('assist: the live answers counted · two trips (the library, then has the shop started)', [JSON.parse(r.body).lines, trips], [[{ text: '7 answers live', value: 7 }], 2]);
  F.answers = 0; r = await g('assist');
  t('assist: none yet is said in words', JSON.parse(r.body).lines, [{ text: 'No answers published yet', value: 0 }]);
  /* state: needs_you (a dn line) · in_use (data, nothing pending) · not_started (never used) - the default is home.withState, the card says not_started itself */
  const st = (x) => JSON.parse(x.body).state;
  F.disputes = { mine: 1, against: 2 }; t('state: a card with a dn line (disputes against you) -> needs_you', st(await g('disputes')), 'needs_you');
  F.disputes = { mine: 0, against: 0 }; t('state: disputes with nothing open -> in_use', st(await g('disputes')), 'in_use');
  F.answers = 7; t('state: assist with answers published, no dn line -> in_use', st(await g('assist')), 'in_use');
  F.answers = 0; t('state: assist with zero answers -> not_started', st(await g('assist')), 'not_started');
  /* WALK S S-F-03: a brand-new shop (no chit of its own) is not "In use" on Assist, Disputes or Orders - one readiness state, grey; the platform's library count is not its figure */
  F.noChits = true; F.disputes = { mine: 0, against: 0 }; F.answers = 53; OO.list = [];
  t('new shop: disputes with nothing ever -> not_started', st(await g('disputes')), 'not_started');
  t('new shop: orders with nothing ever -> not_started', st(await g('orders')), 'not_started');
  r = await g('assist');
  t('new shop: assist is not_started and wears no platform count', [JSON.parse(r.body).state, JSON.parse(r.body).lines], ['not_started', []]);
  F.noChits = false;
  t('a shop with chits: disputes none open -> in_use', st(await g('disputes')), 'in_use');
  t('a shop with chits: orders none open -> in_use', st(await g('orders')), 'in_use');
  F.answers = 7;
  const W = require(API + '/lib/home-facts').withState;
  t('state: withState keeps a card\'s own word', W({ lines: [{ tone: 'dn' }], state: 'not_started' }).state, 'not_started');
  t('state: withState default, dn -> needs_you, else in_use (also an empty answer)', [W({ lines: [{ tone: 'dn' }] }).state, W({ lines: [{ text: 'x' }] }).state, W({ lines: [] }).state], ['needs_you', 'in_use', 'in_use']);
  /* WALK2 W3: the four tiles that said nothing - CRM · Trend · Online shop · Parallel run - each say one line, or not_started */
  r = await g('crm');
  t('crm (W3): customers and suppliers, CRM own count (hidden and merged left out)', [r.json.lines[0].text, r.json.state], ['5 customers · 3 suppliers', 'in_use']);
  r = await g('trend');
  t('trend (W3): no weeks of sales -> not_started, no figure invented, the books words say why (REP-48)', [r.json.state, r.json.lines.length], ['not_started', 1]);
  {
    const R = require(API + '/lib/rollup');
    const wk = (n) => R.weekKey(new Date(Date.now() - n * 7 * DAYS));
    const weekRow = (key) => ({ chit_id: 'w' + key, created_at: new Date(), business_json: { summary: { period: 'week', key, till: { id: 'C1' }, totals: { count: 1, returns: 0, gross: 900, refunds: 0, expenseCount: 0, expenses: 0, total: 900, by: {} } } } });
    F.weeks = [weekRow(wk(1)), weekRow(wk(2))]; F.shopYear = { country: 'IN', currency_code: 'INR', books: null, gov: null };
    r = await g('trend');
    t('trend (W3): the Till card teaser (the same engine), "Last 8 weeks" when last year is not known', [r.json.state, r.json.lines.map((l) => l.text), r.json.figures.trend.spark.filter((x) => x != null).length], ['in_use', ['Last 8 weeks', "The books are not switched on for this shop, so these sales are the counters' day summaries only."], 2]);
    F.weeks = null; F.shopYear = null;
  }
  r = await g('storefront');
  t('storefront (W3): private (the default) -> not_started, said not hidden', r.json.state, 'not_started');
  F.visibility = 'public'; r = await g('storefront');
  t('storefront (W3): public -> "Open to everyone"', [r.json.lines[0].text, r.json.state], ['Open to everyone', 'in_use']);
  F.visibility = null;
  require(API + '/lib/books-store').compareReady = async () => !!F.compareTable;   /* b309 present or not - lib/schema holds the real pool (loaded before the stand-in) */
  r = await g('compare');
  t('compare (W3): no snapshot kept -> not_started', r.json.state, 'not_started');
  F.compareTable = true; F.snapshots = [{ snapshot_id: 's1' }, { snapshot_id: 's2' }]; r = await g('compare');
  t('compare (W3): two of their periods kept -> one line', [r.json.lines[0].text, r.json.state], ['2 periods of their books loaded', 'in_use']);
  F.booksOn = false; r = await g('compare');
  t('compare (W3): the ledger off -> not_started', r.json.state, 'not_started');
  F.booksOn = true; F.snapshots = null;
  r = await g('nonsense');
  t('unknown card -> 404', r.status, 404);
  r = await g('toString');
  t('an inherited name is not a card -> 404', r.status, 404);
  KEY = true; r = await g('till');
  t('a key is not a person -> 403', r.status, 403);
  KEY = false;
  const bodies = [];
  for (const c of ['till', 'counters', 'accounts', 'product-lab', 'combo-lab', 'offer-lab', 'rail']) bodies.push((await g(c)).body);
  t('no answer anywhere carries a cost value', bodies.some((b) => b.includes('4242')), false);

  srv.close();
  console.log('\n  ' + pass + ' checks · ' + fail + ' failed\n');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
