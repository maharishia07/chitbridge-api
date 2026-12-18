'use strict';
/**
 * @stage tested
 * lib/books-statement-read.js — GET /api/books/party/:id/statement in steps: the engine's statement, each entry's source, the payment advice, the lines
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      readStatement(handle, entity, id, from, to) → the party's statement (null for a party this shop does not know) · the sources read · the advice reader
 * CALLED BY routes/books.js (GET /party/:id/statement)
 * FLOW      B.knownParty → B.partyStatement → sourcesOf → namesOf → adviceReader → statementLine.lineOf per row → { roles, code, opening_minor, closing_minor, lines, payee keys }
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * Lifted out of routes/books.js verbatim (the statements, their order and their text are unchanged); the route keeps the gates, the 404s and the answer's keys.
 */
const BooksLib = require('./books');
const Store = require('./books-store');
const booksEngines = require('./books-engines');
const statementLine = require('./books-statement-line');

/** a statement line's payment id (a `pay:` source), or null */
const payIdOf = (entry) => (/^pay:/.test(String(entry.source_ref || '')) ? String(entry.source_ref).slice(4) : null);

/** the entries' own rows (by id) and where each came from (its bill, how it was paid, the counter, who rang it) */
async function sourcesOf(handle, entity, id, from, to) {
  const meta = new Map((await Store.ledgerLines(handle, entity, from, to, id)).map((item) => [String(item.entry_id), item]));
  /* where each entry came from (its bill, how it was paid, the counter, who rang it) - the same `source` the day book and a ledger carry, so a party's own ledger reads like theirs */
  const lookup = new Map();
  (await Store.entryLines(handle, entity, from, to, null, id)).forEach((item) => {
    if (!lookup.has(String(item.entry_id))) lookup.set(String(item.entry_id), item);
  });
  return { meta, lookup };
}

/** the advice of a payment (its chit, state and when shared): one read of the columns and one of where the chits stand on my copy, only once b285 is in */
async function adviceReader(handle, entity, stated, meta) {
  /* M30: the advice columns of the payments on this statement (one read) and where their chits stand on my copy (one read) — only once b285 is in */
  const payIds = stated.rows.map((item) => payIdOf(meta.get(String(item.entry_id)) || {})).filter(Boolean);
  const advReady = payIds.length ? await Store.adviceReady(handle, entity) : false;
  const adviceByPayment = new Map(advReady ? (await Store.paymentsAdvice(handle, entity, payIds)).map((x) => [String(x.payment_id), x]) : []);
  const advChits = Array.from(adviceByPayment.values())
    .map((x) => x.advice_chit_id)
    .filter(Boolean);
  const advCs = advChits.length ? await Store.adviceStates(handle, entity, advChits) : {};
  const adviceOf = (pid) => {
    const x = adviceByPayment.get(String(pid)) || {};
    return {
      chit_id: x.advice_chit_id || null,
      state: BooksLib.adviceState(x, x.advice_chit_id ? advCs[x.advice_chit_id] : null),
      shared_at: x.advice_shared_at ? new Date(x.advice_shared_at).toISOString() : null
    };
  };
  return adviceOf;
}

/** the party's statement: the engine's one assembler, the sources, the payment lines' unapplied part and advice, and the payee memos beside the lines */
async function readStatement(handle, entity, id, from, to) {
  if (!(await BooksLib.knownParty(handle, entity, id))) return null;
  const stated = await BooksLib.partyStatement(handle, entity, id, null, from, to); /* RC12: the one assembler */
  const { meta, lookup } = await sourcesOf(handle, entity, id, from, to);
  const said = await require('./books-narration').namesOf(handle, entity, stated.rows.map((item) => item.narration)); /* R8 #18: words, never an id */ const anyPay = stated.rows.some((item) => payIdOf(meta.get(String(item.entry_id)) || {}));
  const byRef = anyPay ? booksEngines.receivables().outstanding(await BooksLib.partyItems(handle, entity, id, null)).by_ref : null;
  const adviceOf = await adviceReader(handle, entity, stated, meta);
  return {
    roles: await Store.partyOn(handle, entity, id),
    code: stated.code,
    opening_minor: stated.opening_minor,
    closing_minor: stated.closing_minor,
    lines: stated.rows.map((item) => statementLine.lineOf(item, { meta, byRef, lookup, said, adviceOf, payIdOf })), ...(await require('./payee-memo').statementKeys(handle, entity, id, from, to)) /* FIN-128: the payee memos, beside the lines, no money moved */
  };
}

module.exports = { readStatement };
