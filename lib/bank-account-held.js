// @stage tested
// OWNER     cb-finance
// RISK      personal-data
// OWNS      the ONE server reader of the bank account number(s) a shop holds in its vault · the right-account refusal at the statements box door (the vault's numbers and the bank ledgers' last fours) · the audit row each refusal leaves
// CALLED BY lib/bank-statement-file.js addStatement (POST /bank/statement-files) · tests/firmseat-wrong-statement.test.cjs
// FLOW      the vault (lib/profile getVault, owner-set, server side) and the live bank ledgers' digits (lib/bank-last4.liveDigits) → the statement's own tail (the page's statement_account, else the OFX ACCTID in the text) → refusalFor → ACCOUNT_NOT_THIS_BOOK + one access_events row
// CARD      16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-account-held.js — REQ-FIRM-SEAT-WRONG-DOCUMENT slice 1 (the owner 17 Dec 2026: an accountant who looks after many clients' books must not be able to load one client's document into another's).
 * ⭐ THE SERVER KNOWS THE ACCOUNT, THE DEVICE DOES NOT. The page's old check read the last four digits from a copy on THIS browser (web cap-bank-details), so for an accountant's browser it had nothing to compare and refused nothing.
 *   The vault already holds the number on the server (lib/profile, section 'bank', row tag account_no); this file is the one reader of it. The door asks it for every seat: owner, accountant (adviser grant), staff.
 * ⭐ A FIRM SEAT NEVER WRITES THE VAULT'S NUMBER; it may write a ledger's last four, so a ledger's digits ACCEPT a file only when the owner or the shop's own staff wrote them. This file only reads.
 *   Any ledger's digits may REFUSE: a file of another account of this book, or one that differs from what the chosen ledger is kept as. No number in the vault and none on a ledger that says otherwise = no refusal here.
 * ⭐ THREE CASES, never blurred: the vault holds a number (compare) · holds none (allowed here; the slice-2 ASK) · CANNOT be read (a failed read, or a held vault with no key or a wrong key): refused 503 BANK_ACCOUNT_CHECK_UNAVAILABLE, nothing kept. A guard that exists to stop the wrong client's statement never fails open.
 * ⭐ ONLY THE LAST FOUR LEAVE. Every sentence and the audit row carry '****1234'; a full number is never returned, logged or stored. The words name THIS book, never the other client (we cannot know who it is).
 * ⭐ THE TAIL COMPARE is the engines' own rule (bank-statement-check sameAccount_: masked numbers are equal when their last four are) in its light form: the engines file is not adopted into this api yet, so the same rule stands here
 *   in three lines; adopting it later replaces tailOf/same, not the door.
 * ⭐ ONE AUDIT ROW PER REFUSAL, in access_events (the IAM trail the client owner already reads at GET /actors/events; b946 adds the action): who (the session's person), which book, the masked account, when (the table's own clock).
 *   Never the file's name (it may name the other client) and never a full number. A lost audit row never turns the refusal into a keep (access-events swallows and counts it in /health audit_lost).
 */
