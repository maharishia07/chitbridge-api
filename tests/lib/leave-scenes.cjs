'use strict';
/**
 * tests/lib/leave-scenes.cjs — the leave routes' answers and refusals for tests/api-problem-small.test.cjs: every route of routes/people-leave.js, over the stand-in database.
 * OWNER     cb-people
 * CARD      17-people-employees-hr-and-payroll/leave
 * CALLED BY tests/api-problem-small.test.cjs (leaveScenes(X, facts) → its list of cases)
 * The rows are the columns lib/leave-store.js selects. The figures are the hand case: 1,053 minutes held, 456 asked for.
 */
const LV = '/api/people/leave';
const REQUEST_ID = '66666666-6666-4666-8666-0000000000c1';
const OWNER_ID = '11111111-1111-4111-8111-111111111111'; /* the signed-in owner of tests/lib/problem-world.cjs: the self cases need the same id */
const AT = '2026-12-15T10:00:00.000Z';
const LIVE = { pending: {}, approved: { decided_by: OWNER_ID, decided_at: AT }, declined: { decided_by: OWNER_ID, decided_at: AT, decision_note: 'Stocktake' }, withdrawn: { closed_by: OWNER_ID, closed_at: AT }, cancelled: { decided_by: OWNER_ID, decided_at: AT, closed_by: OWNER_ID, closed_at: AT } };
const rowsOf = (rows) => ({ rows, rowCount: rows.length });

