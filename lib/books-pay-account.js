'use strict';
/**
 * lib/books-pay-account.js — the ledger a payment settles in (BANK-SECOND-ACCOUNT-1, P1 money, 22 Dec 2026).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      settledIn(handle, entity, payment) → (own shop · a ledger · active · a CASH OR BANK ledger by cash-roles.isCashOrBankLedger, the one test: a refund is a manual journal the engine's own check never sees) → the code of the shop's own cash or bank ledger a payment NAMES (or null: the pack's mode role, as before) · refuseForeign(payment, fxPaid) · sameAccount(handle, entity, sent, first) → whether a replay names the same ledger · bankEndOf(x, body, key, modeOf) → where money on a bank line moves: a bank, card or UPI account, never cash (FIN-222)
 * CALLED BY lib/books.js recordPayment (the one writer) · lib/books-event-guard.js changedBody (the replay compare) · lib/books-manual.js endOf · lib/books-bank-return.js and lib/books-bank-sale.js (bankEndOf)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * FLOW      POST /payments { account } ──▶ settledIn (own shop · a ledger, not a group · active · a cash or bank ledger, never Suspense · the payment's currency) ──▶ books_payment.account_code ──▶ the engine's settle_ over cashBank_ (the cash or bank GROUP is the engine's check)
 * ⭐ A payment that names an account is NEVER posted to the main bank by a fallback: when the column that stores the account is not there yet, or the account is not a fit, the answer is a refusal in words with a code.
 * Money: no amount is read or written here; the currency is the payment's own.
 */
const schema = require('./schema');
const store = require('./books-store');
const { isCashOrBankLedger, isBankLedger } = require('./cash-roles');

const CODE_SHAPE = /^[A-Za-z0-9._-]{1,20}$/;
const upper = (value) => String(value || '').toUpperCase();
/** a refusal in words with its register code (422 through books-contract refusedAs) */
const refuse_ = (words, code) => Object.assign(new Error(words), { code, refused: true });
/** is the account column there (cached by schema)? */
const columnReady = () => schema.hasColumn('books_payment', 'account_code');
/** the shop's chart rows (one read) */
const chartOf = (handle, entity) => store.accounts(handle, entity);

/** the named account is an active cash or bank ledger of the shop, in the payment's currency, or a refusal in words (BANK_ACCOUNT_INVALID) */
function mustFit(chart, account, code, payment) {
  if (!account || account.is_group || account.active === false) throw refuse_('Account ' + code.slice(0, 20) + ' is not an active ledger of this shop, so the payment was not kept. Pick the bank or cash account it belongs to.', 'BANK_ACCOUNT_INVALID');
  if (!isCashOrBankLedger(chart, account)) throw refuse_('Account ' + code + ' (' + String(account.name || '').slice(0, 60) + ') is not a cash or bank account, so money cannot be paid or received through it. Nothing was saved. Pick the bank or cash account it belongs to.', 'BANK_ACCOUNT_INVALID');
  if (account.currency && upper(account.currency) !== upper(payment.currency)) throw refuse_('Account ' + code + ' is kept in ' + upper(account.currency) + ' and this payment is in ' + upper(payment.currency) + '. Nothing was saved.', 'BANK_ACCOUNT_INVALID');
}
/**
 * the ledger code a payment names, checked; null when it names none. Refuses (BANK_ACCOUNT_INVALID) a code that is not the shop's own ledger, is a group, is not a cash or bank ledger (Sales, Debtors, Suspense ...), is switched off, or holds another currency than the payment;
 * refuses (BANK_ACCOUNT_NOT_READY) when the account column is not there yet; a foreign payment (it states a rate or what it settles) cannot name an account yet (the exchange settlement posts by mode).
 */
async function settledIn(handle, entity, payment) {
  if (payment.account == null || payment.account === '') return null;
  const code = String(payment.account).trim();
  if (!CODE_SHAPE.test(code)) throw refuse_('The account of this payment is not a ledger code of this shop.', 'BANK_ACCOUNT_INVALID');
  if (!(await columnReady())) throw refuse_('This payment names the bank account it belongs to, and the database update that stores it has not been run yet. Nothing was saved.', 'BANK_ACCOUNT_NOT_READY');
  const chart = await chartOf(handle, entity);
  mustFit(chart, chart.find((item) => String(item.code) === code) || null, code, payment);
  return code;
}
/** a bank line never moves cash: a cash mode or a cash ledger named for one is refused in words */
const notCash = () => refuse_('Money on a bank line moves through a bank or card account, not through cash. Nothing was posted. Pick the account the line belongs to.', 'BANK_ACCOUNT_INVALID');
/**
 * FW4-02: the code of a cash or bank ledger an entry names where a payment mode is expected (an expense paid_from, an income into, card takings into); the SAME fit as a payment's account (mustFit), refused in words with the pack-mode question when it is no fit (askAgain throws it, so the person sees the modes). A ledger of another currency than the entry is refused. bankOnly: a cash ledger is refused too (notCash).
 */
