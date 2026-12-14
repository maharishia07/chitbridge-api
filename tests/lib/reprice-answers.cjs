'use strict';
/**
 * tests/lib/reprice-answers.cjs — ACC-323: the chits area world's proof for POST /api/chits/:chit_id/reprice (lib of tests/api-problem-chits.test.cjs; kept apart so that file does not grow).
 * OWNS     the issued-bill scenarios (preview and apply answer 409 INVOICE_MONEY_LOCKED, apply never reaches amend.record) and the check over the recorded answers:
 *          the 200 worlds (reprice-previewed, reprice-applied) hold a catalogue row with columns the shop's answer must not show (sku, their_ref, synonyms); the rows are built from named
 *          fields only (lib/reprice priceVerdict / willPriceRow), so each row's keys are checked against that list and the canary values are searched in the whole answer
 * CALLED BY tests/api-problem-chits.test.cjs (scenarios + check)
 * FLOW     scenarios(X, C, answeringAll, COPY_ROW) → the two X rows · check(recording, check, C) → the cases
 * CARD     01-rail-core-the-chit/amend-reprice-costs
 */
const ROW_KEYS = ['line_id', 'particulars', 'quantity', 'unit', 'price', 'reason', 'to', 'matched', 'currency', 'structure', 'tier', 'matched_by_spelling', 'replaces_stated_price'];
const CANARIES = ['their_ref', 'synonyms', 'chawal', '"sku"', '"R1"', 'erp'];
/** an issued bill: the books hold an entry for it (the one reader, lib/invoice-issued, answers it from this row) */
const ISSUED = { has_invoice: true, frozen_at: null, document: null, deal_type: null, purpose: 'invoice', posted: true };

/** the issued-bill scenarios: the same copy row, plus the issued facts the door's reader asks for */
function scenarios(X, C, answeringAll, COPY_ROW) {
  const issuedWorld = () => ({ sqlRows: answeringAll([[/SELECT 1 FROM chit_header/, [COPY_ROW]], [/AS has_invoice/, [ISSUED]]]) });
  return [
    X('reprice-issued-preview', 'POST ' + C + '/:chit_id/reprice', 409, { body: { preview: true }, setup: issuedWorld() }),
    X('reprice-issued-apply', 'POST ' + C + '/:chit_id/reprice', 409, { body: {}, setup: issuedWorld(), patch: { amend: { record: async () => { throw new Error('an issued bill must never reach amend.record'); } } } })
  ];
}

/** the cases over the recorded answers of the reprice scenarios */
function check(recording, ok, C) {
  const route = 'POST ' + C + '/:chit_id/reprice';
  ['reprice-previewed', 'reprice-applied'].forEach((id) => {
    const one = recording[route + '|' + id] || {};
    const body = one.body || {};
    const rows = [].concat(body.will_price || [], body.needs_price || [], Array.isArray(body.unchanged) ? body.unchanged : []);
    ok(id + ': 200, with at least one row to look inside', one.status === 200 && rows.length >= 1, { status: one.status, rows: rows.length });
    ok(id + ': no catalogue column the shop should not see (' + CANARIES.join(' · ') + ') is in the answer', CANARIES.every((word) => !JSON.stringify(body).includes(word)), body);
    ok(id + ': every row holds only the named fields', rows.every((row) => Object.keys(row).every((key) => ROW_KEYS.includes(key))), rows.map((row) => Object.keys(row)));
  });
  ['reprice-issued-preview', 'reprice-issued-apply'].forEach((id) => {
    const one = recording[route + '|' + id] || {};
    const said = String((one.body && (one.body.detail || one.body.message)) || '');
    ok(id + ': an issued bill answers 409 INVOICE_MONEY_LOCKED in the registered words', one.status === 409 && one.body.code === 'INVOICE_MONEY_LOCKED' && /already invoiced/.test(said) && /credit or debit note/.test(said), one.body);
  });
}

module.exports = { scenarios, check, ROW_KEYS, CANARIES };
