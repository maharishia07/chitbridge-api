'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-line-once-doors.realstack.cjs — FIN-207: ONE BANK LINE = AT MOST ONE LIVE ENTRY, whichever door or kind, on a REAL Postgres as cb_app (RLS on), through the real
 * routes (routes/books.js, routes/books-actions.js, routes/books-events-batch.js) and the real writer. Sign-in is a stand-in (x-test-as), as tests/bank-line-ref-once.realstack.cjs.
 * Figures (AUD, minor units): each line is 44.00 out (4400), bank. "live" = entries under the reference that are neither a reversal nor reversed; the bank account's balance moves 4400 once per line.
 * The cases are the numbered tests of docs REQ-FIRM-BANK-BATCH.md "Design facts".
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-line-once-doors.realstack.cjs
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankonce_test_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const EXPECTED = 65;/* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 500);
const RUN = 'bo' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();
const FP = (RUN.replace(/[^0-9a-f]/g, 'b') + 'b'.repeat(24)).slice(0, 24);
const lineRef = (n) => 'bank:' + FP + '-' + n;
let base = '';
let incomeClass = ''; /* the pack's own first income class, read from the catalogue */
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bo-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Bank once ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
async function shopOf(tag) {
  const biz = await business(tag);
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  const on = await call(ownerOf(biz), 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  return biz;
}
/** the live entries of a line, whichever door wrote them: by the words of source_ref, the payment's client_ref and the accepted action's reference */
const liveOf = (M, ref) => withEntity(M.id, (h) => h.query(
  `SELECT j.entry_no, j.source_ref FROM journal_entry j
    WHERE j.entity_id = $1 AND j.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)
      AND (j.source_ref LIKE '%' || $2
        OR EXISTS (SELECT 1 FROM books_payment p WHERE p.entity_id = j.entity_id AND p.client_ref = $2 AND j.source_ref = 'pay:' || p.payment_id::text)
        OR EXISTS (SELECT 1 FROM books_action_step s WHERE s.store = $1 AND s.action_ref = $2 AND j.source_ref = 'action:' || s.action_id::text))`,
  [M.id, ref])).then((r) => r.rows);
const bankBalance = (M) => withEntity(M.id, (h) => h.query("SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS n FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.role = 'bank'", [M.id])).then((r) => Number(r.rows[0].n));
const payRows = (M, ref) => withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM books_payment WHERE entity_id = $1 AND client_ref = $2', [M.id, ref])).then((r) => r.rows[0].n);

const eventBody = (kind, ref, extra) => Object.assign({ kind, amount_minor: 4400, date: day, paid_from: 'bank', client_ref: ref, narration: 'Line ' + ref.slice(-3) }, kind === 'expense' ? { class: 'rent' } : {}, kind === 'other_income' ? { class: incomeClass, into: 'bank' } : {}, extra);
const transferBody = (ref) => ({ from: 'bank', to: 'cash', amount_minor: 4400, date: day, client_ref: ref });

/** the second door is refused naming the first entry, one entry lives, the bank moved 44.00 once */
async function refused(M, name, first, second, ref, before) {
  ok(name + ': the first door posts', first.status === 200 && first.body && first.body.ok !== false, said(first));
  const words = JSON.stringify(second.body || {});
  const no = first.body && ((first.body.posted && first.body.posted.entry_no) || first.body.entry_no);
  ok(name + ': the second is 409 EVENT_REF_REUSED naming ' + no + ', never duplicate:true', second.status === 409 && second.body && second.body.code === 'EVENT_REF_REUSED' && words.includes(String(no)), said(second));
  ok(name + ': and it gives what a screen links to (entry_id, posting_date)', !!second.body && second.body.entry_id === ((first.body.posted && first.body.posted.entry_id) || first.body.entry_id) && second.body.posting_date === day, said(first) + said(second));
  const live = await liveOf(M, ref);
  ok(name + ': ONE live entry, the bank 44.00 lower once', live.length === 1 && before - (await bankBalance(M)) === 4400, JSON.stringify([live, before - (await bankBalance(M))]));
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js'))); /* server.js order: its router carries the grant front */
  app.use('/api/books', require(path.join(API, 'routes', 'books-events-batch.js')));
  app.use('/api/books-actions', require(path.join(API, 'routes', 'books-actions.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const M = await shopOf('m');
  const S = await business('s');
  try {
    await withEntity(M.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [M.id, S.id, 'Supplier S']));
    const own = ownerOf(M);
    incomeClass = (await call(own, 'GET', '/api/books/events')).body.picks.income_class[0].code;
    const event = (body) => call(own, 'POST', '/api/books/events', body);
    const pay = (ref) => call(own, 'POST', '/api/books/payments', { party_id: S.id, direction: 'out', amount_minor: 4400, mode: 'bank', received_at: day, reference: ref, client_ref: ref, allocate: 'none' });
    const reverse = (answer) => call(own, 'POST', '/api/books/entries/' + answer.body.entry_id + '/reverse', { reason: 'test reversal' });

    /* 1 — drawings, then a typed journal under the same line */
    let before = await bankBalance(M);
    const first = await event(eventBody('drawings', lineRef(1)));
    const codes = await withEntity(M.id, (h) => h.query('SELECT a.code, l.dr_minor FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND l.entry_id = $2', [M.id, (first.body || {}).entry_id])).then((r) => r.rows);
    const journal = (ref) => ({ date: day, client_ref: ref, narration: 'Typed for the line', lines: codes.map((c) => (Number(c.dr_minor) ? { code: c.code, dr_minor: 4400 } : { code: c.code, cr_minor: 4400 })) });
    await refused(M, '1 drawings then /entries', first, await call(own, 'POST', '/api/books/entries', journal(lineRef(1))), lineRef(1), before);
    /* 2 — the other way round */
    before = await bankBalance(M);
    await refused(M, '2 /entries then drawings', await call(own, 'POST', '/api/books/entries', journal(lineRef(2))), await event(eventBody('drawings', lineRef(2))), lineRef(2), before);
    /* 3 — two kinds of one door, and a transfer */
    before = await bankBalance(M);
    await refused(M, '3 expense then transfer', await event(eventBody('expense', lineRef(3))), await call(own, 'POST', '/api/books/contra', transferBody(lineRef(3))), lineRef(3), before);
    before = await bankBalance(M);
    await refused(M, '3 transfer then expense', await call(own, 'POST', '/api/books/contra', transferBody(lineRef(4))), await event(eventBody('expense', lineRef(4))), lineRef(4), before);
    /* 4 — a supplier payment and an expense */
    before = await bankBalance(M);
    await refused(M, '4 payment then expense', await pay(lineRef(5)), await event(eventBody('expense', lineRef(5))), lineRef(5), before);
    before = await bankBalance(M);
    await refused(M, '4 expense then payment', await event(eventBody('expense', lineRef(6))), await pay(lineRef(6)), lineRef(6), before);
    ok('4 and the refused payment left no payment row', (await payRows(M, lineRef(6))) === 0);
    /* 5 — the same body twice through one door: as today */
    const again = await event(eventBody('drawings', lineRef(1)));
    ok('5 the same press again: 200 duplicate true, the same number', again.status === 200 && again.body.duplicate === true && again.body.entry_no === first.body.entry_no, said(again));

    /* 6 — hole (a): a held action waits, so the line cannot be entered a second time (FIN-231); the accept posts it */
    const waits = (answer) => answer.status === 409 && !!answer.body && answer.body.code === 'EVENT_REF_REUSED' && /has an entry waiting for your OK/.test(String(answer.body.error));
    const books = await withEntity(M.id, (h) => require(path.join(API, 'lib', 'books-store.js')).setting(h, M.id));
    const actions = require(path.join(API, 'lib', 'books-action.js'));
    const prepare = (ref) => actions.prepareAction(M.id, { identity_id: M.id, name: M.name, staff: true }, { kind: 'event', body: eventBody('expense', ref), client_ref: ref }, books).then((view) => ({ ok: true, view }), (e) => ({ ok: false, e }));
    const accept = (view) => call(own, 'POST', '/api/books-actions/' + view.action_id + '/accept', { store_id: M.id, body_hash: view.body_hash, total_minor: view.total_minor, currency: view.currency });
    before = await bankBalance(M);
    const held = await prepare(lineRef(7));
    ok('6 the action is prepared, nothing posted', held.ok && (await liveOf(M, lineRef(7))).length === 0, held.e && held.e.message);
    const direct = await event(eventBody('drawings', lineRef(7)));
    ok('6 the owner enters the line while it waits: 409 says an entry waits, nothing posted', waits(direct) && (await liveOf(M, lineRef(7))).length === 0, said(direct));
    const late = held.ok ? await accept(held.view) : { status: 0 };
    ok('6 the later accept posts', late.status === 200, said(late));
    ok('6 ONE live entry, bank 44.00 lower once', (await liveOf(M, lineRef(7))).length === 1 && before - (await bankBalance(M)) === 4400);
    /* 7 — hole (b): accepted first, then entered directly */
    before = await bankBalance(M);
    const held2 = await prepare(lineRef(8));
    const taken = held2.ok ? await accept(held2.view) : { status: 0 };
    ok('7 the accept posts', taken.status === 200, said(taken));
    const after = await event(eventBody('drawings', lineRef(8)));
    ok('7 the direct entry is 409 EVENT_REF_REUSED', after.status === 409 && after.body && after.body.code === 'EVENT_REF_REUSED', said(after));
    ok('7 ONE live entry, bank 44.00 lower once', (await liveOf(M, lineRef(8))).length === 1 && before - (await bankBalance(M)) === 4400);
    const second = await prepare(lineRef(8));
    ok('7 and preparing it again is ACTION_REF_POSTED', !second.ok && second.e.code === 'ACTION_REF_POSTED', second.ok ? 'prepared' : second.e.code);

    /* 7b — a proposal waits, the owner tries the line by hand through the typed journal, then through the transfer door: each is refused, and the accept posts (FIN-231) */
    for (const [n, byHand] of [[40, (ref) => call(own, 'POST', '/api/books/entries', journal(ref))], [41, (ref) => call(own, 'POST', '/api/books/contra', transferBody(ref))]]) {
      const proposed = await prepare(lineRef(n));
      const booked = await byHand(lineRef(n));
      const nothingYet = (await liveOf(M, lineRef(n))).length === 0;
      const taken7b = proposed.ok ? await accept(proposed.view) : { status: 0 };
      ok('7b by hand (' + n + ') while a proposal waits: 409 and nothing posted, then the accept posts', waits(booked) && nothingYet && taken7b.status === 200, said(booked) + said(taken7b));
      ok('7b (' + n + ') ONE live entry', (await liveOf(M, lineRef(n))).length === 1);
    }

    /* 8, 9 — reversed frees the line, also for another kind; then the first kind again is refused */
    before = await bankBalance(M);
    const drawn = await event(eventBody('drawings', lineRef(9)));
    const back = await reverse(drawn);
    const spent = await event(eventBody('expense', lineRef(9)));
    ok('8 drawings, reversed, then expense: all 200', drawn.status === 200 && back.status === 200 && spent.status === 200 && !spent.body.duplicate, said(spent));
    ok('8 live: the expense only; bank 44.00 lower once', (await liveOf(M, lineRef(9))).map((r) => r.source_ref).join() === 'ev:expense:' + lineRef(9) && before - (await bankBalance(M)) === 4400, JSON.stringify(await liveOf(M, lineRef(9))));
    const third = await event(eventBody('drawings', lineRef(9)));
    ok('9 drawings again: 409 naming the expense', third.status === 409 && JSON.stringify(third.body).includes(String(spent.body.entry_no)), said(third));
    /* 10 — two doors at the same moment, 20 rounds */
    let oneEach = 0;
    for (let round = 0; round < 20; round++) {
      const ref = lineRef(100 + round);
      const both = await Promise.all([event(eventBody('expense', ref)), call(own, 'POST', '/api/books/contra', transferBody(ref))]);
      if (both.map((x) => x.status).sort().join() === '200,409' && (await liveOf(M, ref)).length === 1) oneEach++;
    }
    ok('10 two requests at once: 20 rounds of one 200 and one 409', oneEach === 20, oneEach + ' of 20');
    /* 11 — a batch with one line already in */
    await call(own, 'POST', '/api/books/contra', transferBody(lineRef(11)));
    const batch = await call(own, 'POST', '/api/books/events/batch', { events: [eventBody('expense', lineRef(10)), eventBody('expense', lineRef(11)), eventBody('expense', lineRef(12))] });
    ok('11 lines 1 and 3 posted, line 2 refused with its reason', batch.status === 200 && batch.body.posted === 2 && batch.body.failed === 1 && batch.body.results[1].code === 'EVENT_REF_REUSED', said(batch));
    ok('11 and the refused row names the entry that holds the line', !!batch.body.results[1].entry_id && !!batch.body.results[1].entry_no, said(batch));
    /* 12 — two places of one day are two lines */
    before = await bankBalance(M);
    const p1 = await event(eventBody('expense', lineRef(13))), p2 = await event(eventBody('expense', lineRef(14)));
    ok('12 two lines of the same day and amount: both post, bank 88.00 lower', p1.status === 200 && p2.status === 200 && !p2.body.duplicate && before - (await bankBalance(M)) === 8800, said(p2));

    /* 13 — a line parked in suspense and then cleared: a clear is not a second entry of the line */
    const bankCode = await withEntity(M.id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank' ORDER BY code LIMIT 1", [M.id])).then((r) => r.rows[0].code);
    const spentCode = codes.find((c) => Number(c.dr_minor)).code;
    const parked = await call(own, 'POST', '/api/books/events', { kind: 'contra', client_ref: lineRef(20), from: 'bank', to: '2900', amount_minor: 4400, date: day }); /* a park is entered from the statement line */
    const cleared = await call(own, 'POST', '/api/books/entries', { clears_suspense: (parked.body || {}).entry_no, client_ref: lineRef(20), date: day, narration: 'Cleared', lines: [{ code: spentCode, dr_minor: 4400 }, { code: '2900', cr_minor: 4400 }] });
    ok('13 parked in suspense, then cleared: both post', parked.status === 200 && cleared.status === 200 && !cleared.body.duplicate, said(parked) + said(cleared));

    /* 14 — a sale raised from a bank line: its chit is seeded as the send door leaves it; the door's gate is asked as the send asks it */
    const gate = require(path.join(API, 'lib', 'bank-line-once.js'));
    const sale = async (ref, clientRef) => {
      const chit = crypto.randomUUID();
      await withEntity(M.id, (h) => h.query("INSERT INTO chit_header (chit_id, entity_id, sender_entity_id, sender_entity_bridge_id, sender_entity_display_name, direction, role, business_json) VALUES ($1, $2, $2, $3, $4, 'sent', 'Act', $5::jsonb)", [chit, M.id, M.bridgeId, M.name, JSON.stringify({ bank_line: ref, client_ref: clientRef, till: { id: 'BANK' }, customer: { party_id: S.id } })]));
      return chit;
    };
    /* ⚠️ CHANGED 26 Dec, OPEN UNTIL SLICE 2: only the sale door reads the shop's bills (that read made a money-in entry 6 to 14 times slower at 20,000 bills), so a books door does not see a bank sale, waiting or posted */
    const postSale = (chitId, ref) => require(path.join(API, 'lib', 'books.js')).postEntry(null, M.id, { type: 'manual', owner: true, date: day, currency: 'AUD', narration: 'The sale as posted', lines: [{ account: bankCode, dr: 44 }, { account: spentCode, cr: 44 }], source_ref: 'chit:' + chitId, bank_ref: ref });
    const anotherSale = (ref) => withEntity(M.id, (h) => gate.judge(h, { sender_id: M.id, chit_id: crypto.randomUUID(), client_ref: 'another', business_json: { bank_line: ref } })).then(() => null, (e) => e);
    const chit = await sale(lineRef(21), lineRef(21));
    const meanwhile = await event(eventBody('other_income', lineRef(21)));
    ok('14 OPEN: a sale of the line waits, the same line as other income still posts', meanwhile.status === 200 && !meanwhile.body.duplicate, said(meanwhile));
    const late21 = await postSale(chit, lineRef(21)).then(() => null, (e) => e);
    ok('14 the waiting sale then posting is refused in words naming that entry', !!late21 && late21.code === 'EVENT_REF_REUSED' && late21.message.includes(String((meanwhile.body || {}).entry_no)), late21 && late21.message);
    const other21 = await anotherSale(lineRef(21));
    ok('14 and a new sale of that line is 409 BANK_LINE_TAKEN naming the income entry', !!other21 && other21.code === 'BANK_LINE_TAKEN' && other21.message.includes(String((meanwhile.body || {}).entry_no)), other21 && other21.message);
    /* 14w — the same through the real posting hook: it does not fail silently, it stands in the Waiting list with the words. Only the bill's tax copy is stood in for (the chit is a seeded one). */
    const chit5 = await sale(lineRef(25), lineRef(25));
    const first25 = await event(eventBody('other_income', lineRef(25)));
    const taxCopy = require(path.join(API, 'lib', 'tax-copy'));
    const real = { copyOf: taxCopy.copyOf, entryFor: taxCopy.entryFor };
    const billedAt = new Date().toISOString();
    taxCopy.copyOf = async () => ({ chit_id: chit5, purpose: 'order', currency_code: 'AUD', created_at: billedAt,
      business_json: { bill_no: 'BANK-0005', till: { id: 'BANK' }, billed_at: billedAt, bank_line: lineRef(25), customer: { party_id: S.id, name: S.name }, payment: { parts: [{ how: 'Card', amount: 10.03 }] } } });
    taxCopy.entryFor = async () => ({ sells: true, invoice: { currency: 'AUD', _cb: { scheme: 'GST' }, ItemList: [{ GstRt: 10, AssAmt: 9.12, CgstAmt: 0, SgstAmt: 0, IgstAmt: 0, TaxAmt: 0.91, CesAmt: 0 }], ValDtls: { TotInvVal: 10.03 } } });
    let swept;
    try { swept = await require(path.join(API, 'lib', 'books-hooks.js')).postChit(M.id, chit5, {}); } finally { Object.assign(taxCopy, real); }
    const health = await call(own, 'GET', '/api/books/health');
    const row = (((health.body || {}).waiting) || []).find((item) => item.chit_id === chit5);
    ok('14w the sale whose line was taken is queued, not posted', !!swept && swept.queued === true, JSON.stringify(swept));
    ok('14w and it stands in the Waiting list with the reason, naming the entry', !!row && String(row.reason).includes('already in the books as entry ' + (first25.body || {}).entry_no), JSON.stringify([health.status, row || (health.body || {}).waiting, swept]));
    const chit4 = await sale(lineRef(24), lineRef(24));
    const twice = await anotherSale(lineRef(24));
    ok('14 one sale waiting: a second sale of the line is 409 BANK_LINE_TAKEN', !!twice && twice.code === 'BANK_LINE_TAKEN', twice && twice.message);
    ok('14 the sale asking again under its own reference is not stopped by itself', (await gate.bankLineTaken(M.id, lineRef(24), lineRef(24))) === null);
    await withEntity(M.id, (h) => h.query("INSERT INTO chit_status (chit_id, entity_id, current_status, direction) VALUES ($1, $2, 'cancelled', 'sent')", [chit4, M.id]));
    ok('14 the sale cancelled with nothing posted for it: the line is free for a sale', (await anotherSale(lineRef(24))) === null);
    const chit2 = await sale(lineRef(22), lineRef(22));
    const soldEntry = await postSale(chit2, lineRef(22));
    const soldNo = String((soldEntry || {}).entry_no);
    const second22 = await anotherSale(lineRef(22));
    ok('14 the sale in the books: a second sale is 409 naming its entry', !!second22 && second22.code === 'BANK_LINE_TAKEN' && second22.message.includes(soldNo), second22 && second22.message);
    const afterSale = await event(eventBody('other_income', lineRef(22)));
    /* with b971's table the sale's posting claimed the line, so this is closed; without it, open as slice 1 left it */
    const tableThere = (await query("SELECT to_regclass('public.books_bank_line') IS NOT NULL AS there")).rows[0].there;
    ok(tableThere ? '14 the same line as other income is refused after the sale' : '14 OPEN: the same line as other income still posts after the sale', tableThere ? afterSale.status === 409 && afterSale.body.code === 'EVENT_REF_REUSED' : afterSale.status === 200 && !afterSale.body.duplicate, said(afterSale));

    /* 16 — only the sale door reads the bills */
    await sale(lineRef(23), lineRef(23));
    ok('16 the sale door sees a waiting sale', (await gate.bankLineTaken(M.id, lineRef(23), 'another')) !== null);
    ok('16 a books door does not read the bills', (await withEntity(M.id, (h) => require(path.join(API, 'lib', 'bank-source-ref.js')).liveEntryOfBankLine(h, M.id, lineRef(23), { source_ref: 'ev:other_income:' + lineRef(23) }))) === null);

    /* 17 — two tabs (bankp2, 25 Dec): Accept in one, "+ Entry" for the same bank line in the other, one after the other and at the same moment */
    const plusEntry = (ref) => ({ event: 'expense', client_ref: ref, class: 'rent', amount_minor: 4400, date: day, paid_from: 'bank' });
    const tabA = await prepare(lineRef(30));
    const accepted = tabA.ok ? await accept(tabA.view) : { status: 0 };
    const no = ((await liveOf(M, lineRef(30)))[0] || {}).entry_no;
    const seen = await call(own, 'POST', '/api/books/preview', plusEntry(lineRef(30)));
    ok('17 the preview of "+ Entry" says it before Save, naming the entry', accepted.status === 200 && seen.status === 200 && (seen.body.refusals || []).join(' ').includes('already in the books as entry ' + no), said(accepted) + said(seen));
    const saved = await call(own, 'POST', '/api/books/events', plusEntry(lineRef(30)));
    ok('17 and Save is 409 naming it; ONE live entry', saved.status === 409 && JSON.stringify(saved.body).includes(String(no)) && (await liveOf(M, lineRef(30))).length === 1, said(saved));
    const fresh = await call(own, 'POST', '/api/books/preview', plusEntry(lineRef(31)));
    ok('17 the preview of a line not yet in says nothing of it', fresh.status === 200 && !(fresh.body.refusals || []).join(' ').includes('already in the books'), said(fresh));
    let single = 0;
    for (let round = 0; round < 10; round++) {
      const ref = lineRef(200 + round);
      const tab = await prepare(ref);
      const both = tab.ok ? await Promise.all([accept(tab.view), call(own, 'POST', '/api/books/events', plusEntry(ref))]) : [];
      if (both.map((x) => x.status).sort().join() === '200,409' && (await liveOf(M, ref)).length === 1) single++;
    }
    ok('17 accept and "+ Entry" at the same moment: 10 rounds of one 200 and one 409', single === 10, single + ' of 10');

    /* 18 — two at the same moment: the line's lock is held by a transaction writing its entry while a sale of the line is being sent. The sale waits, then is refused BY THE LOCKED WRITE, and the answer a
     * caller is sent (lib/knownerr) still names that entry. */
    const atOnce = lineRef(300);
    let locked;
    const held18 = new Promise((resolve) => { locked = resolve; });
    const writing = withEntity(M.id, async (h) => {
      await require(path.join(API, 'lib', 'books-store-locks.js')).lockSourceRef(h, M.id, null, atOnce);
      locked();
      await new Promise((resolve) => setTimeout(resolve, 600));
      return require(path.join(API, 'lib', 'books.js')).postEntry(h, M.id, { type: 'manual', owner: true, date: day, currency: 'AUD', narration: 'Written while the sale waits', lines: [{ account: bankCode, dr: 44 }, { account: spentCode, cr: 44 }], source_ref: 'manual:' + atOnce });
    });
    await held18;
    const lost = await anotherSale(atOnce); /* sent from outside the writing transaction: a connection of its own, which waits on the lock */
    const race = { wrote: await writing };
    const answer = lost ? require(path.join(API, 'lib', 'knownerr.js')).known(lost) : null;
    ok('18 the sale that waited for the line is 409 BANK_LINE_TAKEN', !!answer && answer.status === 409 && answer.body.code === 'BANK_LINE_TAKEN', JSON.stringify([answer, race.wrote]));
    ok('18 and its answer carries entry_id, entry_no, posting_date of the entry written meanwhile, and no other new key', !!answer && answer.body.entry_id === race.wrote.entry_id && answer.body.entry_no === race.wrote.entry_no && answer.body.posting_date === day
      && Object.keys(answer.body).sort().join() === 'code,entry_id,entry_no,error,message,posting_date', JSON.stringify([answer, race.wrote]));

    /* 15 — the same reference in another business is another line */
    const N = await shopOf('n');
    const elsewhere = await call(ownerOf(N), 'POST', '/api/books/events', eventBody('expense', lineRef(1)));
    ok('15 the same reference in another business: 200', elsewhere.status === 200 && !elsewhere.body.duplicate, said(elsewhere));
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail || pass < EXPECTED) { console.log(fail ? '' : 'FAIL only ' + pass + ' of ' + EXPECTED + ' checks ran'); process.exitCode = 1; }
  process.exit(process.exitCode || 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
