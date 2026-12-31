// OWNER     cb-people
// RISK      money
// OWNS      POST /events kind `staff_payment`: a bank line that pays net wages, the super fund or the PAYG withheld settles Wages payable, Super payable or PAYG payable, judged against what is owed at the line's own day
'use strict';
/**
 * lib/books-staff-payment.js — PPL-54 part 2 "paying staff" (people, MONEY, books rules not tax rules). Per critic and leaders, the standing rule of 21 Dec 2026.
 *
 * ONE journal: Dr the payable ledger (Wages payable for `net_wages`, Super payable for `super`; the ROLE comes from lib/wages-owed rolesOf(pack), never a second list) · Cr the ledger the money left from (the pack's payment mode).
 * THE GATE (the one enforcer; runs INSIDE the posting transaction, after a replay was answered, under a lock per payable so two taps cannot both pass):
 *   owed = lib/books-bs-read owedAt(entry day), the same figure GET /bs shows as wages_owed.
 *   equal to owed  → posts.  above owed, or nothing owed, or the chart has no such ledger → refused, nothing posted (409, owed_minor beside the code).
 *   below owed     → ASKED first (409 STAFF_PAYMENT_NEEDS_PART, needs: part_payment); it posts only when the body says `part: true`. Never settled in part silently.
 * THE WARNING (paidTwiceFlag, preview only, never a refusal): wages or super typed as an expense paid from money while the same is still owed.
 * ⚠️ The gate guards THIS door only: a plain journal can still post to the same ledgers. Nothing here calculates PAYG or super; the figures are the sheet's.
 * PAYG (B12): pays=payg + fy + period posts as the BAS door's own tax payment naming that period; the period judge (books-remit-heads) decides, the ledger is the second check (nothing owed / above owed / no ledger); a PAYG part payment is NOT asked for part:true, the period judge allows it as the BAS door does; no BAS door in the pack = the ledger judge alone.
 * FLOW      body {pays, amount_minor, paid_from, date, part?, fy?, period?} → build (the journal + a `staff_payment` note) → books-event-guard posted → before(): lock → owedAt → judge → post
 * CALLED BY lib/books-manual.js BUILD.staff_payment · lib/books-event-guard.js posted (opts.before)
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const { rolesOf } = require('./wages-owed');
const periodLib = require('./books-period');
const { diffMinor, isZeroMinor, signMinor } = require('./books-money-ops');

const PAYS = { net_wages: 'wages_payable_minor', super: 'super_payable_minor', payg: 'payg_payable_minor' }; /* what the body says → the key of wages-owed rolesOf(pack) (the role itself is read from there) */

/** a refusal with its code, the figure owed beside it, and a status the contract row answers (409); `needs` only for the question */
function stop(words, code, owedMinor, needs) {
  const error = periodLib.refuse(words, code);
  error.owed_minor = owedMinor;
  if (needs) error.needs = needs;
  return error;
}

/** the part of the sentence that names the payee of the money */
const WORDS = { super: 'super', payg: 'PAYG withheld' };
const wordsOf = (pays) => WORDS[pays] || 'net wages';

/** throws unless this amount may settle what is owed: equal posts, above or nothing owed is refused, below is asked (and passes with part: true) */
function judge(owedMinor, note) {
  const said = require('./money-words').moneyWords;
  const name = wordsOf(note.pays);
  if (owedMinor === null) throw stop('This shop\'s books have no ledger for ' + name + ' owed, so there is nothing to pay off here. Nothing was posted.', 'STAFF_PAYMENT_NOT_APPLICABLE', null);
  if (signMinor(owedMinor) <= 0) throw stop('No ' + name + ' are owed on ' + note.day + '. Nothing was posted.', 'STAFF_PAYMENT_NOTHING_OWED', owedMinor);
  const gap = diffMinor(owedMinor, note.minor, note.cur);
  if (isZeroMinor(gap)) return;
  if (signMinor(gap) < 0) throw stop('That is more than the ' + said(owedMinor, note.cur) + ' of ' + name + ' owed on ' + note.day + '. Nothing was posted.', 'STAFF_PAYMENT_ABOVE_OWED', owedMinor);
  if (note.part !== true) throw stop('That pays ' + said(note.minor, note.cur) + ' of the ' + said(owedMinor, note.cur) + ' of ' + name + ' owed. Nothing was posted: confirm it is a part payment.', 'STAFF_PAYMENT_NEEDS_PART', owedMinor, 'part_payment');
}