const UNAVAILABLE = "We could not check this statement against the book's bank account. Nothing was saved. Try again shortly.";
const RETIRED = 'This bank account is retired, so no new statement is added to it. Bring it back first. Nothing was kept.';
const { boundRead } = require('./bound-read');
const TAGS = ['account_no', 'bank_account', 'account_number', 'iban'];
/** the last four letters and digits of a number, upper case ('' when there are none) */
const tailOf = (number) => String(number == null ? '' : number).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(-4);
const masked = (tail) => (tail ? '****' + tail : '');
/** the last four of the account number a vault row holds, '' when the row is not one (only a bank section's row with an account tag) */
const rowTail = (section, row) => (section.type === 'bank' && TAGS.concat('account_was').includes(String(row.tag || '').toLowerCase()) ? tailOf(row.value) : '');
const isRetired = (section) => (section.rows || []).some((row) => row.tag === 'retired_on');
/** Bank settings: the ledgers of the retired accounts, and each ledger's earlier numbers → { retired: Set of ledger ids, was: Map(ledger id → Set of tails) } */
function linksOf(vault) {
  const retired = new Set(), was = new Map();
  for (const section of (vault && vault.sections) || []) {
    const ledger = ((section.rows || []).find((row) => row.tag === 'ledger_id') || {}).value;
    if (!ledger) continue;
    if (isRetired(section)) retired.add(ledger);
    else was.set(ledger, new Set(section.rows.filter((row) => row.tag === 'account_was').map((row) => tailOf(row.value))));
  }
  return { retired, was };
}
/** the account numbers a vault holds: the rows of its bank sections → [{ tail }], each last four once — pure */
function heldOf(vault) {
  const tails = [];
  for (const section of (vault && vault.sections) || []) if (!isRetired(section)) for (const row of section.rows || []) tails.push(rowTail(section, row));
  return tails.filter((tail, at) => tail.length === 4 && tails.indexOf(tail) === at).map((tail) => ({ tail }));
}
/** THE ONE READER: the shop's held account numbers as last fours, off its vault on the server → [{ tail }] */
async function heldNumbers(entity) {
  return heldOf(await module.exports.vaultOf(entity));
}
/** the vault as lib/profile reads it (same row, same sanitiser) but a failed read or a held vault that cannot be opened THROWS, never an empty set: this guard must tell "no number held" from "could not look" */
async function vaultOf(entity) {
  const profile = require('./profile');
  const found = await require('../db').withEntity(entity, (db) => db.query('SELECT vault FROM entity_profile WHERE entity_id = $1', [entity]));
  return profile.sanitizeVault(require('./vaultcrypto').decryptVaultStrict((found.rows[0] && found.rows[0].vault) || null));
}
/** the live bank ledgers' digits of this shop, under its own binding */
const ledgerNumbers = (withEntity, entity) => withEntity(entity, (db) => require('./bank-last4').liveDigits(db, entity));
/** the file against the ledgers themselves: the digits of another account of this book, or not what the chosen one is kept as → { kind, name, last4? } | null */
function atOdds(asked, chosen, holder) {
  if (chosen && chosen.last4 === asked) return null;
  if (holder) return { kind: 'other', name: holder.name };
  return chosen ? { kind: 'kept_as', name: chosen.name, last4: chosen.last4 } : null;
}
/** why a file naming `asked` may not be kept in the ledger chosen → null (it may) | { kind, name?, last4? }. The ledgers first, then the vault and the owner's-side digits */
function wrongAccount(asked, accountId, vault, ledgers) {
  const chosen = ledgers.find((ledger) => ledger.account_id === accountId);
  const odds = atOdds(asked, chosen, ledgers.find((ledger) => ledger.last4 === asked));
  if (odds) return odds;
  if (!vault.length || vault.some((item) => item.tail === asked) || (chosen && chosen.own)) return null;
  return chosen ? { kind: 'confirm', name: chosen.name } : { kind: 'stranger' };
}
/** the last fours of the lists, each once, masked for a sentence or a row */
const tailsOf = (...lists) => [...new Set([].concat(...lists))].map((tail) => ({ tail }));
/** the sentence for a file of another account of this book, or for digits not yet confirmed: this book's names and last fours only */
const SAID = {
  other: (start, wrong) => start + ', ' + wrong.name + '. Choose that account. Nothing was kept.',
  kept_as: (start, wrong) => start + '. ' + wrong.name + ' is kept as ' + masked(wrong.last4) + '. Check the file or change the number. Nothing was kept.',
  confirm: (start, wrong, told) => start + '. Nothing was kept. ' + (told.firm ? 'Ask the owner to confirm account ' + masked(told.asked) + ' on the Bank page.' : 'Open ' + wrong.name + ' on the Bank page, type the last 4 digits ' + told.asked + ' again and save.')
};
/** the sentence of a refusal */
async function saidOf(entity, wrong, told) {
  const start = 'This statement is for account ' + masked(told.asked);
  if (SAID[wrong.kind]) return SAID[wrong.kind](start, wrong, told);
  const name = await bookName(entity);
  return start + ', not the bank account of ' + (name ? name + "'s books" : 'this book') + ' (' + told.yours.map((item) => masked(item.tail)).join(' or ') + '). Nothing was kept. Check you opened the right client.';
}
/** the account a statement names: the tail the page read ('****1234' or the number), else the OFX ACCTID in the text; '' when the file says nothing */
function statementTail(body) {
  const given = body || {};
  const sent = tailOf(given.statement_account);
  if (sent.length === 4) return sent;
  const found = /<ACCTID>\s*([^<\r\n\s]+)/i.exec(String(given.text || ''));
  const fromFile = found ? tailOf(found[1]) : '';
  return fromFile.length === 4 ? fromFile : '';
}
/** the book's display name row, read under the book's own binding (identities is row-secured: boundRead, one trip) */
const nameRead = (entity) => boundRead(require('../db').query, entity, 'SELECT display_name FROM identities WHERE identity_id = $1', [entity]);
/** the name this book goes by in a sentence, '' when it cannot be read */
async function bookName(entity) {
  const result = await module.exports.nameRead(entity).catch(require('./logger').orElse('bank-account-held: the book name could not be read — the sentence says "this book"', { rows: [] }));
  return (result.rows[0] && result.rows[0].display_name) || '';
}
/** one access_events row for a refusal; never throws */
async function recordRefusal(withEntity, entity, stamp, tailAsked, tailsHeld) {
  const accessEvents = require('./access-events');
  const words = 'Tried to add a bank statement for account ' + masked(tailAsked) + '; refused: it is not an account of this book.';
  const after = { way_in: 'bank_statement_file', statement_account: masked(tailAsked), book_accounts: tailsHeld.map((item) => masked(item.tail)), firm: stamp.firm || null, grant_id: stamp.grant_id || null, person: stamp.name || null };
  await withEntity(entity, (db) => accessEvents.record((sql, args) => db.query(sql, args), { entity_id: entity, subject_identity_id: entity, action: 'bank_statement_refused', after, changed_by: stamp.user, reason: words })).catch(require('./logger').orElse('bank-account-held: the refusal audit row could not be written — the refusal stands', false));
}
/**
 * the refusal for a statement that is not for the ledger it is aimed at, or null (it may be kept, or the file names no account). Writes the audit row.
 * → null | { said, code, status, tail } (422 another account · 503 the vault or the ledgers could not be read)
 */
