'use strict';
/**
 * tests/bank-transfers.realstack.cjs - requirement 5 step 1: GET /bank/transfers and POST /bank/transfers/accept on a REAL Postgres as cb_app (RLS on), through the real routes and writer.
 * HAND  In each of AU IN AE NZ: 2,500.00 leaves the main bank and arrives in savings the same day: ONE entry, savings holds 2,500.00, the press again posts nothing. 900.00 leaves on 30 Sep style day and
 *       arrives two days later: dated the day it left. Two equal moves of 100.00 in one day: the second is asked, "another one" posts it, savings holds 200.00 more. One side only waits; 15 days is too late;
 *       amounts that differ are not posted; an arriving line already used undoes the whole pair. Total in savings: 2,500.00 + 900.00 + 200.00 = 3,600.00, and the profit is untouched.
 *       Cash is not one of the two accounts; 31 February and month 13 are no days; the owner's bookkeeper without sight of costs reads the list, and where the owner approves entries a move of 70.00 WAITS
 *       (nothing posted, pressed again no second wait; sent back or accepted, a further press says so); a move dated in a locked month posts nothing. The accepted 71.00 brings savings to 3,671.00.
 * Needs b971 and b988 on the database. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-transfers.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'transfers_test_secret_at_least_32_characters';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const COUNTRIES = [['AU', 'AUD', 'Australia/Sydney', 7], ['IN', 'INR', 'Asia/Kolkata', 4], ['AE', 'AED', 'Asia/Dubai', 1], ['NZ', 'NZD', 'Pacific/Auckland', 4]];
const EACH = 40;/* the checks per country, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 600);
const RUN = 'tf' + (Date.now() % 1e10).toString(36).padStart(6, '0');
let base = '';
/* key: the Idempotency-Key to send; left out = a fresh one; null = none is sent */
async function call(who, method, route, body, key) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who) };
  if (key !== null) headers['idempotency-key'] = key || 'tf-' + crypto.randomUUID();
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out, replay: res.headers.get('x-idempotent-replay') };
}
const dayBefore = (today, back) => new Date(Date.parse(today + 'T00:00:00Z') - back * 86400000).toISOString().slice(0, 10);

async function shopOf(country, currency, timezone, fy) {
  const bridgeId = 'CB' + RUN + country;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', $3, $4, $5) RETURNING identity_id, display_name", [bridgeId, 'Transfers ' + country + ' ' + RUN, country, currency, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country, particulars: country === 'AU' ? { period: 'quarterly', basis: 'accrual' } : {}, currency, fy_start_month: fy, timezone, tax: { registered: false }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  /* ARM: books switched on 60 days ago. A shop whose financial year starts in January and that is switched on in January rightly refuses last year's bank lines; the lines below go back 40 days */
  await withEntity(biz.id, (h) => h.query('UPDATE books_setting SET enabled_at = $2 WHERE entity_id = $1', [biz.id, new Date(Date.now() - 60 * 86400000).toISOString()]));
  require(path.join(API, 'lib', 'books-hooks')).forget(biz.id);
  return biz;
}
const moneyIn = (M, code) => withEntity(M.id, (h) => h.query('SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS held FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.code = $2', [M.id, code])).then((r) => Number(r.rows[0].held));
const entries = (M) => withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND event_type = 'contra'", [M.id])).then((r) => r.rows[0].n);

