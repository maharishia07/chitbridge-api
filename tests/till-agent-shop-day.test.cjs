#!/usr/bin/env node
'use strict';
// @type: contract
// @guard
/**
 * till-agent-shop-day.test.cjs - the shop PC's program keeps the SHOP's day, not the UTC day: in Sydney the day turned at 10:00 or 11:00, so a report left the morning out (CTR-303).
 *
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      which day a bill is summed under: by hand cases, across files written under the old UTC names, without summing a bill twice
 * CALLED BY scripts/guards-list.cjs (by the @guard marker)
 * FLOW      start the program once for its folder -> write its snapshot, day files and summaries -> start it again -> ask it to summarise
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const PROGRAM = path.join(__dirname, '..', 'tools', 'tally-connector', 'till.js');
/* by hand: Sydney is UTC+10 on 01 Oct 2026, so 09:00 is 23:00 the day before in UTC and 14:00 is 04:00 the same day */
const NINE = { no: 'B1', at: '2026-09-30T23:00:00.000Z', total: 10, payments: [{ how: 'Cash', amount: 10 }] };
const TWO = { no: 'B2', at: '2026-10-01T04:00:00.000Z', total: 10, payments: [{ how: 'Cash', amount: 10 }] };

/** a port nothing is listening on */
function freePort() {
  return new Promise((done) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

/** the first answer of the program, waited for up to 15 seconds */
async function ask(url, options) {
  for (let tries = 0; tries < 150; tries++) {
    try { return await (await fetch(url, options)).json(); } catch (_) { await new Promise((wake) => setTimeout(wake, 100)); }
  }
  throw new Error('the program did not answer ' + url);
}

/**
 * one shop PC: `files` are written into its data folder before it starts, then it is asked to summarise.
 * → { read(name), has(prefix), bills() }
 */
async function shop(t, files, env) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'till-shop-day-'));
  const port = await freePort();
  const config = path.join(folder, 'connector.json');
  const base = 'http://127.0.0.1:' + port;
  fs.writeFileSync(config, JSON.stringify({ api: 'http://127.0.0.1:1', till: { port } }));
  const start = () => spawn(process.execPath, [PROGRAM, '--config', config], { env: Object.assign({}, process.env, { CB_TILL_UPDATED: '1' }, env), stdio: 'ignore' });
  const first = start();
  await ask(base + '/api/bills');
  first.kill();
  await new Promise((gone) => first.once('exit', gone));
  const shops = path.join(folder, 'till-data');
  const server = path.join(shops, fs.readdirSync(shops)[0]);
  const data = path.join(server, fs.readdirSync(server)[0]);
  fs.mkdirSync(path.join(data, 'summary'), { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(data, name), Array.isArray(body) ? body.map((row) => JSON.stringify(row)).join('\n') + '\n' : JSON.stringify(body));
  }
  const second = start();
  t.after(() => { second.kill(); fs.rmSync(folder, { recursive: true, force: true }); });
  await ask(base + '/api/summarise', { method: 'POST' });
  return {
    read: (name) => JSON.parse(fs.readFileSync(path.join(data, 'summary', name), 'utf8')),
    has: (prefix) => fs.readdirSync(path.join(data, 'summary')).some((name) => name.startsWith(prefix)),
    bills: async () => (await ask(base + '/api/bills?days=365')).bills.map((bill) => bill.no).sort(),
  };
}

const inZone = (timezone) => ({ 'snapshot.json': { shop: { timezone } } });
const oldFiles = { 'bills-2026-09-30.jsonl': [NINE], 'bills-2026-10-01.jsonl': [TWO] };

test('Sydney: 10.00 at 09:00 and 10.00 at 14:00 of 01 Oct are one day of 20.00, from files named by the UTC day', async (t) => {
  const pc = await shop(t, Object.assign({}, inZone('Australia/Sydney'), oldFiles));
  assert.deepStrictEqual(pc.read('day-2026-10-01.json').bill_nos.slice().sort(), ['B1', 'B2']);
  assert.ok(!pc.has('day-2026-09-30'), 'no bill was made on 30 September in Sydney');
  assert.deepStrictEqual(await pc.bills(), ['B1', 'B2']);
});

