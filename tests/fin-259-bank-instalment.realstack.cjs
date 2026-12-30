'use strict';
/**
 * FIN-259 on real Postgres: a loan instalment booked from a bank line. The Bank page names the line's own reference ('bank:<24 hex>-<n>'), which the loan door refused for its colon. HAND (AU, A$): a loan of 10,000.00
 * taken into the bank; the instalment line 1,000.00 = 180.00 interest + 820.00 of the loan, no GST on either: loan owing 9,180.00, interest expense 180.00, bank down 1,000.00. Sent twice: one entry. The same line as
 * an expense: refused, the line is taken (b971). Run: needs BASE and ENV_FILE (tests/lib/truth-harness.cjs).
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'f259' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' } };
const LINE = 'bank:' + String(Date.now()).padStart(24, 'a').slice(-24) + '-1';
const say = (r) => r.status + ' ' + JSON.stringify(r.b).slice(0, 300);

(async () => {
  console.log('\n== FIN-259 · a loan instalment from a bank line · AU · run ' + RUN + ' ==');
  ok(await j('/health'), 'health');
  const S = await freshShop(RUN, 'Bluegum', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: S.token }), 'books on');
  ok(await j('/api/books/loans', { method: 'POST', token: S.token, body: { ref: 'L' + RUN, lender: 'Lender', amount_minor: 1000000, into: 'bank', date: '2026-10-01' } }), 'loan taken');
  const tb = async () => {
    const out = {};
    (ok(await j('/api/books/trial-balance?asOf=2026-12-31', { token: S.token }), 'trial balance').b.rows || []).forEach((row) => { const net = (Number(row.dr_minor) || 0) - (Number(row.cr_minor) || 0); if (net) out[row.code] = net; });
    return out;
  };
  const owing = async () => Number((ok(await j('/api/books/loans', { token: S.token }), 'loans').b.loans || []).find((loan) => loan.ref === 'L' + RUN).outstanding_minor);
  const instalment = () => j('/api/books/loans/L' + RUN + '/emi', { method: 'POST', token: S.token, body: { principal_minor: 82000, interest_minor: 18000, from: 'bank', date: '2026-10-26', client_ref: LINE } });
  const before = await tb();
  let entry = null;
  await kase('LOAN-BANK-1', 'the line posts: interest 180.00, loan down 820.00, bank down 1,000.00, owing 9,180.00, nothing on a tax ledger', async () => {
    const made = await instalment();
    expect(made.status === 200 && made.b.ok !== false, say(made));
    entry = made.b.entry_no;
    const after = await tb(), moved = Object.keys(Object.assign({}, before, after)).map((code) => (after[code] || 0) - (before[code] || 0)).filter(Boolean).sort((a, b) => a - b);
    expect(JSON.stringify(moved) === JSON.stringify([-100000, 18000, 82000]), 'moved ' + JSON.stringify(moved));
    expect((await owing()) === 918000, 'owing ' + (await owing()));
  });
  await kase('LOAN-BANK-2', 'the same press again answers the same entry, nothing more moves', async () => {
    const again = await instalment();
    expect(again.status === 200 && (again.b.duplicate === true || again.b.entry_no === entry), say(again));
    expect((await owing()) === 918000, 'owing ' + (await owing()));
  });
  await kase('LOAN-BANK-3', 'the same line as an expense is refused: it is already in the books', async () => {
    const picks = (ok(await j('/api/books/events', { token: S.token }), 'picks').b.picks || {}).expense_class || [], first = picks[0] || {};
    const other = await j('/api/books/events', { method: 'POST', token: S.token, body: { kind: 'expense', class: first.role || first.v || first,amount: 1000, paid_from: 'bank', date: '2026-10-26', client_ref: LINE } });
    expect(other.status === 409, say(other));
  });
  await kase('LOAN-BANK-4', 'the Day book knows the instalment came from the bank line', async () => {
    const rows = ok(await j('/api/books/daybook?from=2026-10-26&to=2026-10-26', { token: S.token }), 'day book').b.entries || [];
    const row = rows.find((one) => one.entry_no === entry);
    expect(row && row.bank_line && row.bank_line.via === 'posted', JSON.stringify(row && row.bank_line));
  });
  finish();
})().catch((e) => { console.log('FAILED', e.stack); process.exit(1); });
