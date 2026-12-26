#!/usr/bin/env node
// @type: unit
// @guard
'use strict';
/**
 * till-clock-send.test.cjs - ORD-107: the counter sends its clock, and a server that cannot take the header never stops a sale.
 *
 * OWNS      the proof over the counter's OWN send (cbSendWithClock, tools/tally-connector/till-send.js, a part of the till page) and over its wiring, so a counter opened offline has it
 * CALLED BY CI. No database, no network, no browser.
 * CARD      09-counter/offline-queue-and-replay
 * Run: node tests/till-clock-send.test.cjs
 */
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const PAGE = read('tools/tally-connector/till.html');
const PART = read('tools/tally-connector/till-send.js');
const API = 'https://api.example';

/** a server: `takesClock` false = the browser's preflight refuses the header; down = no answer; loseAnswer = it arrives and the answer is lost, once */
function counter() {
  const server = { takesClock: true, down: false, loseAnswer: false, status: 200, arrived: [], tries: [] };
  let now = 1000000;
  const fetchBy = async (url, init) => {
    const clock = 'X-Counter-Now' in init.headers;
    server.tries.push(clock);
    if (server.down || (clock && !server.takesClock)) throw new TypeError('Failed to fetch');
    server.arrived.push(init.body);
    if (server.loseAnswer) { server.loseAnswer = false; throw new TypeError('Failed to fetch'); }
    return { status: server.status, ok: server.status === 200 };
  };
  const context = { fetchBy, cbQuiet: () => {}, Date: class extends Date { static now() { return now; } }, Object, JSON };
  vm.createContext(context);
  vm.runInContext(PART, context);
  const send = (ref, route = '/api/chits/send') => {
    server.tries.length = 0;
    return context.cbSendWithClock(API + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'bill ' + ref }, ref ? { client_ref: ref } : {});
  };
  return { server, send, later: (minutes) => { now += minutes * 60 * 1000; } };
}

let passed = 0, failed = 0;
const check = async (name, run) => { try { await run(); passed++; console.log('  ok   ' + name); } catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); } };

(async () => {
  await check('a new server: one try, with the clock', async () => {
    const c = counter();
    await c.send('A1');
    assert.deepStrictEqual(c.server.tries, [true]);
  });
  await check('an older server: every send goes through, without the header from the second one on, and it is tried again after half an hour', async () => {
    const c = counter();
    c.server.takesClock = false;
    await c.send('A1');
    assert.deepStrictEqual(c.server.tries, [true, false]);
    await c.send('A2');
    assert.deepStrictEqual(c.server.tries, [false]);
    c.later(31);
    c.server.takesClock = true;
    await c.send('A3');
    assert.deepStrictEqual(c.server.tries, [true]);
    assert.strictEqual(c.server.arrived.length, 3);
  });
  await check('a step back in the middle of the day: the next bill still goes', async () => {
    const c = counter();
    await c.send('A1');
    c.server.takesClock = false;
    await c.send('A2');
    assert.deepStrictEqual(c.server.tries, [true, false]);
    assert.strictEqual(c.server.arrived.length, 2);
  });
  await check('line down: one extra try, the send fails as before, and the clock stays on', async () => {
    const c = counter();
    c.server.down = true;
    await assert.rejects(c.send('A1'), /Failed to fetch/);
    assert.deepStrictEqual(c.server.tries, [true, false]);
    c.server.down = false;
    await c.send('A1');
    assert.deepStrictEqual(c.server.tries, [true]);
  });
  await check('our own time limit ended the first send: one try, thrown on, and the clock stays on', async () => {
    let tries = 0;
    const fetchBy = async (url, init) => {
      tries++;
      if (tries === 1) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
      return { ok: true, clock: 'X-Counter-Now' in init.headers };
    };
    const context = { fetchBy, cbQuiet: () => {}, Date, Object, JSON };
    vm.createContext(context);
    vm.runInContext(PART, context);
    const send = () => context.cbSendWithClock(API + '/api/chits/send', { headers: {} }, { client_ref: 'A1' });
    await assert.rejects(send(), /aborted/);
    assert.strictEqual(tries, 1);
    assert.strictEqual((await send()).clock, true);
  });
  await check('the answer lost: the second send is the same body', async () => {
    const c = counter();
    c.server.loseAnswer = true;
    await c.send('A1');
    assert.deepStrictEqual(c.server.arrived, ['bill A1', 'bill A1']);
  });
  await check('an answer of any status is never repeated', async () => {
    const c = counter();
    for (const status of [400, 403, 409, 500, 503]) {
      c.server.status = status;
      assert.strictEqual((await c.send('A1')).status, status);
      assert.deepStrictEqual(c.server.tries, [true]);
    }
  });
  await check('any country (IN, AU, AE): the clock goes as one UTC instant, never a local date or format', async () => {
    let sent = null;
    const context = { fetchBy: async (url, init) => { sent = init.headers['X-Counter-Now']; return { ok: true }; }, cbQuiet: () => {}, Date, Object, JSON };
    vm.createContext(context);
    vm.runInContext(PART, context);
    await context.cbSendWithClock(API + '/api/chits/send', { headers: {} }, { client_ref: 'A1' });
    assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(sent), String(sent));
  });
  await check('no client_ref, or another route: sent once, as before', async () => {
    const c = counter();
    await c.send('');
    assert.deepStrictEqual(c.server.tries, [false]);
    await c.send('A1', '/api/chits/x/deliver-lines');
    assert.deepStrictEqual(c.server.tries, [false]);
  });
  await check('a counter opened offline still has it: on the shelf, served and refreshed by the shop PC, in the kit, loaded before the page runs', async () => {
    const vendor = read('scripts/vendor-till.cjs'), program = read('tools/tally-connector/till.js');
    assert.ok(/const KEEP = \[[^\]]*'\/app\/till-send\.js'/.test(vendor), 'not on the offline shelf');
    assert.ok(/'till-send\.js'\), path\.join\(WEB, 'app', 'till-send\.js'\)/.test(vendor), 'not copied to the web');
    assert.ok(/'\/app\/till-send\.js': \['till-send\.js'/.test(program) && /live: \[[^\]]*'till-send\.js'/.test(program), 'the shop PC does not serve or refresh it');
    assert.ok(/'till-send\.js'/.test((read('routes/integrations.js').match(/const KIT_NAMES = \[([^\]]*)\]/) || [])[1] || ''), 'not in the kit');
    assert.ok(PAGE.indexOf('<script src="/app/till-send.js">') > 0 && PAGE.indexOf('<script src="/app/till-send.js">') < PAGE.indexOf('var CloudHost = {'), 'loaded late or not at all');
    assert.ok(/typeof cbSendWithClock === 'function' \? cbSendWithClock : fetchBy/.test(PAGE), 'without the part the page must send as before');
  });
  console.log('\ntill-clock-send: ' + passed + ' pass · ' + failed + ' fail');
  process.exitCode = failed ? 1 : 0;
})();
