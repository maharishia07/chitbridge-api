'use strict';
/**
 * tests/support/books-bank-rules-scenes.cjs - the named scenes of GET and POST /api/books/bank/rules for the books sweep (tests/api-problem-books.test.cjs): the answers the generic worlds cannot reach.
 * OWNS      the 200 and 201 answers, the 422 and 503 refusals, with the rows they carry (key words and answer ids only, made-up).
 * CALLED BY tests/api-problem-books.test.cjs (spread into its box rows). OWNER cb-finance.
 */
module.exports = function scenes(X, { DAY, SHOP, path, HERE }) {
  const refuse = require(path.join(HERE, 'lib', 'bank-rec-log')).refuse;
  const body = { rules: [{ act: 'teach', side: 'out', key: 'HARBOUR FUEL', answer: { class: 'motor_vehicle', paid_from: 'bank' }, pack: 'AU@1.0.15', max_minor: 6000 }] };
  const row = { id: 'out:HARBOUR FUEL', side: 'out', key: 'HARBOUR FUEL', answer: { class: 'motor_vehicle', paid_from: 'bank' }, pack: 'AU@1.0.15', max_minor: 6000, on: true, by: SHOP, at: DAY + 'T05:00:00.000Z', by_name: 'Test shop' };
  const waiting = () => { throw Object.assign(new Error('Payee rules are not ready on this box yet.'), { code: 'BOOKS_NOT_MIGRATED' }); };
  const GET = 'GET /api/books/bank/rules', POST = 'POST /api/books/bank/rules';
  return [
    X('bank-rules-read', GET, 200, { patch: { rules: { read: async () => ({ kept: true, rules: [row], total: 1, page: 1, limit: 200 }) } } }),
    X('bank-rules-bad-page', GET, 422, { patch: { rules: { read: async () => { throw refuse('The page is a whole number from 1.', 'INVALID_INPUT', 422); } } } }),
    X('bank-rules-before-migration', GET, 503, { patch: { rules: { read: async () => waiting() } } }),
    X('bank-rules-taught', POST, 201, { body, patch: { rules: { write: async () => ({ rules: [row], written: 1 }) } } }),
    X('bank-rules-refused', POST, 422, { body, patch: { rules: { write: async () => { throw refuse('A taught rule needs its answer: an object of ids and kind words.'); } } } }),
    X('bank-rules-bad-body', POST, 422, { body: { rules: 'x' } }),
    X('bank-rules-write-before-migration', POST, 503, { body, patch: { rules: { write: async () => waiting() } } }),
    /* the two bank doors born with the rules: each needs one answer of its own, or its closed list of keys is held to nothing */
    X('bank-rules-posted', 'POST /api/books/bank/rules/post', 200, { body: { account: '1010', currency: 'INR', lines: [{ ref: 'bank:0123456789abcdef01234567-1', date: DAY, amount_minor: 4500, side: 'out', description: 'HARBOUR FUEL' }] }, patch: { rulesPost: { postLines: async () => ({ posted: [], waits: [] }) } } }),
    X('bank-last4-kept', 'POST /api/books/bank/last4', 200, { body: { account_id: '00000000-0000-4000-8000-000000000001', last4: '4417' }, patch: { last4: { setLast4: async () => ({ account_id: '00000000-0000-4000-8000-000000000001', last4: '4417', saved: true }) } } }),
    /* requirement 5: the two transfer doors, one answer each */
    X('bank-transfers-read', 'GET /api/books/bank/transfers', 200, { patch: { transfers: { list: async () => ({ accounts: [{ code: '1500', name: 'Business bank account', statement_asked: true }], moves: [{ entry_id: '00000000-0000-4000-8000-000000000002', entry_no: 'MJ/1', posting_date: DAY, amount_minor: 250000, arrived_minor: 250000, currency: 'INR', from: '1500', from_name: 'Business bank account', to: '1510', to_name: 'Savings account', out_seen: true, in_seen: false, state: 'other_side_not_seen' }], more: false }) } } }),
    X('bank-transfers-kept', 'POST /api/books/bank/transfers/accept', 200, { body: { currency: 'INR', pairs: [{ from: '1500', to: '1510', out: { ref: 'bank:0123456789abcdef01234567-1', date: DAY, amount_minor: 4500 } }] }, patch: { transfers: { accept: async () => ({ done: [{ index: 0, entry_id: '00000000-0000-4000-8000-000000000002', entry_no: 'MJ/1', duplicate: false }], held: [], refused: [{ index: 1, code: 'BANK_TRANSFER_STANDS', why: 'This move looks already in the books.' }] }) } } }),
    X('bank-transfers-read-not-ready', 'GET /api/books/bank/transfers', 503, { patch: { transfers: { list: async () => waiting() } } }),
    X('bank-transfers-accept-not-ready', 'POST /api/books/bank/transfers/accept', 503, { body: { currency: 'INR', pairs: [{ from: '1500', to: '1510', out: { ref: 'bank:0123456789abcdef01234567-1', date: DAY, amount_minor: 4500 } }] }, patch: { transfers: { accept: async () => waiting() } } })
  ];
};
