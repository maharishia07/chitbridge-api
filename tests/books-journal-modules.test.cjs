'use strict';
/**
 * tests/books-journal-modules.test.cjs — ACC-676/677: lib/books-journal-approve, lib/books-journal-draft, lib/books-action-bankfirst and lib/books-journal-list, with the database stood in: one case per rule, the refusals, the fail-closed paths.
 * The same rules on a real database: tests/acc-676-approve.realstack.cjs.
 * Run: node tests/books-journal-modules.test.cjs
 */
// @guard
const assert = require('./support/counted-assert.cjs');
const path = require('path');
const LIB = path.join(__dirname, '..', 'lib');

const stand = (file, exports) => { const at = require.resolve(file); require.cache[at] = { id: at, filename: at, loaded: true, exports }; };
const world = { rows: [], people: {}, table: true, written: true, asked: [], clients: [], queue: {}, preview: null, broken: null };
const handle = { query: async (sql, params) => { world.asked.push(sql); return { rows: typeof world.rows === 'function' ? world.rows(sql, params) : world.rows }; } };
const openStore = async (store, run) => { if (store === world.broken) throw Object.assign(new Error('no'), { code: 'XX000' }); world.store = store; return run(handle); };
stand(path.join(__dirname, '..', 'db'), { withEntity: openStore,queryAs: async (_entity, _sql, params) => ({ rows: [world.people[params[0]] || {}] }), query: { as: async () => ({ rows: [] }) } /* the client's own people, read bound to the client */ });
stand(path.join(LIB, 'schema.js'), { hasColumn: async () => true, hasTable: async () => world.table, hasTables: async () => ({ books_action_step: true, books_journal_draft: true }) });
stand(path.join(LIB, 'access-events.js'), { record: async () => world.written });
const refusal = (code, status, words) => Object.assign(new Error(words), { code, status });
stand(path.join(LIB, 'books-action.js'), { refusal, asStore: async (_store, run) => run(handle), journalEvent: () => ({}) });
/* what the journal list reads: the firm's clients, the approval queue, the client's money and the preview of what would be posted */
stand(path.join(LIB, 'books-baseline.js'), { TABLE: 'books_review_baseline' });
stand(path.join(LIB, 'books-practice.js'), { readLiveClients: async () => ({ kept: world.clients }) });
stand(path.join(LIB, 'books-action-queue.js'), { queueAsked: (asked) => asked, queuePage: async (_handle, store) => world.queue[store] || { actions: [], total: 0 } });
stand(path.join(LIB, 'books.js'), { settingOf: async () => ({}), curOf: () => 'AUD', previewEntry: async () => world.preview });
stand(path.join(LIB, 'books-manual-tax-ledger.js'), { checkedEvent: async () => ({}) });
stand(path.join(LIB, 'logger.js'), { warn: () => {}, info: () => {}, error: () => {} });

const approve = require('../lib/books-journal-approve'); /* named plainly, so the trace sees which test reaches which module */
const draft = require('../lib/books-journal-draft');
const { alertBankFirst } = require('../lib/books-action-bankfirst');
const list = require('../lib/books-journal-list');
const refusedWith = (code) => (error) => error.code === code;
const journal = { kind: 'journal', role: 'maker', grant_id: null, actor_identity_id: 'writer' };

