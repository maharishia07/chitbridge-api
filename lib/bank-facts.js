/**
 * lib/bank-facts.js — THE SHOP'S BANK NUMBERS IN THE VAULT: who reads them and who changes them (Athi 30 Dec 2026). One helper for every door, decided by the row's TAG.
 * OWNER     cb-people
 * RISK      personal-data
 * OWNS      cutProfile(req, profile) / cutMap(req, assessed) / cutEvents(req, events) (what an answer may carry) · gate(changesIt) (the route middleware) · vaultChanges(entity, body) · importChanges(entity, fields) · keyHeldBack(req, entity, fields)
 * CALLED BY routes/governance.js (GET and PUT /profile, PUT /profile/vault, /profile/readiness, /profile/path) · routes/integrations.js (GET /profile-map, POST /profile) · lib/entities-me-read.js (?include=vault) · routes/actors.js (GET /access-events)
 * FLOW      read: the owner gets the vault as held · who reads the bank record (lib/owner mayReadBooks 'bank') gets the last four · anyone else and every key gets no bank rows; UPI id and PayID stay (printed on the bill and the QR).
 *           change: only the owner; a person's request that would leave other numbers than the ones held is refused whole, nothing written; a connector key's import leaves the number as it is and takes the rest. A masked value sent back is another value, so a mask is never saved over a number.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * ⚠️ Server code that prints or fills (the invoice party, the QR, forms) reads the vault itself and prints only what it prints; this cuts ANSWERS that hand the vault out.
 * ⚠️ Limit: a number typed with no tag outside a bank section is not known to be a bank number.
 */
'use strict';
const { isOwner, mayReadBooks, OWNER_ONLY } = require('./owner');
const { TAGS, tailOf, masked } = require('./bank-account-held'); /* the one list of account tags and the one mask */
const { problem } = require('./problem');
const log = require('./logger');

const PUBLIC = ['upi_id', 'payid']; /* a payee address, printed for the person who pays */
const NUMBERS = TAGS.concat(['bsb', 'ifsc', 'swift'], PUBLIC);
const ASK_OWNER = 'Ask the owner to change bank details.';

const tagOf = (row) => String((row && row.tag) || '').toLowerCase();
const isPublic = (row) => PUBLIC.includes(tagOf(row));
/** a row that holds a bank number: a known tag anywhere, or six digits or more in a bank section (a typed row may carry no tag) */
/* the Bank settings rows that are never a number, whatever digits they hold */
const NOT_NUMBERS = ['account_ref', 'ledger_id', 'retired_on', 'kind', 'currency', 'holder', 'limit_minor', 'limit_until'];
const isNumber = (section, row) => NUMBERS.includes(tagOf(row)) || (section.type === 'bank' && !NOT_NUMBERS.includes(tagOf(row)) && String(row.value || '').replace(/\D/g, '').length >= 6);

/** one row as this seat may see it, or null. `record` = may read the bank record */
function rowFor(section, row, record) {
  if (isPublic(row)) return row;
  if (record) return isNumber(section, row) ? Object.assign({}, row, { value: masked(tailOf(row.value)) }) : row;
  return section.type === 'bank' || isNumber(section, row) ? null : row;
}

/** the vault as this request may be answered */
function cutVault(req, vault) {
  if (isOwner(req) || !vault || !vault.sections) return vault;
  const record = mayReadBooks(req, 'bank');
  const sections = vault.sections
    .map((section) => Object.assign({}, section, { rows: (section.rows || []).map((row) => rowFor(section, row, record)).filter(Boolean) }))
    .filter((section) => record || section.type !== 'bank' || section.rows.length);
  return Object.assign({}, vault, { sections });
}

/** a profile answer ({ …, vault }) with the vault cut */
const cutProfile = (req, profile) => (profile && profile.vault ? Object.assign({}, profile, { vault: cutVault(req, profile.vault) }) : profile);

/** a profile-map answer: the bank number keys masked or emptied for everyone but the owner */
function cutMap(req, assessed) {
  if (isOwner(req) || !assessed || !assessed.fields) return assessed;
  const record = mayReadBooks(req, 'bank');
  const fields = Object.assign({}, assessed.fields);
  for (const key of Object.keys(fields)) {
    if (!NUMBERS.includes(key) || PUBLIC.includes(key) || fields[key].value == null) continue;
    fields[key] = Object.assign({}, fields[key], { value: record ? masked(tailOf(fields[key].value)) : null });
    delete fields[key].other;
  }
  return Object.assign({}, assessed, { fields });
}