/** the ONE judgement: what is owed at the line's own day (the figure GET /bs shows), then judge; throws the refusal. No lock: the caller decides (the post holds one, the preview none) */
async function checkOwed(handle, entity, note) {
  const owed = await require('./books-bs-read').owedAt(handle, entity, note.settings, note.cur, note.day);
  const ledger = owed ? owed[PAYS[note.pays]] : null;
  if (!note.span) return judge(ledger, note);
  judge(ledger, Object.assign({}, note, { part: true })); /* PAYG naming a BAS period: the ledger is only the SECOND check (nothing owed, not applicable, above owed); the period's own judge below decides the rest */
  const remit = require('./books-remit-heads');
  await remit.refuseRemitOverpay(handle, entity, note.settings, note.span, { [remit.remitHeadsOf(require('./books').packOf(note.settings))[0].head]: note.minor }, periodLib.refuse);
}

/** the posting transaction's own step (opts.before): one payment per payable at a time, what is owed read again on the transaction's handle, then the judgement */
function beforePost(entity, note) {
  return async (handle) => {
    await require('./xact-lock').lockKeys(handle, entity, ['staff_payment|' + note.pays]);
    await checkOwed(handle, entity, note);
  };
}

/** the steps of a payment: judged before the write; the people it names (lib/pay-run-people) are judged there too and kept on its entry after */
function steps(entity, note) {
  const judged = [];
  const owedFirst = beforePost(entity, note);
  if (!note.named) return { before: owedFirst };
  const people = require('./pay-run-people');
  return {
    before: async (handle) => {
      await owedFirst(handle);
      judged.push(...(await people.judge(handle, entity, note.named, note.cur)));
    },
    after: (handle, written) => people.write(handle, entity, written.entry_id, note.named, judged)
  };
}

/** an entry held for the owner is asked the part question when it is PREPARED, not when it is accepted; everything else is judged at accept, as before */
async function askPartNow(handle, entity, note) {
  if (!note) return; /* any other event */
  try { await checkOwed(handle, entity, note); } catch (failure) { if (!failure.refused || failure.code === 'STAFF_PAYMENT_NEEDS_PART') throw failure; }
}

/**
 * POST /preview runs the SAME judgement read-only (no lock) so a refusal is the post's refusal: same code, same words, same owed_minor. Only for a composed, new (not a replay) journal, as on the post.
 * ⚠️ A preview that passes is not a promise: the post judges again under its lock. `refused` is the preview's own collector (message, needs, code).
 */
async function previewGate(entity, built, composed, out, refused) {
  if (!built.staff_payment || composed.duplicate) return;
  const note = built.staff_payment;
  try { await require('../db').withEntity(entity, async (handle) => { await checkOwed(handle, entity, note); if (note.named) await require('./pay-run-people').judge(handle, entity, note.named, note.cur); }); } catch (failure) {
    if (!failure || !failure.refused) throw failure;
    refused(failure);
    if (failure.owed_minor !== undefined) out.owed_minor = failure.owed_minor;
  }
}

/**
 * PAYG withheld, paid to the tax office (B12): in a pack with a BAS door (AU: remitHeads) it is the BAS door's OWN event (tax_payment, Dr the PAYG ledger) NAMING its period (body fy + period), so the period judge
 * (books-remit-heads refuseRemitOverpay: the period's W2 less payments naming it) and the BAS still-to-pay both see it: ONE judge, never paid twice. A pack with no BAS door is a plain journal on the ledger judge.
 */
function paygEvent(x, body, helpers, minor, entryDay) {
  const remit = require('./books-remit-heads'), pack = require('./books').packOf(x.s), head = remit.remitHeadsOf(pack)[0];
  if (!head) return null;
  const span = periodLib.closeSpan(x.s, body, pack); /* asks which BAS period when fy or period is missing */
  const ev = helpers.own(x, { type: 'tax_payment', mode: helpers.modeOf(x, body, 'from', body.paid_from || body.how), heads: { [head.head]: periodLib.toRupees(minor, x.cur) }, tax_period: span.key, date: entryDay, currency: x.cur, narration: helpers.narr(body, 'Paid PAYG withheld to the tax office'), source_ref: helpers.sourceRef('staff_payment', body) });
  return { ev, span };
}

