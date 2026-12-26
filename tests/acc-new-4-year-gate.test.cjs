/**
 * tests/acc-new-4-year-gate.test.cjs — API-new-1 and CTY-new-1 (l16-accfix, e2e money test 16 Nov): THE YEAR-CLOSE REFUSAL CARRIES THE PERIOD CODES, AND AE'S GATE FIRES WITHOUT A STAGGER.
 * Through real Express over the in-memory ledger (no database).
 *   · AU: the refusal return_open names the four BAS periods by label AND by code (period_codes: 2026-Q1 .. 2027-Q4; Jul-Sep 2026 is 2026-Q1), in the same order, and the first code is
 *     accepted by POST /gst/close as it stands (carried: the code the refusal asked for is the code the door takes); the labels still read in `periods` and in the `why`.
 *   · AE: no FTA stagger is stored, so there is no period table: the gate asks the stagger-free question (is every month of the year covered by a closed tax period?). Before: the status
 *     had no return_open and the year closed with no VAT201 closed. Now: twelve open months named, no codes (said), the close is 422 PERIOD_RETURN_OPEN with nothing written; each close
 *     shrinks the list; with every month closed the year closes (200). A shop that charges no tax (no TRN) has no gate.
 * Needs the books engines (BOOKS_ENGINES_SRC or the sibling ../chitbridge-engines/src). Run: node tests/acc-new-4-year-gate.test.cjs
 */
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));

const AU = 'aaaaaaaa-6666-4111-8111-111111111111', AE = 'eeeeeeee-6666-4111-8111-111111111111', AENOTRN = 'eeeeeeee-7777-4111-8111-111111111111';
const owner = (id, name) => ({ identity_id: id, identity_type: 'entity', display_name: name });
let WHO = owner(AU, 'Bondi Grocer');
const authStub = Object.assign((req, res, next) => { req.identity = WHO; next(); }, {
  entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id,
  requireScope: () => (req, res, next) => next(),
});
const call = (port, method, p, body) => new Promise((done) => {
  const b = JSON.stringify(body || {});
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) } },
    (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) { j = { raw }; } done({ status: res.statusCode, body: j }); }); });
  r.end(b);
});

