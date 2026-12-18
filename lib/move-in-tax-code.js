// @stage tested
// @stage-note [BOOKS · MOVE IN · TAX CODE] the tax code a source line carried is read through the pack's table and stamped on the journal line.
'use strict';
/**
 * lib/move-in-tax-code.js — THE TAX CODE OF A MOVED-IN JOURNAL LINE (REQ-MOVEIN-TAX-CODE-2026-12-17).
 * OWNS      stampOf(map, source, raw, ledger, line) → { stamp } (tax_code + rate for the line) | { code, why } (an unknown code on a purchase line: the hold) | {} (nothing to stamp) · the id words
 * CALLED BY lib/move-in-ledger.js readLines (one call per journal line), which carries the stamp to the posting
 * FLOW      their code name ──▶ the PACK's table (map.supplyKindFor, refined by map.codeKindFor when the pack has it) ──▶ one of our ids ──▶ tax_code on the line (+ rate 0 on a role-less expense line)
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-connect
 * RISK      money
 * ⭐ NO CODE TABLE HERE AND NO COUNTRY WORD: the table is the pack's (reg-au-movein), read through the map the importer was handed. An unknown name is HELD and asked, never guessed.
 *   The id of a code is stored as `journal_line.tax_code`; `tax_rate '0'` rides only on a role-less EXPENSE line with a no-GST kind (the zero readers and the G11 reader read it), never on income (G3/G4 would move).
 */
const NOT_REPORTED = 'not_reported'; /* the pack's `null`: "no GST and not reported" (BAS excluded, out of scope, GST on imports) until the pack tells the two apart (codeKindFor) */
const ZERO_RATE_IDS = ['gst_free', 'input_taxed'];
const blank = (raw) => String(raw == null ? '' : raw).trim() === '';

/** the id of a code name by the pack: our supply-kind id, the pack's finer id, NOT_REPORTED, or undefined for a name the pack does not know */
function kindIdOf(map, source, raw) {
  if (!map || typeof map.supplyKindFor !== 'function') return undefined;
  const kind = map.supplyKindFor(source, raw);
  if (kind === undefined) return undefined;
  const finer = typeof map.codeKindFor === 'function' ? map.codeKindFor(source, raw) : null;
  return typeof finer === 'string' && finer ? finer : kind === null ? NOT_REPORTED : kind.id;
}

/** a role-less expense ledger: the line the G11 reading counts or asks about */
const isPurchaseLine = (ledger) => !!ledger && !ledger.role && ledger.nature === 'expense';

/** an unknown name on a purchase line: the journal is held, said in words (code tax_code), never guessed */
const holdOf = (raw, line) => ({ code: 'tax_code', why: 'Line ' + line + ': the tax code "' + String(raw).trim() + '" is not one the pack knows for this source. Add it to the pack table, or export the report again with the codes it knows.' });

/** what one line's code cell becomes: a stamp, a hold { code, why } (unknown name on a purchase line), or nothing (blank cell, or an unknown name on a bank, tax, income or control line) */
function stampOf(map, source, raw, ledger, line) {
  if (blank(raw)) return {};
  const id = kindIdOf(map, source, String(raw).trim());
  if (id === undefined) return isPurchaseLine(ledger) ? holdOf(raw, line) : {};
  const zero = ZERO_RATE_IDS.includes(id) && isPurchaseLine(ledger);
  return { stamp: Object.assign({ tax_code: id }, zero ? { rate: 0 } : {}) };
}

/** the id of a chart account's DEFAULT tax code when it is one the BAS does not report (BAS excluded, out of scope), else null: kept on the ledger as source_tax_code (b951), the same words as journal_line.tax_code */
function unreportedIdOf(map, source, raw) {
  if (blank(raw)) return null;
  const id = kindIdOf(map, source, String(raw).trim());
  return require('./books-movedin-tax').UNREPORTED_IDS.includes(id) ? id : null;
}

module.exports = { stampOf, unreportedIdOf, NOT_REPORTED, ZERO_RATE_IDS };
