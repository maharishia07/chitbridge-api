// @guard
'use strict';
/**
 * tests/fw4-01-accountant-held.test.cjs - FW4-01 (Fable walk r4, 22 Dec 2026): the shop's in-house accountant said "Yes, I hold it" on two GST purchases and both booked "No tax invoice" (BAS 1B A$130.00 against A$220.00 by hand).
 * OWNS      both directions at the answer door: the accountant's 'held' is kept (own name, through the one policy answer) and leaves the flag; her 'none' keeps the line flagged (credit out); the batch door and an owner-accepted held proposal keep the word the same way;
 *           a key, a firm seat, a grant and other staff stay refused; the generic marks route (no answer door) never admits the accountant.
 * CALLED BY scripts/guards.cjs, CI. Offline: door.run and review-mark.set are replaced by recorders.
 * TRACE     docs/one-figure/bas-input-claim.json
 * CARD      14-accounting/README
 */
const path = require('path');
const API = path.join(__dirname, '..');
const Held = require(path.join(API, 'lib', 'books-tax-invoice-mark')), Door = require(path.join(API, 'lib', 'mark-door')), Core = require(path.join(API, 'lib', 'review-mark'));
const Policies = require(path.join(API, 'lib', 'mark-policies')), Adopters = require(path.join(API, 'lib', 'mark-adopters')), Evidence = require(path.join(API, 'lib', 'books-evidence'));
const pack = require(path.join(API, 'lib', 'country')).packFor('AU');
let fail = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name); };

const written = [];
Door.run = async (req, work) => work({}, Door.ctxOf(req));
Core.set = async (db, ctx, input) => {
  if (!Policies.answer(Adopters.adopterOf(input.adopter).set, ctx).ok) throw new Error('refused by the policy');
  written.push({ subject: input.subject_id, by: ctx.real.name });
};
const seat = (identity, extra) => Object.assign({ identity: Object.assign({ identity_id: 'i1', display_name: 'Asha Accountant (made-up)' }, identity), body: {} }, extra);
const accountant = () => seat({ identity_type: 'actor', parent_entity_id: 'p1', hat: 'manager', whole_entity: true /* requirement 21: the accountant holds the whole business */ });
const owner = () => seat({ identity_type: 'entity' });
const posted = (word, id) => [{ word, out: { ok: true, entry_id: id } }];