/** history rows (access_events) as this seat may see them: a 'bank_changed' row keeps who, when and which field; its last four follow the bank record's rule */
function cutEvents(req, events) {
  if (isOwner(req) || mayReadBooks(req, 'bank')) return events;
  const named = (value) => (value && value.field ? { field: value.field } : null);
  return events.map((event) => (event.action === 'bank_changed' ? Object.assign({}, event, { before_value: named(event.before_value), after_value: named(event.after_value), reason: null }) : event));
}

/* the account tags are one kind: the same number under another account tag is the same number */
const kindOf = (tag) => (TAGS.includes(tag) ? 'account' : tag || 'untagged');
const plain = (value) => String(value == null ? '' : value).replace(/[\s-]/g, '').toUpperCase();
/** every bank number a vault holds → [{ line: 'kind=value', tag, value }] */
function eachNumber(vault) {
  const found = [];
  for (const section of (vault && vault.sections) || [])
    for (const row of section.rows || []) if (row.value && isNumber(section, row)) found.push({ line: kindOf(tagOf(row)) + '=' + plain(row.value), tag: tagOf(row), value: row.value, section: section.type });
  return found;
}
/** the same as sorted 'kind=value' lines */
const numbersIn = (vault) => eachNumber(vault).map((one) => one.line).sort();
/* what a reader goes by besides the number: the kind of section it stands in (the statement check, the bill) and the order of the rows (the pay address shown) */
const STATE_ROWS = ['retired_on', 'ledger_id', 'account_was']; /* the statement check reads these of a bank section too (lib/bank-account-held) */
const stateRows = (vault) => ((vault && vault.sections) || []).filter((section) => section.type === 'bank')
  .flatMap((section) => (section.rows || []).filter((row) => STATE_ROWS.includes(tagOf(row))).map((row) => tagOf(row) + '=' + row.value));
const asRead = (vault) => eachNumber(vault).map((one) => one.section + '|' + one.line).concat(stateRows(vault)).join('\n');

/** the held vault, read so that "could not look" throws rather than reading as empty */
const held = (entity) => require('./bank-account-held').vaultOf(entity);

/** would saving this PUT /profile/vault body leave the bank numbers other than held: another number, another kind of section, another order? */
async function vaultChanges(entity, body) {
  const before = await held(entity);
  const after = require('./profile').vaultAfter(before, body);
  return asRead(before) !== asRead(after);
}

/** the fields of an import that carry a bank number the shop does not already hold → their keys. Anything sent that is not text counts as one. */
async function newNumbers(entity, fields) {
  const sent = Object.entries(fields || {}).filter(([key, value]) => NUMBERS.includes(key.toLowerCase()) && value != null && value !== '');
  if (!sent.length) return [];
  const lines = numbersIn(await held(entity));
  return sent.filter(([key, value]) => typeof value !== 'string' || !lines.includes(kindOf(key.toLowerCase()) + '=' + plain(value))).map(([key]) => key);
}
/** does this import carry a new bank number? (the gate of a signed-in person; a connector key's is left out instead, keyHeldBack) */
const importChanges = async (entity, fields) => (await newNumbers(entity, fields)).length > 0;

/* what an answer calls a field it left as it was; an account tag is "Bank account number" */
const CALLED = { ifsc: 'IFSC', bsb: 'BSB', swift: 'SWIFT', upi_id: 'UPI id', payid: 'PayID' };
/**
 * a connector key never changes a bank number, and does not lose the rest of its import over one → { keys: the fields to leave out, words: what the answer says }.
 * A signed-in person gets none here: the gate has already refused.
 */
async function keyHeldBack(req, entity, fields) {
  const keys = req.api_key ? await newNumbers(entity, fields) : [];
  const names = [...new Set(keys.map((key) => CALLED[key.toLowerCase()] || 'Bank account number'))];
  return { keys, words: names.map((name) => '. ' + name + ' not changed: only the owner can change it.').join('') };
}

/** the 403 as problem() takes it: the one OWNER_ONLY code with may/why, so a screen says the sentence */
const refusal = () => ({ status: 403, code: OWNER_ONLY, detail: ASK_OWNER, legacy: { error: 'Forbidden', code: OWNER_ONLY, may: false, why: ASK_OWNER, message: ASK_OWNER } });

/** gate(changesIt) — the owner passes; anyone else is asked `changesIt(req)` and refused before anything is written. FAILS CLOSED. */
const gate = (changesIt) => async (req, res, next) => {
  if (isOwner(req)) return next();
  let changes = true;
  try {
    changes = !!(await changesIt(req));
  } catch (error) {
    log.fellBack('bank-facts: could not tell whether the request changes a bank number — refused as if it did', error);
  }
  return changes ? problem(req, res, refusal()) : next();
};

module.exports = { cutProfile, cutVault, cutMap, cutEvents, gate, vaultChanges, importChanges, keyHeldBack, numbersIn, eachNumber, NUMBERS, ASK_OWNER };
