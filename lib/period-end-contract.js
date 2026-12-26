'use strict';
// CALLED BY lib/books-contract (the answer of GET /api/books/period-end)
// @stage-note [BOOKS · PERIOD] the keys of the Period end answer
// CARD  14-accounting/README
/**
 * lib/period-end-contract.js - every key of the Period end answer (lib/books-period-end), named and closed, so nothing else leaves by it. Its own file beside the books contract.
 * OWNS      PERIOD_MONTH
 * FLOW      lib/books-period-end answer ──▶ this shape (lib/books-contract) ──▶ the output allow-list
 * OWNER     cb-accounting (the route is signed by cb-api)
 * RISK      money (a read)
 */
const { object, array, text, maybeText } = require('./contract-kit');

const value = {}; /* a figure, a day or a null: the read that owns it decides its kind */
const keys = (names) => Object.fromEntries(names.map((name) => [name, value]));
const orNull = (names) => ({ type: ['object', 'null'], properties: keys(names), additionalProperties: false });

const STEP = object(['key', 'state', 'title'], { key: text, state: text, title: text, detail: text, action: orNull(['label', 'view', 'params']), blocked_why: maybeText }, true);
const PERIOD_MONTH = object(['month', 'label', 'from', 'to', 'state', 'entries', 'steps'], {
  month: text,
  label: text,
  from: text,
  to: text,
  state: text,
  entries: { type: 'integer' },
  bank: orNull(['state', 'words']),
  clear_up: orNull(['count', 'words']),
  tax: orNull(['state', 'due', 'words', 'span', 'submitted']),
  lock: orNull(['state', 'at', 'by', 'may', 'why', 'closed_without_statement', 'statement_added_after']),
  next: maybeText,
  steps: array(STEP),
  note: orNull(['words', 'by', 'at'])
}, true);

module.exports = { PERIOD_MONTH };