(async () => {
  console.log('- the answer door: the accountant says it, in her own name -');
  const said = await Held.recordHeld(accountant(), posted('held', 'e1'));
  ok('the in-house accountant on the answer door: kept, nothing said against it', said.recorded === true && said.said === null);
  ok('the mark carries the accountant\'s own name', written.length === 1 && written[0].subject === 'e1' && written[0].by === 'Asha Accountant (made-up)');
  const no = await Held.recordHeld(accountant(), posted('none', 'e2').concat(posted(undefined, 'e3')));
  ok('her "No" (or no word) writes no mark: the line stays flagged and the credit stays out', no.recorded === false && no.said === null && written.length === 1);
  ok('the owner is unchanged', (await Held.recordHeld(owner(), posted('held', 'e4'))).recorded === true && written.length === 2);

  console.log('- the batch door: the same rule, a replay writes nothing twice -');
  const batchSeat = Object.assign(accountant(), { body: { events: [{ tax_invoice: 'held' }, { tax_invoice: 'held' }, { tax_invoice: 'none' }] } });
  const before = written.length;
  const batch = await Held.recordHeldBatch(batchSeat, { results: [{ index: 0, ok: true, duplicate: false, entry_id: 'b0' }, { index: 1, ok: true, duplicate: true, entry_id: 'b1' }, { index: 2, ok: true, duplicate: false, entry_id: 'b2' }] });
  ok('batch: only the posted line with "held" is kept (a replay and a "none" are not)', batch.recorded === true && written.length === before + 1 && written[before].subject === 'b0');

  console.log('- who stays refused -');
  const refused = async (req) => (await Held.recordHeld(req, posted('held', 'x'))).recorded === false;
  const keyed = accountant(); keyed.api_key = 'k';
  ok('an API key is refused', await refused(keyed));
  ok('a grant (adviser) is refused', await refused(Object.assign(accountant(), { acting_for_grant: 'g1', realIdentity: { identity_id: 'f1' } })));
  ok('other staff (not the manager hat) are refused', await refused(seat({ identity_type: 'actor', parent_entity_id: 'p1', hat: 'act' })));
  ok('a view-only manager is refused', await refused(seat({ identity_type: 'actor', parent_entity_id: 'p1', hat: 'manager', access_level: 'viewer' })));
  console.log('- 27 Dec: the outside accountant who posts in these books says it, in her name and the firm\'s -');
  const firm = (flags) => seat({ identity_type: 'actor', parent_entity_id: 'client', acting_preset: 'adviser' }, Object.assign({ acting_for_grant: 'g1', acting_firm_name: 'Rig Books (made-up)', realIdentity: { identity_id: 'f1', display_name: 'Priya (made-up)', parent_entity_id: 'firm' }, identity: { identity_id: 'f1', identity_type: 'actor', parent_entity_id: 'client', acting_preset: 'adviser' } }, flags));
  const count = written.length;
  ok('a firm seat that posts: kept, in her own name', (await Held.recordHeld(firm({ acting_bank_write: true }), posted('held', 'f1'))).recorded === true && written.length === count + 1 && written[count].by === 'Priya (made-up)');
  ok('owner_approves (the front sets both flags) stays refused', await refused(firm({ acting_bank_write: true, acting_bank_propose: true })));
  ok('a firm seat with no right to post stays refused', await refused(firm({})));
  ok('a key is refused on the firm path too', await refused(firm({ acting_bank_write: true, api_key: 'k' })));
  const auditor = firm({ acting_bank_write: true }); auditor.identity.acting_preset = 'auditor';
  ok('an auditor seat stays refused', await refused(auditor));
  const set = Adopters.adopterOf('acc.tax_invoice').set, atFirm = Door.ctxOf(firm({ acting_bank_write: true }));
  ok('the generic marks route (no answer door) never admits the firm', Policies.answer(set, atFirm).ok === false);
  const scoped = [];
  await Door.scopeFor(atFirm)({ query: async (text, values) => scoped.push(values[0]) }, 'writer');
  await Door.scopeFor(atFirm)({ query: async (text, values) => scoped.push(values[0]) }, 'record');
  ok('the insert runs in the firm\'s scope, the reads in the client\'s', scoped.join(',') === 'firm,client');
  const grants = require(path.join(API, 'middleware', 'books-grant'));
  const press = (body) => grants.bankWriteBody({ method: 'POST', originalUrl: '/api/books/tax-invoice/confirm', baseUrl: '/api/books', path: '/tax-invoice/confirm', body });
  ok('the confirm press passes the front with purchases named, and with nothing beside them', press({ entry_ids: ['x'] }) === true && press({ all: true, from: '2026-10-01', to: '2026-12-31' }) === true && press({ all: true, kind: 'journal' }) === false);

  const books = require(path.join(API, 'lib', 'books-grant')), schema = require(path.join(API, 'lib', 'schema'));
  schema.hasColumn = async () => true;
  const terms = (posting) => books.finalOutcome({ query: async () => ({ rows: [{ posting, posting_cap_minor: null }] }) }, { preset: 'adviser', grant_id: 'g1', revoked_at: null, unexpired: true, edge_live: true }, { listed: true, method: 'POST', bank_write: true, bank_propose: false, owner: true });
  ok('the look refuses the confirm press to a seat that only proposes (the press is no propose door)', (await terms('owner_approves')) === 'not_posting');
  ok('the look lets it through for a seat that posts', (await terms('adviser_posts')) === 'allowed');

  const rows = [{ subject_id: 'e1', entity_id: 'client', by_name: 'Priya (made-up)', by_entity_id: 'firm', by_entity_name: 'Rig Books (made-up)', at: '2026-12-27T10:00:00Z' }, { subject_id: 'e2', entity_id: 'client', by_name: 'Owner (made-up)', by_entity_id: 'client', by_entity_name: null, at: '2026-12-27T10:00:00Z' }];
  const names = await Core.heldBy({ query: async () => ({ rows }) }, 'acc.tax_invoice', new Set(['e1', 'e2']));
  ok('the name shown is read from the mark: the firm for an outside writer, no firm for the owner', names.get('e1').by_name === 'Priya (made-up)' && names.get('e1').by_firm === 'Rig Books (made-up)' && names.get('e2').by_name === 'Owner (made-up)' && names.get('e2').by_firm === null);

  const adopter = Adopters.adopterOf('acc.tax_invoice');
  const generic = Door.ctxOf(accountant());
  ok('the generic marks route (no answer door) never admits the accountant', generic.inHouse === true && Policies.answer(adopter.set, generic).ok === false);
  ok('the same ctx at the answer door is admitted', Policies.answer(adopter.set, Object.assign({}, generic, { answerDoor: true })).ok === true);

  console.log('- the flag and the credit: held leaves it, no word keeps it -');
  Evidence.flagOf && ok('a claimed purchase above the threshold with no word is flagged; with the word it is not', !!Evidence.flagOf({ event_type: 'expense', doc_date: '2026-12-08', posting_date: '2026-12-08' }, [{ account_role: 'gst_paid', dr_minor: 1000 }, { account_role: 'purchases', dr_minor: 10000 }], [], { pack, cur: 'AUD' }, false, false)
    && Evidence.flagOf({ event_type: 'expense', doc_date: '2026-12-08', posting_date: '2026-12-08' }, [{ account_role: 'gst_paid', dr_minor: 1000 }, { account_role: 'purchases', dr_minor: 10000 }], [], { pack, cur: 'AUD' }, false, true) === null);

  console.log('- the owner accepting a held proposal keeps its word -');
  const fs = require('fs');
  const routeText = fs.readFileSync(path.join(API, 'routes', 'books-actions.js'), 'utf8');
  ok('accept goes through acceptedWithWord, which asks the one helper (recordHeld)', /door\(acceptedWithWord\)/.test(routeText) && /books-tax-invoice-mark'\)\.recordHeld/.test(routeText));
  console.log(fail ? 'FW4-01: FAILED ' + fail : 'FW4-01: all ok');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('   FAIL ' + (err && err.stack)); process.exitCode = 1; });