test('a PC with no zone from the shop keeps its own zone, never UTC', async (t) => {
  const pc = await shop(t, oldFiles, { TZ: 'Australia/Sydney' });
  assert.deepStrictEqual(pc.read('day-2026-10-01.json').bill_nos.slice().sort(), ['B1', 'B2']);
});

test('first day after the update: a bill already summed under the UTC day is not summed again', async (t) => {
  const written = { period: 'day', key: '2026-09-30', bill_nos: ['B1'], marker: 'as written before the update' };
  const pc = await shop(t, Object.assign({ 'summary/day-2026-09-30.json': written }, inZone('Australia/Sydney'), oldFiles));
  assert.deepStrictEqual(pc.read('day-2026-10-01.json').bill_nos, ['B2']);
  assert.strictEqual(pc.read('day-2026-09-30.json').marker, written.marker, 'a written summary is never redone');
  assert.deepStrictEqual(await pc.bills(), ['B1', 'B2'], 'no bill is lost');
});

test('a day all of whose bills are already summed does not keep its week open', async (t) => {
  const written = { period: 'day', key: '2026-09-30', bill_nos: ['B1'], count: 1, total: 10 };
  const pc = await shop(t, Object.assign({ 'summary/day-2026-09-30.json': written, 'bills-2026-09-30.jsonl': [NINE] }, inZone('Australia/Sydney')));
  assert.ok(!pc.has('day-2026-10-01'), 'no second day record for one bill');
  assert.ok(pc.has('week-'), 'the week is summarised');
});

/* by hand: Sydney's clocks go forward on 04 Oct 2026 (a day of 23 hours) and back on 05 Apr 2026 (25 hours); 00:30 and 23:30 of each are that day */
const clockDays = [
  { day: '2026-10-04', first: '2026-10-03T14:30:00.000Z', last: '2026-10-04T12:30:00.000Z', next: '2026-10-04T13:30:00.000Z', nextDay: '2026-10-05' },
  { day: '2026-04-05', first: '2026-04-04T13:30:00.000Z', last: '2026-04-05T13:30:00.000Z', next: '2026-04-05T14:30:00.000Z', nextDay: '2026-04-06' },
];
for (const change of clockDays) {
  test('Sydney, the clocks change on ' + change.day + ': 00:30 and 23:30 are that day, 00:30 after it is the next', async (t) => {
    const rows = [['C1', change.first], ['C2', change.last], ['C3', change.next]].map(([no, at]) => ({ no, at, total: 10, payments: [] }));
    const pc = await shop(t, Object.assign({ ['bills-' + change.first.slice(0, 10) + '.jsonl']: [rows[0]], ['bills-' + change.day + '.jsonl']: rows.slice(1) }, inZone('Australia/Sydney')));
    assert.deepStrictEqual(pc.read('day-' + change.day + '.json').bill_nos.slice().sort(), ['C1', 'C2']);
    assert.deepStrictEqual(pc.read('day-' + change.nextDay + '.json').bill_nos, ['C3']);
  });
}

/* the country's zone, AU here and IN below, comes from the shop; the day functions sit in printer.js, a file an older counter fetches */
test('the day function reads the shop zone it is given (AU)', () => {
  /* MIN country-bill: a bill's day in the shop's country */
  const days = require('../tools/tally-connector/printer.js').dayFiles({ currentSnapshot: () => ({ shop: { timezone: 'Australia/Sydney' } }) });
  assert.strictEqual(days.shopDay(NINE.at), '2026-10-01');
  assert.strictEqual(days.shopDay('2026-09-30T13:59:00.000Z'), '2026-09-30', 'one minute before the shop midnight');
});

test('India: a bill at 05:00 is that day, not the day before', async (t) => {
  const early = { no: 'B9', at: '2026-09-30T23:30:00.000Z', total: 10, payments: [] };
  const pc = await shop(t, Object.assign({ 'bills-2026-09-30.jsonl': [early] }, inZone('Asia/Kolkata')));
  assert.deepStrictEqual(pc.read('day-2026-10-01.json').bill_nos, ['B9']);
});