function leaveScenes(X, { person, staff, secret }) {
  const request = (state) => ({ id: REQUEST_ID, person_id: person, type_key: 'annual', from_day: '2027-03-01', to_day: '2027-03-01', minutes: 456, state, requested_by: person, requested_at: AT, decided_by: null, decided_at: null, decision_note: null, closed_by: null, closed_at: null, ...LIVE[state] });
  const entry = (minutes, more) => ({ id: '66666666-6666-4666-8666-0000000000c2', type_key: 'annual', kind: 'accrual', minutes, effective_on: '2026-07-10', request_id: null, reverses_entry_id: null, note: null, recorded_by: OWNER_ID, recorded_at: AT, ...more });
  const rows = (world) => (sql, params) => {
    if (/policy_flags/.test(sql)) return rowsOf([{ policy_flags: world.off ? {} : { payroll_suite: 'on' } }]);
    if (/information_schema\.tables/.test(sql)) return rowsOf(world.tables === false ? [] : ['leave_type', 'leave_request', 'leave_entry'].map((name) => ({ table_name: name })));
    if (world.fails) throw new Error(secret);
    if (/^SELECT r\.id/.test(sql)) return rowsOf([{ ...request('pending'), person_name: 'Ana' }]);
    if (/JOIN identities i/.test(sql)) return rowsOf(world.person === false ? [] : [{ identity_id: person, country: 'AU', currency_code: 'AUD', timezone: 'Australia/Sydney' }]);
    if (/SELECT timezone, country/.test(sql)) return rowsOf([{ timezone: 'Australia/Sydney', country: 'AU' }]);
    if (/FROM leave_type/.test(sql)) return rowsOf([{ type_key: 'study', label: 'Study', enabled: true, tracks_balance: false }]);
    if (/INSERT INTO leave_type/.test(sql)) return rowsOf([]);
    if (/INSERT INTO leave_request/.test(sql)) return rowsOf([request('pending')]);
    if (/UPDATE leave_request/.test(sql)) return rowsOf([request(params[2])]);
    if (/'reversal'/.test(sql)) return rowsOf([{ minutes: 456 }]);
    if (/'adjustment'/.test(sql)) return rowsOf(world.repeated ? [] : [entry(1053, { kind: 'adjustment', note: 'Opening balance' })]);
    if (/client_ref = \$2/.test(sql)) return rowsOf([{ person_id: person, type_key: 'annual', minutes: world.repeated === 'other' ? 60 : 1053, effective_on: '2026-12-15', note: 'Opening balance' }]);
    if (/INSERT INTO leave_entry/.test(sql)) return rowsOf([]);
    if (/SELECT person_id FROM leave_request/.test(sql)) return rowsOf(world.request === false ? [] : [{ person_id: world.self ? OWNER_ID : person }]);
    if (/FOR UPDATE/.test(sql)) return rowsOf([{ ...request(world.state || 'pending'), ...(world.self ? { person_id: OWNER_ID } : {}) }]);
    if (/FROM leave_request/.test(sql)) return rowsOf(world.asked ? [request('approved')] : []);
    if (/FROM leave_entry/.test(sql)) return rowsOf(world.empty ? [] : [entry(1053)]);
    return null;
  };
  const scene = (world, more, who) => Object.assign({ setup: { ...(who ? { who } : {}), sqlRows: rows(world) } }, more);
  const ASK = { person_id: person, type_key: 'annual', from_day: '2027-03-01', to_day: '2027-03-01', minutes: 456 };
  const ONE = { request_id: REQUEST_ID };
  const NO = { request_id: REQUEST_ID, note: 'Stocktake' };
  const ADJUST = { person_id: person, type_key: 'annual', minutes: 1053, effective_on: '2026-12-15', note: 'Opening balance', client_ref: 'opening-ana-2026' };
  const STUDY = { url: LV + '/types/study', body: { label: 'Study' } };
  const PERSON = { url: LV + '?person_id=' + person };
  /* [route, name, the good call, its status]: each also proves switched off, not ready and a fault of ours */
  const ROUTES = [
    ['GET ' + LV + '/types', 'types', {}, 200],
    ['PUT ' + LV + '/types/:key', 'type-change', STUDY, 200],
    ['GET ' + LV, 'read', PERSON, 200],
    ['POST ' + LV + '/request', 'request', { body: ASK }, 201],
    ['POST ' + LV + '/withdraw', 'withdraw', { body: ONE }, 200],
    ['GET ' + LV + '/requests', 'waiting', {}, 200],
    ['POST ' + LV + '/approve', 'approve', { body: ONE }, 200],
    ['POST ' + LV + '/decline', 'decline', { body: NO }, 200],
    ['POST ' + LV + '/cancel', 'cancel', { body: ONE }, 200, { state: 'approved' }],
    ['POST ' + LV + '/adjust', 'adjust', { body: ADJUST }, 201]
  ];
  const each = ROUTES.flatMap(([route, name, call, status, world]) => [
    X('leave-' + name + '-ok', route, status, scene(world || {}, call)),
    X('leave-' + name + '-switched-off', route, 409, scene({ off: true }, call)),
    X('leave-' + name + '-not-ready', route, 409, scene({ tables: false }, call)),
    X('leave-' + name + '-db-fails', route, 500, scene({ fails: true }, call))
  ]);
  /* a key the door does not know is the schema's own 422, before the switch or the seat */
  const stranger = ROUTES.filter(([, name]) => name !== 'types').map(([route, name, call]) => X('leave-' + name + '-unknown-key', route, 422, scene({}, call.body ? { ...call, body: { ...call.body, reason: 'flu' } } : { url: (call.url || LV + '/requests') + (call.url ? '&' : '?') + 'page=1&page=2' })));
  const staffRefused = ROUTES.filter(([, name]) => !['types', 'withdraw'].includes(name)).map(([route, name, call]) => X('leave-' + name + '-seat', route, 403, scene({}, call, staff)));
  const at = (name) => ROUTES.find((row) => row[1] === name)[0];
  return each.concat(stranger, staffRefused, [
    X('leave-read-with-a-request', at('read'), 200, scene({ asked: true }, PERSON)),
    X('leave-read-unknown', at('read'), 404, scene({ person: false }, PERSON)),
    X('leave-type-bad', at('type-change'), 400, scene({}, { url: LV + '/types/study', body: { label: '<b>' } })),
    X('leave-type-no-such-key', at('type-change'), 404, scene({}, { url: LV + '/types/NOT-A-KEY', body: { label: 'Study' } })),
    X('leave-type-new-no-label', at('type-change'), 400, scene({}, { url: LV + '/types/moving', body: { enabled: true } })),
    X('leave-request-bad', at('request'), 400, scene({}, { body: { ...ASK, minutes: 0 } })),
    X('leave-request-unknown-person', at('request'), 404, scene({ person: false }, { body: ASK })),
    X('leave-request-unknown-type', at('request'), 404, scene({}, { body: { ...ASK, type_key: 'moving' } })),
    X('leave-request-overlap', at('request'), 409, scene({ asked: true }, { body: ASK })),
    X('leave-withdraw-none-named', at('withdraw'), 400, scene({}, { body: {} })),
    X('leave-withdraw-unknown', at('withdraw'), 404, scene({ request: false }, { body: ONE })),
    X('leave-withdraw-decided', at('withdraw'), 409, scene({ state: 'declined' }, { body: ONE })),
    X('leave-approve-unknown', at('approve'), 404, scene({ request: false }, { body: ONE })),
    X('leave-approve-decided', at('approve'), 409, scene({ state: 'withdrawn' }, { body: ONE })),
    X('leave-approve-self', at('approve'), 403, scene({ self: true }, { body: ONE })),
    X('leave-approve-short', at('approve'), 409, scene({ empty: true }, { body: ONE })),
    X('leave-approve-short-accepted', at('approve'), 200, scene({ empty: true }, { body: { ...ONE, accept_short: true } })),
    X('leave-approve-bad-word', at('approve'), 400, scene({}, { body: { ...ONE, accept_short: 'yes' } })),
    X('leave-decline-unknown', at('decline'), 404, scene({ request: false }, { body: NO })),
    X('leave-decline-no-note', at('decline'), 400, scene({}, { body: ONE })),
    X('leave-cancel-unknown', at('cancel'), 404, scene({ request: false }, { body: ONE })),
    X('leave-cancel-none-named', at('cancel'), 400, scene({}, { body: {} })),
    X('leave-cancel-already', at('cancel'), 409, scene({ state: 'cancelled' }, { body: ONE })),
    X('leave-cancel-still-waiting', at('cancel'), 409, scene({}, { body: ONE })),
    X('leave-adjust-bad', at('adjust'), 400, scene({}, { body: { ...ADJUST, note: '' } })),
    X('leave-adjust-unknown-person', at('adjust'), 404, scene({ person: false }, { body: ADJUST })),
    X('leave-adjust-self', at('adjust'), 403, scene({}, { body: { ...ADJUST, person_id: OWNER_ID } })),
    X('leave-adjust-repeat', at('adjust'), 409, scene({ repeated: true }, { body: ADJUST })),
    X('leave-adjust-reference-used', at('adjust'), 409, scene({ repeated: 'other' }, { body: ADJUST }))
  ]);
}
module.exports = { leaveScenes };
