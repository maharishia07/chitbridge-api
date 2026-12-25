#!/usr/bin/env node
// @type: unit
// @guard
'use strict';
/**
 * tests/autoraise-evidence.test.cjs — the original message of an auto-raised inquiry is kept as evidence (lib/autoraise keepEvidence): a blank file name gets the default,
 * and a refused or failed upload is said in the log, never swallowed. Offline: fetch and the log are stubs.
 */
const assert = require('assert');
const path = require('path');
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const root = (p) => path.join(__dirname, '..', p);

const said = [];
require(root('lib/logger')).info = (line) => said.push(String(line));
const autoraise = require(root('lib/autoraise'));

let pass = 0;
let fail = 0;
async function t(name, filename, answer, check) {
  said.length = 0;
  let body = null;
  global.fetch = async (url, options) => {
    body = JSON.parse(options.body);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  try {
    await autoraise.keepEvidence('chit-1', { filename, text: 'hello' }, 'token');
    check(body);
    pass++;
    console.log('   ok   ' + name);
  } catch (e) {
    fail++;
    console.log('   FAIL ' + name + '\n          ' + e.message);
  }
}

const OK = { ok: true, status: 200 };
const takesDefault = (body) => assert.strictEqual(body.name, 'original-message.txt');
const saidNotAttached = (pattern) => () => assert.ok(said.some((line) => pattern.test(line)), said.join(' | '));

(async () => {
  await t('a file name of blanks gets the default name', '   ', OK, takesDefault);
  await t('an empty file name gets the default name', '', OK, takesDefault);
  await t('a missing file name gets the default name', undefined, OK, takesDefault);
  await t('a real file name is kept', 'order.txt', OK, (body) => assert.strictEqual(body.name, 'order.txt'));
  await t('a refused upload is said in the log', 'order.txt', { ok: false, status: 400 }, saidNotAttached(/could not be attached.*400/));
  await t('an upload that cannot be made is said in the log, nothing is thrown', 'order.txt', new Error('down'), saidNotAttached(/could not be attached/));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
