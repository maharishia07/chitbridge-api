'use strict';
/**
 * lib/books-pay-held.js — THE HELD PART OF A PAYMENT PROPOSAL, SAID ONCE (payhold-1224; the owner, 24 Dec 2026: "a dispute holds the bill from payment")
 * OWNER     cb-finance
 * RISK      money (the figure a Pay sheet offers, and whether a payment above it is asked about before it becomes an advance)
 * OWNS      askedFor(question, held) → which of W1/W2 may ask · partOf(proposal, currency, direction) → (direction 'out' only; a receipt answers payable_minor null and held null) { payable_minor, held } · heldFor(question, prop) · nothingPayableWords · openWords
 * CALLED BY lib/books.js proposeFor (the answer's two keys), openFor (W1/W2 compare with the bills NOT held), overpaymentWarnings and excessWarning (the dispute is named in the question)
 * FLOW      proposal rows (the engine's one `disputed` flag, fed by books-rail-held for a bill we owe) ──> the rows not held summed = payable now · the held rows summed and named = held
 * CARD      16-finance/README
 * Nothing here decides what is held: it reads the rows books.proposeFor built. A row with no number on the paper is counted and not named.
 */
const moneyOps = require('./books-money-ops');
const { money } = require('./books-payment-advice');

/** bill numbers as words: 'S-C12' · 'S-C12 and S-C14' · 'S-C12, S-C14 and S-C15'; '' when none has a number */
function numbersWords(bills) {
  const numbers = bills.map((bill) => bill.bill_no).filter(Boolean);
  return numbers.length < 2 ? numbers.join('') : numbers.slice(0, -1).join(', ') + ' and ' + numbers[numbers.length - 1];
}

/** 'A$880.00 is held by a dispute on S-C12' (no bill number on the paper: 'A$880.00 is held by a dispute') */
function heldSaid(minor, bills, currency) {
  const numbers = numbersWords(bills);
  return money(minor, currency) + ' is held by a dispute' + (numbers ? ' on ' + numbers : '');
}

/** the rows' open amounts added up in the proposal's one currency, through the books' by-currency total (0 when there are no rows) */
function openOf(rows, currency) {
  const total = moneyOps.totalsByCurrency(rows, (row) => row.open_minor, () => currency, (row) => row.against_ref).by_currency[0];
  return total ? total.minor : 0;
}

/**
 * the two figures a proposal says about a hold → { payable_minor: the open of the bills NOT held (what a payment may settle now),
 * held: null | { minor, bills: [{ against_ref, bill_no, open_minor }], said, words } } — `words` is the line a Pay sheet shows under the amount
 */
function partOf(proposal, currency, direction) {
  if (direction !== 'out') return { payable_minor: null, held: null }; /* the owner's line covers a bill WE OWE: a receipt is judged as before (books.openFor falls back to open_minor) */
  const heldRows = proposal.filter((row) => row.disputed && moneyOps.signMinor(row.open_minor) === 1);
  const payable_minor = openOf(proposal.filter((row) => !row.disputed), currency);
  if (!heldRows.length) return { payable_minor, held: null };
  const minor = openOf(heldRows, currency);
  const bills = heldRows.map((row) => ({ against_ref: row.against_ref, bill_no: row.bill_no, open_minor: row.open_minor }));
  const said = heldSaid(minor, bills, currency);
  return { payable_minor, held: { minor, bills, said, words: said + ' and is not offered' } };
}

/** the hold a W1/W2 question names: the proposal's, for the Pay sheet's own request only (question.sheet, set by routes/books.js: every other caller is judged as before), and not when the payment names its own bills (then the question is about those bills only) */
function heldFor(question, prop) {
  const named = Array.isArray(question.allocations) && question.allocations.length > 0;
  return named || question.sheet !== true ? null : prop.held || null;
}

/**
 * which of W1 and W2 a payment is asked → { nothing: W1 may ask, excess: W2 may ask, kept: the payer chose 'none' (an advance, or a cheque) }.
 * Before: W1 only when bills are meant (a list, or 'oldest_first'), W2 not for 'none'. With a hold, 'none' from the Pay sheet (question.sheet, set by routes/books.js only) is asked both, so
 * money that matches a held bill never becomes an advance without a question (the coordinator's default, 25 Dec 2026; the owner's ruling is asked for).
 */
function askedFor(question, held) {
  const kept = question.allocate === 'none';
  const named = Array.isArray(question.allocations) && question.allocations.length > 0;
  const hold = !!held && question.sheet === true; /* the Pay sheet's own request only (heldFor answers null for every other caller, the flag is read again here so the rule stands on its own): whatever was chosen, 'none', a cheque, or nothing at all as a bank line may send */
  return { nothing: hold || named || question.allocate === 'oldest_first', excess: hold || !kept, kept };
}

/** W1 when every open bill is held: 'Nothing is payable to Quillfield Studio now: A$880.00 is held by a dispute on S-C12.' */
function nothingPayableWords(held, direction, partyName) {
  return 'Nothing is payable ' + (direction === 'out' ? 'to ' : 'by ') + partyName + ' now: ' + held.said + '.';
}

/** W2's "the A$1,100.00 open": with a hold it is 'the A$1,100.00 payable now (A$1,100.00 is held by a dispute on W-C12)' */
function openWords(open_minor, currency, held) {
  return 'the ' + money(open_minor, currency) + (held ? ' payable now (' + held.said + ')' : ' open');
}

module.exports = { partOf, heldFor, askedFor, nothingPayableWords, openWords };
