'use strict';
/**
 * tests/support/books-bank-batch-scenes.cjs - the named scenes of the three batch upload routes for the books sweep (tests/api-problem-books.test.cjs).
 * OWNS      the answers the generic worlds cannot reach, produced by the REAL lib/bank-batch over made-up rows: the list's figures (230 of 500 added), start, the same file again, a file of another
 *           account, pause, stop, and each refusal. Only the switch (isOn), the kept blob, the chart and "may this person post" are stood in.
 * CALLED BY tests/api-problem-books.test.cjs (spread into its rows; `after` = played last, so no earlier recorded answer moves). OWNER cb-finance.
 */
module.exports = function batchScenes(X, { SHOP, PARTY, STAFF }) {
  const LIST = 'GET /api/books/bank/batches', START = 'POST /api/books/bank/batches', STATE = 'POST /api/books/bank/batches/:id/state';
  const BANK = '00000000-0000-4000-8000-0000000000a1', FILE = '00000000-0000-4000-8000-000000000002', BATCH = '00000000-0000-4000-8000-000000000003';
  const chart = [{ account_id: BANK, code: '1010', name: 'Business bank account', role: 'bank', is_group: false, currency: 'INR' }];
  const rows = (...list) => ({ rows: list, rowCount: list.length });
  const csv = 'Date,Description,Amount\n' + Array.from({ length: 500 }, (_, at) => '01/12/2026,SUPPLY ORDER N' + at + ',-11.00').join('\n') + '\n';
  const on = { isOn: async () => true };
  const books = { batch: on, store: { accounts: async () => chart }, rulesPost: { stillAllowed: async () => true }, storage: { getBlob: async () => ({ data: Buffer.from(csv, 'utf8') }) } };
  const keptFile = (currency) => (sql) => (/FROM bank_statement_file/.test(sql) ? rows({ id: FILE, name: 'december.csv', currency, attachment_id: BATCH, layout_text: null }) : null);
  const inserted = (sql) => keptFile('INR')(sql) || (/INSERT INTO bank_batch \(/.test(sql) ? rows({ id: BATCH }) : null);
  const alreadyOpen = (sql) => {
    if (/INSERT INTO bank_batch \(/.test(sql)) throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
    return keptFile('INR')(sql);
  };
  const row = (id, state, more) => Object.assign({ id, account_id: BANK, account_code: '1010', currency: 'INR', source: 'file', file_id: FILE, file_name: 'december.csv', total: 500, state, why: null, by_name: 'Test shop', by_id: SHOP, created_at: '2026-12-18T05:00:00.000Z', finished_at: null, busy: false }, more);
  const figures = (id, parts) => parts.map(([stands, n, reason, out]) => ({ id, stands, reason: reason || null, n, first_day: '2026-12-01', out_minor: String(out || 0) }));
  const listed = (sql) => {
    if (/^SELECT id::text AS id, state FROM bank_batch/.test(sql)) return rows({ id: BATCH, state: 'running' }, { id: PARTY, state: 'stopped' });
    if (/state IN \('running', 'paused'\)/.test(sql)) return rows(row(BATCH, 'running', { busy: true }));
    if (/state IN \('finished', 'stopped'\)/.test(sql)) return rows(row(PARTY, 'stopped', { total: 30, finished_at: '2026-12-18T05:30:00.000Z', all_finished: 1 }));
    if (/GROUP BY 1, 2, 3/.test(sql)) return rows(...figures(BATCH, [['added', 230, null, 253000], ['wait', 20, 'NO_RULE'], ['todo', 250]]), ...figures(PARTY, [['added', 25, null, 42500], ['todo', 5]]));
    return null;
  };
  const inState = (state, waiting) => (sql) => {
    if (/^SELECT state FROM bank_batch/.test(sql)) return rows({ state });
    if (/GROUP BY 1, 2, 3/.test(sql)) return waiting ? rows(...figures(PARTY, [['wait', waiting, 'NO_RULE']])) : rows();
    const to = /^UPDATE bank_batch SET state = 'stopped'/.test(sql) ? 'stopped' : /^UPDATE bank_batch SET state = \$3/.test(sql) ? (state === 'paused' ? 'running' : 'paused') : null;
    return to ? rows({ id: PARTY, state: to }) : null;
  };
  const scene = (id, route, status, extra) => X(id, route, status, Object.assign({ after: true }, extra));
  const start = (id, status, sqlRows, more) => scene(id, START, status, Object.assign({ body: { account: '1010', file_id: FILE }, patch: books, setup: { sqlRows } }, more));
  const state = (id, status, act, sqlRows) => scene(id, STATE, status, { body: { act }, patch: { batch: on }, inWorlds: { batch: on }, setup: { sqlRows } });
  const unreadable = () => { throw new Error('relation "books_entry" does not exist -- SELECT secret FROM vault'); };
  const failingBatch = (sql) => (/bank_batch|bank_statement_file/.test(sql) ? unreadable() : null);
  return [
    scene('batch-list', LIST, 200, { patch: books, setup: { sqlRows: listed } }),
    scene('batch-list-bad-page', LIST, 422, { url: '/api/books/bank/batches?limit=0', patch: books }),
    scene('batch-list-db-fails', LIST, 500, { patch: books, setup: { sqlRows: failingBatch } }),
    start('batch-started', 201, inserted),
    start('batch-same-file-again', 409, alreadyOpen),
    start('batch-file-of-another-account', 404, () => null),
    start('batch-file-other-money', 409, keptFile('AUD')),
    start('batch-not-allowed-to-post', 403, inserted, { patch: Object.assign({}, books, { rulesPost: { stillAllowed: async () => false } }) }),
    start('batch-account-not-in-book', 404, inserted, { body: { account: '9999', file_id: FILE } }),
    start('batch-switched-off', 503, null, { patch: {} }),
    start('batch-db-fails', 500, failingBatch),
    start('batch-seat-without-costs', 403, inserted, { setup: { who: STAFF, sqlRows: inserted } }),
    state('batch-paused', 200, 'pause', inState('running')),
    state('batch-goes-on', 200, 'go', inState('paused')),
    state('batch-stopped', 200, 'stop', inState('paused')),
    state('batch-stop-while-running', 404, 'stop', inState('running')),
    state('batch-stop-finished-nothing-waiting', 404, 'stop', inState('finished', 0)),
    state('batch-state-bad-act', 422, 'sideways', inState('paused')),
    state('batch-state-db-fails', 500, 'pause', failingBatch)
  ];
};
