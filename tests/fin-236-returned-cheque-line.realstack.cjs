'use strict';
/**
 * FIN-236 on real Postgres: a cheque the bank sent back, returned from its own bank line. HAND (AU, A$): a customer pays 957.00 by cheque, it clears (bank +957.00), the bank sends it back and the Bank page reverses
 * the receipt naming the return line (bank -957.00: the bank is where it started). The same line as an expense of 957.00: refused, the line is in the books as the reversal (b971), and nothing more moves.
 * Run: needs BASE and ENV_FILE (tests/lib/truth-harness.cjs).
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'f236' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' } };
const line = (n) => 'bank:' + String(Date.now()).padStart(23, 'b').slice(-23) + n + '-' + n;
const RECEIPT = line(1), RETURNED = line(2), DAY = '2026-10-26';
const say = (r) => r.status + ' ' + JSON.stringify(r.b).slice(0, 300);

(async () => {
  console.log('\n== FIN-236 · a returned cheque holds its bank line · AU · run ' + RUN + ' ==');
  ok(await j('/health'), 'health');
  const S = await freshShop(RUN, 'Wattle', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: S.token }), 'books on');
  const post = (path, body) => j(path, { method: 'POST', token: S.token, body });
  ok(await post('/api/relationships/customers', { name: 'Cheque Payer' }), 'customer');
  const listed = ok(await j('/api/crm/parties?limit=50', { token: S.token }), 'parties').b;
  const who = (listed.parties || listed.items || listed.rows || []).find((row) => (row.name || row.display_name) === 'Cheque Payer');
  const made = ok(await post('/api/books/payments', { party_id: who.party_id || who.id, direction: 'in', mode: 'cheque', amount_minor: 95700, cheque_no: '000236', cheque_bank: 'Test Bank', cheque_date: DAY, received_at: DAY, client_ref: RECEIPT }), 'cheque taken');
  for (const status of ['deposited', 'cleared']) ok(await post('/api/books/cheques/' + made.b.payment.payment_id + '/status', { status, date: DAY }), status);
  const tb = async () => {
    const out = {};
    (ok(await j('/api/books/trial-balance?asOf=2026-12-31', { token: S.token }), 'trial balance').b.rows || []).forEach((row) => { const net = (Number(row.dr_minor) || 0) - (Number(row.cr_minor) || 0); if (net) out[row.code] = net; });
    return out;
  };
  /* the shop has one entry so far: the cleared cheque's receipt */
  const only = ok(await j('/api/books/daybook?from=2026-07-01&to=2026-12-31', { token: S.token }), 'day book').b.entries || [];
  const receipt = only.length === 1 ? only[0] : null;
  let back = null;
  await kase('RET-1', 'the return pressed twice at the same moment posts once, naming its bank line, and the bank is where it started', async () => {
    expect(receipt && receipt.entry_id, 'no cleared receipt in the day book');
    const press = () => post('/api/books/entries/' + receipt.entry_id + '/reverse', { reason: 'Cheque returned by the bank', date: DAY, bank_ref: RETURNED });
    const both = await Promise.all([press(), press()]), done = both.find((one) => one.status === 200), other = both.find((one) => one !== done);
    expect(done && done.b.ok !== false && other.status === 409, both.map(say).join(' | '));
    back = done.b.entry_no;
    /* by hand: receipt Dr bank 957.00 / Cr the customer 957.00 (no sale here), the return its mirror: nothing stands */
    expect(Object.keys(await tb()).length === 0, 'the bank and the customer are back to nothing: ' + JSON.stringify(await tb()));
  });
  await kase('RET-2', 'the return line as an expense is refused, naming the reversal; nothing moves', async () => {
    const before = JSON.stringify(await tb());
    const picks = (ok(await j('/api/books/events', { token: S.token }), 'picks').b.picks || {}).expense_class || [], first = picks[0] || {};
    const other = await post('/api/books/events', { kind: 'expense', class: first.role || first.v || first, amount: 957, paid_from: 'bank', date: DAY, client_ref: RETURNED });
    expect(other.status === 409 && JSON.stringify(other.b).includes(back), say(other));
    expect(JSON.stringify(await tb()) === before, 'something moved');
  });
  await kase('RET-3', 'a return naming a line that is already in the books is refused: nothing is reversed', async () => {
    const second = ok(await post('/api/books/events', { kind: 'capital', amount: 100, into: 'bank', date: DAY, client_ref: 'p-' + RUN }), 'another entry');
    const done = await post('/api/books/entries/' + second.b.entry_id + '/reverse', { reason: 'wrong line', date: DAY, bank_ref: RETURNED });
    expect(done.status === 409, say(done));
  });
  /* by hand: an Undo mark changes no entry, so freeing the line here would let the same 957.00 be entered a second time (bank -957.00 and expense 957.00 beside the return) */
  await kase('RET-4', 'an Undo mark does not free a returned line: it stays held, and reads as posted', async () => {
    const bank = (ok(await j('/api/books/accounts', { token: S.token }), 'accounts').b.accounts || []).find((account) => account.role === 'bank');
    const undone = await post('/api/books/bank/marks', { account: bank.account_id, marks: [{ act: 'undo', key: DAY + '|d|957.00|returned', bank_line: RETURNED }] });
    expect(undone.status === 201, say(undone));
    const picks = (ok(await j('/api/books/events', { token: S.token }), 'picks').b.picks || {}).expense_class || [], first = picks[0] || {};
    const again = await post('/api/books/events', { kind: 'expense', class: first.role || first.v || first, amount: 957, paid_from: 'bank', date: DAY, client_ref: RETURNED });
    expect(again.status === 409, say(again));
    const stands = await tb(), said = JSON.stringify(stands);
    expect(Object.keys(stands).length === 2 && stands['1500'] === 10000 && stands['3000'] === -10000, 'only the capital of 100.00 posted in RET-3 stands: ' + said);
    const log = ok(await j('/api/books/bank/log?account=' + bank.account_id, { token: S.token }), 'bank log').b;
    expect((log.posted || []).some((row) => row.ref === RETURNED), 'posted: ' + JSON.stringify(log.posted));
    expect((log.exceptions || []).every((row) => row.fingerprint === null || !RETURNED.includes(row.fingerprint)), 'no exception for it: ' + JSON.stringify(log.exceptions));
  });
  finish();
})().catch((e) => { console.log('FAILED', e.stack); process.exit(1); });
