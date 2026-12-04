// @guard
/**
 * bookpack-closing-differential.test.cjs — THE SEALED PACK'S CLOSING IS HELD TO THE ONE CLOSING (SPEC-FIGURES section 7b, cb-accounting ruling of 4 Dec 2026).
 * lib/bookpack.js (the engines copy) computes opening + movement = closing itself, from the rows handed in, so a pack can verify itself offline. That makes it a CHECK, not a COPY, but only once a
 * stored test holds it to the ONE per-account closing (lib/books-closing.js closingOf / closingAsAt, RC5). This is that test.
 * HAND (INR paise; FY from 1 Apr, so September is period 6; the shop's day 2026-10-10): opening JV 2026-09-01 Dr 1400 Cash 1,000,000 / Cr 3000 1,000,000 (period 0) · rent 2026-09-05 Cr Cash 16,500 ·
 *   rent 2026-09-08 Cr Cash 4,000 → Cash on 30 Sep = 1,000,000 - 16,500 - 4,000 = 979,500; capital 1,000,000 Cr; rent expense 20,500 Dr.
 * ONE: every account's closing in the pack's trial balance (closing_dr - closing_cr) equals closingAsAt for that account on 2026-09-30, and the manifest says opening_plus_movement_equals_closing true.
 * TWO (the negative): one month row altered by 100 after the lock and before POST /packs → the manifest says the tie fails, names opening_plus_movement_ne_closing for 1400 (computed 979500, rows 979600),
 *   and checks.ok is false; restored, it ties again. Red when the check is removed from the engine (mutation run on a box: accountTie_ made to accept every difference → the negative case FAILS).
 * It reads the pack's own trial_balance.csv through the zip the route builds (lib/zip-store is store-only, so the file's bytes are in the buffer): nobody sums a second time.
 * Run: node tests/bookpack-closing-differential.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * OWNER cb-accounting · CALLS lib/books-pack · lib/bookpack (engines copy) · lib/books-closing · POST /packs
 */
'use strict';
const path = require('path');
const { rig, counter } = require('./support/books-manual-rig.cjs');
const H = require('./support/books-harness.cjs');
const { ok, eq, done } = counter();

/** the stored (method 0) files of a zip buffer, by name → text */
function unzipStored(buffer) {
  const out = {};
  let at = 0;
  while (at + 30 <= buffer.length && buffer.readUInt32LE(at) === 0x04034b50) {
    const method = buffer.readUInt16LE(at + 8), size = buffer.readUInt32LE(at + 18), nameLen = buffer.readUInt16LE(at + 26), extraLen = buffer.readUInt16LE(at + 28);
    const name = buffer.toString('utf8', at + 30, at + 30 + nameLen), start = at + 30 + nameLen + extraLen;
    if (method === 0) out[name] = buffer.toString('utf8', start, start + size);
    at = start + size;
  }
  return out;
}
/** one CSV line, quotes honoured */
function csvCells(line) {
  const cells = []; let cell = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) { if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; } else if (ch === '"') quoted = true; else if (ch === ',') { cells.push(cell); cell = ''; } else cell += ch;
  }
  cells.push(cell);
  return cells;
}
const paise = (text) => Math.round(parseFloat(String(text || '0').replace(/,/g, '') || '0') * 100);

