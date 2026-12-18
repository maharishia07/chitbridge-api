// @guard
'use strict';
/**
 * tests/movein-debtors-1218.test.cjs — RECEIVABLES SUPPLIED TWICE: THE OPEN-INVOICE LIST POSTS THEM, THE TRIAL BALANCE'S LINES ARE A CHECK (lane movein-debtors-1218, ACC-new-1; Athi 18 Dec items 6-7; real book xero3).
 * Made-up books only, the adopted AU pack, the in-memory books rig. HAND FIGURES (accounts 610 Accounts Receivable = the control, 611 Accounts Receivables = a second ledger in its group):
 *   trial balance: bank 1,000.00 Dr · 610 1,408.19 Dr · 611 1,412.67 Cr (net 4.48 Cr) · Retained earnings 995.52 Cr
 *   A  list AFTER the trial balance, list nets 4.48 Cr (invoice 1,408.19, credit note 1,412.67): both holding ledgers end nil, the control holds 4.48 Cr, Suspense nil, customers = the TB's 4.48 Cr, no note
 *   B  the list nets 3.48 Cr (credit note 1,411.67): 611 is cleared by 3.48 only (610 keeps 1,408.19 Dr, 611 keeps 1,409.19 Cr, together 1.00 Cr), Suspense nil, customers still 4.48 Cr, the note carries both figures (4.48 and 3.48) and the difference 1.00
 *   C  the list holds the OTHER sign (invoice 1,000.00 Dr): nothing cleared, the note says so, Suspense holds the list's 1,000.00
 *   D  trial balance only: its lines post as before (1,408.19 Dr and 1,412.67 Cr), Suspense nil
 *   E  list only: the control holds 4.48 Cr, no holding ledger, no note
 *   F  list BEFORE the trial balance: the two customer lines are skipped checks, no Trade Receivables ledger is made, Suspense nil after both
 *   F2 list before the TB, list 3.48 Cr vs TB 4.48 Cr: the skipped lines are not posted, Suspense holds the 1.00, the plan note says so
 *   G  payables mirror: trial balance A/P 220.00 Cr + bills 220.00 → the not-named ledger nil, Suppliers 220.00 Cr
 *   H  the holding reader (hostile charts): a sibling in another group, a sibling with a role, a group row, a ledger named for the other side are NOT holding ledgers
 * It goes red when: the transfer goes back to "positive only" (A, B: the receivables are held twice, Suspense 4.48) · the sibling ledger is not cleared (A) · the note loses a figure (B) · the check skip goes (F) · isUnnamedOf is widened (H).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MI = require('../lib/move-in');
const Owed = require('../lib/books-unnamed-owed');
const AU = require('../lib/reg-au');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const FIX = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', 'move-in', f), 'utf8');
const rowsOf = (kind, csv) => { const p = MI.readFile({ csv }); return MI.cells(kind, p, MI.guess(kind, p.headers).guess.filter((g) => g.field).map((g) => ({ incoming: g.incoming, field: g.field }))); };
const planAU = (kind, inp) => MI.plan(kind, Object.assign({ country: 'AU', source_country: 'AU' }, inp));

const ACCOUNTS = FIX('xero-accounts.csv').trimEnd() + '\n611,Accounts Receivables,CURRENT,BAS Excluded,,No,No,No,\n801,Accounts Payables,CURRLIAB,BAS Excluded,,No,No,No,\n';
const TB_HEAD = 'Account,Debit,Credit,YTD Debit,YTD Credit\n';
const TB = TB_HEAD + 'Business Bank Account (090),"1,000.00",,"1,000.00",\nAccounts Receivable (610),"1,408.19",,"1,408.19",\nAccounts Receivables (611),,"1,412.67",,"1,412.67"\nRetained Earnings (960),,995.52,,995.52\n';
const TB_AP = TB_HEAD + 'Business Bank Account (090),220.00,,220.00,\nAccounts Payable (800),,220.00,,220.00\n';
const HEAD = 'ContactName,InvoiceNumber,InvoiceDate,DueDate,Total,InvoiceAmountPaid,InvoiceAmountDue\n';
const LIST = (credit) => HEAD + 'Bondi Pet Supplies,INV-1,15 Jun 2026,15 Jul 2026,"1,408.19",0.00,"1,408.19"\nBondi Pet Supplies,CN-1,16 Jun 2026,16 Jun 2026,-' + credit + ',0.00,-' + credit + '\n';

/* H · the holding reader on hostile charts (no books needed) */
{
  const grp = (id, name) => ({ account_id: id, code: id, name, parent_id: null, is_group: true, role: null });
  const led = (id, name, parent, role) => ({ account_id: id, code: id, name, parent_id: parent, is_group: false, role: role || null });
  const chart = [grp('g1', 'Receivables group'), grp('g2', 'Other group'), led('c', 'Accounts Receivable', 'g1', 'debtors'), led('u', 'Trade Receivables', 'g1'), led('s', 'Accounts Receivables', 'g1'),
    led('o', 'Accounts Receivables', 'g2'), led('r', 'Customer Receivables', 'g1', 'something'), led('p', 'Trade Payables', 'g1'), led('x', 'Staff advances', 'g1'), grp('g3', 'Accounts Receivables')];
  eq(Owed.holdingLedgersOf(chart).debtors.map((x) => x.account_id).sort(), ['s', 'u'], 'H: the unnamed ledger and the sibling only');
  eq(Owed.unnamedLedgersOf(chart).debtors.map((x) => x.account_id), ['u'], 'H: the unnamed reader is unchanged (the sibling is not widened into it)');
}

