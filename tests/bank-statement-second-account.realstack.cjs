'use strict';
/* HAND, written before any run. The bank account's number has two homes today: the shop's vault (one section, the main account) and the last four kept on each bank ledger.
 * The statements door takes a statement of either, still refuses a number that is in neither, and never lets a firm's seat teach a ledger the number it then loads.
 *   vault 5501, ledger Savings K 4417 (owner)   4417 kept into Savings K (refused 422 before the mend) · 5501 kept · 9999 refused 422, owner and firm, one audit row each, both last fours
 *                                               named, nothing kept, and 9999 on ANOTHER shop's ledger opens nothing · 4417 into the main account refused, naming Savings K
 *   Savings K retired                           4417 refused
 *   a firm's seat writes 9999 on Savings K      its 9999 file is refused into Savings K ("ask the owner to confirm") and into the main account; a fill-only press of the owner confirms
 *                                               nothing; the owner writes the same digits: kept · the firm teaching the main account 8888 and loading it: refused
 *   digits with no row in the change log        not confirmed: refused, the words say what to press; after the owner writes them: kept
 *   two ledgers hold 4417                       kept into either, refused into the main account · 5501 (the vault's) aimed at a ledger kept as 4417: refused, naming its number
 *   the ledgers, or the vault, cannot be read   503, nothing kept
 *   vault holds no number, Savings K 4417       5501 and 9999 kept into the main account and 4417 into Savings K, as before; 4417 into the main account, and 9999 into Savings K, refused
 *   no number anywhere                          kept, as before
 *   vault 5501, no ledger holds digits          4417 refused 422, as before */
process.env.VAULT_ENC_KEY = '1f'.repeat(32);
const H = require('./lib/honeycomb-shop.cjs').honeycomb('acct2', 37,['books-bank-last4.js']);
const crypto = require('crypto');

