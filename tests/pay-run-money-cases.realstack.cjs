'use strict';
/**
 * tests/pay-run-money-cases.realstack.cjs — the money of a pay run through the routes on the REAL stack (payroll 1e, cases S1 to S14). OWNER cb-people · RISK money
 * HAND FIGURES (A$ minor units, worked BEFORE the build; HAND-1230.md): a run of one person, gross 100.00 with no tax, so net 100.00; then redone at 20.00, 10.00, 20.00, 120.00.
 *   S1 advance 80.00, then 90.00 (never 170.00), back to 80.00, then 0 with 20.00 owed · S2 the payment reversed after a redo: the advance falls with it · S3 money that names nobody: a redo is refused until it is named ·
 *   S4 the reversal and the new run are posted on one day · S5 two redos at once: the second stops · S6 reversed alone, then the same days run again: the advance comes back first ·
 *   S7 two people of one name · S8 a changed name is the same person · S9 a row known by name alone takes no money against a person.
 * ALWAYS TRUE, checked after every step: per person paid = settled net + advance; money out of the bank = the sum over persons + what names nobody.
 * Run: the realstack runner (API_BASE, TRUTH_DB). Writes through routes only; the database is read with SELECT.
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { j, raw, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt } = require('./lib/shop-day.cjs');

const RUN = 'pm' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const DAY = shopDayAt(-1, ZONE);
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' } };
let n = 0;
const ref = () => RUN + '-' + ++n;
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const event = (shop, body) => books(shop.token, '/events', { method: 'POST', body: Object.assign({ date: DAY, client_ref: ref() }, body) });
const code = (r) => r.b && (r.b.code || (r.b.problem && r.b.problem.code));
const said = (x) => JSON.stringify(x).slice(0, 240);
let pg = null;

/* money is per person only for a person with an id; a row known by name alone is money not said to whom */
const KIT = '11111111-1111-4111-8111-111111111111', SAM_A = '22222222-2222-4222-8222-222222222222', SAM_B = '33333333-3333-4333-8333-333333333333';
const person = (id, name, gross) => Object.assign({ name, gross_minor: gross, withheld_minor: 0, super_minor: 0 }, id ? { employee_id: id } : {});
const run = (shop, gross, more) => event(shop, Object.assign({ kind: 'pay_run', class: 'wages', period_from: DAY, period_to: DAY, employees: [person(KIT, 'Kit Lowen', gross)] }, more));
const pay = (shop, minor, more) => event(shop, Object.assign({ kind: 'staff_payment', pays: 'net_wages', amount_minor: minor, paid_from: 'bank' }, more));
const named = (shop, runId, minor) => pay(shop, minor, { run_id: runId, people: [{ person: KIT, amount_minor: minor }] });
const reverse = (shop, entryId) => books(shop.token, '/entries/' + entryId + '/reverse', { method: 'POST', body: { reason: 'wrong' } });
const posted = (reply, what) => ok(reply, what).b.entry_id;

/** the person's money rows that are live, and what the ledgers say */
async function state(shop) {
  const rows = (await pg.query('SELECT m.kind, m.amount_minor::bigint AS minor, m.employee_id::text AS who FROM pay_run_money m WHERE m.entity_id = $1 AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = m.entity_id AND r.reverses_entry_id = m.entry_id)', [shop.entity])).rows;
  const sum = (kind) => rows.filter((row) => row.kind === kind).reduce((total, row) => total + Number(row.minor), 0);
  const closing = async (account) => Math.abs(ok(await books(shop.token, '/ledger/' + account + '?from=' + DAY + '&to=' + DAY), 'ledger ' + account).b.closing_minor);
  const owed = ok(await books(shop.token, '/bs?asOf=' + DAY), 'balance sheet').b.wages_owed.wages_payable_minor;
  const whose = (id) => rows.filter((row) => row.who === id && row.kind === 'paid').reduce((total, row) => total + Number(row.minor), 0);
  return { whose, paid: sum('paid'), advance: sum('to_advance') - sum('from_advance'), ledgerAdvance: await closing(shop.advance), bankOut: await closing('bank'), owed };
}
/** the always-true check, then the step's hand figures; `net` = the net of the live run, `unnamed` = money out naming nobody */
async function holds(shop, net, want, unnamed) {
  const got = await state(shop);
  const settled = got.paid - got.advance;
  expect(settled >= 0 && settled <= net, 'paid = settled + advance, settled within the net ' + net + ': ' + said(got));
  expect(got.bankOut === got.paid + (unnamed || 0), 'bank out = persons + unattributed: ' + said(got));
  expect(got.advance === got.ledgerAdvance, 'the advance rows equal the advance ledger: ' + said(got));
  expect(got.paid === want.paid && got.advance === want.advance && got.owed === want.owed, 'expected ' + said(want) + ', got ' + said(got));
}

