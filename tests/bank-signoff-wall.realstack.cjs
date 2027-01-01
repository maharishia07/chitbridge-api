'use strict';
/* HAND, written before any run. A sign-off waits while ANY earlier kept statement of the SAME account still has lines to answer. Cheque 10,000.00, nothing moves unless said.
 *   1 to 15 Sep has 3 lines open, 16 to 30 Sep signed      refused 409 BANK_LINES_UNMATCHED, the sentence names 3 lines and 1 Sep to 15 Sep, nothing stored; the same for the owner and the firm
 *   the 3 answered                                         signed
 *   another account's open lines                           do not block
 *   the earlier statement undone, or never counted         does not block
 *   all of September open, October signed                  refused
 *   a statement of August (books start 1 Sep)              does not block
 *   an account opened with a balance on 1 Oct              its September statement does not block October
 *   a statement inside an already signed span              does not block
 *   3 open, then 1,000.00 paid out after the count         list and To do: not counted; the sign-off still refuses (books 9,000.00) */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('wall', 12);

const early = (M, code, open) => H.keep(M, code, '2026-09-01', '2026-09-15', 1000000, open);
const later = (M) => H.keep(M, M.acct.cheque, '2026-09-16', '2026-09-30', 1000000, 0);
const october = (M, code, closing) => H.keep(M, code, '2026-10-01', '2026-10-31', closing, 0);
const body = (file, at = 1000000) => ({ account: file.code, period_from: file.from, period_to: file.to, opening_minor: at, closing_bank_minor: at, closing_books_minor: at, difference_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: file.sha.slice(0, 16), file_sha256: file.sha });
const own = (M, file, at) => H.call(M.own, 'POST', '/api/books/bank/statements', body(file, at));
const rows = async (M) => (await H.withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM bank_rec_log WHERE entity_id = $1 AND kind = 'statement'", [M.id]))).rows[0].n;
const refusal = (got) => [got.status, got.body && got.body.code, /3 lines to answer/.test(String(got.body && got.body.error)) && /1 Sep 2026 to 15 Sep 2026/.test(String(got.body && got.body.error))];

H.run(async () => {
  const M = await H.shopOf('m'), A = await H.firmFor(M);
  const open = await early(M, M.acct.cheque, 3), second = await later(M);
  H.is('owner: refused, the sentence names the lines and the days', refusal(await own(M, second)), [409, 'BANK_LINES_UNMATCHED', true]);
  H.is('the firm: refused the same way', refusal(await H.call(A, 'POST', '/api/books/bank/statements', body(second), M.id)), [409, 'BANK_LINES_UNMATCHED', true]);
  H.is('nothing was stored', await rows(M), 0);
  await H.count(M, open, 0);
  H.is('the 3 answered: signed', (await own(M, second)).status, 201);

  const O = await H.shopOf('o');
  await early(O, O.acct.savings, 2);
  H.is("another account's open lines do not block", (await own(O, await later(O))).status, 201);

  const U = await H.shopOf('u');
  const wrong = await early(U, U.acct.cheque, 0);
  const posted = await H.event(U, { kind: 'expense', class: 'rent', date: '2026-09-10', amount_minor: 100000, paid_from: 'bank', narration: 'from the wrong file', client_ref: H.ref(1), statement_file_id: wrong.id });
  await H.count(U, wrong, 3);
  await H.post(U, 'undo the statement', '/bank/statements/' + wrong.id + '/undo', { entry_ids: [posted.entry_id], reason: 'wrong file' });
  H.is('undone: the file holds no count', (await H.withEntity(U.id, (h) => require('../lib/books-todo-bank-lines').readCounts(h, U.id))).files.map((f) => f.open_lines), [null]);
  H.is('an undone statement does not block', (await own(U, await later(U))).status, 201);

  const N = await H.shopOf('n');
  const text = 'Date,Description,Amount\n2026-09-01,never counted ' + H.RUN + ',0.00\n';
  await H.post(N, 'keep, never counted', '/bank/statement-files', { account: N.acct.cheque, name: 'never.csv', text, sha256: require('crypto').createHash('sha256').update(text, 'utf8').digest('hex'), currency: 'AUD', period_from: '2026-09-01', period_to: '2026-09-15', closing_minor: 1000000 });
  H.is('a statement never counted does not block', (await own(N, await later(N))).status, 201);

  const E = await H.shopOf('e');
  await H.keep(E, E.acct.cheque, '2026-09-01', '2026-09-30', 1000000, 3);
  const after = await own(E, await october(E, E.acct.cheque, 1000000));
  H.is('an earlier month blocks, naming its days', [after.status, after.body.code, /1 Sep 2026 to 30 Sep 2026/.test(String(after.body.error))], [409, 'BANK_LINES_UNMATCHED', true]);

  const B = await H.shopOf('b');
  await H.keep(B, B.acct.cheque, '2026-08-01', '2026-08-31', 0, 2);
  H.is("a statement before the books' start does not block", (await own(B, await later(B))).status, 201);

  const S = await H.shopOf('s');
  await H.post(S, 'savings opened 1 Oct', '/opening', { rows: [{ code: S.acct.savings, dr_minor: 200000 }, { code: S.acct.capital, cr_minor: 200000 }], date: '2026-10-01', client_ref: 'late-' + H.RUN });
  await H.keep(S, S.acct.savings, '2026-09-01', '2026-09-30', 200000, 2);
  H.is('a statement before the account opened does not block', (await own(S, await october(S, S.acct.savings, 200000), 200000)).status, 201);

  const I = await H.shopOf('i');
  const first = await early(I, I.acct.cheque, 0);
  await own(I, first);
  await H.count(I, first, 2);
  H.is('inside a signed span: does not block', (await own(I, await later(I))).status, 201);

  /* counted with 3 open, then 1,000.00 paid out of the account: the list and the To do no longer give the number, the sign-off still reads the count as kept */
  const C = await H.shopOf('c');
  const held = await early(C, C.acct.cheque, 3);
  await H.event(C, { kind: 'expense', class: 'rent', date: '2026-09-10', amount_minor: 100000, paid_from: 'bank', narration: 'entered after the count', client_ref: H.ref(1) });
  const listed = (await H.call(C.own, 'GET', '/api/books/bank/statement-files?months=12&to=2026-12')).body.files.filter((file) => file.id === held.id);
  H.is('behind: the list says not counted', listed.map((file) => file.open_lines), [null]);
  const asked = (await H.call(C.own, 'GET', '/api/books/todo')).body;
  H.is('behind: the To do says not counted, no number of lines', /1 statement has lines not counted yet/.test(JSON.stringify(asked)) && !/3 bank lines/.test(JSON.stringify(asked)), true);
  H.is('behind: the sign-off still refuses, naming the 3 lines', refusal(await own(C, await later(C), 900000)), [409, 'BANK_LINES_UNMATCHED', true]);
});
