#!/usr/bin/env node
// @type: contract
// @guard
/**
 * ctp-timeout-fact.test.cjs — NET-80: a far installation that does not answer is known by a FACT (timed_out), never by its words; a place that cannot be read is "could not ask".
 * UNIT 04/directory-and-search
 * RULES  the REAL ctpquery.ask with an aborted fetch: two suppliers on one silent installation -> one question, the second "was not asked" · resolved:false -> err in words, no question, closed to "no catalogue" ·
 *        no code in lib/ or routes/ compares the words of a time-out (the words changed on 29 Oct and two readers went on looking for the old ones).
 * CALLED BY scripts/guards.cjs. No database, no network.
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const ROOT = path.join(__dirname, '..');
const lib = (name) => require(path.join(ROOT, 'lib', name));
const addressBook = lib('ctpaddress'), keys = lib('ctpkeys'), remote = lib('remote-catalogue');

let sent = 0;
addressBook.resolve = async (id) => (id === 'unread' ? { local: true, resolved: false } : { local: false, installation_key: 'syd' });
addressBook.remoteInstallations = async () => new Map([['syd', { active: true, domain: 'syd.example.com', label: 'Sydney' }]]);
addressBook.format = (bridge, domain) => bridge + '@' + domain;
addressBook.resolveAddress = async () => ({ ok: true, local: false, installation_key: 'syd', endpoint: 'https://syd.example.com/api/ctp/deliver' });
keys.status = () => ({ can_sign: true });
keys.signer = () => ({ alg: 'test', sign: () => 'signed' });
global.fetch = async () => { sent += 1; throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }); };
const supplier = (id) => ({ identity_id: id, bridge_id: 'CBFAR00001', display_name: 'S ' + id, currency_code: null });
const COMPARES = /(timed.?out|did not answer in time)[^\n]{0,40}?\/[a-z]*\.(test|exec)\(|\.(includes|match|indexOf|startsWith|endsWith)\(\s*['"\/][^'"\n]{0,40}?(timed out|did not answer in time)|[=!]==\s*['"][^'"\n]{0,40}?(timed out|did not answer in time)/i;

(async () => {
  let checks = 0;
  const page = remote.forPage();
  const first = await page(supplier('a'));
  const second = await page(supplier('b'));
  assert.ok(/Sydney did not answer in 5 seconds/.test(first.unasked), 'the first says the seller did not answer: ' + JSON.stringify(first));
  checks += 1;
  assert.ok(/was not asked/.test(second.unasked), 'the second is not asked: ' + JSON.stringify(second));
  checks += 1;
  assert.strictEqual(sent, 1, 'one question sent to a silent installation');
  checks += 1;

  sent = 0;
  const unread = await remote.forPage()(supplier('unread'));
  assert.ok(!unread.local && /could not be asked/.test(unread.unasked), 'a place that cannot be read is refused, never a local shop: ' + JSON.stringify(unread));
  checks += 1;
  const single = await remote.forSupplier(supplier('unread'));
  assert.ok(single && single.remote.ok === false && single.remote.answered === false && /could not be asked/.test(single.remote.why), 'one supplier: the same, no empty local catalogue: ' + JSON.stringify(single));
  checks += 1;
  assert.strictEqual(sent, 0, 'nothing sent');
  checks += 1;

  /* a far end that answers 200 and says no: its own words are nowhere in what the page is given */
  for (const no of [false, 0]) {
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: no, why: 'FAR-WORDS-<b>x</b>' }) });
    const refused = [await remote.forPage()(supplier('c')), await remote.forSupplier(supplier('c'))];
    assert.ok(!/FAR-WORDS/.test(JSON.stringify(refused)) && /refused the question/.test(refused[0].unasked), 'ok ' + no + ': a refusal is said in our sentence: ' + JSON.stringify(refused));
    checks += 1;
  }

  assert.ok(COMPARES.test("if (/timed out/i.test(reason)) return x;") && COMPARES.test("why.includes('did not answer in time')") && !COMPARES.test("why: 'the far installation did not answer in time'"), 'the guard sees a comparison');
  checks += 1;
  const offenders = [];
  for (const folder of ['lib', 'routes']) {
    for (const file of fs.readdirSync(path.join(ROOT, folder)).filter((name) => name.endsWith('.js'))) {
      fs.readFileSync(path.join(ROOT, folder, file), 'utf8').split('\n').forEach((line, at) => { if (COMPARES.test(line)) offenders.push(folder + '/' + file + ':' + (at + 1)); });
    }
  }
  assert.deepStrictEqual(offenders, [], 'ask for reply.timed_out, not for the words');
  checks += 1;
  console.log('ctp-timeout-fact.test: ' + checks + ' checks');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
