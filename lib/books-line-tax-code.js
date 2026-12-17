// @stage tested
// @stage-note [BOOKS · TAX CODE ON A LINE] the tax code a caller names for the lines of one posting is put on the journal lines the store writes.
'use strict';
/**
 * lib/books-line-tax-code.js — THE TAX CODE OF A POSTED LINE (REQ-MOVEIN-TAX-CODE-2026-12-17, b945 journal_line.tax_code).
 * OWNS      within(codes, run) → run() with those codes named for the posting it makes · stamp(lines) → the lines, each with `tax_code` when the codes name one for it · readyFor(lines) → stamps, says whether b945's column is there · FORMAT
 * CALLED BY lib/move-in-ledger.js postJournal (within) · lib/books-store.js insertLines (readyFor, the ONE writer of journal_line)
 * FLOW      within([{ code, dr_minor, cr_minor, tax_code }], post) ──▶ the store, writing one entry's lines, matches each code to the line of the same ledger code and amounts (each used once) ──▶ line.tax_code ──▶ the INSERT, once the column exists
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * OWNER     cb-accounting
 * RISK      money
 * A side channel because the posting engine passes a line's `rate` only (an engine change would be a release of chitbridge-engines): nothing here changes a figure or reads a tax rule. A code that does not look like a code is dropped, never stored. Outside `within` nothing is stamped.
 */
const { AsyncLocalStorage } = require('async_hooks');
const named = new AsyncLocalStorage();
const FORMAT = /^[A-Za-z0-9_.:-]{1,32}$/;
const sameAmounts = (line, item) => Number(line.dr_minor) === Number(item.dr_minor) && Number(line.cr_minor) === Number(item.cr_minor);

/** run `run` with the tax codes of the lines it will post: [{ code (the ledger's), dr_minor, cr_minor, tax_code }] */
const within = (codes, run) => named.run(Array.isArray(codes) ? codes : [], run);

/** the lines with the named tax codes put on (in place; each named line used once, in order); outside `within`, or with no codes named, the lines are untouched */
function stamp(lines) {
  const codes = (named.getStore() || []).filter((item) => FORMAT.test(String(item.tax_code || '')));
  const used = new Set();
  codes.forEach((item) => {
    const index = lines.findIndex((line, at) => !used.has(at) && !line.tax_code && String(line.code) === String(item.code) && sameAmounts(line, item));
    if (index < 0) return;
    used.add(index);
    lines[index].tax_code = String(item.tax_code);
  });
  return lines;
}

/** the store's one call: put the named codes on the lines, and say whether b945 has run (Athi runs the SQL by hand): the column is written only once it is there — lib/schema's cached hasColumn */
async function readyFor(lines) {
  stamp(lines);
  return require('./schema').hasColumn('journal_line', 'tax_code');
}

/** the codes named for the posting being made right now (a read for a test or a log; [] outside `within`) */
const current = () => named.getStore() || [];

module.exports = { within, stamp, readyFor, current, FORMAT };
