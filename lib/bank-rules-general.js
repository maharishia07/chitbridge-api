// @stage tested
// CALLED BY lib/bank-rules-route.js (the read) and lib/bank-rules-save-route.js (share and unshare)
// @stage-note [BOOKS · PAYEE MEMORY] An accounting firm's general rules: a client's written rule, kept once under the firm and read at each of its clients.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules-general.js - requirement 9 (Athi, 27 Dec 2026): a rule belongs to one client; a firm may say it is a general rule for all its clients.
 * OWNS      seatOf(req) · write(e, list, seat, country) (share / unshare) · addTo(reply, e, seat, country): the only reader and writer of general=true rows of bank_rule
 * FLOW      share   ──▶ the client's own written rule read in the client's book ──▶ refused, or its account turned into a role ──▶ one row under the FIRM (general = true)
 *           read    ──▶ a firm seat on a client ──▶ the firm of the live grant ──▶ the firm's general rows of the client's country ──▶ each account looked up in the client's chart by role
 * ⭐ THE FIRM IS NEVER NAMED BY THE CALLER: it is the grantee of the grant row this request acts under, read in the client's book.
 * ⭐ ONLY the firm's owner or manager shares or unshares (seat.lead). The client's own seats and an auditor never see a general rule: its words may come from another client's line.
 * ⭐ NOTHING IS GUESSED: an account is matched by its role only; a client with no account of that role gets the rule with `waits`, and no account.
 * ⭐ It only suggests. Posting by itself is a switch on a client's own rule, never on these.
 * OWNER     cb-finance (the route is signed by cb-api)
 * RISK      money (the entry a later line is proposed with) · security (one business's words read at another)
 */
const Grants = require('./books-grant');
const Rows = require('./bank-rules-rows');
const Conditions = require('./bank-rule-conditions');
const { boundRead } = require('./bound-read');
const { refuse } = require('./bank-rec-log');

const MOST_GENERAL = 200; /* general rules one firm may hold */
const SHARE_ACTS = ['share', 'unshare'];
const ANSWER_TYPES = ['expense', 'other_income'];
const LEAD_WORDS = "Only the firm's owner or a manager makes, changes or removes a rule for all clients. Nothing was changed.";

/** the firm's owner or a manager */
const isLead = (real) => !real.parent_entity_id || require('./owner').isManager({ identity: real });

/** a firm person acting for a client under an adviser grant → { grant, lead, by, name, firm }; null for everyone else (the client's own seats, an auditor, a key) */
function seatOf(req) {
  if (!req || !req.acting_for_grant || req.api_key || !req.identity || req.identity.acting_preset !== Grants.ADVISER) return null;
  const real = req.realIdentity || {};
  return { grant: req.acting_for_grant, lead: isLead(real), by: real.identity_id || null, name: real.display_name || null, firm: req.acting_firm_name || null };
}
/** the firm of the grant this request acts under, read in the client's book → its id, or null */
async function firmOf(db, client, grantId) {
  const found = await db.query(
    `SELECT g.grantee_entity::text AS firm FROM books_access_grant g WHERE g.grant_id = $1 AND g.grantor_entity = $2 AND g.preset = 'adviser' AND ${Grants.liveGrantSql('g')}`,
    [grantId, client]
  );
  return found.rows[0] ? found.rows[0].firm : null;
}
/** how many clients the firm may act for now: the grants that are live, one per client */
async function clientsOf(firm) {
  const found = await boundRead(require('../db').query, firm,
    `SELECT g.grantor_entity::text AS client, g.revoked_at, ${Grants.stateColumnsSql('g')} FROM books_access_grant g WHERE g.grantee_entity = $1::uuid AND g.preset = 'adviser'`, [firm]);
  return new Set(found.rows.filter((row) => Grants.stateOf(row) === 'live').map((row) => row.client)).size;
}
const countryOfPack = (pack) => String(pack || '').split('@')[0].toUpperCase();

/** why a client's rule cannot be a rule for everyone, or null */
function notGeneralBecause(rule) {
  const when = rule.when || {}, answer = rule.answer || {};
  if (!ANSWER_TYPES.includes(answer.type)) return 'it moves money between own accounts';
  if (answer.party) return 'it names a party';
  if (when.account) return 'it names one bank account';
  if ((when.text || []).some((test) => test.op === 'not')) return 'it has a "has not" condition, which can name a customer';
  if (answer.account || answer.ledger) return 'it names an account of this business only';
  return null;
}
/** the answer as every client can read it: its account as a ROLE of the chart; the word on a tax invoice stays with the one client. A sentence when there is no role. */
function portableAnswer(answer, chart) {
  const named = chart.find((account) => account.role === answer.class) || chart.find((account) => account.code === answer.class);
  if (!named || !named.role) throw refuse('This rule cannot be used for all clients: its account has no role to match in another chart. Nothing was changed.');
  const kept = Object.assign({}, answer, { class: named.role });
  delete kept.tax_invoice;
  return kept;
}
/** the client's own rule of this id, made ready to be general: read in the client's book */
async function readyToShare(client, seat, id, country) {
  return require('../db').withEntity(client, async (handle) => {
    const firm = await firmOf(handle, client, seat.grant);
    const rule = (await Conditions.read(handle, client)).conditions.find((one) => one.id === id);
    if (!firm || !rule) throw refuse('That rule is not in this book. Nothing was changed.');
    const why = notGeneralBecause(rule);
    if (why) throw refuse('This rule cannot be used for all clients: ' + why + '. Nothing was changed.');
    if (countryOfPack(rule.pack) !== country) throw refuse('This rule was written for another country than the books. Nothing was changed.');
    const answer = portableAnswer(rule.answer, await require('./books-store').accounts(handle, client));
    return { firm, item: { id, side: rule.side, when: rule.when, answer, pack: rule.pack } };
  });
}
/** one share or unshare, checked: { act, id } and nothing else */
function askOf(given) {
  const keys = given && typeof given === 'object' && !Array.isArray(given) ? Object.keys(given) : [];
  if (!keys.length || keys.some((name) => !['act', 'id'].includes(name)) || !SHARE_ACTS.includes(given.act) || !given.id) {
    throw refuse('To use a rule for all clients send { act: share or unshare, id }.', 'UNKNOWN_FIELD');
  }
  return given;
}
/** write the firm's row of one rule → rows written */
async function shareOne(client, seat, item, country) {
  const found = await require('../db').withEntity(client, (handle) => firmOf(handle, client, seat.grant));
  if (!found) throw refuse('This access has ended. Nothing was changed.');
  if (item.act === 'unshare') return require('../db').withEntity(found, (handle) => Rows.forgetGeneral(handle, found, item.id));
  const ready = await readyToShare(client, seat, item.id, country);
  return require('../db').withEntity(ready.firm, async (handle) => {
    const written = await Rows.saveGeneral(handle, ready.firm, ready.item, seat);
    if ((await Rows.countGeneral(handle, ready.firm)) > MOST_GENERAL) throw refuse('A firm keeps at most ' + MOST_GENERAL + ' rules for all clients: remove one first.');
    return written;
  });
}
/** is every item of this list a share or an unshare? */
const isShareList = (list) => Array.isArray(list) && list.length > 0 && list.every((item) => item && SHARE_ACTS.includes(item.act));
/** share / unshare, the firm's owner or manager only → { written } */
async function write(client, list, seat, country) {
  if (!seat || !seat.lead) throw Object.assign(new Error(LEAD_WORDS), { code: 'GENERAL_NOT_LEAD' });
  if (list.length > 50) throw refuse('Send 1 to 50 written rules.');
  let written = 0;
  for (const item of list.map(askOf)) written += await shareOne(client, seat, item, country);
  return { written };
}
/** a firm's row as this client reads it: the account found by role, or `waits` and no account */
function atClient(row, chart, firmName) {
  const answer = Object.assign({}, row.answer);
  const waits = chart.some((account) => account.role === answer.class) ? null : 'No matching account here: choose one.';
  if (waits) delete answer.class;
  return { id: row.rule_id, side: row.side, when: row.when_json, answer, pack: row.pack, on: row.is_on, general: true, waits, by_name: row.by_name || null, firm: firmName, at: row.made_at };
}
/** the firm's general rules added to what a firm seat reads of a client: { ...reply, may_share, clients?, conditions } — the client's own rule of the same id stands, marked `shared` */
async function addTo(reply, client, seat, country) {
  if (!seat || !reply.conditions_kept) return reply;
  const here = await require('../db').withEntity(client, async (handle) => ({ firm: await firmOf(handle, client, seat.grant), chart: await require('./books-store').accounts(handle, client) }));
  if (!here.firm) return reply;
  const rows = await require('../db').withEntity(here.firm, (handle) => Rows.generalRows(handle, here.firm, MOST_GENERAL));
  const shared = new Set(rows.map((row) => row.rule_id));
  const mine = reply.conditions.map((rule) => (shared.has(rule.id) ? Object.assign({}, rule, { shared: true }) : rule));
  const ownIds = new Set(mine.map((rule) => rule.id));
  const others = rows.filter((row) => !ownIds.has(row.rule_id) && countryOfPack(row.pack) === country).map((row) => atClient(row, here.chart, seat.firm));
  return Object.assign({}, reply, { conditions: mine.concat(others), may_share: seat.lead }, seat.lead ? { clients: await clientsOf(here.firm) } : {});
}

module.exports = { seatOf, write, addTo, isShareList, notGeneralBecause, portableAnswer, atClient, MOST_GENERAL };
