// @stage tested
// OWNER     cb-finance
// RISK      personal-data
// OWNS      the ONE server reader of the bank account number(s) a shop holds in its vault · the right-account refusal at the statements box door · the audit row each refusal leaves
// CALLED BY lib/bank-statement-file.js addStatement (POST /bank/statement-files) · tests/firmseat-wrong-statement.test.cjs
// FLOW      the vault (lib/profile getVault, owner-set, server side) → heldOf → the statement's own tail (the page's statement_account, else the OFX ACCTID in the text) → refusalFor → ACCOUNT_NOT_THIS_BOOK + one access_events row
// CARD      16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-account-held.js — REQ-FIRM-SEAT-WRONG-DOCUMENT slice 1 (the owner 17 Dec 2026: an accountant who looks after many clients' books must not be able to load one client's document into another's).
 * ⭐ THE SERVER KNOWS THE ACCOUNT, THE DEVICE DOES NOT. The page's old check read the last four digits from a copy on THIS browser (web cap-bank-details), so for an accountant's browser it had nothing to compare and refused nothing.
 *   The vault already holds the number on the server (lib/profile, section 'bank', row tag account_no); this file is the one reader of it. The door asks it for every seat: owner, accountant (adviser grant), staff.
 * ⭐ A FIRM SEAT NEVER WRITES THE NUMBER (the vault is the owner's): this file only reads. No number held = nothing to compare = no refusal here (the page asks, and says to ask the owner to add the number).
 * ⭐ THREE CASES, never blurred: the vault holds a number (compare) · holds none (allowed here; the slice-2 ASK) · CANNOT be read (a failed read, or a held vault with no key or a wrong key): refused 503 BANK_ACCOUNT_CHECK_UNAVAILABLE, nothing kept. A guard that exists to stop the wrong client's statement never fails open.
 * ⭐ ONLY THE LAST FOUR LEAVE. Every sentence and the audit row carry '****1234'; a full number is never returned, logged or stored. The words name THIS book, never the other client (we cannot know who it is).
 * ⭐ THE TAIL COMPARE is the engines' own rule (bank-statement-check sameAccount_: masked numbers are equal when their last four are) in its light form: the engines file is not adopted into this api yet, so the same rule stands here
 *   in three lines; adopting it later replaces tailOf/same, not the door.
 * ⭐ ONE AUDIT ROW PER REFUSAL, in access_events (the IAM trail the client owner already reads at GET /actors/events; b946 adds the action): who (the session's person), which book, the masked account, when (the table's own clock).
 *   Never the file's name (it may name the other client) and never a full number. A lost audit row never turns the refusal into a keep (access-events swallows and counts it in /health audit_lost).
 */
const UNAVAILABLE = "We could not check this statement against the book's bank account. Nothing was saved. Try again shortly.";
const { boundRead } = require('./bound-read');
const TAGS = ['account_no', 'bank_account', 'account_number', 'iban'];
/** the last four letters and digits of a number, upper case ('' when there are none) */
const tailOf = (number) => String(number == null ? '' : number).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(-4);
const masked = (tail) => (tail ? '****' + tail : '');
/** the last four of the account number a vault row holds, '' when the row is not one (only a bank section's row with an account tag) */
const rowTail = (section, row) => (section.type === 'bank' && TAGS.includes(String(row.tag || '').toLowerCase()) ? tailOf(row.value) : '');
/** the account numbers a vault holds: the rows of its bank sections → [{ tail }], each last four once — pure */
function heldOf(vault) {
  const tails = [];
  for (const section of (vault && vault.sections) || []) for (const row of section.rows || []) tails.push(rowTail(section, row));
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
 * the refusal for a statement whose account is none of the book's vault accounts, or null (it matches, the book holds no number, or the file names none). Writes the audit row.
 * → null | { said, code, status, tail } (422 another account · 503 the vault could not be read)
 */
async function refusalFor(withEntity, entity, body, stamp) {
  const asked = statementTail(body);
  if (!asked) return null;
  let held;
  try {
    held = await heldNumbers(entity);
  } catch (failure) {
    require('./logger').fellBack('bank-account-held: the vault could not be read — the statement is refused, nothing kept', failure);
    return { said: UNAVAILABLE, code: 'BANK_ACCOUNT_CHECK_UNAVAILABLE', status: 503, tail: asked };
  }
  if (!held.length || held.some((item) => item.tail === asked)) return null;
  await recordRefusal(withEntity, entity, stamp || {}, asked, held);
  const name = await bookName(entity);
  const yours = held.map((item) => masked(item.tail)).join(' or ');
  const said = 'This statement is for account ' + masked(asked) + ', not the bank account of ' + (name ? name + "'s books" : 'this book') + ' (' + yours + '). Nothing was kept. Check you opened the right client.';
  return { said, code: 'ACCOUNT_NOT_THIS_BOOK', status: 422, tail: asked };
}
module.exports = { nameRead, vaultOf, heldOf, heldNumbers, statementTail, refusalFor, tailOf, masked, TAGS };
