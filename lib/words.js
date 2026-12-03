/* ADOPTED from chitbridge-engines v1.111.6 · words · sha256 ba632cadb10fac72414dc7d61105c1b52e71d72b63aee3b20dd8012157761cbd — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/words.js — how words name a document: by its printed number, else in words, never by its internal id; edited ONLY here in chitbridge-engines, every platform adopts a released version */
/*
 * OWNER     cb-accounting
 * RISK      wording
 * OWNS      docWords (a document named "Bill N" or "A bill without a number dated D"), payWords (a payment named by its date) and idShaped (is this text an internal id, not a number a person reads)
 * CALLED BY receivables.js (the refusals of check()); api lib billWords (#1607) is the same rule. Kept out of receivables.js so that file stays within its size baseline.
 * FLOW      a document row ──▶ idShaped(number) ──▶ the number, or words with the date; never row.id
 * CARD      14-accounting/README
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note FIN-16 + Athi 1 Dec 2026 "no ids in words". Pure: no clock, no host.
  /** an internal id, not a number a person reads: a uuid, or a long run of hex/underscore/dash with a digit and no space */
  function idShaped(text) {
    var t = String(text == null ? '' : text).trim();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t) || (t.length >= 16 && /^[A-Za-z0-9_-]+$/.test(t) && /\d/.test(t));
  }
  /** the number a person reads on a document: its printed number, or '' when it has none, equals the id or is itself id-shaped */
  function printedNumber(doc) {
    var number = doc && doc.number != null ? String(doc.number).trim() : '';
    return number && number !== String(doc.id) && !idShaped(number) ? number : '';
  }
  /** " dated D" when the document carries a plain date, else '' */
  function datedWords(doc) {
    var date = doc ? String(doc.date || '') : '';
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? ' dated ' + date : '';
  }
  /** the ONE way words name a document that may carry no printed number: "Bill N", or "A bill without a number dated D" — never its id (FIN-16; api #1607 billWords is the same rule) */
  function docWords(what, doc) {
    var shown = printedNumber(doc);
    return shown ? what + ' ' + shown : 'A ' + what.toLowerCase() + ' without a number' + datedWords(doc);
  }
  /** a payment named in words: its date, never its id */
  function payWords(payment) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(payment && payment.date)) ? 'the payment of ' + payment.date : 'the payment';
  }

  var EXPORTS = { idShaped: idShaped, docWords: docWords, payWords: payWords };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBWords (loaded before receivables.js). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBWords = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