/** the journal and its note: { ev, meta, staff_payment } (the note is what the guard judges at post time) */
function build(x, body, helpers) {
  const pays = Object.prototype.hasOwnProperty.call(PAYS, body.pays) ? body.pays : null;
  if (!pays) throw helpers.askQuestion('Who is being paid? net_wages, super or payg.');
  if (body.part !== undefined && typeof body.part !== 'boolean') throw helpers.askQuestion('part is true or false.'); /* fail closed: a word that is not a boolean is no */
  const minor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much was paid?' }),
    entryDay = periodLib.dateOf(body, 'date', periodLib.today(x.s)),
    role = rolesOf(require('./books').packOf(x.s))[PAYS[pays]],
    amount = periodLib.toRupees(minor, x.cur);
  const named = require('./pay-run-people').read(body, x.cur, minor);
  if (named && pays !== 'net_wages') throw helpers.askQuestion('People are named on a payment of net wages only.');
  const payg = pays === 'payg' ? paygEvent(x, body, helpers, minor, entryDay) : null;
  const note = { pays, minor, day: entryDay, part: body.part === true, cur: x.cur, settings: x.s, named };
  if (payg) return { ev: payg.ev, meta: {}, staff_payment: Object.assign(note, { span: payg.span }) };
  const journal = helpers.manual(x, {
    voucher: 'Payment', date: entryDay, narration: helpers.narr(body, 'Paid ' + wordsOf(pays)), source_ref: helpers.sourceRef('staff_payment', body),
    lines: [{ account: role, dr: amount, cr: 0 }, { account: helpers.modeAcct(x, helpers.modeOf(x, body, 'from', body.paid_from || body.how)), dr: 0, cr: amount }]
  });
  return { ev: journal, meta: {}, staff_payment: note };
}

/** the expense class (ledger role) → what may already be owed for it, in the order asked: super owed by an accrual sits in the wages payable */
const OWED_FOR = { wages: ['wages_payable_minor'], salary: ['wages_payable_minor'], superannuation: ['super_payable_minor', 'wages_payable_minor'] };

/**
 * POST /preview only: wages or super typed as an EXPENSE paid from money while the same is still owed from an earlier pay entry, where the cost would be counted twice. A word of warning, never a refusal.
 * Owed is read at the expense's own date, the date "Pay staff" judges at. The class is resolved to the pack's ledger (a role or a code); a shop's own wages ledger has no role and is not warned.
 * NOT covered: money dated before the pay entry, a pay run entered after the money, a journal, the statement batch, saved rules, repeating entries, an entry held for the owner.
 * → { code: 'WAGES_STILL_OWED', message } or null
 */
async function paidTwiceFlag(entity, settings, event) {
  if (!event || event.type !== 'expense' || !event.paid_from) return null; /* a supplier on credit moves no money */
  return require('../db').withEntity(entity, async (handle) => {
    const books = require('./books'), engines = require('./books-engines');
    const chart = await books.chartOf(handle, entity);
    const account = engines.packs().accountOf(engines.packWith(books.packOf(settings), chart.chart), event.class);
    const keys = account && OWED_FOR[account.role];
    if (!keys) return null;
    const owed = await require('./books-bs-read').owedAt(handle, entity, settings, event.currency, event.date);
    const key = owed && keys.find((one) => owed[one] !== null && signMinor(owed[one]) > 0);
    if (!key) return null;
    const amount = require('./money-words').moneyWords(owed[key], event.currency);
    return { code: 'WAGES_STILL_OWED', message: amount + ' of ' + (key === PAYS.super ? 'super' : 'wages') + ' is still owed from an earlier pay entry. If this pays it, use Pay staff on the Bank page’s line instead, or the cost is counted twice.' };
  });
}

/** what the books say is owed on wages on a day: the one reader of that figure for the pay doors */
const wagesOwed = (handle, entity, settings, currency, day) => require('./books-bs-read').owedAt(handle, entity, settings, currency, day);

module.exports = { wagesOwed, build, steps, beforePost, askPartNow, previewGate, paidTwiceFlag, checkOwed, judge, PAYS };