(async () => {
  console.log('\n══ BOOKPACK — the sealed pack closes every account where the ONE closing does ══\n');
  const R = await rig(); if (!R) return;
  const { q, X, SHOP } = R;
  const API = H.API;
  const Closing = require(path.join(API, 'lib', 'books-closing'));
  const post = async (name, p, b) => ok('(set-up) ' + name, (await q('POST', p, b)).status === 200);
  await post('opening 1 Sep', '/opening', { date: '2026-09-01', rows: [{ code: '1400', dr_minor: 1000000 }, { code: '3000', cr_minor: 1000000 }], client_ref: 'bp-open' });
  await post('rent 5 Sep', '/entries', { narration: 'Rent', date: '2026-09-05', client_ref: 'bp-rent', lines: [{ code: '6010', dr_minor: 16500 }, { code: '1400', cr_minor: 16500 }] });
  await post('rent 8 Sep', '/entries', { narration: 'Rent 2', date: '2026-09-08', client_ref: 'bp-rent2', lines: [{ code: '6010', dr_minor: 4000 }, { code: '1400', cr_minor: 4000 }] });
  const lock = await q('POST', '/periods/2026-27/6/lock', { reason: 'September done' });
  ok('(set-up) September locked (a month pack is made from a locked month)', lock.status === 200, JSON.stringify(lock.body).slice(0, 200));
  const accounts = ((await q('GET', '/accounts')).body.accounts || []);
  /* capture the pack's zip: the route builds it through lib/zip-store (store-only), the files' bytes are in the buffer */
  const Zip = require(path.join(API, 'lib', 'zip-store')), realZip = Zip.zip; let lastZip = null;
  Zip.zip = (files) => { lastZip = realZip(files); return lastZip; };
  const pack = async () => {
    lastZip = null;
    const r = await q('POST', '/packs', { kind: 'month', fiscal_year: '2026-27', period: 6 });
    const manifest = X.T.packs.length ? X.T.packs[X.T.packs.length - 1].manifest : null;
    return { status: r.status, manifest, files: lastZip ? unzipStored(lastZip) : {} };
  };

  /* ── ONE: the pack closes every account where the one closing does ─────────────────────────── */
  const one = await pack();
  ok('POST /packs builds the September pack', one.status === 200 && one.manifest, JSON.stringify(one.manifest && one.manifest.checks));
  const rows = (one.files['trial_balance.csv'] || '').trim().split(/\r?\n/).map(csvCells);
  const head = rows.shift() || [], col = (name) => head.indexOf(name);
  ok('the pack carries its trial_balance.csv with the closing columns', col('code') === 0 && col('closing_dr') > 0 && col('closing_cr') > 0 && rows.length > 0, head.join(','));
  const packClosing = {}; rows.forEach((cells) => { packClosing[cells[col('code')]] = paise(cells[col('closing_dr')]) - paise(cells[col('closing_cr')]); });
  eq('the pack closes Cash (1400) at the hand figure 979500', packClosing['1400'], 979500);
  const differ = [];
  for (const account of accounts.filter((a) => !a.is_group && packClosing[String(a.code)] !== undefined)) {
    const one1 = await Closing.closingAsAt(X.db, SHOP, account, '2026-09-30', 'INR');
    if (one1 !== packClosing[String(account.code)]) differ.push(account.code + ' pack ' + packClosing[String(account.code)] + ' closingAsAt ' + one1);
  }
  eq('every account: the pack closing = closingAsAt on 2026-09-30', differ, []);
  ok('the manifest says opening + movement = closing and the checks are clean', one.manifest.checks.opening_plus_movement_equals_closing === true && one.manifest.checks.ok === true, JSON.stringify(one.manifest.checks));

  /* ── TWO: one month row altered after the lock, before the pack: the tie fails and says where ─ */
  const cash = accounts.find((a) => String(a.code) === '1400');
  const zeroKey = (key) => /^[0-]+$/.test(String(key || ''));
  const row = Array.from(X.T.balances.values()).find((b) => b.account_id === cash.account_id && b.fiscal_year === '2026-27' && b.period === 6 && zeroKey(b.party_key));
  ok('(set-up) the Cash month row for September is there to alter', !!row, 'rows: ' + X.T.balances.size);
  const before = row.dr_minor; row.dr_minor += 100;
  const two = await pack();
  const bad = two.manifest.checks.mismatches.find((m) => m.name === 'opening_plus_movement_ne_closing' && String(m.code) === '1400');
  ok('NEGATIVE: with Cash September altered by 100 the manifest says the tie FAILS', two.manifest.checks.opening_plus_movement_equals_closing === false && two.manifest.checks.ok === false, JSON.stringify(two.manifest.checks));
  ok('…and names 1400: computed 979500, the rows say 979600', !!bad && bad.computed_minor === 979500 && bad.rows_minor === 979600, JSON.stringify(bad));
  row.dr_minor = before;
  const three = await pack();
  ok('restored: the pack ties again', three.manifest.checks.opening_plus_movement_equals_closing === true && three.manifest.checks.ok === true, JSON.stringify(three.manifest.checks));
  Zip.zip = realZip;
  R.close();
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