async function country([code, currency, timezone, fy], n) {
  const M = await shopOf(code, currency, timezone, fy);
  const main = await withEntity(M.id, (h) => h.query("SELECT a.code, p.code AS parent FROM ledger_account a JOIN ledger_account p ON p.account_id = a.parent_id WHERE a.entity_id = $1 AND a.role = 'bank'", [M.id])).then((r) => r.rows[0]);
  const added = await call(M.own, 'POST', '/api/books/accounts', { name: 'Savings account', parent_code: main.parent });
  const savings = String((added.body.account || added.body).code);
  const today = require(path.join(API, 'tests', 'lib', 'shop-day.cjs')).shopToday(timezone);
  const fp = crypto.createHash('sha256').update(RUN + code).digest('hex').slice(0, 24);
  const line = (no, back, amount) => ({ ref: 'bank:' + fp + '-' + no, date: dayBefore(today, back), amount_minor: amount });
  const accept = (pairs, cur) => call(M.own, 'POST', '/api/books/bank/transfers/accept', { currency: cur || currency, pairs });
  const pair = (out, into, extra) => Object.assign({ from: main.code, to: savings }, out && { out }, into && { in: into }, extra);
  const is = (what, cond, info) => ok(code + ' ' + what, cond, info);

  const keyed = (key) => call(M.own, 'POST', '/api/books/bank/transfers/accept', { currency, pairs: [pair(line(1, 0, 250000), line(2, 0, 250000))] }, key);
  const bare = await keyed(null);
  is('no Idempotency-Key: 422 and nothing posted', bare.status === 422 && bare.body.code === 'IDEMPOTENCY_KEY_REQUIRED' && (await entries(M)) === 0, said(bare));
  const oneKey = 'tf-' + crypto.randomUUID();
  const first = await keyed(oneKey);
  const replay = await keyed(oneKey);
  is('the same key twice: the first answer again, one posting', replay.status === 200 && replay.replay === 'true' && JSON.stringify(replay.body) === JSON.stringify(first.body) && (await entries(M)) === 1, said(replay));
  is('one move for the pair, both sides seen', first.status === 200 && first.body.done.length === 1 && first.body.refused.length === 0 && (await moneyIn(M, savings)) === 250000 && (await entries(M)) === 1, said(first));
  const again = await accept([pair(line(1, 0, 250000), line(2, 0, 250000))]);
  is('the press again posts nothing', again.status === 200 && again.body.done.length === 1 && again.body.done[0].duplicate === true && (await entries(M)) === 1, said(again));

  const later = await accept([pair(line(3, 5, 90000), line(4, 3, 90000))]);
  const moves = await call(M.own, 'GET', '/api/books/bank/transfers?from=' + dayBefore(today, 20) + '&to=' + today);
  const nine = ((moves.body && moves.body.moves) || []).find((one) => one.amount_minor === 90000);
  is('two days apart: dated the day the money left', later.status === 200 && later.body.done.length === 1 && !!nine && nine.posting_date === dayBefore(today, 5), said(later) + said(moves));
  is('the list says from which account to which, and matched', !!nine && nine.from === main.code && nine.to === savings && nine.to_name === 'Savings account' && nine.state === 'matched' && nine.currency === currency, JSON.stringify(nine));
  const own = (moves.body.accounts || []).filter((one) => one.code === main.code || one.code === savings);
  is('each bank account says a statement is asked for it', own.length === 2 && own.every((one) => one.statement_asked === true), JSON.stringify(moves.body.accounts));

  await accept([pair(line(5, 1, 10000), line(6, 1, 10000))]);
  const twin = await accept([pair(line(7, 1, 10000), line(8, 1, 10000))]);
  const asked = (twin.body && twin.body.refused && twin.body.refused[0]) || {};
  is('a second equal move the same day is asked, and nothing posted', asked.code === 'BANK_TRANSFER_STANDS' && (asked.existing || []).length === 1 && (await moneyIn(M, savings)) === 350000, said(twin));
  const another = await accept([pair(line(7, 1, 10000), line(8, 1, 10000), { another_than: (asked.existing || []).map((one) => one.entry_id) })]);
  is('"another one" posts it: savings holds 3,600.00', another.status === 200 && another.body.done.length === 1 && (await moneyIn(M, savings)) === 360000, said(another));

  const alone = await accept([pair(line(9, 1, 5000), null)]);
  is('one side only waits', alone.body.done.length === 0 && /not seen yet/.test((alone.body.refused[0] || {}).why || ''), said(alone));
  const late = await accept([pair(line(10, 16, 5100), line(11, 1, 5100))]);
  is('fifteen days apart is not one move', late.body.done.length === 0 && /up to 14 days/.test((late.body.refused[0] || {}).why || ''), said(late));
  const short = await accept([pair(line(12, 1, 5200), line(13, 1, 5100))]);
  is('amounts that differ are not posted', short.body.done.length === 0 && /differ/.test((short.body.refused[0] || {}).why || ''), said(short));

  const before = await entries(M);
  const used = await accept([pair(line(14, 1, 5300), line(2, 1, 5300))]);
  is('an arriving line already used undoes the whole pair', used.status === 200 && used.body.done.length === 0 && (await entries(M)) === before && (await moneyIn(M, savings)) === 360000, said(used));
  const wrong = await accept([pair(line(15, 1, 5400), line(16, 1, 5400))], currency === 'AUD' ? 'INR' : 'AUD');
  is('another money is refused in words', wrong.status >= 400 && wrong.status < 500 && (await entries(M)) === before, said(wrong));

  const cash = await withEntity(M.id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'cash'", [M.id])).then((r) => r.rows[0].code);
  const toCash = await accept([Object.assign(pair(line(17, 1, 5500), line(18, 1, 5500)), { to: cash })]);
  is('cash is not one of the two accounts', toCash.status === 200 && toCash.body.done.length === 0 && /bank accounts/.test(((toCash.body.refused || [])[0] || {}).why || '') && (await entries(M)) === before, said(toCash));
  const feb = await call(M.own, 'GET', '/api/books/bank/transfers?from=2026-02-31&to=' + today);
  const month13 = await accept([pair(Object.assign(line(19, 1, 5600), { date: '2026-13-01' }), line(20, 1, 5600))]);
  is('31 February and month 13 are refused in words, never a 500', feb.status === 422 && month13.status === 422 && (await entries(M)) === before, said(feb) + said(month13));

  /* a month the bank is signed off for takes no new move */
  const reserve = await call(M.own, 'POST', '/api/books/accounts', { name: 'Reserve account', parent_code: main.parent });
  const kept = String((reserve.body.account || reserve.body).code);
  const shut = dayBefore(today, 30);
  await call(M.own, 'POST', '/api/books/events', { event: 'expense', client_ref: 'setup:' + fp, class: 'rent', amount_minor: 100, date: shut, paid_from: main.code }); /* a month before the books start is not signed off: the books begin in that month */
  const signed = await call(M.own, 'POST', '/api/books/bank/statements', { account: kept, period_from: dayBefore(today, 40), period_to: shut, statement_end: shut, opening_minor: 0, closing_bank_minor: 0, closing_books_minor: 0, difference_minor: 0, exceptions_minor: 0, unmatched_lines: 0, currency, file_hash: fp.slice(0, 16) });
  const closed = await accept([Object.assign(pair(line(27, 35, 5700), line(28, 35, 5700)), { to: kept })]);
  const why = ((closed.body && closed.body.refused) || [])[0] || {};
  is('a month the bank is signed off for takes no move', signed.status === 201 && closed.status === 200 && closed.body.done.length === 0 && why.code === 'BANK_MONTH_CLOSED_TO_MOVES' && /signed off/.test(why.why) && (await entries(M)) === before, said(signed) + said(closed));

  const keeper = await bookkeeperOf(M, code, currency);
  const read = await call(keeper, 'GET', '/api/books/bank/transfers?from=' + dayBefore(today, 20) + '&to=' + today);
  is("the owner's bookkeeper without sight of costs reads the list", read.status === 200 && (read.body.moves || []).length === 4, said(read));
  const counter = { identity_id: crypto.randomUUID(), identity_type: 'actor', parent_entity_id: M.id, access_level: 'editor', hat: 'act', can_see_costs: false, display_name: 'Counter' };
  const counterRead = await call(counter, 'GET', '/api/books/bank/transfers?from=' + dayBefore(today, 20) + '&to=' + today);
  is('a counter seat without sight of costs is refused the list', counterRead.status === 403 && !(counterRead.body || {}).moves, said(counterRead));
  await query("UPDATE identities SET policy_flags = COALESCE(policy_flags, '{}'::jsonb) || jsonb_build_object('books_owner_approves', 'on') WHERE identity_id = $1", [M.id]);
  const press = () => call(keeper, 'POST', '/api/books/bank/transfers/accept', { currency, pairs: [pair(line(21, 1, 7000), line(22, 1, 7000))] });
  const held = await press();
  const wait = ((held.body && held.body.held) || [])[0] || {};
  is('owner approves: the move waits, nothing posted', held.status === 200 && !!wait.action_id && held.body.done.length === 0 && (await entries(M)) === before && (await moneyIn(M, savings)) === 360000, said(held));
  const twice = await press();
  is('pressed again: the same wait, no second one', twice.status === 200 && ((twice.body.held || [])[0] || {}).action_id === wait.action_id && !!wait.action_id && (await entries(M)) === before, said(twice));
  const hashOfWait = async (id) => { const view = (await call(M.own, 'GET', '/api/books-actions/' + id + '?store_id=' + M.id)).body; return ((view && view.action) || view || {}).body_hash; };
  const sent = await call(M.own, 'POST', '/api/books-actions/'+ wait.action_id + '/return', { store_id: M.id, body_hash: await hashOfWait(wait.action_id), reason: 'not our savings' });
  const after = await press();
  const no = ((after.body && after.body.refused) || [])[0] || {};
  is('sent back by the owner: a press says so, no new wait', sent.status < 300 && after.status === 200 && (after.body.held || []).length === 0 && no.code === 'ACTION_CLOSED' && /not our savings/.test(no.why) && (await entries(M)) === before, said(sent) + said(after));
  const other = () => call(keeper, 'POST', '/api/books/bank/transfers/accept', { currency, pairs: [pair(line(25, 1, 7100), line(26, 1, 7100))] });
  const second = (((await other()).body || {}).held || [])[0] || {};
  const yes = await call(M.own, 'POST', '/api/books-actions/'+ second.action_id + '/accept', { store_id: M.id, body_hash: await hashOfWait(second.action_id), total_minor: 7100, currency });
  const posted = await entries(M);
  const past = await other();
  is('accepted by the owner: a press says it is in, posts nothing', yes.status < 300 && posted === before + 1 && past.status === 200 && (past.body.held || []).length === 0 && (past.body.done || []).length === 0 && /already holds/.test(((past.body.refused || [])[0] || {}).why || '') && (await entries(M)) === posted, said(yes) + said(past));

  const periods = (await call(M.own, 'GET', '/api/books/periods')).body;
  const ended = ((periods.periods || periods.rows || periods) || []).filter((row) => Number(row.period) >= 1 && String(row.end_date).slice(0, 10) < dayBefore(today, 20) && row.status === 'open').sort((x, y) => String(y.end_date).localeCompare(String(x.end_date)))[0];
  const locked = ended ? await call(M.own, 'POST', '/api/books/periods/' + ended.fiscal_year + '/' + ended.period + '/lock', {}) : { status: 0 };
  const last = ended ? String(ended.end_date).slice(0, 10) : today;
  const inLocked = await accept([pair({ ref: 'bank:' + fp + '-23', date: last, amount_minor: 8000 }, { ref: 'bank:' + fp + '-24', date: dayBefore(last, -2), amount_minor: 8000 })]);
  is('money that left in a locked month posts nothing', locked.status === 200 && inLocked.status === 200 && inLocked.body.done.length === 0 && /lock/i.test(((inLocked.body.refused || [])[0] || {}).why || '') && (await entries(M)) === posted, said(locked) + said(inLocked));

  /* the OTHER side of a standing move answered as something else: asked, never posted unasked (else the bank holds it twice) */
  const klass = (await call(M.own, 'GET', '/api/books/events')).body.picks.income_class[0].code;
  const event = (body) => call(M.own, 'POST', '/api/books/events', body);
  const day = dayBefore(today, 1);
  const income = (no, amount, date) => ({ event: 'other_income', client_ref: 'bank:' + fp + '-' + no, class: klass, amount_minor: amount, date: date || day, into: savings });
  const spend = (no, amount, more) => Object.assign({ event: 'expense', client_ref: 'bank:' + fp + '-' + no, class: 'rent', amount_minor: amount, date: day, paid_from: main.code }, more);
  const typed = (amount) => event({ event: 'contra', client_ref: RUN + code + amount, from: main.code, to: savings, amount_minor: amount, date: day });
  await typed(6100); /* no statement line yet: both sides free */
  const held0 = await moneyIn(M, savings); /* 3,671.00 + 61.00 */
  const paid0 = await moneyIn(M, main.code);
  /* everything a refused line could leave behind: entries, their lines, claimed bank lines, rows waiting to be sent, and the numbers used (a table, so an undone write gives its number back) */
  const traces = () => withEntity(M.id, (h) => h.query('SELECT (SELECT count(*) FROM journal_entry WHERE entity_id = $1)::int AS entries, (SELECT count(*) FROM journal_line WHERE entity_id = $1)::int AS lines, (SELECT count(*) FROM books_bank_line WHERE entity_id = $1)::int AS claimed, (SELECT count(*) FROM books_outbox WHERE entity_id = $1)::int AS outbox, (SELECT COALESCE(SUM(next_no), 0) FROM books_counter WHERE entity_id = $1)::int AS numbers', [M.id])).then((r) => r.rows[0]);
  const t0 = await traces();
  const asIncome = await event(income(31, 6100));
  const found = ((asIncome.body && asIncome.body.existing) || [])[0] || {};
  is('the arriving side answered as income is asked, naming the move', held0 === 373200 && asIncome.status === 409 && asIncome.body.code === 'BANK_TRANSFER_STANDS' && !!found.entry_id && found.from === main.code && found.to === savings && found.posting_date === day && (await moneyIn(M, savings)) === held0, said(asIncome));
  const asExpense = await event(spend(32, 6100));
  is('the leaving side answered as an expense is asked', asExpense.status === 409 && asExpense.body.code === 'BANK_TRANSFER_STANDS' && (await moneyIn(M, main.code)) === paid0, said(asExpense));
  const t1 = await traces();
  is('asked by hand: no entry, line, claim, waiting row or number stays behind', JSON.stringify(t1) === JSON.stringify(t0), JSON.stringify([t0, t1]));
  const batch = await call(M.own, 'POST', '/api/books/events/batch', { events: [income(33, 6100), income(34, 50)] });
  const t2 = await traces();
  is('in bulk only the other line leaves anything: one entry, one number', t2.entries === t1.entries + 1 && t2.lines === t1.lines + 2 && t2.claimed <= t1.claimed + 1 && t2.outbox === t1.outbox && t2.numbers === t1.numbers + 1, JSON.stringify([t1, t2]));
  is('a batch leaves that line waiting and posts the other', batch.status === 200 && batch.body.posted === 1 && batch.body.failed === 1 && /already in your books/.test(JSON.stringify(batch.body.results)) && (await moneyIn(M, savings)) === held0 + 50, said(batch));
  const far = await event(income(35, 6100, dayBefore(today, 16)));
  is('the same amount outside 14 days is plain income', far.status === 200 && (await moneyIn(M, savings)) === held0 + 6150, said(far));
  const same = await event({ event: 'contra', client_ref: 'bank:' + fp + '-31', from: main.code, to: savings, amount_minor: 6100, date: day, line_account: savings, same_entry: found.entry_id });
  is('"same transfer" takes the free side and posts nothing', same.status === 200 && same.body.duplicate === true && (await moneyIn(M, savings)) === held0 + 6150, said(same));
  const next = await event(income(36, 6100));
  is('a second equal line is then a normal line', next.status === 200 && (await moneyIn(M, savings)) === held0 + 12250, said(next));
  const anew = await event(spend(32, 6100, { another_than: [found.entry_id] }));
  is('"another payment" posts the expense once', anew.status === 200 && (await moneyIn(M, main.code)) === paid0 - 6100, said(anew));
  const gone = await typed(6200);
  await call(M.own, 'POST', '/api/books/entries/' + gone.body.entry_id + '/reverse', { reason: 'typed by mistake', date: day });
  const free = await event(income(37, 6200));
  is('a reversed move stops nothing', free.status === 200 && (await moneyIn(M, savings)) === held0 + 18450, said(gone) + said(free));
  const waiting = await call(keeper, 'POST', '/api/books/events', income(38, 6300));
  await typed(6300); /* the move is made while the line waits */
  const id = ((waiting.body || {}).action || waiting.body || {}).action_id;
  const shown = (await call(M.own, 'GET', '/api/books-actions/' + id + '?store_id=' + M.id)).body || {};
  const t3 = await traces();
  const taken = await call(M.own, 'POST', '/api/books-actions/' + id + '/accept', { store_id: M.id, body_hash: (shown.action || shown).body_hash, total_minor: 6300, currency });
  is('the owner accepting a waiting line is asked too, and nothing stays', waiting.status === 202 && taken.status === 409 && taken.body.code === 'BANK_TRANSFER_STANDS' && JSON.stringify(await traces()) === JSON.stringify(t3), said(waiting) + said(taken));
  /* 2,505.00 leaves, 2,480.00 arrives: a person ticks the bank's fee of 25.00 (the bookkeeper's approval is the owner's own press here) */
  const [main1, save1] = [await moneyIn(M, main.code), await moneyIn(M, savings)];
  const short2 = (fee) => accept([pair(line(39, 1, 250500), line(40, 1, 248000), fee === undefined ? {} : { fee_minor: fee })]);
  const [none, wrong2] = [await short2(), await short2(2000)];
  is('less arrived: no fee stated, or a wrong one, posts nothing', (none.body.done || []).length === 0 && (wrong2.body.done || []).length === 0 && (await moneyIn(M, savings)) === save1, said(none) + said(wrong2));
  const feed = await short2(2500);
  is('the fee ticked: one entry, what arrived into savings, all of it out of the main bank', feed.status === 200 && (feed.body.done || []).length === 1 && (await moneyIn(M, savings)) === save1 + 248000 && (await moneyIn(M, main.code)) === main1 - 250500, said(feed));
  /* "same transfer" with both lines is one write: the second already used leaves the first free */
  const stand = (await typed(6400)).body.entry_id;
  const free2 = await traces();
  const half = await accept([pair(line(41, 1, 6400), line(2, 1, 6400), { same_entry: stand })]);
  is('a refused "same transfer" leaves neither line claimed', half.status === 200 && (half.body.done || []).length === 0 && (half.body.refused || []).length === 1 && JSON.stringify(await traces()) === JSON.stringify(free2), said(half) + JSON.stringify([free2, await traces()]));
  const whole = await accept([pair(line(41, 1, 6400), line(42, 1, 6400), { same_entry: stand })]);
  is('both lines free: both claimed, nothing posted', whole.status === 200 && (whole.body.done || []).length === 1 && (await traces()).claimed === free2.claimed + 2 && (await traces()).entries === free2.entries, said(whole));
  /* the books not ready (the store says an update is still to arrive): both doors answer 503 in words */
  const store = require(path.join(API, 'lib', 'books-store.js')), real = store.accounts;
  store.accounts = async () => { throw Object.assign(new Error('the books tables are still to arrive'), { code: 'BOOKS_NOT_MIGRATED' }); };
  let down;
  try {
    down = [await call(M.own, 'GET', '/api/books/bank/transfers?from=' + day + '&to=' + today), await accept([pair(line(45, 1, 100), line(46, 1, 100))])];
  } finally {
    store.accounts = real;
  }
  is('books not ready: both doors say 503', down.every((r) => r.status === 503 && r.body.code === 'BOOKS_NOT_MIGRATED'), down.map(said).join(' '));
  if (code === 'AU') { /* a figure, not a check: 100 lines in one bulk accept, with moves near (the worst case) and 40 days back (no move near) */
    for (const [label, back, first] of [['moves near', 1, 100], ['no move near', 20, 300]]) {
      const events = Array.from({ length: 100 }, (_, i) => income(first + i, 1 + i, dayBefore(today, back)));
      const started = Date.now(), asked = global.__queries || 0; /* counted only when a preload keeps the count */
      const out = await call(M.own, 'POST', '/api/books/events/batch', { events });
      console.log('  bench: 100 lines, ' + label + ': ' + (Date.now() - started) + ' ms, ' + ((global.__queries || 0) - asked) + ' queries, posted ' + ((out.body || {}).posted));
    }
  }
}

/** the shop's own accountant: a manager who edits, holds the whole business and may not see costs */
async function bookkeeperOf(M, code, currency) {
  const { rows: [made] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, $4, $5, $6, 'editor', true, false, 'manager') RETURNING identity_id, display_name", [M.own.bridge_id + 'k', 'Keeper ' + RUN + code, M.id, code, currency, (M.own.bridge_id + 'k').toLowerCase()]);
  return { identity_id: made.identity_id, identity_type: 'actor', parent_entity_id: M.id, bridge_id: M.own.bridge_id, display_name: made.display_name, access_level: 'editor', whole_entity: true, can_see_costs: false, hat: 'manager' };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-bank-transfers.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-events-batch.js')));
  app.use('/api/books-actions', require(path.join(API, 'routes', 'books-actions.js'))); /* the owner's own door for a held entry */
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const [n, one] of COUNTRIES.entries()) if (!process.env.BENCH_AU_ONLY || one[0] === 'AU') await country(one, n); /* a timing run times one country; the count below then fails, on purpose */
  } finally {
    server.close();
  }
}
main().then(() => {
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  if (pass + fail !== EACH * COUNTRIES.length) { console.error('  ran ' + (pass + fail) + ' of ' + EACH * COUNTRIES.length + ' checks'); process.exit(1); }
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