async function ledgerEnd(entity, code, currency, askAgain, bankOnly) {
  if (!CODE_SHAPE.test(code)) return askAgain();
  const chart = await require('../db').withEntity(entity, (handle) => chartOf(handle, entity));
  const account = chart.find((item) => String(item.code) === code) || null;
  if (!account) return askAgain();
  mustFit(chart, account, code, { currency });
  if (bankOnly && !isBankLedger(chart, account)) throw notCash();
  return code;
}
/** a cheque stored BEFORE the guard may name a ledger that is no cash or bank ledger: clearing it refuses in words (the way out is Bounced, then enter it again); nothing is written. A cheque that names none, or any step but cleared, is untouched. */
async function mustStillFit(handle, entity, code, step) {
  if (!code || step !== 'cleared') return;
  const chart = await chartOf(handle, entity), account = chart.find((item) => String(item.code) === String(code)) || null;
  if (!account || !isCashOrBankLedger(chart, account)) throw refuse_('This cheque names account ' + String(code).slice(0, 20) + ', which is not a cash or bank account, so it cannot be cleared into it. Mark it bounced and enter it again with the right account. Nothing was saved.', 'BANK_ACCOUNT_INVALID');
}
/** a foreign-currency payment (it stated a rate or what it settles) that names a ledger: the exchange settlement posts by the mode's role, so it is refused in words */
function refuseForeign(payment, fxPaid) {
  if (fxPaid && payment.account_code) throw refuse_('A payment in another currency is posted at the bank rate to the bank account of its mode; it cannot name a ledger yet. Nothing was saved.', 'BANK_ACCOUNT_INVALID');
}
/** the ledger code a stored or sent payment settles in: the account it names, else the one the pack's mode role resolves to (null when that cannot be told) */
function effectiveCode(accounts, pack, account, mode) {
  if (account != null && account !== '') return String(account);
  const role = ((pack.chart || {}).paymentModes || {})[mode];
  const found = role ? accounts.find((item) => item.role === role) : null;
  return found ? String(found.code) : null;
}
/** a replay of a payment names the same ledger as the first (NULL = the role-resolved one); a body that names no account is not held against it; a doubt is "not the same" (the harmless 409) */
async function sameAccount(handle, entity, sent, first) {
  if (sent.account == null || sent.account === '') return true;
  const books = require('./books');
  const accounts = await store.accounts(handle, entity), pack = books.packOf(await books.settingOf(handle, entity));
  const stored = effectiveCode(accounts, pack, first.account_code, first.mode), asked = effectiveCode(accounts, pack, String(sent.account).trim(), sent.mode);
  return stored != null && stored === asked;
}
/** the mode a person typed when it is a pack mode, else the code of the cash or bank ledger it names (ledgerEnd), else the pack-mode question (askAgain throws it) */
const endOf = async (entity, currency, modes, given, askAgain, bankOnly) => (!String(given || '').trim() || modes.indexOf(String(given).trim().toLowerCase()) >= 0 ? askAgain() : ledgerEnd(entity, String(given).trim(), currency, askAgain, bankOnly));
/** FIN-222: the account the money of a bank line moved through (a refund's paid_from, a customer sale's into). None named = 'bank', the main bank as before; else endOf's one fit, and never cash. modeOf(x, body, key) = the caller's pack-mode question */
async function bankEndOf(x, body, key, modeOf) {
  const given = String(body[key] == null ? '' : body[key]).trim();
  if (!given) return 'bank';
  const roles = require('./books').packOf(x.s).chart.paymentModes || {};
  if (roles[given.toLowerCase()] === 'cash') throw notCash();
  return endOf(x.entity, x.cur, require('./books-period').modesOf(x.s), given, () => modeOf(x, body, key), true);
}
module.exports = { endOf, bankEndOf, ledgerEnd, settledIn, mustStillFit, refuseForeign, sameAccount, effectiveCode, columnReady };
