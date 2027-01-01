'use strict';
// CALLED BY routes/governance.js (router.use: a part of it, under /api/governance)
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * routes/governance-bank-settings.js — the doors of Bank settings (lib/bank-accounts does the work). Its own file because routes/governance.js may not grow (filesize ratchet).
 * OWNS      GET · POST · PATCH · DELETE /api/governance/bank-accounts and its retire and bring-back
 * FLOW      request ──▶ auth ──▶ the switch CB_BANK_SETTINGS (off = 404) ──▶ who may (the owner changes; the owner or a reader of the bank record sees) ──▶ lib/bank-accounts ──▶ the answer
 * OWNER     cb-settings (the routes are signed by cb-api)
 * RISK      personal-data
 */
const router = require('express').Router();
const auth = require('../middleware/auth');
const { problem } = require('../lib/problem');
const { said, thrownAs, contract } = require('../lib/governance-contract');
const bankAccounts = require('../lib/bank-accounts');
const bankFacts = require('../lib/bank-facts');
const { declaresStatuses } = require('../lib/contract-kit');
const { isOwner, mayReadBooks } = require('../lib/owner');
const { textOf } = require('../lib/input-hygiene');

const checked = contract.checked; /* the schema check of one route: its operation stands in lib/governance-contract.js */

/* the statuses lib/bank-accounts refuses with (thrownAs keeps them), said for the register: refuses nothing itself */
const bankReads = declaresStatuses([503]), bankWrites = declaresStatuses([409, 503]);
const bankOn = (req, res, next) => (bankAccounts.on() ? next() : problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'Not found' }));
const bankRefused = (req, res, detail) => problem(req, res, said({ status: 403, code: 'OWNER_ONLY' }, detail, detail));
const bankOwner = (req, res, next) => (!req.api_key && isOwner(req) ? next() : bankRefused(req, res, bankFacts.ASK_OWNER));
/** one bank act: the answer, or the library's own refusal */
const bankAct = (status, act) => async (req, res) => {
  try {
    const answer = await act(req, auth.entityOf(req), (req.identity && req.identity.identity_id) || null);
    if (status === 201) res.status(201);
    res.json(answer);
  } catch (err) {
    problem(req, res, thrownAs(err, req, 'Bank details were not saved'));
  }
};
// @does Nothing in -> we list the shop's bank accounts, numbers as their last four -> the list (owner, or who reads the bank record).
router.get('/bank-accounts', auth, bankOn, (req, res, next) => (!req.api_key && (isOwner(req) || mayReadBooks(req, 'bank')) ? next() : bankRefused(req, res, 'Ask the owner to see bank details.')), bankReads, ...checked('GET /bank-accounts'), bankAct(200, (req, e) => bankAccounts.list(e, { show: isOwner(req) ? textOf(req.query.show) : '' })));
// @does A name, a number and its details in -> we keep one bank account, with its ledger when Accounts is on -> the account (owner only).
router.post('/bank-accounts', auth, bankOn, bankOwner, bankWrites, ...checked('POST /bank-accounts'), bankAct(201, (req, e, by) => bankAccounts.add(e, req.body || {}, by)));
// @does New details of one account in -> we change them, keeping a changed number's old one in its history -> the account (owner only).
router.patch('/bank-accounts/:ref', auth, bankOn, bankOwner, bankWrites, ...checked('PATCH /bank-accounts/:ref'), bankAct(200, (req, e, by) => bankAccounts.change(e, req.params.ref, req.body || {}, by)));
// @does One account in -> we retire it, keep everything on it and switch off the rules naming it -> the account and how many rules (owner only).
router.post('/bank-accounts/:ref/retire', auth, bankOn, bankOwner, bankWrites, ...checked('POST /bank-accounts/:ref/retire'), bankAct(200, (req, e, by) => bankAccounts.retire(e, req.params.ref, by)));
// @does One retired account in -> we offer it again -> the account (owner only).
router.post('/bank-accounts/:ref/bring-back', auth, bankOn, bankOwner, bankReads, ...checked('POST /bank-accounts/:ref/bring-back'), bankAct(200, (req, e, by) => bankAccounts.bringBack(e, req.params.ref, by)));
// @does One account nothing has happened on in -> we remove it and close its empty ledger -> its ref (owner only).
router.delete('/bank-accounts/:ref', auth, bankOn, bankOwner, bankWrites, ...checked('DELETE /bank-accounts/:ref'), bankAct(200, (req, e, by) => bankAccounts.remove(e, req.params.ref, by)));

module.exports = router;