(async () => {
  /* rule: the switch off = nothing waits, nothing is checked, and the firm's approve door does not exist (fail-closed) */
  delete process.env.CB_JOURNALS;
  assert.strictEqual(approve.waits('journal'), false);
  await approve.refuseOwnWriter('shop', journal, { identity_id: 'writer' });
  await assert.rejects(approve.approveByFirm('shop', { named: true }, 'a', {}), refusedWith('NOT_FOUND'));
  await assert.rejects(draft.remove('shop', {}, 'x'), refusedWith('NOT_FOUND'));

  process.env.CB_JOURNALS = 'on';
  /* rule: only a journal waits */
  assert.strictEqual(approve.waits('journal'), true);
  assert.strictEqual(approve.waits('reverse'), false);

  /* refusal path: the writer, and a second seat of the same person, never approve their own */
  await assert.rejects(approve.refuseOwnWriter('shop', journal, { identity_id: 'writer' }), refusedWith('ACTION_SELF_APPROVE'));
  world.people = { writer: { email: 'a@example.com' }, second: { email: 'a@example.com' }, other: { email: 'b@example.com' } };
  await assert.rejects(approve.refuseOwnWriter('shop', journal, { identity_id: 'second' }), refusedWith('ACTION_SELF_APPROVE'));
  await approve.refuseOwnWriter('shop', journal, { identity_id: 'other' });
  /* rule: two people with nothing to compare are two people */
  world.people = {};
  await approve.refuseOwnWriter('shop', journal, { identity_id: 'other' });
  /* rule: an approval needs a named person */
  await assert.rejects(approve.approveByFirm('shop', { named: false }, 'a', {}), refusedWith('ACTION_REVIEWER_NOT_NAMED'));
  /* rule: where no outside firm may post, the owner is not left stuck with their own journal */
  world.rows = [];
  await approve.refuseOwnWriter('shop', Object.assign({}, journal, { role: 'owner' }), { identity_id: 'writer' });
  assert.strictEqual(await approve.firmMayPost(handle, 'shop'), false);
  world.rows = [{ 1: 1 }];
  assert.strictEqual(await approve.firmMayPost(handle, 'shop'), true);
  assert.strictEqual(await approve.atOnce(handle, 'shop', 'a', { ownerWriter: true }, {}, null), null, 'a firm may post: the owner journal waits');
  assert.strictEqual(await approve.atOnce(handle, 'shop', 'a', { grant_id: 'g' }, {}, null), null, 'not the owner: nothing posts at once');

  /* fail-closed: no table, no draft */
  world.table = false;
  await assert.rejects(draft.create('shop', {}, {}, {}), refusedWith('BOOKS_DRAFTS_NOT_SWITCHED_ON'));
  world.table = true;
  /* refusal path: a party on a line, too many lines, an id that is no id, a draft that is not there */
  await assert.rejects(draft.create('shop', {}, { lines: [{ party: 'p' }] }, {}), refusedWith('ACTION_PARTY_NOT_IN_V1'));
  await assert.rejects(draft.create('shop', {}, { lines: new Array(201).fill({}) }, {}), refusedWith('ACTION_BODY_INVALID'));
  await assert.rejects(draft.update('shop', {}, 'not-an-id', {}, {}), refusedWith('NOT_FOUND'));
  world.rows = [];
  await assert.rejects(draft.consume(handle, 'shop', '00000000-0000-4000-8000-000000000000', {}), refusedWith('NOT_FOUND'));
  /* rule: a save over a newer draft is refused and nothing is written */
  world.asked = [];
  world.rows = [{ updated_at: '2026-12-27T00:00:00.000Z' }];
  await assert.rejects(draft.update('shop', {}, '00000000-0000-4000-8000-000000000000', { updated_at: '2026-12-26T00:00:00.000Z' }, {}), refusedWith('DRAFT_CHANGED'));
  assert.ok(!world.asked.some((sql) => /^UPDATE/.test(sql)));

  /* rule: the owner is told once per grant; fail-closed: a record that cannot be written refuses the bank write */
  world.rows = [];
  world.written = false;
  await assert.rejects(alertBankFirst('shop', { grant_id: 'g', identity_id: 'i' }), refusedWith('ACTION_ALERT_NOT_RECORDED'));
  world.rows = [{ 1: 1 }];
  await alertBankFirst('shop', { grant_id: 'g', identity_id: 'i' });

  /* ── the journals of every client, one list (lib/books-journal-list) ── */
  /* fail-closed: the switch is the word 'on' and nothing else */
  process.env.CB_JOURNALS = '1';
  assert.strictEqual(list.on(), false);
  process.env.CB_JOURNALS = 'on';
  assert.strictEqual(list.on(), true);

  const waiting = (id, grant, role, writer) => ({ kind: 'journal', state: 'waiting_review', grant_id: grant, action_id: id, body_hash: 'h-' + id, total_minor: 11000, currency: 'AUD', body: { date: '2026-12-10', narration: id }, prepared: { identity_id: writer, role, name: writer } });
  world.clients = [
    { grantor_entity: 'saltbush', grantor_name: 'Saltbush Test Trading', grant_id: 'g1', can_see_costs: true },
    { grantor_entity: 'blind', grantor_name: 'No Cost Sight', grant_id: 'g2', can_see_costs: true, reader_blind: true },
    { grantor_entity: 'broken', grantor_name: 'Broken Test', grant_id: 'g3', can_see_costs: true }
  ];
  world.broken = 'broken';
  world.queue = {
    saltbush: { total: 3, actions: [waiting('mine', 'g1', 'maker', 'arun'), waiting('theirs', null, 'owner', 'priya'), waiting('other-firm', 'g9', 'maker', 'someone')] },
    blind: { total: 1, actions: [waiting('unseen', 'g2', 'maker', 'priya')] }
  };
  const preview = (total) => ({ ok: true, lines: [{ code: '6010', dr_minor: 11000, cr_minor: 0 }, { code: '1000', dr_minor: 0, cr_minor: 11000 }], posted: { totals: { dr_minor: total, cr_minor: total } } });
  world.preview = preview(11000);
  world.rows = (sql, params) => {
    if (/FROM ledger_account/.test(sql)) return [{ code: '6010', name: 'Rent' }, { code: '1000', name: 'Bank' }];
    if (/COUNT\(\*\)/.test(sql)) return [{ posted: '1', moved_in: '2203' }];
    if (/FROM journal_entry/.test(sql)) return params[2]
      ? [{ entry_id: 'm1', entry_no: 'MJ/0', posting_date: '2026-11-30', narration: 'moved', total_minor: '900', currency: 'AUD' }]
      : [{ entry_id: 'e1', entry_no: 'MJ/1', posting_date: '2026-12-01', narration: 'posted one', total_minor: '500', currency: 'AUD' }];
    /* the database keeps only the caller's own drafts when a name is asked for */
    if (/FROM books_journal_draft/.test(sql)) return params[2] ? [{ draft_id: 'own-' + params[0], author_name: 'arun', body: { date: '2026-12-05', lines: [{ dr_minor: 700 }] } }] : [
      { draft_id: 'd1', author_name: 'priya', body: { date: '2026-12-09', lines: [{ dr_minor: 10000 }, { dr_minor: 1000 }, { cr_minor: 11000 }] } },
      { draft_id: 'd2', author_name: 'priya', body: { date: '2026-12-08', lines: [] } },
      { draft_id: 'd3', author_name: 'priya', body: { date: '2026-12-07', lines: [{ account: '6010', dr: 880, cr: 0 }, { account: '1000', dr: 0, cr: 880 }] } }
    ];
    return [];
  };
  const read = (query) => list.listJournals('firm', { actor: 'arun' }, query || {});
  const whole = await read();
  const byId = (id) => whole.rows.find((row) => row.action_id === id || row.draft_id === id);
  /* rule: a client that cannot be read is counted; without cost sight nobody else's journal and no posted entry of that client is shown, and the answer says one is held back */
  assert.strictEqual(whole.unreadable, 1);
  assert.strictEqual(whole.clients, 2);
  assert.strictEqual(whole.held_back, 1);
  assert.ok(!whole.rows.some((row) => row.client.entity_id === 'blind' && (row.state !== 'draft' || row.entry_id)));
  /* refusal path: a journal another outside grant wrote is not listed */
  assert.strictEqual(byId('other-firm'), undefined);
  /* rule: the writer's own waiting row is marked and is not counted as waiting for them */
  assert.strictEqual(byId('mine').mine, true);
  assert.strictEqual(byId('theirs').mine, false);
  assert.strictEqual(whole.waiting_for_me, 1);
  /* rule: a waiting row shows what Approve would post */
  assert.deepStrictEqual(byId('theirs').lines.map((line) => [line.name, line.side, line.amount_minor, line.currency]), [['Rent', 'dr', 11000, 'AUD'], ['Bank', 'cr', 11000, 'AUD']]);
  /* rule: a draft's total is its debit side in the client's money; nothing typed, no amount and no currency */
  assert.deepStrictEqual([byId('d1').total_minor, byId('d1').currency], [11000, 'AUD']);
  assert.deepStrictEqual([byId('d2').total_minor, byId('d2').currency], [null, null]);
  /* rule: a draft written as major dr / cr (the books' other line shape) says its amount and shows its lines and both totals */
  assert.deepStrictEqual([byId('d3').total_minor, byId('d3').credit_minor], [88000, 88000]);
  assert.deepStrictEqual(byId('d3').lines.map((line) => [line.name, line.side, line.amount_minor, line.currency]), [['Rent', 'dr', 88000, 'AUD'], ['Bank', 'cr', 88000, 'AUD']]);
  assert.strictEqual(byId('d2').lines, null);
  /* rule: only a sent-back journal names who sent it back */
  assert.ok(whole.rows.every((row) => row.state === 'returned' || !row.returned_by));
  /* rule: state filter and page */
  const posted = await read({ state: 'posted' });
  assert.deepStrictEqual(posted.rows.map((row) => [row.journal_no, row.total_minor]), [['MJ/1', 500]]);
  assert.strictEqual((await read({ limit: 1 })).has_more, true);
  /* rule: what waits for a person stands on top, and the order holds across pages */
  assert.deepStrictEqual(whole.rows.map((row) => row.state), ['waiting', 'waiting', 'draft', 'draft', 'draft', 'draft', 'posted']);
  assert.deepStrictEqual((await read({ limit: 3, page: 2 })).rows.map((row) => row.state), ['draft', 'draft', 'draft']);
  /* rule: the reader's own draft stands where they have no cost sight */
  assert.deepStrictEqual([byId('own-blind').client.entity_id, byId('own-blind').total_minor], ['blind', 700]);
  /* fail-closed: nobody named, nothing of that client */
  assert.ok(!(await list.listJournals('firm', {}, {})).rows.some((row) => row.client.entity_id === 'blind'));
  /* rule: a moved-in entry is no manual journal: out of the list, counted on its own, shown only when asked for */
  assert.ok(!whole.rows.some((row) => row.entry_id === 'm1'));
  assert.deepStrictEqual(whole.counts, { waiting: 2, draft: 4, returned: 0, posted: 1, withdrawn: 0, moved_in: 2203 });
  const moved = await read({ state: 'moved_in' });
  assert.deepStrictEqual(moved.rows.map((row) => [row.entry_id, row.state]), [['m1', 'moved_in']]);
  assert.deepStrictEqual(moved.counts, whole.counts);
  /* fail-closed: lines whose engine total is not the action's total, or that would not post, are not shown */
  world.preview = preview(10999);
  assert.strictEqual((await read({ state: 'waiting' })).rows[0].lines, null);
  world.preview = { ok: false };
  assert.strictEqual((await read({ state: 'waiting' })).rows[0].lines, null);

  /* rule: a stored day keeps its calendar day for a shop east of UTC: a Date at Sydney's midnight is that day, not the day before (never cut through toISOString) */
  const zoneBefore = process.env.TZ;
  process.env.TZ = 'Australia/Sydney';
  const midnight = new Date(2026, 9, 1);
  assert.strictEqual(midnight.toISOString().slice(0, 10), '2026-09-30', 'the case needs a zone east of UTC');
  world.rows = (sql, params) => (/FROM journal_entry/.test(sql) && !/COUNT\(\*\)/.test(sql) && !params[2]
    ? [{ entry_id: 'e2', entry_no: 'MJ/2', posting_date: midnight, narration: 'first of October', total_minor: '500', currency: 'AUD' }] : []);
  assert.strictEqual((await read({ state: 'posted' })).rows[0].date, '2026-10-01');
  if (zoneBefore === undefined) delete process.env.TZ; else process.env.TZ = zoneBefore;

  console.log('books-journal-modules: all cases pass');
})().catch((error) => { console.error(error); process.exitCode = 1; });
