'use strict';
/**
 * lib/books-no-lines.js — A BILL WITH NO LINES IS NOT "ZERO": THE ONE CHECK AND THE ONE SENTENCE (ACC-NOLINES-1)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      problemOf(invoice, uses?) → null | { kind: 'no_lines' } | { kind: 'line_no_amount', at, name } · sentByOther(copy, entry) · isMine(copy, entry) → who issued it (the one side test, shared with counterBillVerdict) ·
 *           wordsOf(facts) → the one sentence for every case · verdict(ctx, invoice) → a queue verdict, or null when the bill has lines to judge
 * CALLED BY lib/books-hooks.js (classify, before any payment gap, return gap or total is judged; counterBillVerdict reads isMine) · tests/books-no-lines.test.cjs
 * CARD      14-accounting/books-health-to-do-outbox
 * FLOW      a chit's frozen invoice ──▶ problemOf (list missing or empty · a line with no AssAmt (the figure the books add up)) ──▶ wordsOf (mine: withdraw it and bill again, or record by hand · received: ask the sender,
 *           or reject and record by hand) ──▶ { kind: 'queue', why } (todo 'record', never posted, the same waiting row) ; null → the caller judges the lines as before
 * What this is NOT: a bill whose lines really add to 0 (a free bill: its lines carry AssAmt 0) has lines and a known total of 0, so it is judged, not queued here. A figure that is
 * missing is NAMED here, never read as 0 (a line with no AssAmt (the figure the books add up), a list that is not there).
 */
const { refWords } = require('./books-bill-ref');
const cbLog = require('./logger');

/* the figure a line must hold is the one the books add up: sumIntoRow_ (books-hooks.js) reads line.AssAmt. Given (0 allowed: a free line, or a tax-only line, is known) = an amount; missing = no amount.
   Every writer of a frozen invoice sets it on every line: lib/tax.js determine() item (AssAmt: assessable, the one writer for IN, AU, AE, every pack and the no-tax shop, in the till's browser build too). */
const AMOUNT_KEY = 'AssAmt';
const given = (value) => value !== undefined && value !== null && value !== '';

/** what the invoice's list is missing: no list or an empty one → no_lines; a line holding no figure at all → line_no_amount (the first, 1-based `at`); else null. `uses` (what a received bill is for, line by line): an ASSET line with no amount is left to the books' own question "What did … cost?" (ACC-207), which the owner can answer */
function problemOf(invoice, uses) {
  const list = invoice && invoice.ItemList;
  if (!Array.isArray(list) || !list.length) return { kind: 'no_lines' };
  const askedAsCost = (index) => !!(uses && Array.isArray(uses.lines) && uses.lines[index] && uses.lines[index].use === 'asset');
  const at = list.findIndex((line, index) => (!line || !given(line[AMOUNT_KEY])) && !askedAsCost(index));
  return at < 0 ? null : { kind: 'line_no_amount', at: at + 1, name: String((list[at] && (list[at].PrdDesc || list[at].PrdNm)) || '').trim() };
}

/** was this copy sent by a shop other than mine (a counter bill's buyer copy reads "sells" through tax-copy's counter rule, so who SENT it decides the side) */
function sentByOther(copy, entry) {
  const myId = entry && entry.me && entry.me.entity_id ? String(entry.me.entity_id) : null;
  return !!(myId && copy && copy.sender_entity_id && String(copy.sender_entity_id) !== myId);
}
/** did I issue it: the frozen copy says I sold (entry.sells) and another shop did not send it */
const isMine = (copy, entry) => !!(entry && entry.sells) && !sentByOther(copy, entry);

/** the invoice's stated total in words, or '' when it states none (read through the one money reader, never ValDtls by hand) */
function statedTotalWords(invoice, currency) {
  try {
    const total = require('./tax').moneyOf(invoice, currency || null).total;
    return Number.isFinite(Number(total)) && Number(total) > 0 ? require('./bill-privacy').money(require('./books-cashflow').toMinor(Number(total), currency), currency) : '';
  } catch (e) {
    cbLog.fellBack('books-no-lines: the stated total could not be read — the sentence says what is missing without it', e);
    return '';
  }
}

/**
 * wordsOf({ noun, ref, mine, problem, stated }) → the one sentence. `noun` Bill · Credit note · Debit note; `stated` the invoice's total in words ('' = none stated).
 * Mine (I am the sender): there is nobody to "ask"; the doors that work are withdrawing the bill (PUT /chits/:id/void, which reverses what it posted) and billing again with its items,
 * or recording the sale by hand in the Day book. Received: ask the sender to send it again with its lines, or reject it and record their bill by hand.
 */
function wordsOf(facts) {
  const { noun, ref, mine, problem, stated } = facts;
  const name = noun + ' ' + refWords(ref);
  const missing = problem.kind === 'no_lines'
    ? name + (mine ? ' has ' + (stated ? 'a total of ' + stated + ' but ' : '') + 'no lines, so nothing can be posted from it.' : ' carries no lines, so there is nothing to post.')
    : name + ' line ' + problem.at + (problem.name ? ' (' + problem.name + ')' : '') + ' carries no amount, so what the ' + noun.toLowerCase() + ' adds to is not known and nothing is posted.';
  const wayOut = mine
    ? ' Withdraw it and ' + (noun === 'Bill' ? 'bill it' : 'issue it') + ' again with its items, or record it by hand in the Day book.'
    : ' Ask the sender to send it again with its lines, or reject it and record their ' + noun.toLowerCase() + ' by hand.';
  return missing + wayOut;
}

const NOUNS = { invoice: 'Bill', credit_note: 'Credit note', debit_note: 'Debit note' };
/** the queue verdict for a bill with no lines (or a line with no figure), or null: ONE check for my own till bill, a counter bill I received, a supplier invoice and the two notes */
function verdict(ctx, invoice) {
  const problem = problemOf(invoice, ctx.input && ctx.input.uses);
  if (!problem) return null;
  const purpose = String(ctx.copy && ctx.copy.purpose || '');
  const noun = NOUNS[purpose] || 'Bill';
  return { kind: 'queue', why: wordsOf({ noun, ref: ctx.base && ctx.base.ref, mine: isMine(ctx.copy, ctx.entry), problem, stated: statedTotalWords(invoice, ctx.currency) }) };
}

module.exports = { problemOf, sentByOther, isMine, wordsOf, verdict };
