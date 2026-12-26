#!/usr/bin/env node
'use strict';
// @type: contract
// @guard
/**
 * till-agent-old-update.test.cjs - an older counter updates itself from ITS OWN list of files, then starts the new program. The new program may need no file that list lacks, or the shop's counter does not start.
 *
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the update lists as they were before CTR-303, and that the new program starts from a folder holding those files only
 * CALLED BY scripts/guards-list.cjs (by the @guard marker)
 * FLOW      copy only the listed files to a folder, the staged ones as <name>.new over stand-ins -> start the program -> it answers
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const KIT = path.join(__dirname, '..', 'tools', 'tally-connector');
/* the two lists of the program as released before CTR-303 (develop d6fc8a5da): never edit them to make this pass */
const OLD_STAGED = ['till.js', 'core.js', 'printer.js', 'rollup.js', 'orders.js', 'orderhub.js', 'signin.js', 'money.js'];
const OLD_LIVE = ['till.html', 'signin-more-ways.js', 'signin-session.js', 'signin-ui.js', 'their-bill.js', 'counter-bill.js', 'tax-slab-ui.js', 'till-dayrep.js', 'till-slip.js', 'cb-words.js', 'strings-hi.js', 'strings-ar.js'];

/** a port nothing is listening on */
function freePort() {
  return new Promise((done) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

/** the first answer of the program, waited for up to 20 seconds */
async function ask(url) {
  for (let tries = 0; tries < 200; tries++) {
    try { return await (await fetch(url)).json(); } catch (_) { await new Promise((wake) => setTimeout(wake, 100)); }
  }
  throw new Error('the program did not answer ' + url);
}

const startsWith = (label, leftBehind) => test(label, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'till-old-update-'));
  for (const name of OLD_STAGED) {
    if (name !== leftBehind) fs.copyFileSync(path.join(KIT, name), path.join(folder, name + '.new'));
    /* what the older counter had: stand-ins that serve nothing, so only the fetched text can answer. till.js is the one that swaps */
    if (name === 'till.js') fs.copyFileSync(path.join(KIT, name), path.join(folder, name));
    else fs.writeFileSync(path.join(folder, name), "'use strict';\nmodule.exports = {};\n");
  }
  for (const name of OLD_LIVE) fs.copyFileSync(path.join(KIT, name), path.join(folder, name));
  const port = await freePort();
  const config = path.join(folder, 'connector.json');
  fs.writeFileSync(config, JSON.stringify({ api: 'http://127.0.0.1:1', till: { port } }));
  const env = Object.assign({}, process.env);
  delete env.CB_TILL_UPDATED;
  const program = spawn(process.execPath, [path.join(folder, 'till.js'), '--config', config], { env, stdio: 'ignore', detached: true });
  t.after(() => {
    try { process.kill(-program.pid); } catch (_) { program.kill(); }
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const day = await ask('http://127.0.0.1:' + port + '/api/bills');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(day.day), 'the day is answered');
  assert.deepStrictEqual(day.bills, []);
  assert.deepStrictEqual(fs.readdirSync(folder).filter((name) => name.endsWith('.new')), [], 'every staged file was swapped in');

  await filesPaymentWithDocuments('http://127.0.0.1:' + port, path.join(folder, 'till-data'), day.day);
  /* the tick's two readers run too: an older printer.js hands till.js other functions */
  const summed = await (await fetch('http://127.0.0.1:' + port + '/api/summarise', { method: 'POST' })).json();
  assert.strictEqual(summed.ok, true, summed.why || 'the roll-up failed');
  assert.ok(Array.isArray((await (await fetch('http://127.0.0.1:' + port + '/api/purge')).json()).would_remove), 'the purge plan answers');
});

/** record one payment received: MONEY RECEIVED IS NOT A SALE, so the day's documents file gets the row and the bills file none */
async function filesPaymentWithDocuments(base, shops, day) {
  const post = async (url, body) => (await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const issued = await post('/api/number', { kind: 'R' });
  const kept = await post('/api/record', { doc: { kind: 'payment', no: issued.no, amount: 40, mode: 'cash' }, chitBody: { client_ref: issued.no } });
  assert.strictEqual(kept.ok, true, kept.message || 'the payment was not kept');
  const server = path.join(shops, fs.readdirSync(shops)[0]), data = path.join(server, fs.readdirSync(server)[0]);
  const rows = (name) => (fs.existsSync(path.join(data, name)) ? fs.readFileSync(path.join(data, name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  assert.deepStrictEqual(rows('bills-' + day + '.jsonl'), [], 'a payment may not land in the bills file');
  assert.deepStrictEqual(rows('docs-' + day + '.jsonl').map((row) => row.no), [issued.no], 'the documents file holds it');
}

/* a name till.js takes that the fallback lacks fails only when it is first called: every name taken is looked for in both objects */
test('printer.js and the fallback both give every name till.js takes', () => {
  const read = (name) => fs.readFileSync(path.join(KIT, name), 'utf8');
  const [till, printer] = [read('till.js'), read('printer.js')];
  const taken = /const \{([^}]*)\} =\s*\(printer\.dayFiles/.exec(till)[1].split(',').map((name) => name.trim()).filter(Boolean);
  const given = /return \{ (shopDay, [^}]*)\};/.exec(printer)[1];
  const fallback = till.slice(till.indexOf('function utcDayFiles'));
  const object = fallback.slice(fallback.indexOf('return { shopDay'), fallback.search(/\r?\n\}\r?\n/));
  const missing = (text) => taken.filter((name) => !new RegExp('[{,]\\s*' + name + '\\s*(?=[,:}]|$)').test(text));
  assert.deepStrictEqual(missing('{' + given), [], 'printer.js gives all of them');
  assert.deepStrictEqual(missing(object), [], 'the fallback gives all of them');
});

startsWith('a counter that fetched its old list of files only starts the new program; a payment goes to the documents', null);
/* the old updater fetches file by file, and of the staged files only till.js and printer.js changed: with till.js alone arrived,
   the new program meets the old printer.js and must still bill, on the old day */
startsWith('only till.js arrives, printer.js stays old: it still starts, and a payment goes to the documents', 'printer.js');
