#!/usr/bin/env node
// @guard
// @type: unit
/**
 * tests/firmseat-wrong-statement.test.cjs — REQ-FIRM-SEAT-WRONG-DOCUMENT slice 1 (T6/T7): an accountant who works many clients' books cannot load client A's bank statement into client B's book.
 *   · the book's account number is read from the shop VAULT on the server (lib/bank-account-held), never from the browser, so a second device, a firm seat and the owner meet the same refusal
 *   · the door (lib/bank-statement-file addStatement) refuses a statement whose account is none of the book's vault accounts: ACCOUNT_NOT_THIS_BOOK, nothing kept, nothing stored, in plain words that name the book and carry only the masked tail
 *   · one access_events row per refusal (who, which book, masked account, when), written in the BOOK's own scope so its owner reads it; it never holds a full number or the file's name
 *   · the owner's own matching statement is still kept; a book whose vault holds no number is not refused here (the page asks); a file that says nothing about its account is not refused
 * No database: the writer runs on a scripted handle, a stubbed vault and a stubbed storage adapter.
 * OWNS      the offline checks of lib/bank-account-held.js and its hook in lib/bank-statement-file.js.   CALLED BY scripts/guards.cjs.   CARD  16-finance/bank-reconciliation-and-bank-rail
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'firmseat_wrong_statement_test_secret_32_chars';
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const API = path.join(__dirname, '..');
let fail = 0;
const t = async (name, fn) => {
  try { await fn(); console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + String((e && e.message) || e).slice(0, 500)); }
};
const BSF = require(path.join(API, 'lib', 'bank-statement-file.js'));
const storage = require(path.join(API, 'lib', 'storage.js'));
const schema = require(path.join(API, 'lib', 'schema.js'));
const profile = require(path.join(API, 'lib', 'profile.js'));
const Held = require(path.join(API, 'lib', 'bank-account-held.js'));

const BOOK_A = '33333333-3333-4333-8333-33333333333a';
const BOOK_B = '33333333-3333-4333-8333-33333333333b';
const ACCOUNT = { account_id: '44444444-4444-4444-8444-444444444444', code: '1020', name: 'Business account' };
const NUMBER_A = '000001' + '12345671111', NUMBER_B = '000002' + '87654322222'; /* made up */
const vaultOf = (number) => ({ sections: number ? [{ type: 'bank', label: 'Bank', rows: [{ name: 'Account no.', value: number, tag: 'account_no', rung: 'declared' }] }] : [] });
const VAULTS = { [BOOK_A]: vaultOf(NUMBER_A), [BOOK_B]: vaultOf(NUMBER_B) };
profile.getVaultStrict = async (entity) => VAULTS[entity] || { sections: [] };
const TEXT_A = '<OFX><BANKACCTFROM><ACCTID>' + NUMBER_A + '</ACCTID></BANKACCTFROM><STMTTRN><TRNAMT>10.00</TRNAMT></STMTTRN></OFX>';
const TEXT_PLAIN = 'Date,Description,Debit,Credit\r\n2026-10-01,Opening,,100.00\r\n';
const hex = (text) => crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const body = (text, extra) => Object.assign({ account: '1020', period_from: '2026-10-01', period_to: '2026-10-31', currency: 'AUD', sha256: hex(text), name: 'oct.ofx', text }, extra || {});

function fakeShop() {
  const inserted = [], put = [], audit = [], scopes = [];
  schema.hasTable = async () => true;
  storage.putForParticipants = async (file) => { put.push(file); return '55555555-5555-4555-8555-555555555555'; };
  const db = {
    async query(sql, params) {
      if (/INSERT INTO access_events/.test(sql)) { audit.push(params); return { rows: [] }; }
      if (/INSERT INTO bank_statement_file_event/.test(sql)) return { rows: [] };
      if (/INSERT INTO bank_statement_file /.test(sql)) { const row = { id: '66666666-6666-4666-8666-666666666666', account_id: params[1], period_from: params[3], period_to: params[4], currency: params[5], name: params[8], size: params[9], mime: params[10] }; inserted.push(row); return { rows: [row] }; }
      if (/SELECT display_name FROM identities/.test(sql)) return { rows: [{ display_name: params[0] === BOOK_B ? 'Wattle Plumbing' : 'Bluegum Bakery' }] };
      return { rows: [] };
    }
  };
  return { withEntity: async (entity, fn) => { scopes.push(entity); return fn(db); }, inserted, put, audit, scopes };
}
const seat = (extra) => Object.assign({ user: '22222222-2222-4222-8222-222222222222', name: 'Alex Accountant', firm: 'Harbour Ledger Partners', grant_id: '99999999-9999-4999-8999-999999999999' }, extra || {});
const refused = (err) => err.statementBox === true && err.code === 'ACCOUNT_NOT_THIS_BOOK';

