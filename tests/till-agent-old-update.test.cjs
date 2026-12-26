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
});

startsWith('a counter that fetched its old list of files only starts the new program and answers the day', null);
/* the old updater fetches file by file: the new till.js with the old printer.js must still bill, on the old day */
startsWith('printer.js did not arrive: the new program still starts and answers the day', 'printer.js');