(async () => {
  console.log('\n== the year close: period codes in the refusal (AU) and the gate without a stagger (AE) ==\n');
  const X = H.load({ auth: authStub });
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
  X.T.identities.push({ identity_id: AU, gstn: '12345679016', display_name: 'Bondi Grocer', country: 'AU', policy_flags: { gst_registration: 'regular' } },
    { identity_id: AE, gstn: '100123456700003', display_name: 'Deira Stores', country: 'AE', policy_flags: { gst_registration: 'regular' } },
    { identity_id: AENOTRN, gstn: null, display_name: 'Karama Stall', country: 'AE', policy_flags: {} });
  const K = require(path.join(H.API, 'lib', 'books-hooks'));
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0); const port = srv.address().port;
  const q = (m, p, b) => call(port, m, '/api/books' + p, b);
  let DAY = '2026-07-20'; const realDay = K.dayOf;
  K.dayOf = (ts, c) => (ts instanceof Date && Math.abs(ts.getTime() - Date.now()) < 5000 ? DAY : realDay(ts, c));
  const returnOpen = (body) => (body.refusals || []).find((r) => r.name === 'return_open');

  /* -- AU: the codes -- */
  const FY = '2026-27', CODES = ['2026-Q1', '2026-Q2', '2027-Q3', '2027-Q4'];
  await X.store.saveSetting(X.db, AU, { enabled: false, country: 'AU' });
  ok('AU: the ledger is on', (await q('POST', '/enable', {})).body.ok === true);
  DAY = '2027-07-10';
  const s0 = await q('GET', '/year/' + FY + '/status'), ro = returnOpen(s0.body);
  ok('AU status: return_open carries the four labels', ro && ro.periods.length === 4 && /Q1/.test(ro.periods[0]), JSON.stringify(ro));
  eq('AU: and the four codes the close takes, in the same order (Jul-Sep 2026 is 2026-Q1)', ro && ro.period_codes, CODES);
  ok('AU: the sentence shows each label with its code', ro && CODES.every((code) => ro.why.indexOf('[' + code + ']') >= 0) && /Close each BAS period first/.test(ro.why), ro && ro.why);
  const c0 = await q('POST', '/year/' + FY + '/close', {});
  ok('AU close: 422 PERIOD_RETURN_OPEN with period_codes beside it', c0.status === 422 && c0.body.code === 'PERIOD_RETURN_OPEN' && returnOpen(c0.body) && returnOpen(c0.body).period_codes.length === 4, JSON.stringify(c0.body));
  const q1 = await q('POST', '/gst/close', { period: ro.period_codes[0], client_ref: 'q1' });
  ok('AU: the first code of the refusal is the code POST /gst/close takes (200)', q1.status === 200 && q1.body.ok === true, JSON.stringify(q1.body));
  const s1 = await q('GET', '/year/' + FY + '/status');
  eq('AU: after it, the labels and the codes shrink together (3 labels, codes without 2026-Q1)', [returnOpen(s1.body).periods.length, returnOpen(s1.body).period_codes], [3, CODES.slice(1)]);

  /* -- AE: no stagger stored -- */
  const AEFY = '2026';
  DAY = '2026-01-05';
  WHO = owner(AE, 'Deira Stores');
  await X.store.saveSetting(X.db, AE, { enabled: false, country: 'AE' });
  ok('AE: the ledger is on', (await q('POST', '/enable', {})).body.ok === true);
  await X.store.lowerStart(X.db, AE, '2026-01-05T00:00:00Z'); /* switched on on the simulated day (DAY above): the books' start the PATTERN-A close gate reads, so January 2026 is not "before your books" */
  DAY = '2027-01-10';
  const a0 = await q('GET', '/year/' + AEFY + '/status'), ra = returnOpen(a0.body);
  ok('AE status: return_open FIRES with no stagger stored, naming the twelve open months', a0.status === 200 && ra && ra.periods.length === 12 && ra.periods[0] === 'Jan 2026' && ra.periods[11] === 'Dec 2026' && a0.body.can_close === false, JSON.stringify(a0.body.refusals));
  ok('AE: no codes (the code names the FTA stagger, which the shop gives when it closes) and the sentence says so', ra && ra.period_codes.length === 0 && /Close each VAT return period first/.test(ra.why) && /give it in Country setup first/.test(ra.why), ra && ra.why);
  const ac = await q('POST', '/year/' + AEFY + '/close', {});
  ok('AE close: 422 PERIOD_RETURN_OPEN, nothing hard-locked', ac.status === 422 && ac.body.code === 'PERIOD_RETURN_OPEN' && X.T.periods.filter((p) => p.entity_id === AE).every((p) => p.status !== 'hard_locked'), JSON.stringify(ac.body));
  const m1 = await q('POST', '/gst/close', { period: '2026-01', stagger: 'monthly', client_ref: 'ae-01' });
  ok('AE: closing January (monthly stagger) answers 200', m1.status === 200 && m1.body.ok === true, JSON.stringify(m1.body));
  const a1 = await q('GET', '/year/' + AEFY + '/status');
  ok('AE: eleven months left, January gone from the list', returnOpen(a1.body) && returnOpen(a1.body).periods.length === 11 && returnOpen(a1.body).periods[0] === 'Feb 2026', JSON.stringify(a1.body.refusals));
  for (let month = 2; month <= 12; month++) {
    const code = '2026-' + String(month).padStart(2, '0');
    const r = await q('POST', '/gst/close', { period: code, stagger: 'monthly', client_ref: 'ae-' + code });
    if (r.status !== 200) ok(code + ' closes', false, JSON.stringify(r.body));
  }
  const a2 = await q('GET', '/year/' + AEFY + '/status');
  ok('AE: every month covered, so no return_open and can_close is true', !returnOpen(a2.body) && a2.body.can_close === true, JSON.stringify(a2.body));
  const ac2 = await q('POST', '/year/' + AEFY + '/close', {});
  ok('AE CLOSE answers 200', ac2.status === 200 && ac2.body.ok === true, JSON.stringify(ac2.body));

  /* -- AE with no TRN: no gate -- */
  WHO = owner(AENOTRN, 'Karama Stall');
  DAY = '2026-01-05';
  await X.store.saveSetting(X.db, AENOTRN, { enabled: false, country: 'AE' });
  ok('AE no TRN: the ledger is on', (await q('POST', '/enable', {})).body.ok === true);
  await X.store.lowerStart(X.db, AENOTRN, '2026-01-05T00:00:00Z'); /* as above: the simulated switch-on day is the books' start */
  DAY = '2027-01-10';
  const a3 = await q('GET', '/year/' + AEFY + '/status');
  ok('AE no TRN: no return_open (it files no VAT201)', !returnOpen(a3.body), JSON.stringify(a3.body.refusals));
  /* -- ACC-648: a month hard locked by hand before the year close. The close without the declaration is still refused and leaves it; with it, the month is closed with the year and keeps the words typed -- */
  const AU2 = 'aaaaaaaa-7777-4111-8111-111111111111';
  X.T.identities.push({ identity_id: AU2, gstn: '12345679016', display_name: 'Manly Grocer', country: 'AU', policy_flags: { gst_registration: 'regular' } });
  WHO = owner(AU2, 'Manly Grocer');
  DAY = '2026-07-20';
  await X.store.saveSetting(X.db, AU2, { enabled: false, country: 'AU' });
  ok('AU2: the ledger is on', (await q('POST', '/enable', {})).body.ok === true);
  await X.store.lowerStart(X.db, AU2, '2026-07-20T00:00:00Z');
  DAY = '2027-07-10';
  const locked = await q('POST', '/periods/' + FY + '/1/lock', { reason: 'Shelf count done', hard: true });
  ok('AU2: July hard locked by hand', locked.status === 200, JSON.stringify(locked.body));
  const nil = await q('POST', '/gst/close', { period: CODES[0], client_ref: 'au2-q1' });
  const after = returnOpen((await q('GET', '/year/' + FY + '/status')).body);
  ok('AU2: a close with nothing to set off closes the quarter although July stays locked by hand (its own marker)', nil.status === 200 && after && after.periods.length === 3 && after.period_codes.indexOf(CODES[0]) < 0, JSON.stringify([nil.body, after]));
  const marks = async () => X.T.changes.filter((c) => c.entity_id === AU2 && c.table_name === 'tax_close' && c.field === 'closed_nil').length;
  const again = await q('POST', '/gst/close', { period: CODES[0], client_ref: 'au2-q1-again' });
  eq('ACC-655: a second Close answers the closed quarter again (no entry, one marker), it is not refused as locked', [again.status, again.body.duplicate, again.body.nothing_to_set_off, await marks()], [200, true, true, 1]);
  for (let month = 2; month <= 12; month++) await q('POST', '/periods/' + FY + '/' + month + '/lock', { reason: 'Month checked' }); /* a year closes only with every month locked */
  const never = await q('POST', '/gst/close', { period: CODES[1], client_ref: 'au2-q2' });
  eq('ACC-655: a quarter never closed whose months are locked by hand is still refused, as locked', [never.status, never.body.code], [409, 'PERIOD_LOCKED']);
  /* -- ACC-655, the other side: the marker does not answer for a quarter opened again. A nil close, September opened as an amendment, a sale of 1,000.00 + GST 100.00 -- */
  const amended = async (id, name, handLock) => {
    X.T.identities.push({ identity_id: id, gstn: '12345679016', display_name: name, country: 'AU', policy_flags: { gst_registration: 'regular' } });
    WHO = owner(id, name); DAY = '2026-07-20';
    await X.store.saveSetting(X.db, id, { enabled: false, country: 'AU' }); await q('POST', '/enable', {});
    await X.store.lowerStart(X.db, id, '2026-07-20T00:00:00Z'); DAY = '2027-07-10';
    await q('POST', '/gst/close', { period: CODES[0], client_ref: id + 'a' });
    const opened = await q('POST', '/periods/' + FY + '/3/unlock', { reason: 'a late sale', amend_tax: true });
    await X.B.postEntry(X.db, id, { type: 'walkin_day', ref: id + 's', date: '2026-09-10', currency: 'AUD', modes: { cash: 1100 }, by_rate: [{ rate: 10, taxable: 1000, gst: 100 }] });
    if (handLock) await q('POST', '/periods/' + FY + '/3/lock', { reason: 'Checked by hand', hard: handLock === 'hard' });
    const answer = await q('POST', '/gst/close', { period: CODES[0], client_ref: id + 'b' });
    return { opened: opened.status, answer, september: X.T.periods.find((p) => p.entity_id === id && p.fiscal_year === FY && Number(p.period) === 3) };
  };
  const open = await amended('aaaaaaaa-8888-4111-8111-111111111111', 'Dee Why Grocer');
  eq('ACC-655 (a): opened again with a late sale, Close closes it anew (GST 100.00), not "already closed", and September is locked again',
    [open.opened, open.answer.status, !!open.answer.body.duplicate, open.answer.body.payable_minor, open.september.status !== 'open'], [200, 200, false, { gst_minor: 10000 }, true]);
  for (const [id, name, how] of [['aaaaaaaa-9999-4111-8111-111111111111', 'Avalon Grocer', 'soft'], ['aaaaaaaa-aaaa-4111-8111-111111111111', 'Newport Grocer', 'hard']]) {
    const shut = await amended(id, name, how);
    eq('ACC-655 (b): opened, sale, then locked by hand (' + how + '): Close is refused as locked', [shut.answer.status, shut.answer.body.code], [409, 'PERIOD_LOCKED']);
  }
  /* -- ACC-657: the year close and the returns list ask what the close asks. A quarter closed with nothing and opened again is not closed -- */
  const nilClosed = async (id, name) => {
    X.T.identities.push({ identity_id: id, gstn: '12345679016', display_name: name, country: 'AU', policy_flags: { gst_registration: 'regular' } });
    WHO = owner(id, name); DAY = '2026-07-20';
    await X.store.saveSetting(X.db, id, { enabled: false, country: 'AU' }); await q('POST', '/enable', {});
    await X.store.lowerStart(X.db, id, '2026-07-20T00:00:00Z'); DAY = '2027-07-10';
    await q('POST', '/gst/close', { period: CODES[0], client_ref: id + 'a' });
  };
  const month3 = (id) => X.T.periods.find((p) => p.entity_id === id && p.fiscal_year === FY && Number(p.period) === 3);
  const seen = async () => {
    const named = returnOpen((await q('GET', '/year/' + FY + '/status')).body);
    const listed = ((await q('GET', '/returns')).body.periods || []).find((p) => p.period === CODES[0]);
    return [!!named && named.period_codes.indexOf(CODES[0]) >= 0, listed && listed.closed];
  };
  const A = 'aaaaaaaa-bbbb-4111-8111-111111111111';
  await nilClosed(A, 'Freshwater Grocer');
  eq('ACC-657 nothing opened: the year does not name the quarter, the returns list says closed', await seen(), [false, true]);
  const reopened = await q('POST', '/periods/' + FY + '/3/unlock', { reason: 'a late bill', amend_tax: true });
  eq('ACC-657 opened again: the year close names the quarter, the returns list says open', [reopened.status].concat(await seen()), [200, true, false]);
  const H1 = 'aaaaaaaa-cccc-4111-8111-111111111111';
  await nilClosed(H1, 'Curl Curl Grocer');
  const closeWords = month3(H1).reason;
  const hard = await q('POST', '/periods/' + FY + '/3/lock', { reason: 'Checked by hand', hard: true });
  const logged = JSON.stringify(X.T.changes.filter((c) => c.entity_id === H1 && c.table_name === 'fiscal_period').slice(-1));
  eq('ACC-657 hard lock by hand over the close: both words stay, in the month and in the change log, and it stays closed',
    [hard.status, month3(H1).reason === closeWords + ' (locked by hand: Checked by hand)', logged.indexOf('(locked by hand: Checked by hand)') >= 0, await seen()], [200, true, true, [false, true]]);
  const H2 = 'aaaaaaaa-dddd-4111-8111-111111111111';
  await nilClosed(H2, 'Harbord Grocer');
  Object.assign(month3(H2), { status: 'hard_locked', reason: 'Checked by hand' }); /* as a hard lock left it before this change: the close's words are gone */
  eq('ACC-657 hard locked before this change: reads open, the quarter is named', await seen(), [true, false]);
  const unlocked = await q('POST', '/periods/' + FY + '/3/unlock', { reason: 'to close the quarter again' });
  const reclosed = await q('POST', '/gst/close', { period: CODES[0], client_ref: H2 + 'b' });
  eq('ACC-657 the way out: open the newest hard-locked month with a reason, Close the quarter again, it reads closed', [unlocked.status, reclosed.status, await seen()], [200, 200, [false, true]]);
  /* -- ACC-657: a year closed or declared on the owner's word, then reopened. The year's words replace the close's, so each marked month says whether the tax close still stood -- */
  const lockRest = async () => { for (let month = 4; month <= 12; month++) await q('POST', '/periods/' + FY + '/' + month + '/lock', { reason: 'Month checked' }); };
  const afterReopen = async (id) => {
    const reopen = await q('POST', '/year/' + FY + '/reopen', { reason: 'late correction' });
    return [reopen.status, month3(id).status !== 'open', (await seen())[1]];
  };
  const D1 = 'aaaaaaaa-eeee-4111-8111-111111111111';
  await nilClosed(D1, 'Seaforth Grocer');
  await lockRest();
  const declared = await q('POST', '/year/' + FY + '/close', { returns_lodged: true });
  eq('ACC-657 never opened, year closed on the declaration (another quarter open), reopened: closed again', [declared.status].concat(await afterReopen(D1)), [200, 200, true, true]);
  const D2 = 'aaaaaaaa-ffff-4111-8111-111111111111';
  await nilClosed(D2, 'Balgowlah Grocer');
  for (const code of CODES.slice(1)) await q('POST', '/gst/close', { period: code, client_ref: D2 + code });
  const shutYear = await q('POST', '/year/' + FY + '/close', {});
  const said = await q('POST', '/year/' + FY + '/close', { returns_lodged: true });
  eq('ACC-657 never opened, year closed, the declaration said later, reopened: closed again', [shutYear.status, said.body.declared].concat(await afterReopen(D2)), [200, true, 200, true, true]);
  const D3 = 'bbbbbbbb-aaaa-4111-8111-111111111111';
  await nilClosed(D3, 'Clontarf Grocer');
  await q('POST', '/periods/' + FY + '/3/unlock', { reason: 'a late sale', amend_tax: true });
  await q('POST', '/periods/' + FY + '/3/lock', { reason: 'Checked by hand' });
  await lockRest();
  const lodged = await q('POST', '/year/' + FY + '/close', { returns_lodged: true });
  eq('ACC-657 opened before the declaration, reopened: the quarter stays open', [lodged.status].concat(await afterReopen(D3)), [200, 200, false, false]);
  WHO = owner(AU2, 'Manly Grocer');
  const july =() => X.T.periods.find((p) => p.entity_id === AU2 && p.fiscal_year === FY && Number(p.period) === 1);
  const refused = await q('POST', '/year/' + FY + '/close', {});
  eq('AU2: without the declaration the close is refused and July keeps only its own words', [refused.status, refused.body.code, july().reason], [422, 'PERIOD_RETURN_OPEN', 'Shelf count done']);
  const closedNow = await q('POST', '/year/' + FY + '/close', { returns_lodged: true });
  ok('AU2: with the declaration the year closes', closedNow.status === 200 && closedNow.body.ok === true, JSON.stringify(closedNow.body));
  eq('AU2: July carries the year close words, the words typed behind, the declaration last', july().reason, 'Year close ' + FY + ' (locked by hand before: Shelf count done) — returns lodged outside the books');
  july().reason = 'Shelf count done'; /* a year closed before this change: July kept only the hand words */
  const later = await q('POST', '/year/' + FY + '/close', { returns_lodged: true });
  eq('AU2: a declaration made after the close keeps the words of a month locked by hand', [later.status, july().reason], [200, 'Year close ' + FY + ' (locked by hand before: Shelf count done) — returns lodged outside the books']);
  srv.close();
  console.log('\n' + (fail ? '  FAILED ' + fail : '  passed ' + pass) + ' of ' + (pass + fail) + ' checks\n');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