const H = require('./support/books-harness.cjs');
const X = H.load();
(async () => {
  if (!X.src.dir) { console.log('  SKIP  ' + X.src.why); return; }
  const M = require('./support/books-memory.cjs'); M.fakeDb.countryRow = { country: 'AU', currency_code: 'AUD', gstn: null, timezone: 'Australia/Sydney', policy_flags: {} };
  let shopNo = 0;
  /** a fresh AU shop with the accounts moved in and one customer + one supplier */
  const shop = async () => {
    const SHOP = '11111111-1111-4111-8111-' + String(++shopNo).padStart(12, '0');
    await X.store.saveSetting(X.db, SHOP, { enabled: false });
    await X.B.enable(X.db, SHOP, { country: 'AU', today: '2026-07-05' });
    const setting = await X.B.settingOf(X.db, SHOP);
    X.T.parties.push({ owner: SHOP, party_id: '44444444-4444-4444-8444-' + String(shopNo).padStart(12, '0'), party_no: 'P-' + shopNo, name: 'Bondi Pet Supplies', customer: true, supplier: true });
    const move = async (kind, csv, extra) => {
      const w = await MI.world(X.db, SHOP, kind, setting);
      const pl = planAU(kind, Object.assign({ source: 'xero', currency: 'AUD', as_at: '2026-07-01', rows: rowsOf(kind, csv), world: w }, extra));
      return { pl, out: await MI.apply(X.db, SHOP, pl, { world: w, setting, by: 'u1', as_at: '2026-07-01', currency: 'AUD' }) };
    };
    await move('accounts', ACCOUNTS);
    const rows = async () => (await X.B.trialBalance(X.db, SHOP, '2026-07-01')).rows;
    const net = async (pred) => (await rows()).filter(pred).reduce((m, r) => m + (r.debit_minor || 0) - (r.credit_minor || 0), 0);
    const by = (name) => (r) => r.name === name;
    return { move, rows, net, by, SHOP, setting };
  };
  const said = (out) => (out.notes || []).join(' | ');
  /* A · list after the trial balance, equal */
  {
    const s = await shop();
    await s.move('trial_balance', TB);
    eq([await s.net(s.by('Trade Receivables')), await s.net(s.by('Accounts Receivables'))], [140819, -141267], 'A: the trial balance posts the two lines first');
    const { out } = await s.move('open_bills', LIST('1,412.67'));
    eq([await s.net(s.by('Trade Receivables')), await s.net(s.by('Accounts Receivables'))], [0, 0], 'A: both holding ledgers end nil ' + JSON.stringify({ notes: out.notes, held: out.held, added: out.added, entry: out.entry, skipped: out.skipped }));
    eq(await s.net((r) => r.role === 'debtors'), -448, 'A: the control holds the 4.48 Cr the list names');
    eq(await s.net((r) => r.role === 'suspense'), 0, 'A: Suspense nil');
    assert.ok(!/difference/.test(said(out)), 'A: equal figures need no note'); n++;
  }
  /* B · the list is smaller, same sign */
  {
    const s = await shop();
    await s.move('trial_balance', TB);
    const { out } = await s.move('open_bills', LIST('1,411.67'));
    eq(await s.net((r) => r.role === 'suspense'), 0, 'B: Suspense nil');
    eq(await s.net((r) => r.role === 'debtors' || r.name === 'Trade Receivables' || r.name === 'Accounts Receivables'), -448, 'B: customers together are still the trial balance 4.48 Cr');
    eq([await s.net(s.by('Trade Receivables')), await s.net(s.by('Accounts Receivables'))], [140819, -140919], 'B: only the same-sign ledger is cleared, by the 3.48 the list names (the 1.00 stays)');
    ['4.48', '3.48', '1.00'].forEach((figure) => assert.ok(said(out).includes(figure), 'B: the note names ' + figure + ' - ' + said(out))); n += 3;
  }
  /* C · the list holds the other sign */
  {
    const s = await shop();
    await s.move('trial_balance', TB);
    const { out } = await s.move('open_bills', HEAD + 'Bondi Pet Supplies,INV-9,15 Jun 2026,15 Jul 2026,"1,000.00",0.00,"1,000.00"\n');
    eq([await s.net(s.by('Trade Receivables')), await s.net(s.by('Accounts Receivables'))], [140819, -141267], 'C: nothing cleared when the signs differ');
    eq(await s.net((r) => r.role === 'suspense'), -100000, 'C: the list\'s own 1,000.00 is the visible Suspense difference');
    assert.ok(/Suspense holds the difference/.test(said(out)), 'C: the note says it'); n++;
  }
  /* D · trial balance only */
  {
    const s = await shop();
    await s.move('trial_balance', TB);
    eq([await s.net(s.by('Trade Receivables')), await s.net(s.by('Accounts Receivables')), await s.net((r) => r.role === 'suspense')], [140819, -141267, 0], 'D: TB only posts as before');
  }
  /* E · list only */
  {
    const s = await shop();
    const { out } = await s.move('open_bills', LIST('1,412.67'));
    eq(await s.net((r) => r.role === 'debtors'), -448, 'E: the list posts the customers');
    eq((await s.rows()).some((r) => r.name === 'Trade Receivables'), false, 'E: no holding ledger is made');
    assert.ok(!/difference/.test(said(out)), 'E: no note'); n++;
  }
  /* F · list before the trial balance */
  {
    const s = await shop();
    await s.move('open_bills', LIST('1,412.67'));
    const { pl } = await s.move('trial_balance', TB);
    eq(pl.rows.filter((r) => /Receivable/.test(r.what)).map((r) => r.action), ['skip', 'skip'], 'F: the two customer lines are checks, not posted');
    eq((await s.rows()).some((r) => r.name === 'Trade Receivables'), false, 'F: no Trade Receivables ledger is made');
    eq([await s.net((r) => r.role === 'suspense'), await s.net((r) => r.role === 'debtors')], [0, -448], 'F: Suspense nil, the customers are the list\'s');
  }
  /* F2 · list before the trial balance, figures differ: the skipped lines are not posted, so Suspense holds the 1.00 and the note says so */
  {
    const s = await shop();
    await s.move('open_bills', LIST('1,411.67'));
    const { pl } = await s.move('trial_balance', TB);
    eq(await s.net((r) => r.role === 'suspense'), -100, 'F2: Suspense holds the 1.00 difference');
    ['4.48', '3.48', 'Suspense holds the difference'].forEach((part) => assert.ok(said(pl).includes(part), 'F2: the plan note names ' + part + ' - ' + said(pl))); n += 3;
  }
  /* G · payables mirror */
  {
    const s = await shop();
    await s.move('trial_balance', TB_AP);
    eq(await s.net(s.by('Trade Payables')), -22000, 'G: A/P opens on the not-named ledger');
    await s.move('open_bills', HEAD + 'Bondi Pet Supplies,B-1,15 Jun 2026,15 Jul 2026,"220.00",0.00,"220.00"\n', { side: 'payable' });
    eq([await s.net(s.by('Trade Payables')), await s.net((r) => r.role === 'creditors'), await s.net((r) => r.role === 'suspense')], [0, -22000, 0], 'G: the bills clear it');
  }
  console.log(n + ' checks passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
