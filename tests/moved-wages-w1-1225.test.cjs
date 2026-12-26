// @guard
'use strict';
/* ACC-608: wages posted on a ledger whose number the pack has since retired still make BAS W1 / W2, though the ledger gave its role up. No database: the SQL itself is not run here. */
const path = require('path');
const lib = (name) => require(path.join(__dirname, '..', 'lib', name));
const Moved = lib('books-moved-role'), PayRun = lib('books-pay-run'), R = lib('regulation'), GR = lib('gst-returns');

let done = 0, failed = 0;
const ok = (what, pass, got) => { done++; if (!pass) failed++; console.log((pass ? 'PASS ' : 'FAIL ') + what + (pass ? '' : ' · got ' + JSON.stringify(got))); };

(async () => {
  /* a pack that retires a number this table lacks would drop that number's past lines from a return */
  const missing = [];
  for (const country of ['AU', 'NZ', 'IN', 'AE', 'US', 'SG', 'MY', 'JP']) {
    const retired = Moved.retiredCodes(R.packFor(country));
    retired.filter((code) => !Moved.WAS_ROLE[code]).forEach((code) => missing.push(country + ' ' + code));
  }
  ok('every retired number of every pack has its old role in WAS_ROLE', missing.length === 0, missing);
  ok('AU retires 5100 (the check is not reading an empty list)', Moved.retiredCodes(R.packFor('AU')).includes('5100'), Moved.retiredCodes(R.packFor('AU')));

  /* the role given up is named in the change log, with the mark that reading looks for */
  const Store = lib('books-store'), real = { free: Store.freeRetiredRoles, log: Store.logChange }, logged = [];
  Store.freeRetiredRoles = async () => [{ account_id: 'a1', code: '5100', role: 'wages' }];
  Store.logChange = async (_db, _entity, change) => logged.push(change);
  await Moved.free(null, 'e', R.packFor('AU'));
  Store.freeRetiredRoles = real.free; Store.logChange = real.log;
  ok('the log names the role and carries the mark', logged.length === 1 && logged[0].old === 'wages' && logged[0].field === 'role' && logged[0].new === Moved.HANDED + '5100)', logged);

  /* the reader asks for the role held, in the column and in the filter; a ledger with no mark has none */
  let sql = '';
  const rows = [
    { entry_id: 'typed', role: 'wages', dr_minor: 300000, cr_minor: 0, pay_run: false },
    { entry_id: 'typed', role: 'payg_withholding_payable', dr_minor: 0, cr_minor: 60000, pay_run: false },
    { entry_id: 'run', role: 'wages', dr_minor: 200000, cr_minor: 0, pay_run: true },
    { entry_id: 'run', role: 'payg_withholding_payable', dr_minor: 0, cr_minor: 40000, pay_run: true },
    { entry_id: 'remit', role: 'payg_withholding_payable', dr_minor: 10000, cr_minor: 0, pay_run: false },
  ];
  const pack = R.packFor('AU'), payg = pack.returns.payg;
  const lines = await PayRun.payRunLines({ query: async (text) => { sql = text; return { rows }; } }, 'e', '2026-10-01', '2026-12-31', payg.w1_roles.concat(payg.w2_roles), payg.tag, payg.w2_roles);
  ok('column and filter both read the role held', sql.split(Moved.roleHeldSql('a')).length === 3 && !/AND a\.role/.test(sql), sql);
  const held = Moved.roleHeldSql('a');
  ok('the role held needs the mark, the role field and a number in the table', held.includes("('5100', 'wages')") && held.includes("c.field = 'role'") && held.includes("handed to the pack''s new code for %"), held);

  /* 3,000.00 with 600.00 withheld on the old number, 2,000.00 with 400.00 on the new: W1 5,000.00, W2 1,000.00; the remittance moves neither */
  const boxes = GR.returnFor(pack, '2026-Q2', lines.map((row) => Object.assign({ for: payg.tag }, row))).boxes;
  const box = (code) => (boxes.find((item) => item.code === code) || {}).amount_minor;
  ok('W1 5,000.00 and W2 1,000.00', box('W1') === 500000 && box('W2') === 100000, [box('W1'), box('W2')]);

  /* the role goes with ANY ledger added on first use, not only wages: a chart without 2440 and 6015, first posting that needs 2440 */
  const Books = lib('books'), kept = { insert: Store.insertAccount, free: Store.freeRetiredRoles, log: Store.logChange }, seen = [];
  const old = { account_id: 'w', code: '5100', name: 'Wages', role: 'wages', is_group: false };
  Store.freeRetiredRoles = async (_db, _e, codes) => { if (!codes.includes(old.code) || !old.role) return []; const was = old.role; old.role = null; return [{ account_id: 'w', code: old.code, role: was }]; };
  Store.logChange = async (_db, _e, change) => seen.push(change);
  Store.insertAccount = async () => 'new-2440';
  const added = await Books.accountOfLine(null, 'e', { country: 'AU', pack_version: pack.version }, { chart: [old], byCode: new Map([['5100', old]]), byRole: new Map([['wages', old]]), byId: new Map() }, { code: '2440' }, false);
  Store.insertAccount = kept.insert; Store.freeRetiredRoles = kept.free; Store.logChange = kept.log;
  ok('adding 2440 takes the role off 5100 and leaves the mark that keeps it counted', added.code === '2440' && old.role === null && seen.some((change) => change.row_id === 'w' && change.old === 'wages' && String(change.new).startsWith(Moved.HANDED)), [added.code, old.role, seen]);

  const EXPECTED = 7;
  if (done !== EXPECTED) { console.log('FAIL ran ' + done + ' of ' + EXPECTED); failed++; }
  console.log(failed ? 'FAILED ' + failed : 'all ' + done + ' passed');
  process.exitCode = failed ? 1 : 0;
})().catch((error) => { console.log('FAIL ' + error.stack); process.exitCode = 1; });
