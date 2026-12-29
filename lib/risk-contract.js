'use strict';
// CALLED BY lib/books-contract (the answer of GET /api/books/risk)
// @stage-note [BOOKS · RISK] the keys of the risk answer
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/risk-contract.js - every key of the Risk & Compliance answer (lib/risk-view), named and closed, so nothing else leaves by it. Its own file beside the books contract.
 * OWNS      RISK_SUMMARY · RISK_KIND
 * FLOW      lib/risk-view answer ──▶ these shapes (lib/books-contract) ──▶ the output allow-list
 * OWNER     cb-compliance (the route is signed by cb-api)
 * RISK      money (a read)
 */
const { object, array, text } = require('./contract-kit');

const value = {}; /* a figure, a day or a null: the read that owns it decides its kind */
const keys = (names) => Object.fromEntries(names.map((name) => [name, value]));
/** a group or a named item of a kind */
const RISK_POINT = object(['key', 'rule'], keys(['key', 'rule', 'words', 'who', 'count', 'amount_minor', 'date', 'screen', 'form', 'label', 'period', 'days_late', 'late']), true);
const RISK_SUMMARY = object(['next_date', 'next', 'short', 'below_zero_now', 'not_counted', 'complete', 'accepted'], {
  next_date: value,
  next: { type: ['object', 'null'], properties: keys(['date', 'what', 'form', 'label', 'period', 'days_left']), additionalProperties: false },
  short: { type: ['object', 'null'], properties: keys(['minor', 'date', 'window_days']), additionalProperties: false },
  below_zero_now: { type: 'boolean' },
  not_counted: array(text),
  complete: { type: 'boolean' },
  accepted: value
}, true);
/** one row of the compliance list */
const REGISTER_ROW = object(['key', 'check', 'what', 'state', 'coming'], Object.assign(keys(['key', 'check', 'what', 'period', 'period_key', 'due', 'state', 'coming', 'days', 'count', 'valid_until', 'earlier_at', 'days_left', 'paper', 'screen', 'earlier', 'earlier_until', 'other']), {
  proof: { type: ['object', 'null'], properties: keys(['what', 'at', 'by']), additionalProperties: false }
}), true);
const RISK_KIND = object(['key', 'label', 'state', 'checks', 'groups', 'items'], {
  key: text,
  label: text,
  state: text,
  checks: array(object(['key', 'state'], { key: text, state: text }, true)),
  groups: array(RISK_POINT),
  items: array(RISK_POINT),
  amount_minor: value,
  late_count: value,
  not_counted: array(text),
  register: array(REGISTER_ROW),
  bank: object(['state', 'lines'], { state: text, signed_off: value, words: value, lines: array(object(['currency'], keys(['currency', 'unexplained_minor', 'to', 'why', 'later_statement']), true)) }, true),
  counts: object(['in_order', 'not_in_order', 'not_looked'], keys(['in_order', 'not_in_order', 'not_looked']), true),
  more_older: { type: 'boolean' }
}, true);

module.exports = { RISK_SUMMARY, RISK_KIND, RISK_POINT };
