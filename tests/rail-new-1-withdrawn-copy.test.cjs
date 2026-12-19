// @guard
/**
 * rail-new-1-withdrawn-copy.test.cjs - RAIL-new-1 (TS-2 of the two-sided run, the owner 5 Dec 2026, option B): after the sender withdraws a chit, the recipient's copy LEARNS of it
 * and its status stays its own (lib/chits-cancel-flag: current_status is only the recipient's answer).
 *   words: ONE builder, withdrawnBySenderSaid(name, purpose): "Acme Supplies withdrew this bill ..." (the seller withdrew an invoice) · "Hill Cafe withdrew this order ..." (a buyer withdrew an order)
 *   the chit read: accept and complete are greyed with why withdrawn_by_sender and the SAME words as the 409; reject stays open; nothing greyed when the sender is me or has not withdrawn
 *   the state_log: stampCancelRequested writes ONE `voided` line in the recipient's own context, once (NOT EXISTS), and no status write
 * Mutation: take the line out of stampCancelRequested, or the forWithdrawn wrap out of GET /:chit_id, and the checks below go red.
 */
'use strict';
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
const dbModule = require(path.join(API, 'db'));
const issued = [];
dbModule.withEntity = async (entity, work) => work({ query: async (sql, params) => { issued.push({ entity, sql, params }); return { rows: [], rowCount: 1 }; } });
const RS = require(path.join(API, 'lib', 'rail-status'));
const move = require(path.join(API, 'lib', 'chit-move'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SELLER = 'a0000000-0000-4000-8000-000000000501', BUYER = 'b0000000-0000-4000-8000-000000000501';

(async () => {
  const bill = RS.withdrawnBySenderSaid('Acme Supplies', 'invoice'), order = RS.withdrawnBySenderSaid('Hill Cafe', 'task');
  ok('the seller who withdrew a bill is named, and the way out is said', /^Acme Supplies withdrew this bill/.test(bill.message) && /ask Acme Supplies to send it again as a new bill/.test(bill.message) && bill.why === 'withdrawn_by_sender', bill.message);
  ok('a buyer who withdrew an order is named as the buyer side of the same builder', /^Hill Cafe withdrew this order/.test(order.message), order.message);
  ok('no name known: the words still read ("The sender")', /^The sender withdrew this bill/.test(RS.withdrawnBySenderSaid('', 'invoice').message));

  const parties = [{ entity_id: SELLER, current_status: 'cancelled', display_name: 'Acme Supplies' }, { entity_id: BUYER, current_status: 'pending', display_name: 'Hill Cafe' }];
  const gone = RS.withdrawnBy(parties, SELLER, BUYER);
  ok('the reader finds the withdrawing sender for the buyer', gone && gone.name === 'Acme Supplies');
  ok('the sender itself is never told it was withdrawn by someone', RS.withdrawnBy(parties, SELLER, SELLER) === null);
  ok('a sender who has not withdrawn: nothing', RS.withdrawnBy([{ entity_id: SELLER, current_status: 'delivered' }], SELLER, BUYER) === null);

  const open = { accept: { ok: true }, reject: { ok: true }, complete: { ok: true } };
  const header = { sender_entity_id: SELLER, purpose: 'invoice' };
  const greyed = RS.forWithdrawn(open, header, parties, BUYER);
  ok('the chit read greys accept and complete with why withdrawn_by_sender and the 409\'s own words', [greyed.accept, greyed.complete].every((a) => a.ok === false && a.why === 'withdrawn_by_sender' && a.say === bill.message), JSON.stringify(greyed));
  ok('reject stays open (it confirms the withdrawal)', greyed.reject.ok === true);
  /* ACC-323: a withdrawn copy offers nothing to price: reprice is not ok whether the invoice is issued or not (the issued verdict keeps its own code and words) */
  const repriceOpen = RS.forWithdrawn({ ...open, reprice: { ok: true } }, header, parties, BUYER).reprice;
  const repriceIssued = { ok: false, why: 'invoice_issued', code: 'INVOICE_MONEY_LOCKED', say: 'x' };
  ok('withdrawn, not issued: reprice is greyed with the sender-withdrew words', repriceOpen.ok === false && repriceOpen.why === 'withdrawn_by_sender' && repriceOpen.say === bill.message, JSON.stringify(repriceOpen));
  ok('withdrawn and issued: reprice stays not ok, with the issued code', RS.forWithdrawn({ ...open, reprice: repriceIssued }, header, parties, BUYER).reprice.code === 'INVOICE_MONEY_LOCKED');
  ok('not withdrawn: reprice is untouched', RS.forWithdrawn({ ...open, reprice: { ok: true } }, header, [{ entity_id: SELLER, current_status: 'delivered' }], BUYER).reprice.ok === true);
  ok('the input answer is not mutated', open.accept.ok === true);
  ok('not withdrawn: the answer is returned as it came', RS.forWithdrawn(open, header, [{ entity_id: SELLER, current_status: 'delivered' }], BUYER) === open);

  await move.stampCancelRequested(BUYER, 'c0000000-0000-4000-8000-000000000501', 'Acme Supplies', 'ordered by mistake');
  const sqls = issued.map((item) => item.sql.replace(/\s+/g, ' '));
  const log = sqls.filter((sql) => /INSERT INTO state_log/.test(sql));
  ok('exactly one state_log line is written, as the recipient (own entity context)', log.length === 1 && issued.every((item) => item.entity === BUYER), sqls.join(' | '));
  ok('it is the line both shops of a bill see (voided), written once (NOT EXISTS), detail names the sender', /'voided'/.test(log[0]) && /NOT EXISTS \(SELECT 1 FROM state_log/.test(log[0]) && issued.find((i) => /INSERT INTO state_log/.test(i.sql)).params[2] === 'Acme Supplies withdrew this');
  ok('the recipient\'s current_status is never written', !sqls.some((sql) => /SET current_status/.test(sql)));

  const route = require(path.join(API, 'tools', 'chits-files.cjs')).read(API);
  ok('pin: GET /:chit_id builds its actions in chitActionsOf, which wraps them (reprice too) in forWithdrawn with the one reader', /actions: chitActionsOf\(req, entity_id, data\.header\.rows\[0\], bundle, _doc\)/.test(route) && /railStatus\.forWithdrawn\(invoiceIssued\.withReprice\([^\n]*header, bundle\.participants, entity_id/.test(route));
  const chitMove = fs.readFileSync(path.join(API, 'lib', 'chit-move.js'), 'utf8'); /* pinned on purpose: this exact function lives in the move file */
  ok('pin: the 409 is built by the same builder, with the sender\'s name', /railStatus\.withdrawnBySenderSaid\(_pre\.sender_name, _pre\.purpose\)/.test(chitMove));
  console.log('\n   ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('   CRASH ' + (e && e.stack)); process.exitCode = 1; });