const seal = () => require('../lib/vaultcrypto').encryptVault({ sections: [{ type: 'bank', label: 'Bank', rows: [{ name: 'Account no.', value: '062000 ' + '12345501', tag: 'account_no', rung: 'declared' }] }] }); /* made up */
const holdNumber = (M) => H.withEntity(M.id, (h) => h.query('INSERT INTO entity_profile (entity_id, vault) VALUES ($1, $2) ON CONFLICT (entity_id) DO UPDATE SET vault = $2', [M.id, JSON.stringify(seal())]));
const ledgerOf = async (M, code) => (await H.withEntity(M.id, (h) => h.query('SELECT account_id FROM ledger_account WHERE entity_id = $1 AND code = $2', [M.id, code]))).rows[0].account_id;
const digits = async (M, code, last4) => H.post(M, 'keep last four', '/bank/last4', { account_id: await ledgerOf(M, code), last4 });
const counted = async (M, sql) => (await H.withEntity(M.id, (h) => h.query(sql, [M.id]))).rows[0].n;
const files = (M) => counted(M, 'SELECT count(*)::int AS n FROM bank_statement_file WHERE entity_id = $1');
const audits = (M) => counted(M, "SELECT count(*)::int AS n FROM access_events WHERE entity_id = $1 AND action = 'bank_statement_refused'");
const ledgersOf = async (M) => { const got = await H.get(M, '/accounts'); return got.accounts || got.rows || got; };
let seq = 0;
/** add one statement naming the account `tail` to the ledger `code` → the raw answer */
function add(M, who, code, tail) {
  const text = 'Date,Description,Amount\n2026-09-05,line ' + H.RUN + ' ' + (seq += 1) + ',1.00\n';
  return H.call(who, 'POST', '/api/books/bank/statement-files', { account: code, name: 'acct-' + seq + '.csv', text, sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex'), currency: 'AUD', period_from: '2026-09-01', period_to: '2026-09-30', statement_account: '****' + tail }, who === M.own ? undefined : M.id);
}
const kept = (got) => got.status < 300;
const refused = (got) => [got.status, got.body && got.body.code];
const said = (got) => String((got.body && got.body.error) || '');
const NOT_THIS = [422, 'ACCOUNT_NOT_THIS_BOOK'];
const CANNOT = [503, 'BANK_ACCOUNT_CHECK_UNAVAILABLE'];

H.run(async () => {
  const M = await H.shopOf('m'), A = await H.firmFor(M), other = await H.shopOf('o');
  await holdNumber(M);
  await digits(M, M.acct.savings, '4417');
  await digits(other, other.acct.savings, '9999');

  const second = await add(M, M.own, M.acct.savings, '4417');
  H.ok("the second account's statement is kept", kept(second), second.body);
  H.ok("the main account's statement is kept", kept(await add(M, M.own, M.acct.cheque, '5501')));
  const before = await files(M);
  const stranger = await add(M, M.own, M.acct.cheque, '9999');
  H.is("owner: a stranger's number is refused, though another shop keeps those digits", refused(stranger), NOT_THIS);
  H.ok('the sentence names both accounts of this book, last fours only', /\*\*\*\*5501/.test(said(stranger)) && /\*\*\*\*4417/.test(said(stranger)) && !/12345501/.test(JSON.stringify(stranger.body)), stranger.body);
  H.is("a firm's seat: refused the same way", refused(await add(M, A, M.acct.cheque, '9999')), NOT_THIS);
  H.is('nothing was kept by either', await files(M), before);
  H.is('one audit row each', await audits(M), 2);
  const wrong = await add(M, M.own, M.acct.cheque, '4417');
  H.is("the second account's file aimed at the main account is stopped", refused(wrong), NOT_THIS);
  H.ok('and the answer names the account to choose', /\*\*\*\*4417, Savings K\. Choose that account\./.test(said(wrong)), wrong.body);
  await H.withEntity(M.id, (h) => h.query('UPDATE ledger_account SET active = false WHERE entity_id = $1 AND code = $2', [M.id, M.acct.savings]));
  H.is("a retired ledger's digits open nothing", refused(await add(M, M.own, M.acct.cheque, '4417')), NOT_THIS);

  const F = await H.shopOf('f'), B = await H.firmFor(F, 'adviser_posts', 'q');
  await holdNumber(F);
  const firmWrites = async (code, last4) => H.must('the firm writes a last four', H.call(B, 'POST', '/api/books/bank/last4', { account_id: await ledgerOf(F, code), last4 }, F.id));
  await firmWrites(F.acct.savings, '9999');
  const taught = await add(F, B, F.acct.savings, '9999');
  H.is('a firm that writes the number cannot then load that file', refused(taught), NOT_THIS);
  H.ok('it is told to ask the owner to confirm the account', /Ask the owner to confirm account \*\*\*\*9999 on the Bank page\./.test(said(taught)), taught.body);
  H.is('nor into an account without digits', refused(await add(F, B, F.acct.cheque, '9999')), NOT_THIS);
  H.is('nothing was kept', await files(F), 0);
  await H.post(F, 'a fill-only press', '/bank/last4', { account_id: await ledgerOf(F, F.acct.savings), last4: '9999', only_if_empty: true });
  H.is('a fill-only press of the owner confirms nothing', refused(await add(F, B, F.acct.savings, '9999')), NOT_THIS);
  await digits(F, F.acct.savings, '9999');
  H.ok('the owner writes the same digits: the file is kept', kept(await add(F, B, F.acct.savings, '9999')));
  await firmWrites(F.acct.cheque, '8888');
  H.is("a firm teaching the main account another client's digits is refused", refused(await add(F, B, F.acct.cheque, '8888')), NOT_THIS);

  const P = await H.shopOf('g');
  await holdNumber(P);
  await H.withEntity(P.id, (h) => h.query('UPDATE ledger_account SET bank_last4 = $3 WHERE entity_id = $1 AND code = $2', [P.id, P.acct.savings, '7777']));
  const old = await add(P, P.own, P.acct.savings, '7777');
  H.ok('digits with no row in the log are not confirmed, and the words say what to press', refused(old)[0] === 422 && /Open Savings K on the Bank page, type the last 4 digits 7777 again and save\./.test(said(old)), old.body);
  await digits(P, P.acct.savings, '7777');
  H.ok('after the owner writes them: kept', kept(await add(P, P.own, P.acct.savings, '7777')));

  const T = await H.shopOf('t');
  await holdNumber(T);
  await H.post(T, 'a third bank account', '/accounts', { name: 'Savings L', parent_code: (await ledgersOf(T)).find((a) => a.role === 'bank').parent_code });
  const third = (await ledgersOf(T)).find((a) => a.name === 'Savings L').code;
  await digits(T, T.acct.savings, '4417');
  await digits(T, third, '4417');
  H.ok('two ledgers with the same last four: kept into the one chosen', kept(await add(T, T.own, third, '4417')));
  H.is('and still not into the main account', refused(await add(T, T.own, T.acct.cheque, '4417')), NOT_THIS);
  const other5501 = await add(T, T.own, T.acct.savings, '5501');
  H.is("the vault's number aimed at a ledger kept under another is stopped", refused(other5501), NOT_THIS);
  H.ok('and the answer says what that ledger is kept as', /Savings K is kept as \*\*\*\*4417\. Check the file or change the number\./.test(said(other5501)), other5501.body);

  const written = () => counted(T, "SELECT count(*)::int AS n FROM books_change_log WHERE entity_id = $1 AND table_name = 'ledger_account' AND field = 'bank_last4'");
  const rowsNow = await written();
  await digits(T, T.acct.savings, '4417');
  H.is('the same digits sent again write no second row', await written(), rowsNow);
  const schema = require('../lib/schema'), hasColumn = schema.hasColumn;
  schema.hasColumn = async (table, column) => (table === 'books_change_log' && column === 'grant_id' ? false : hasColumn(table, column));
  await digits(T, T.acct.savings, '4417');
  schema.hasColumn = hasColumn;
  H.is('where the log cannot say who wrote, the same digits sent again write nothing', await written(), rowsNow);

  const held = await files(T), ledgers = require('../lib/bank-last4'), read = ledgers.readLast4;
  ledgers.readLast4 = async () => { throw new Error('ledgers cannot be read'); };
  H.is('the ledgers cannot be read: 503', refused(await add(T, T.own, T.acct.savings, '4417')), CANNOT);
  ledgers.readLast4 = read;
  const key = process.env.VAULT_ENC_KEY;
  process.env.VAULT_ENC_KEY = '2e'.repeat(32);
  H.is('the vault cannot be opened: 503', refused(await add(T, T.own, T.acct.savings, '4417')), CANNOT);
  process.env.VAULT_ENC_KEY = key;
  H.is('nothing was kept while a home could not be read', await files(T), held);

  const N = await H.shopOf('n');
  await digits(N, N.acct.savings, '4417');
  H.ok("no vault number: the main account's file is kept though only the second ledger has digits", kept(await add(N, N.own, N.acct.cheque, '5501')));
  H.ok("no vault number: the second account's file is kept", kept(await add(N, N.own, N.acct.savings, '4417')));
  H.ok('no vault number: another number is kept into an account without digits, as before', kept(await add(N, N.own, N.acct.cheque, '9999')));
  H.is("no vault number: the second account's file into the main account is stopped", refused(await add(N, N.own, N.acct.cheque, '4417')), NOT_THIS);
  H.is('no vault number: another number into the second account is stopped', refused(await add(N, N.own, N.acct.savings, '9999')), NOT_THIS);
  H.is('one audit row for each of the two', await audits(N), 2);

  const Z = await H.shopOf('z');
  H.ok('no number anywhere: kept, as before', kept(await add(Z, Z.own, Z.acct.cheque, '9999')));

  const V = await H.shopOf('v');
  await holdNumber(V);
  H.is('vault only, ledgers without digits: another account is refused, as before', refused(await add(V, V.own, V.acct.savings, '4417')), NOT_THIS);
  H.is('and nothing was kept', await files(V), 0);
});