/** was this the number of the chosen ledger's account before it was changed? */
const earlierNumber = (links, accountId, tail) => (links.was.get(String(accountId)) || new Set()).has(tail);
/** why this statement may not be kept in the ledger chosen: the refusal's answer, or null when it may */
async function refusalFor(withEntity, entity, body, stamp, accountId) {
  const asked = statementTail(body);
  const settings = process.env.CB_BANK_SETTINGS === 'on'; /* a retired account takes no file, numbered or not */
  if (!asked && !settings) return null;
  let vault, ledgers, links;
  try {
    const held = await module.exports.vaultOf(entity);
    links = linksOf(held);
    if (settings && links.retired.has(String(accountId))) return { said: RETIRED, code: 'BANK_ACCOUNT_RETIRED', status: 409, tail: asked };
    if (!asked) return null;
    vault = heldOf(held);
    ledgers = await ledgerNumbers(withEntity, entity);
  } catch (failure) {
    require('./logger').fellBack('bank-account-held: a home of the account number could not be read — the statement is refused, nothing kept', failure);
    return { said: UNAVAILABLE, code: 'BANK_ACCOUNT_CHECK_UNAVAILABLE', status: 503, tail: asked };
  }
  const wrong = wrongAccount(asked, accountId, vault, ledgers);
  if (!wrong || earlierNumber(links, accountId, asked)) return null; /* a file under the account's earlier number is still taken */
  return refusalOf(withEntity, entity, wrong, { asked, vault, ledgers, stamp: stamp || {} });
}
/** the audit row and the answer of one refusal: the row lists every number of this book, the sentence only those that would be taken */
async function refusalOf(withEntity, entity, wrong, seen) {
  const inVault = seen.vault.map((item) => item.tail), own = seen.ledgers.filter((ledger) => ledger.own);
  await recordRefusal(withEntity, entity, seen.stamp, seen.asked, tailsOf(inVault, seen.ledgers.map((ledger) => ledger.last4)));
  const said = await saidOf(entity, wrong, { asked: seen.asked, yours: tailsOf(inVault, own.map((ledger) => ledger.last4)), firm: !!seen.stamp.grant_id });
  return { said, code: 'ACCOUNT_NOT_THIS_BOOK', status: 422, tail: seen.asked };
}
module.exports = { nameRead, vaultOf, heldOf, heldNumbers, statementTail, refusalFor, tailOf, masked, TAGS };
