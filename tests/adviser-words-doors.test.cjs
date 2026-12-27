#!/usr/bin/env node
// @type: contract
// @guard
/**
 * adviser-words-doors.test.cjs — the consent words for "you approve each post" and the doors say the same thing: what the words call prepared is queued or refused at its door.
 * OWNS      the tie between lib/books-grants-contract PREPARED, the action kinds (lib/books-action KINDS), the bank doors' outcome (lib/books-grant) and the direct period and year doors.
 * CALLED BY scripts/guards.cjs · CI. No database: stand-ins for the grant row. Change the words or a door and this case says so.
 * FLOW      words → kinds covered → each kind waits for the owner under owner_approves → a bank write proposes or is refused → the direct doors stay the owner's
 * MIN       unit-per-rule - each promise has its own check; refusal-path - every other bank write answers not_posting; fail-closed - a grant with no choice waits too
 * CARD      04-network/ACC-176B-ADVISER-REQUIREMENT
 */
'use strict';
const fs = require('fs');
const path = require('path');
process.env.NODE_ENV = 'test';
const API = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(API, file), 'utf8');
const words = require(path.join(API, 'lib', 'books-grants-contract'));
const schema = require(path.join(API, 'lib', 'schema'));
const grants = require(path.join(API, 'lib', 'books-grant'));
const actions = require(path.join(API, 'lib', 'books-action'));
schema.hasColumn = async () => true;
grants.liveById = async () => true;

let failed = 0;
const check = (name, holds) => {
  if (!holds) failed++;
  console.log((holds ? 'ok   ' : 'FAIL ') + name);
};
/* each thing the words call prepared, and the action kinds that are it */
const KINDS_OF = { 'bank lines': ['event'], journals: ['journal'], reversals: ['reverse'], 'month locks': ['lock', 'unlock'], 'the year close': ['year_close'] };
const handle = (posting) => ({ query: async () => ({ rows: [{ grant_id: 'g', preset: 'adviser', posting, posting_cap_minor: null }] }) });
const waits = async (posting) => !(await actions.delegatedFor(handle(posting), 'store', 'g', { total_minor: 100, currency: 'AUD' }));
const liveRow = () => ({ grant_id: 'g', preset: 'adviser', unexpired: true, edge_live: true });
const bankDoor = (posting, request) => grants.bankPostingOutcome(handle(posting), liveRow(), Object.assign({ listed: true, method: 'POST' }, request));

(async () => {
  const prepare = words.consentWords(true, 'adviser', 'owner_approves').can_do.join(' | ');
  check('the words name each thing that is prepared', words.PREPARED.every((thing) => prepare.includes(thing)) && /nothing counts until you say yes/.test(prepare));
  check('the words for owner_approves promise no posting and no owner steps', !/post and reverse|owner steps|close the year/.test(prepare));
  check('with no choice named the words are as they were', words.consentWords(true, 'adviser').can_do[0] === 'post and reverse entries');
  check('the words cover every kind of action a firm can send, and no other', JSON.stringify(words.PREPARED.flatMap((thing) => KINDS_OF[thing] || []).sort()) === JSON.stringify(actions.KINDS.slice().sort()));
  check('under owner_approves each prepared action waits for the owner', await waits('owner_approves'));
  check('a grant with no choice waits too', await waits(null));
  check('(the stand-in is not vacuous: under adviser_posts it does not wait)', !(await waits('adviser_posts')));
  const proposal = liveRow();
  const outcome = await grants.bankPostingOutcome(handle('owner_approves'), proposal, { listed: true, method: 'POST', bank_write: true, bank_propose: true });
  check('a bank line under owner_approves becomes a proposal', outcome === null && proposal.bank_propose === true);
  check('every other bank write under owner_approves is refused', (await bankDoor('owner_approves', { bank_write: true })) === 'not_posting');
  const books = read('routes/books.js');
  const ownerOnly = ["'/periods/:fy/:p/reopen'", "'/periods/:fy/:p/:act'", "'/year/:fy/close'", "'/year/:fy/reopen'"];
  check('the direct month and year doors are the owner\'s', ownerOnly.every((route) => books.includes('router.post(' + route + ', auth, owner, ')));
  const front = read('middleware/books-grant.js');
  check('the only doors a proposal opens are the two event doors', front.includes("const PROPOSE_DOORS = new Set(['POST /api/books/events', 'POST /api/books/events/batch']);"));
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.log('FAIL died: ' + error.message);
  process.exitCode = 1;
});
