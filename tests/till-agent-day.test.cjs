#!/usr/bin/env node
'use strict';
// @type: contract
// @guard
/**
 * till-agent-day.test.cjs - the shop PC's program answers EVERY row of the day, so the day report and the hand-over add all of it. It answered the last 50 only: 51 cash bills of 10.00 with a float of 100.00 read 600.00 expected, not 610.00, so a shortage could hide.
 *
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the row count and the cash sum of GET /api/bills against the totals in the same answer
 * CALLED BY scripts/guards-list.cjs (by the @guard marker)
 * FLOW      start the program on a config in a temporary folder -> put 51 bills in its day file -> read /api/bills
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const PROGRAM = path.join(__dirname, '..', 'tools', 'tally-connector', 'till.js');
const BILLS = 51;
const AMOUNT = 10;

/** a port nothing is listening on */
function freePort() {
  return new Promise((done) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

/** the first answer of the program, waited for up to 15 seconds */
async function ask(url) {
  for (let tries = 0; tries < 150; tries++) {
    try { return await (await fetch(url)).json(); } catch (_) { await new Promise((wake) => setTimeout(wake, 100)); }
  }
  throw new Error('the program did not answer ' + url);
}

test('the day has every row: 51 cash bills of 10.00 are 510.00, not the last 50', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'till-day-'));
  const port = await freePort();
  const config = path.join(folder, 'connector.json');
  fs.writeFileSync(config, JSON.stringify({ api: 'http://127.0.0.1:1', till: { port } }));
  const program = spawn(process.execPath, [PROGRAM, '--config', config], { env: Object.assign({}, process.env, { CB_TILL_UPDATED: '1' }), stdio: 'ignore' });
  t.after(() => { program.kill(); fs.rmSync(folder, { recursive: true, force: true }); });

  const address = 'http://127.0.0.1:' + port + '/api/bills';
  const empty = await ask(address);
  const shops = path.join(folder, 'till-data');
  const server = path.join(shops, fs.readdirSync(shops)[0]);
  const dayFile = path.join(server, fs.readdirSync(server)[0], 'bills-' + empty.day + '.jsonl');
  const rows = Array.from({ length: BILLS }, (_, i) => ({ no: 'B' + (i + 1), at: new Date().toISOString(), total: AMOUNT, payments: [{ how: 'Cash', amount: AMOUNT }] }));
  fs.writeFileSync(dayFile, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');

  const day = await ask(address);
  const cash = day.bills.reduce((sum, bill) => sum + Math.round(bill.payments[0].amount * 100), 0);
  assert.strictEqual(day.bills.length, day.totals.count, 'the rows and the count of the same answer');
  assert.strictEqual(cash, Math.round(day.totals.by.Cash * 100), 'the cash of the rows and the cash total of the same answer');
  assert.strictEqual(cash, BILLS * AMOUNT * 100, '510.00 in cash, so a float of 100.00 expects 610.00 in the drawer');
});
