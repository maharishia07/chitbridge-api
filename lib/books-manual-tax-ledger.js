'use strict';
/**
 * lib/books-manual-tax-ledger.js — NW-L-02 (the owner, 5 Dec 2026): A FREE JOURNAL NEVER WRITES TO A TAX LEDGER OF A SHOP THAT SAID IT IS NOT TAX-REGISTERED.
 * OWNER     cb-accounting
 * RISK      tax: a hand-typed line on a tax ledger puts tax on a return the shop is not entitled to file
 * OWNS      TAX_LEDGER_UNREGISTERED · TAX_INPUT_COMPOSITION (the two codes) · taxLedgerKeysOf (the pack's tax ledgers, by role, code and name) · refuseUnregisteredTaxLines (the ONE check)
 * CALLED BY lib/books-manual.js BUILD.journal (POST /events + POST /preview, kind journal) · routes/books.js POST /entries (the typed journal), both through checkedLines
 * FLOW      the typed lines ──▶ the pack's tax ledgers (pack.taxLedgers[head].output | input | rcm → the shop's chart code) ──▶ the shop's registration (country-setup.registrationOfShop, the one reader) ──▶ null | a refusal in words
 * CARD      14-accounting/README (ACC-198: an unknown registration stays unknown, never read as "not registered" · FIN-208: it is asked)
 * Law is data here: the ledgers come from the country PACK, the answer from the shop's own registration; no country is named. A confirmed 'unregistered' is refused; 'unknown' is asked the registration question; 'regular' passes; 'composition' may not DEBIT an input ledger (ACC-614).
 * A line with no money on it posts nothing and is not judged. A reversal of an entry is not a typed journal and is never refused here.
 */
const TAX_LEDGER_UNREGISTERED = 'TAX_LEDGER_UNREGISTERED';

/** one comparison key for a ledger named by role, code or name: trimmed and lower-cased */
const keyOf = (value) => String(value == null ? '' : value).trim().toLowerCase();

/** the roles the pack's tax heads land on (output, input, rcm), flat; a head with none contributes none */
function taxRolesOf(pack, side) {
  const heads = (pack && pack.taxHeads) || [];
  const roles = heads.flatMap((head) => { const ledgers = require('./books-remit-heads').taxLedgersOf(pack)[head] || {}; return side ? [ledgers[side]] : Object.values(ledgers); });
  return [...new Set(roles.filter((role) => typeof role === 'string' && role))];
}

/** every way a line can name a tax ledger: its role, and the code and name the shop's chart gives it → a Set of comparison keys */
function taxLedgerKeysOf(pack, chart, side) {
  const keys = new Set();
  for (const role of taxRolesOf(pack, side)) {
    keys.add(keyOf(role));
    const account = chart && chart.byRole && chart.byRole.get(role);
    if (account) {
      keys.add(keyOf(account.code));
      if (account.name) keys.add(keyOf(account.name));
    }
  }
  return keys;
}

/** the sentence: what happened, what it means, what to do (the shopkeeper's words, no statute) */
const SAYS = 'This shop is not registered for tax, so a journal cannot be written to a tax ledger. Nothing was posted. Register the shop in Settings, then post the entry, or use the ledger that is not a tax ledger.';
/** the composition shop's sentence: it is registered, but claims no input tax */
const SAYS_COMPOSITION = 'This shop is on the composition scheme and claims no input tax, so a journal cannot debit an input tax ledger. Nothing was posted. Put the tax into the cost ledger instead.';

/**
 * the refusal for a typed journal that writes money to a tax ledger of a shop that is confirmed not registered, or has not said (FIN-208: the registration question), else null.
 * lines = givenLines' rows ({ account, dr, cr }); settings = the shop's books setting; entity = the shop id. Reads the registration only when a tax line is present, so a journal with none costs nothing more.
 */
async function refuseUnregisteredTaxLines(entity, settings, lines, held) {
  const books = require('./books');
  const pack = books.packOf(settings);
  const chart = held ? await books.chartOf(held, entity) : await require('../db').withEntity(entity, (handle) => books.chartOf(handle, entity)); /* held: the caller's own transaction, no second connection */
  const taxKeys = taxLedgerKeysOf(pack, chart);
  const touches = (Array.isArray(lines) ? lines : []).some((line) => taxKeys.has(keyOf(line.account)) && (Number(line.dr) || Number(line.cr)));
  if (!touches) return null;
  const setup = require('./country-setup'), answer = await setup.registrationOfShop(entity);
  const standing = require('./tax-facts').taxStandingOn({ answer });
  if (standing.ask) return require('./books-manual-bill-tax').registrationQuestion(setup, settings && settings.country); /* FIN-208: nobody said, so nothing goes to a tax ledger until the shop answers (ACC-198: asked, never read as "not registered") */
  if (answer !== 'unregistered') return standing.claims === 'no' && claimsInput(taxLedgerKeysOf(pack, chart, 'input'), lines) ? ledgerRefusal(SAYS_COMPOSITION, 'TAX_INPUT_COMPOSITION') : null; /* registered but claims nothing: the composition shop (ACC-614) */
  return ledgerRefusal(SAYS, TAX_LEDGER_UNREGISTERED);
}
/** ACC-614: does a typed line DEBIT one of the input-tax ledgers (a claim)? a credit takes a claim back and is allowed */
function claimsInput(inputKeys, lines) {
  return (Array.isArray(lines) ? lines : []).some((line) => inputKeys.has(keyOf(line.account)) && Number(line.dr) > 0);
}
/** the one refusal of this file, with its sentence and its code (each code has its own hint in the register) */
function ledgerRefusal(sentence, code) {
  return Object.assign(require('./books-period').refuse(sentence), { code });
}

/** the typed lines back when they pass; the refusal is thrown (the shape both doors want: `lines: await checkedLines(...)`) */
async function checkedLines(entity, settings, lines, held) {
  const refusal = await refuseUnregisteredTaxLines(entity, settings, lines, held);
  if (refusal) throw refusal;
  return lines;
}

/** the same check for a typed journal already built into its event: the held and adviser doors, at prepare and at approval (ACC-593) */
async function checkedEvent(entity, settings, event, held) {
  await checkedLines(entity, settings, event.lines, held);
  return event;
}

module.exports = { checkedEvent, TAX_LEDGER_UNREGISTERED, SAYS, taxRolesOf, taxLedgerKeysOf, refuseUnregisteredTaxLines, checkedLines };