(async () => {
  console.log('\nfirm seat · the wrong statement (offline)');

  await t('T7 RED→GREEN: client A\'s OFX (ACCTID in the file) into client B\'s book by the same accountant is refused; nothing kept, nothing stored', async () => {
    const shop = fakeShop();
    await assert.rejects(BSF.add(shop.withEntity, BOOK_B, ACCOUNT, 'AUD', body(TEXT_A), seat()), refused);
    assert.strictEqual(shop.inserted.length, 0, 'no row kept');
    assert.strictEqual(shop.put.length, 0, 'no bytes stored');
  });

  await t('the refusal is in plain words: names the book and the masked tail, never a full number nor the other client', async () => {
    const shop = fakeShop();
    const err = await BSF.add(shop.withEntity, BOOK_B, ACCOUNT, 'AUD', body(TEXT_A), seat()).catch((e) => e);
    assert.ok(/Wattle Plumbing/.test(err.said), err.said);
    assert.ok(/\*\*\*\*1111/.test(err.said) && /\*\*\*\*2222/.test(err.said), err.said);
    assert.ok(!/Bluegum/.test(err.said) && !err.said.includes(NUMBER_A) && !err.said.includes(NUMBER_B), 'no other client, no full number: ' + err.said);
    assert.strictEqual(err.status, 422);
  });

  await t('the page may send the masked tail it read (statement_account) when the file text is a csv with no number', async () => {
    const shop = fakeShop();
    await assert.rejects(BSF.add(shop.withEntity, BOOK_B, ACCOUNT, 'AUD', body(TEXT_PLAIN, { name: 'oct.csv', statement_account: '****1111' }), seat()), refused);
    assert.strictEqual(shop.inserted.length, 0);
  });

  await t('every seat meets it: the owner (no firm, no grant) and a staff seat are refused too', async () => {
    for (const who of [{ firm: null, grant_id: null, name: 'Owner' }, { firm: null, grant_id: null, name: 'Staff', user: '22222222-2222-4222-8222-2222222222aa' }]) {
      const shop = fakeShop();
      await assert.rejects(BSF.add(shop.withEntity, BOOK_B, ACCOUNT, 'AUD', body(TEXT_A), seat(who)), refused);
      assert.strictEqual(shop.inserted.length, 0);
    }
  });

  await t('one audit row per refusal, in the BOOK\'s own scope: who, which book, masked account; no full number, no file name', async () => {
    const shop = fakeShop();
    await BSF.add(shop.withEntity, BOOK_B, ACCOUNT, 'AUD', body(TEXT_A), seat()).catch(() => null);
    assert.strictEqual(shop.audit.length, 1);
    const [entity, subject, action, before, after, changedBy, reason] = shop.audit[0];
    assert.strictEqual(entity, BOOK_B);
    assert.strictEqual(subject, BOOK_B);
    assert.strictEqual(action, 'bank_statement_refused');
    assert.strictEqual(changedBy, '22222222-2222-4222-8222-222222222222');
    const all = JSON.stringify(shop.audit[0]);
    assert.ok(/\*\*\*\*1111/.test(all) && /Harbour Ledger Partners/.test(all));
    assert.ok(!all.includes(NUMBER_A) && !all.includes(NUMBER_B) && !all.includes('oct.ofx'), 'no full number, no file name: ' + all);
    assert.ok(shop.scopes.includes(BOOK_B) && !shop.scopes.includes(BOOK_A), 'written in book B\'s scope only');
  });

  await t('the owner\'s own matching statement is still kept (account A into book A), with no audit row', async () => {
    const shop = fakeShop();
    const kept = await BSF.add(shop.withEntity, BOOK_A, ACCOUNT, 'AUD', body(TEXT_A), seat({ firm: null, grant_id: null }));
    assert.strictEqual(shop.inserted.length, 1);
    assert.ok(kept.file);
    assert.strictEqual(shop.audit.length, 0);
  });

  await t('a book whose vault holds no number is not refused here, and a file that names no account is kept', async () => {
    VAULTS['33333333-3333-4333-8333-33333333333c'] = vaultOf(null);
    const none = fakeShop();
    await BSF.add(none.withEntity, '33333333-3333-4333-8333-33333333333c', ACCOUNT, 'AUD', body(TEXT_A), seat());
    assert.strictEqual(none.inserted.length, 1, 'no held number: the page asks, the door does not guess');
    const plain = fakeShop();
    await BSF.add(plain.withEntity, BOOK_B, ACCOUNT, 'AUD', body(TEXT_PLAIN, { name: 'oct.csv' }), seat());
    assert.strictEqual(plain.inserted.length, 1, 'a csv with no number says nothing to compare');
  });

  await t('a failed audit write never turns the refusal into a keep', async () => {
    const shop = fakeShop();
    const was = shop.withEntity;
    const wrapped = async (entity, fn) => fn({ query: async (sql, params) => { if (/INSERT INTO access_events/.test(sql)) throw Object.assign(new Error('42P01'), { code: '42P01' }); return { rows: [{ display_name: 'Wattle Plumbing' }] }; } });
    await assert.rejects(BSF.add(wrapped, BOOK_B, ACCOUNT, 'AUD', body(TEXT_A), seat()), refused);
    void was;
  });

  await t('the vault reader: only the account-tagged rows of a bank section count, each last four once, never a full number', async () => {
    const vault = { sections: [{ type: 'bank', rows: [{ tag: 'account_no', value: '062-000 1111' }, { tag: 'account_no', value: '9991111' }, { tag: 'ifsc', value: 'ABCD0001234' }, { value: 'untagged 5555' }] }, { type: 'identity', rows: [{ tag: 'account_no', value: '7777' }] }] };
    assert.deepStrictEqual(Held.heldOf(vault), [{ tail: '1111' }]);
    assert.deepStrictEqual(Held.heldOf(null), []);
    assert.strictEqual(Held.masked(Held.tailOf('12345671111')), '****1111');
  });

  await t('FAIL CLOSED: a vault that cannot be read is no keep (the door refuses 503 BANK_ACCOUNT_CHECK_UNAVAILABLE, nothing is stored)', async () => {
    const was = profile.getVaultStrict;
    profile.getVaultStrict = async () => { throw new Error('vault down'); };
    try {
      const shop = fakeShop();
      await assert.rejects(BSF.add(shop.withEntity, BOOK_B, ACCOUNT, 'AUD', body(TEXT_A), seat()), (err) => err.statementBox === true && err.code === 'BANK_ACCOUNT_CHECK_UNAVAILABLE' && err.status === 503 && /Nothing was saved/.test(err.said));
      assert.strictEqual(shop.audit.length, 0);
      assert.strictEqual(shop.inserted.length, 0);
      assert.strictEqual(shop.put.length, 0);
    } finally { profile.getVaultStrict = was; }
  });

  await t('a held vault with no key, or a wrong key, is unreadable (strict); a missing vault is just empty', async () => {
    const vc = require(path.join(API, 'lib', 'vaultcrypto.js'));
    const was = process.env.VAULT_ENC_KEY;
    try {
      process.env.VAULT_ENC_KEY = '1f'.repeat(32);
      const sealed = vc.encryptVault({ sections: [] });
      assert.deepStrictEqual(vc.decryptVaultStrict(sealed), { sections: [] });
      assert.deepStrictEqual(vc.decryptVaultStrict(null), {});
      process.env.VAULT_ENC_KEY = '2e'.repeat(32);
      assert.throws(() => vc.decryptVaultStrict(sealed));
      delete process.env.VAULT_ENC_KEY;
      assert.throws(() => vc.decryptVaultStrict(sealed), (e) => e.code === 'VAULT_ENC_UNCONFIGURED');
    } finally { if (was === undefined) delete process.env.VAULT_ENC_KEY; else process.env.VAULT_ENC_KEY = was; }
  });

  console.log(fail ? '\n' + fail + ' FAILED' : '\nall ok');
  process.exitCode = fail ? 1 : 0;
})();
