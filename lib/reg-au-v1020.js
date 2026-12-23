/* ADOPTED from chitbridge-engines v1.174.0 · reg-au-v1020 · sha256 9da2640556e455e49a1f6c3bc7d06b8ebd2155d38edd5e545a09ed0066a486ae — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1020.js — Australia's pack 1.0.20 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.20 changes in 1.0.19: returns.basis, narrowing rule R9 (cash basis). A credit note on a SALE that was paid IN FULL before the note is a decreasing adjustment of the period in which the note is held, so the sale is no longer held; part-paid, unpaid, purchase and any other case stay held exactly as 1.0.6 held them.
 * CALLED BY reg-au.js (overlay → the 1.0.19 pack); read by gst-returns.returnFor through returns.basis.read, by the api's cash read through attribute and pending
 * FLOW      host documents + allocations ──▶ released_() decides per document ──▶ the 1.0.19 basis functions, unchanged, on the copy; 1.0.0 to 1.0.19 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.20 (23 Dec 2026, au-super12-1223, owner yes 23 Dec 2026): pure, no clock. Law as quoted by cb-country (ledger 23 Dec 2026, AU-RULES-UNSURE-2026-11-28 section 1); the BAS label of the decrease is UNCONFIRMED (the ATO pages answered 403) and is NOT moved here.
  var PAYER_KINDS = Object.freeze(['payment', 'receipt']);
  /** R9a: the narrowing, as data. status 'read' = the statute text as quoted by cb-country from legislation.gov.au; the builder did not re-read it. */
  var R9A = Object.freeze({
    status: 'read',
    cite: 'GST Act 1999 s 19-10(2)(b) (a change to the previously agreed consideration is an adjustment event), s 19-55 (a decreasing adjustment when the corrected GST amount is less), s 29-20(1) (attributable to the tax period in which you become aware of the adjustment), s 29-20(3) (with no adjustment note held: the first period lodged while holding it), s 29-75(1) (named by cb-country, wording not quoted here); as quoted by cb-country, 28 Nov and 23 Dec 2026',
    rule: 'cash basis, a SALE paid in full before the credit note: the note is a decreasing adjustment of the period in which it is held, the sale is attributed as if the note did not exist; part-paid, unpaid and purchases stay held',
    bas_label: 'UNCONFIRMED: the ATO search excerpt (How to make adjustments) says decreasing adjustments are reported at 1B; the page itself was not read (HTTP 403). The pack still lands the reversing tax line in 1A as before (net 1A minus 1B is the same); no label is moved in 1.0.20.'
  });
  var CREDIT_NOTE_WORDS = 'A credit note or refund is on this document and the sale was not paid in full before it (or it is a purchase, or the note date or the total is missing, or something other than a payment or receipt was applied). How it counts on the cash basis, and the BAS box it goes at, is not confirmed yet (ATO adjustments page not read), so the document is not counted.';
  /** a day text 'YYYY-MM-DD' or null */
  function day_(value) {
    var text = String(value == null ? '' : value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
  }
  /** the sum of the payments dated on or before a day (the same reading as reg-au-v106 paidBy_, which a byte pin keeps from being exported: tests/au-v106-byte-pin) */
  function paidBy_(payments, day) {
    var sum = 0;
    payments.forEach(function (item) { if (day_(item.on) && day_(item.on) <= day) sum += Number(item.amount_minor || 0); });
    return sum;
  }
  /**
   * released_(doc, allocs): true when the document is a SALE held only as 'credit_note' (or not held at all: the notes make the hold), every note carries its own date, every allocation names its kind (payment, receipt or credit_note, none reversed),
   * and the payments dated on or before the FIRST note add up to the sale's total exactly. The test names the note's date, never the period read, so one document reads the same in every period.
   */
  function released_(doc, allocs) {
    if (!doc || (doc.held && doc.held !== 'credit_note') || doc.kind !== 'sale' || !Array.isArray(doc.notes) || !doc.notes.length || !Number.isSafeInteger(doc.gross_minor) || !(doc.gross_minor > 0)) return false;
    var days = doc.notes.map(function (note) { return day_(note && note.date); });
    if (days.some(function (day) { return !day; })) return false;
    var payments = [];
    for (var at = 0; at < allocs.length; at++) {
      var item = allocs[at];
      if (item.reversed) return false;
      if (PAYER_KINDS.indexOf(item.kind) >= 0) payments.push(item); else if (item.kind !== 'credit_note') return false;
    }
    return paidBy_(payments, days.slice().sort()[0]) === doc.gross_minor;
  }
  /** the rows that take a HELD document's credit notes back out of the period: each note's own posted lines (the host hands the ones posted inside the period, as it does for doc.posted), reversed */
  function heldNoteRows_(documents) {
    var rows = [];
    (documents || []).forEach(function (doc) {
      if (!doc || doc.held !== 'credit_note' || !Array.isArray(doc.notes)) return;
      doc.notes.forEach(function (note) {
        ((note && note.posted) || []).forEach(function (line) { var row = { role: line.role, dr_minor: Number(line.cr_minor || 0), cr_minor: Number(line.dr_minor || 0), for: line.for }; if (line.code != null) row.code = String(line.code); rows.push(row); });
      });
    });
    return rows;
  }
  /** prepared_(given) → { documents, allocations }: a document that carries notes and is not released is HELD as 'credit_note' even with no allocation row (the hold fires from the notes themselves); a released one loses its held flag and its credit-note allocations; everything else is the same object (a copy only when something changes) */
  function prepared_(given) {
    var documents = given && given.documents, allocations = (given && given.allocations) || [];
    if (!Array.isArray(documents)) return { documents: documents, allocations: given && given.allocations };
    var byDoc = {}, free = {}, any = false;
    allocations.forEach(function (item) { if (item && item.doc != null) (byDoc[item.doc] = byDoc[item.doc] || []).push(item); });
    var next = documents.map(function (doc) {
      if (!doc) return doc;
      if (!released_(doc, byDoc[doc.ref] || [])) {
        if (!doc.held && Array.isArray(doc.notes) && doc.notes.length) { any = true; return Object.assign({}, doc, { held: 'credit_note' }); }
        return doc;
      }
      any = true; free[doc.ref] = true;
      var copy = Object.assign({}, doc); delete copy.held;
      return copy;
    });
    if (!any) return { documents: documents, allocations: given.allocations };
    return { documents: next, allocations: allocations.filter(function (item) { return !(item && free[item.doc] && item.kind === 'credit_note'); }) };
  }
  /** the 1.0.19 basis with attribute, pending and read asking released_() first; every other member is the 1.0.19 one, rules gain R9a and held.credit_note its narrower words */
  function narrowedBasis(basis) {
    var through = function (given) { return Object.assign({}, given, prepared_(given)); };
    var only = function (rows, code) { return code == null ? rows : rows.filter(function (row) { return String(row.code) === String(code); }); };
    var held = Object.freeze(Object.assign({}, basis.held, { credit_note: Object.freeze(Object.assign({}, basis.held.credit_note, { words: CREDIT_NOTE_WORDS })) }));
    return Object.freeze(Object.assign({}, basis, {
      attribute: function (input) {
        var given = through(input || {}), out = basis.attribute(given);
        if (out && out.ok && out.mode === 'cash') out.note_rows = heldNoteRows_(given.documents);
        return out;
      },
      pending: function (input) { return basis.pending(through(input || {})); },
      merge: function (movements, documents, result, onlyCode) {
        var rows = basis.merge(movements, documents, result, onlyCode);
        return result && result.mode === 'cash' && result.note_rows ? rows.concat(only(result.note_rows, onlyCode)) : rows;
      },
      read: function (movements, given) {
        if (!given || !Array.isArray(given.documents)) return basis.read(movements, given);
        var prepared = through(given), out = basis.read(movements, prepared);
        if (out && out.ok && out.answer && out.answer.tax_basis === 'cash') out.rows = out.rows.concat(only(heldNoteRows_(prepared.documents), given.only_code));
        return out;
      },
      rules: Object.freeze(Object.assign({}, basis.rules, { R9a: R9A })),
      held: held,
      status: basis.status + '; R9a (a credit note on a sale paid in full) read from cb-country\'s quotes, its BAS label UNCONFIRMED'
    }));
  }
  /** overlay(pack1019) → { returns }: returns.basis narrowed as above; nothing else changes */
  function overlay(pack1019) {
    return { returns: Object.freeze(Object.assign({}, pack1019.returns, { basis: narrowedBasis(pack1019.returns.basis) })) };
  }
  var EXPORTS = { overlay: overlay, R9A: R9A };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1020 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1020 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