const BEFORE = shopDayAt(-2, ZONE), TODAY = shopDayAt(0, ZONE), NEXT = shopDayAt(1, ZONE);
/** what a ledger holds, from the first day used to today */
const balance = async (shop, account) => Math.abs(ok(await books(shop.token, '/ledger/' + account + '?from=' + BEFORE + '&to=' + TODAY), 'ledger ' + account).b.closing_minor);

/** a fresh shop with one advance ledger */
async function shopWith(tag) {
  const shop = await freshShop(RUN + tag, 'Cafe ' + tag, AU);
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const group = ok(await books(shop.token, '/accounts'), 'chart').b.accounts.find((a) => a.is_group && a.name === 'Advances and Prepayments');
  shop.advance = ok(await books(shop.token, '/accounts', { method: 'POST', body: { name: 'Kit advance', parent_code: group.code } }), 'advance ledger').b.account.code;
  return shop;
}
/** a shop whose one run of 100.00 is paid to the person by name → the run's and the payment's entries */
async function paidShop(tag) {
  const shop = await shopWith(tag);
  shop.run = posted(await run(shop, 10000), 'run');
  shop.payment = posted(await named(shop, shop.run, 10000), 'pay');
  return shop;
}

(async () => {
  console.log('\n══ pay run money · real stack · ' + RUN + ' ══\n');
  pg = new Client({ connectionString: H.DB }); await pg.connect();

  await kase('S1', 'redo to 20, 10, 20, 120: the advance is 80, 90, 80, 0 and 20 is owed', async () => {
    const shop = await paidShop('s1');
    await holds(shop, 10000, { paid: 10000, advance: 0, owed: 0 });
    let live = shop.run;
    for (const [net, advance, owed] of [[2000, 8000, 0], [1000, 9000, 0], [2000, 8000, 0], [12000, 0, 2000]]) {
      live = posted(await run(shop, net, { replaces: live }), 'redo to ' + net);
      await holds(shop, net, { paid: 10000, advance, owed });
    }
    return 'ok';
  });
  await kase('S2', 'the payment reversed after a redo takes the advance back with it', async () => {
    const shop = await paidShop('s2');
    posted(await run(shop, 2000, { replaces: shop.run }), 'redo');
    ok(await reverse(shop, shop.payment), 'reverse the payment');
    await holds(shop, 2000, { paid: 0, advance: 0, owed: 2000 });
    return 'ok';
  });
  await kase('S3', 'money naming nobody: the redo is refused in words, then passes once it is named', async () => {
    const shop = await shopWith('s3');
    const first = posted(await run(shop, 10000), 'run');
    const payment = posted(await pay(shop, 10000), 'pay, nobody named');
    const early = await run(shop, 2000, { replaces: first });
    expect(early.status === 409 && code(early) === 'PAY_RUN_UNNAMED_MONEY', 'expected PAY_RUN_UNNAMED_MONEY, got ' + early.status + ' ' + said(early.b));
    await holds(shop, 10000, { paid: 0, advance: 0, owed: 0 }, 10000);
    ok(await books(shop.token, '/pay-runs/' + first + '/money', { method: 'POST', body: { payment_entry_id: payment, people: [{ person: KIT, amount_minor: 10000 }], client_ref: ref() } }), 'name it');
    posted(await run(shop, 2000, { replaces: first }), 'redo');
    await holds(shop, 2000, { paid: 10000, advance: 8000, owed: 0 });
    return 'ok';
  });
  await kase('S4', 'the reversal and the new run are posted on one day', async () => {
    const shop = await paidShop('s4');
    const second = posted(await run(shop, 2000, { replaces: shop.run }), 'redo');
    const days = (await pg.query('SELECT DISTINCT posting_date::text AS day FROM journal_entry WHERE entity_id = $1 AND (reverses_entry_id = $2 OR entry_id = $3)', [shop.entity, shop.run, second])).rows;
    expect(days.length === 1, 'one posting day for both, got ' + said(days));
    await holds(shop, 2000, { paid: 10000, advance: 8000, owed: 0 });
    return days[0].day;
  });
  await kase('S5', 'two redos at once: one posts, the other is told it was already redone, nothing half done', async () => {
    const shop = await paidShop('s5');
    const both = await Promise.all([run(shop, 2000, { replaces: shop.run }), run(shop, 3000, { replaces: shop.run })]);
    const stopped = both.filter((r) => r.status === 409 && code(r) === 'PAY_RUN_REPLACED');
    expect(both.filter((r) => r.status < 300).length === 1 && stopped.length === 1, 'expected 1 posted and 1 PAY_RUN_REPLACED, got ' + both.map((r) => r.status + ' ' + code(r)).join(' | '));
    const net = both[0].status < 300 ? 2000 : 3000;
    await holds(shop, net, { paid: 10000, advance: 10000 - net, owed: 0 });
    return code(stopped[0]);
  });
  await kase('S6', 'reversed alone, then the same days again at 20: 100 to the advance, 80 stands, nothing owed', async () => {
    const shop = await paidShop('s6');
    const plain = await reverse(shop, shop.run);
    expect(plain.status === 409 && code(plain) === 'PAY_RUN_HAS_MONEY', 'the plain reverse refuses a run with money, got ' + plain.status + ' ' + said(plain.b));
    ok(await event(shop, { kind: 'pay_run_reverse', replaces: shop.run, reason: 'wrong' }), 'reverse alone');
    await holds(shop, 0, { paid: 10000, advance: 10000, owed: 0 });
    posted(await run(shop, 2000), 'the same days again');
    await holds(shop, 2000, { paid: 10000, advance: 8000, owed: 0 });
    return 'ok';
  });
  await kase('S7', 'two people of one name on one run are two people: paid and advance stay with each', async () => {
    const shop = await shopWith('s7');
    const both = (a, b) => ({ employees: [person(SAM_A, 'Sam Reid', a), person(SAM_B, 'Sam Reid', b)] });
    const first = posted(await run(shop, 0, both(10000, 6000)), 'a run of two people named alike');
    ok(await pay(shop, 6000, { run_id: first, people: [{ person: SAM_B, amount_minor: 6000 }], part: true }), 'pay the second');
    posted(await run(shop, 0, Object.assign({ replaces: first }, both(10000, 1000))), 'redo');
    await holds(shop, 11000, { paid: 6000, advance: 5000, owed: 10000 });
    const got = await state(shop);
    expect(got.whose(SAM_B) === 6000 && got.whose(SAM_A) === 0, 'the money is the second person\'s alone');
    return 'ok';
  });
  await kase('S8', 'a changed name is the same person: the same days cannot be paid twice', async () => {
    const shop = await paidShop('s8');
    const again = await run(shop, 0, { employees: [person(KIT, 'Kit Lowen-Park', 10000)] });
    expect(again.status === 409 && code(again) === 'BOOKS_CONFLICT', 'expected the overlap refusal for the same person under the new name, got ' + again.status + ' ' + said(again.b));
    posted(await run(shop, 0, { replaces: shop.run, employees: [person(KIT, 'Kit Lowen-Park', 2000)] }), 'redo under the new name');
    await holds(shop, 2000, { paid: 10000, advance: 8000, owed: 0 });
    return 'ok';
  });
  await kase('S9', 'a row known by name alone is not linked to a person: no money is put against it', async () => {
    const shop = await shopWith('s9');
    const first = posted(await run(shop, 0, { employees: [person(null, 'Kit Lowen', 10000)] }), 'run by name alone');
    const byName = await pay(shop, 10000, { run_id: first, people: [{ person: 'kit lowen', amount_minor: 10000 }] });
    expect(byName.status === 409 && code(byName) === 'STAFF_PAYMENT_PERSON_NOT_LINKED', 'expected STAFF_PAYMENT_PERSON_NOT_LINKED, got ' + byName.status + ' ' + said(byName.b));
    expect(/Take the run back and enter it again with the person chosen/.test(byName.b.detail || byName.b.message || ''), 'the refusal names the way out: ' + said(byName.b));
    /* the way out works: no money is named on this run, so the plain reverse takes it back; entered again with the person chosen, the money can be put against them */
    ok(await reverse(shop, first), 'take the run back');
    const again = posted(await run(shop, 0, { employees: [person(KIT, 'Kit Lowen', 10000)] }), 'entered again with the person chosen');
    ok(await named(shop, again, 10000), 'paid by name');
    await holds(shop, 10000, { paid: 10000, advance: 0, owed: 0 });
    return code(byName);
  });
  await kase('S10', 'run A 1,000 unpaid and run B 800 dated tomorrow: A is redone, nothing having been paid', async () => {
    const shop = await shopWith('s10');
    const first = posted(await run(shop, 100000), 'run A');
    posted(await run(shop, 80000, { period_from: BEFORE, period_to: BEFORE, date: NEXT }), 'run B, dated tomorrow');
    posted(await run(shop, 100000, { replaces: first }), 'redo A');
    return 'ok';
  });
  await kase('S11', 'the person\'s advance of 100 has come back and another 300 stands on the same ledger: the payment is not reversed', async () => {
    const shop = await paidShop('s11');
    ok(await event(shop, { kind: 'pay_run_reverse', replaces: shop.run, reason: 'wrong' }), 'take the run back: 100 is now an advance');
    const came = ok(await event(shop, { kind: 'advance_recovered', ledger: shop.advance, amount_minor: 10000, into: 'bank' }), 'the 100 comes back').b;
    ok(await event(shop, { kind: 'staff_advance', ledger: shop.advance, amount_minor: 30000, paid_from: 'bank' }), 'another 300 goes out on the same ledger');
    const back = await reverse(shop, shop.payment);
    expect(back.status === 409 && code(back) === 'PAY_RUN_ADVANCE_RECOVERED', 'expected PAY_RUN_ADVANCE_RECOVERED, got ' + back.status + ' ' + said(back.b));
    const words = back.b.detail || back.b.message || '';
    expect(words === 'Money has come back on Kit advance since this advance was entered (entry ' + came.entry_no + '). The books cannot tell whose. Reverse those first, do this again, then enter them again. Nothing was posted.', 'the words name the ledger and the entry: ' + words);
    expect((await balance(shop, shop.advance)) === 30000, 'the ledger still says 300: ' + (await balance(shop, shop.advance)));
    return code(back);
  });
  await kase('S12', 'two advance ledgers: 800 paid on a run redone at 200, the 200 payment reversed leaves 400 on the ledger it was on', async () => {
    const shop = await shopWith('s12');
    const group = ok(await books(shop.token, '/accounts'), 'chart').b.accounts.find((a) => a.is_group && a.name === 'Advances and Prepayments');
    const other = ok(await books(shop.token, '/accounts', { method: 'POST', body: { name: 'Second advance', parent_code: group.code } }), 'second ledger').b.account.code;
    const first = posted(await run(shop, 80000), 'run');
    posted(await pay(shop, 60000, { run_id: first, people: [{ person: KIT, amount_minor: 60000 }], part: true }), 'pay 600');
    const second = posted(await pay(shop, 20000, { run_id: first, people: [{ person: KIT, amount_minor: 20000 }] }), 'pay 200');
    posted(await run(shop, 20000, { replaces: first, advance_ledger: shop.advance }), 'redo at 200');
    ok(await reverse(shop, second), 'reverse the 200 payment');
    const held = [await balance(shop, shop.advance), await balance(shop, other)];
    expect(held[0] === 40000 && held[1] === 0, 'expected 400 and nothing, got ' + said(held));
    return 'ok';
  });
  await kase('S13', 'a payment of 100.00: 1.00 said first, 99.01 is too much, 99.00 more says it all and the redo is free; one press said twice adds nothing', async () => {
    const shop = await shopWith('s13');
    const first = posted(await run(shop, 10000), 'run');
    const payment = posted(await pay(shop, 10000), 'pay, nobody named');
    const kept = async () => Number((await pg.query('SELECT COALESCE(SUM(amount_minor), 0)::bigint AS minor FROM pay_run_money WHERE entity_id = $1 AND entry_id = $2', [shop.entity, payment])).rows[0].minor);
    const press = async (minor, key) => {
      const sent = await raw('/api/books/pay-runs/' + first + '/money', shop.token, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify({ payment_entry_id: payment, people: [{ person: KIT, amount_minor: minor }] }) });
      return { status: sent.status, b: await sent.json() };
    };
    ok(await press(100, RUN + '-s13a'), 'say 1.00');
    ok(await press(100, RUN + '-s13a'), 'the same press again');
    expect((await kept()) === 100, 'one press said twice keeps 1.00, got ' + (await kept()));
    const over = await press(9901, RUN + '-s13b');
    const words = over.b.detail || over.b.message || '';
    expect(over.status === 409 && code(over) === 'STAFF_PAYMENT_ABOVE_PAYMENT' && words === 'The people add up to more than is left of that payment. Nothing was posted.' && !/99\.0|9901|9900/.test(JSON.stringify(over.b)), 'expected a refusal with no pay figure anywhere in it, got ' + over.status + ' ' + JSON.stringify(over.b));
    ok(await press(9900, RUN + '-s13c'), 'say the other 99.00');
    expect((await kept()) === 10000, 'all 100.00 is named, got ' + (await kept()));
    posted(await run(shop, 2000, { replaces: first }), 'redo');
    await holds(shop, 2000, { paid: 10000, advance: 8000, owed: 0 });
    return 'ok';
  });
  await kase('S14', 'four runs of one date and 200.00 naming nobody: the two booked first are paid, the two booked later are still owed', async () => {
    const shop = await shopWith('s14');
    const days = [-3, -4, -5, -6].map((back) => shopDayAt(back, ZONE));
    const of = (day) => ({ period_from: day, period_to: day });
    const runs = [];
    for (const day of days) runs.push(posted(await run(shop, 10000, of(day)), 'run ' + day));
    posted(await pay(shop, 20000, { part: true }), 'pay 200.00 of the 400.00 owed, nobody named');
    const redo = (at) => run(shop, 10000, Object.assign({ replaces: runs[at] }, of(days[at])));
    for (const at of [0, 1]) {
      const paidOne = await redo(at);
      expect(paidOne.status === 409 && code(paidOne) === 'PAY_RUN_UNNAMED_MONEY', 'run ' + (at + 1) + ' was booked first, so it is paid: ' + paidOne.status + ' ' + code(paidOne));
    }
    for (const at of [3, 2]) posted(await redo(at), 'run ' + (at + 1) + ' is still owed, so it is redone');
    return 'ok';
  });
  await kase('S15', 'one press is counted once: sent twice at the same moment, sent again after its answer was not read, and again after the once-only record is gone', async () => {
    const shop = await shopWith('s15');
    const first = posted(await run(shop, 10000), 'run');
    const payment = posted(await pay(shop, 10000), 'pay, nobody named');
    const kept = async () => Number((await pg.query('SELECT COALESCE(SUM(amount_minor), 0)::bigint AS minor FROM pay_run_money WHERE entity_id = $1 AND entry_id = $2', [shop.entity, payment])).rows[0].minor);
    const send = (minor, key) => raw('/api/books/pay-runs/' + first + '/money', shop.token, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify({ payment_entry_id: payment, people: [{ person: KIT, amount_minor: minor }] }) });
    const pair = await Promise.all([send(1000, RUN + '-s15a'), send(1000, RUN + '-s15a')]);
    expect(pair.some((r) => r.status === 200) && pair.every((r) => r.status === 200 || r.status === 409) && (await kept()) === 1000, 'two at once keep 10.00 once: ' + pair.map((r) => r.status) + ' kept ' + (await kept()));
    await send(2000, RUN + '-s15b'); /* the answer is not read: the caller does not know it landed, and presses again */
    expect((await send(2000, RUN + '-s15b')).status === 200 && (await kept()) === 3000, 'the retry adds nothing: kept ' + (await kept()));
    /* the once-only record is in another transaction: it goes when the server died before closing it, and after 48 hours */
    const gone = await pg.query('DELETE FROM idempotency_key WHERE entity_id = $1 AND idem_key = $2', [shop.entity, RUN + '-s15b']);
    expect(gone.rowCount === 1, 'the once-only record was there to remove: ' + gone.rowCount);
    const late = await send(2000, RUN + '-s15b');
    const said15 = await late.json();
    expect(late.status === 200 && said15.duplicate === true && (await kept()) === 3000, 'the late retry is known by its key and adds nothing: ' + late.status + ' ' + said(said15) + ' kept ' + (await kept()));
    return 'ok';
  });
  await kase('S16', 'a run id that is no id is answered as a run that is not there: the same 404, the same keys', async () => {
    const shop = await shopWith('s16');
    const body = { payment_entry_id: '00000000-0000-4000-8000-00000000b001', people: [{ person: KIT, amount_minor: 100 }] };
    const asked = async (runId) => {
      const reply = await books(shop.token, '/pay-runs/' + runId + '/money', { method: 'POST', body });
      const { request_id, ...rest } = reply.b;
      return { status: reply.status, rest };
    };
    const unknown = await asked('00000000-0000-4000-8000-00000000b002'), noId = await asked('last-week');
    expect(unknown.status === 404 && JSON.stringify(noId) === JSON.stringify(unknown), 'expected the two alike, got ' + JSON.stringify(noId) + ' beside ' + JSON.stringify(unknown));
    return 'ok';
  });
  await pg.end();
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => finish('pay-run-money-cases', process.env.PR_JSON || null));
