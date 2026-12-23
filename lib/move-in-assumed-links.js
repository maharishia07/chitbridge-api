// @stage tested
// @stage-note [BOOKS · MOVE IN · ASSUMED PAYMENT LINKS] a cash-basis book moved in from journals alone has no word on which invoice each customer receipt paid, so the practice gets a stated, checkable guess instead of a BAS that reads nothing.
'use strict';
/**
 * lib/move-in-assumed-links.js — ASSUMED PAYMENT-TO-INVOICE LINKS FOR SALES (the owner 18 Dec 2026, PM/verify/CASH-BAS-ASSUMED-LINKS-1218.md: measured on five real books, sales only).
 * OWNS      the rule that guesses which sales invoice a moved-in customer receipt paid (planAssumed, pure) · its world read (worldOf) · its write (applyAssumed) · the sentences the owner is shown (noteOf; lateNoteOf and lateDroppedNoteOf for a receipt reversed after its tax period was lodged)
 * CALLED BY lib/move-in.js apply (after the general_ledger kind has landed its journals); the real report (lib/move-in-pay-links.js) is the better word and arrives later
 * FLOW      moved-in journals on the debtors control ──▶ per contact, in date order: invoice · receipt · reversed receipt · credit note ──▶ a) one open invoice of exactly that amount, b) consecutive open invoices that add up to it,
 *           c) oldest first, part-paying the last ──▶ ONE allocation per receipt-invoice pair through move-in-ledger.allocateTo (the one writer), its party_item note stamped `assumed:<rule>`
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-connect
 * RISK      money
 * ⭐ NO GST AND NO CASH FIGURE IS WORKED OUT HERE: the file only says which receipt paid which invoice; books-cash-docs reads the allocation and the pack's returns.basis releases the GST by the amount paid.
 * Sales only: bills are never linked (a payment guess cannot see when a firm chooses to claim a bill; measured worse on 1B). A receipt larger than what the contact has open is NOT linked: it stays on account, counted and said (the opening receivable
 * it may have paid is carried in as a held document, R11, and sits on another party). A reversed receipt cancels the receipt it reverses (same contact, same amount, the latest one WRITTEN BEFORE it: for a Xero journal the highest lower journal number, linked or still on account alike, a held one at most MAX_TWIN_DAYS earlier; a ref with no Xero number: first the latest linked, else the latest on account), so nothing is counted twice. Rows are only ever added: a real payment report later
 * supersedes with new rows; an assumed row is the one carrying the stamp.
 */
const moneyOps = require('./books-money-ops'); /* the ONE place minor units are added and subtracted */
const STAMP = 'assumed:';
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TWIN_DAYS = 90; /* the farthest apart a reversal and the on-account receipt it cancels may be; beyond it the reversal stays unpaired for the owner (ATHI-DECISIONS 14: no window as rule u, 90 days the owner line; xero3: 0 pairs beyond 30 days) */
const MAX_REFUSED_SHOWN = 20; /* the answer lists the first refused links with the books' own reason; the count says the rest */
/** the note an assumed allocation carries: assumed:a · assumed:b · assumed:c */
const stampOf = (rule) => STAMP + rule;
/** true when a party_item note says the link was assumed (the one reader of the stamp) */
const isAssumed = (note) => String(note || '').startsWith(STAMP);

const ORDER = { inv: 0, cn: 1, pay: 1, unpay: 1 }; /* on one day an invoice comes first; receipts, their reversals and credit notes keep the order the books were written in (a receipt deleted and entered again the same day must be read in that order) */
/** the open amounts of a list of invoices, added in the shop's currency */
const sumOf = (list, currency) => moneyOps.sumMinor(list, currency, (one) => one.open);

/** rule b: the first run of 2 or more CONSECUTIVE open invoices whose open amounts add up to the receipt, or null */
function consecutiveRun(open, amount, currency) {
  for (let size = 2; size <= Math.min(12, open.length); size++) {
    for (let start = 0; start + size <= open.length; start++) {
      const run = open.slice(start, start + size);
      if (sumOf(run, currency) === amount) return run;
    }
  }
  return null;
}
/** the invoices a receipt pays and the rule that said so: [{ invoice, minor, rule }] (the receipt's amount is within what is open) */
function matchOf(open, amount, currency) {
  const exact = open.find((invoice) => invoice.open === amount);
  if (exact) return [{ invoice: exact, minor: amount, rule: 'a' }];
  const chain = consecutiveRun(open, amount, currency);
  if (chain) return chain.map((invoice) => ({ invoice, minor: invoice.open, rule: 'b' }));
  const taken = [];
  let left = amount;
  for (const invoice of open) {
    if (moneyOps.signMinor(left) <= 0) break;
    const part = Math.min(invoice.open, left);
    taken.push({ invoice, minor: part, rule: 'c' });
    left = moneyOps.diffMinor(left, part, currency);
  }
  return taken;
}
/** a credit note takes from the oldest open invoices of the contact (it is not a payment: no link, the invoice just owes less) */
function applyCredit(open, amount, currency) {
  let left = amount;
  for (const invoice of open) {
    if (moneyOps.signMinor(left) <= 0) break;
    const part = Math.min(invoice.open, left);
    invoice.open = moneyOps.diffMinor(invoice.open, part, currency);
    left = moneyOps.diffMinor(left, part, currency);
  }
}
/** a reversed receipt gives the invoices back that the receipt it reverses had paid; the receipt's links are dropped. → the receipt, or undefined when none was found */
function undoReceipt(paid, event, currency) {
  const found = paid.filter((one) => !one.undone && one.amount === event.amount).pop();
  return found && undoOne(found, currency, event);
}
/**
 * LATE (rule u, lane rule-u-lodged-1222; ATHI-DECISIONS 22 Dec, GST Act 1999 s29-20(1), "posted" is our proxy for "become aware"): a receipt whose tax period the owner said was lodged on a day, reversed by a journal POSTED after that day, is a
 * LATE pair: its links stay (the lodged return counted it) and the take-back is dated the day the reversal was posted. Said facts only: any missing one (no lodged day, no posted day, a receipt posted after the lodged day) is not late. Days compared as YYYY-MM-DD.
 */
function lateDayOf(receipt, event) {
  const lodged = receipt.lodgedOn, posted = dayOnly(event.posted), own = dayOnly(receipt.posted);
  if (!lodged || !posted || posted <= lodged || !own) return null; /* every fact said: the receipt's own posted day too (a receipt posted after the lodged day was never in that return) */
  return own > lodged ? null : posted;
}
const dayOnly = require('./books-source-posted').dayOf; /* a stored day or day-and-minute → 'YYYY-MM-DD', or null: the ONE reader of that stamp (no private cut of a day) */
/** one receipt cancelled: the invoices it paid are given back and its links are dropped, unless the pair is LATE (then they stay, with the day of the take-back) → the receipt */
function undoOne(found, currency, event) {
  found.undone = true;
  found.late = (event && lateDayOf(found, event)) || null;
  found.links.forEach((link) => { link.invoice.open = moneyOps.addMinor(link.invoice.open, link.minor, currency); });
  return found;
}
/** a reversed receipt and the entry that reversed it cancel each other: the receipt is set against that entry (rule u), so neither reads as money waiting on an invoice */
function settleReversal(out, receipt, event) {
  if (!receipt) { out.unpaired.push({ ref: event.ref, day: event.day, amount: event.amount }); return; } /* a reversal that cancels no receipt of the contact: said, never guessed */
  out.reversed++;
  if (receipt.late) out.lateReversals.push({ credit_ref: receipt.ref, against_ref: event.ref, amount_minor: event.amount, date: receipt.late, receipt_day: receipt.day });
  out.settled.push({ credit_ref: receipt.ref, against_ref: event.ref, amount_minor: event.amount, date: event.day, rule: 'u' });
}
/** whole days from day a to day b (ISO dates) */
const daysApart = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
/** the latest earlier receipt of the contact still on account with exactly the reversed amount (the same exact-amount test as undoReceipt; only receipts already read, so one written after the reversal never pairs). maxDays = the farthest apart a pair may be: beyond it the reversal stays unpaired for the owner. → the on-account row, taken out of the list, or undefined */
function takeTwin(onAccount, event, maxDays) {
  for (let at = onAccount.length - 1; at >= 0; at--) {
    if (onAccount[at].minor !== event.amount) continue;
    return daysApart(onAccount[at].day, event.day) > maxDays ? undefined : onAccount.splice(at, 1)[0]; /* the latest twin too far away: an older one is farther still */
  }
  return undefined;
}
/** a journal's place in posting order: its Xero number, or -1 for a ref with none (lowest) */
const numberRank = (ref) => { const at = xeroNumberOf(ref); return at === null ? -1n : at; };
/** true when a receipt may be the one a reversal cancelled: written before it (lower Xero number); a pair where either has no Xero number is not told apart, so it stays eligible (the day order reading) */
function writtenBefore(receiptRef, reversalRef) {
  const at = xeroNumberOf(receiptRef), reversing = xeroNumberOf(reversalRef);
  return at === null || reversing === null || at < reversing;
}
/** the receipt a reversal cancels, → the receipt, or undefined. A Xero reversal is a journal written AFTER the receipt it cancels, so only a receipt with a LOWER journal number can be its twin, linked or still on account alike, the one dated the reversal's own day first (Xero dates a reversal as the receipt it cancels), then the highest-numbered (a re-entered receipt back-dated before the reversal is numbered after it and is not the one it cancelled). A ref with no Xero number keeps the day-order reading: the latest linked receipt, else the latest twin on account. */
function pairReversal(paid, onAccount, event, currency, maxDays) {
  const reversing = xeroNumberOf(event.ref);
  if (reversing === null) return undoReceipt(paid, event, currency) || takeTwin(onAccount, event, maxDays);
  const earlier = (one) => writtenBefore(one.ref, event.ref), rank = (one) => numberRank(one.ref);
  const candidates = paid.filter((one) => !one.undone && one.amount === event.amount && earlier(one)).map((one) => ({ one, linked: true }))
    .concat(onAccount.filter((one) => one.minor === event.amount && earlier(one)).map((one) => ({ one, linked: false })));
  const best = candidates.sort((a, b) => (Number(a.one.day === event.day) - Number(b.one.day === event.day)) || (rank(a.one) < rank(b.one) ? -1 : 1)).pop();
  if (!best) return undefined;
  if (best.linked) return undoOne(best.one, currency, event);
  return daysApart(best.one.day, event.day) > maxDays ? undefined : onAccount.splice(onAccount.indexOf(best.one), 1)[0];
}
/** true when event a comes after event b in the books (a later day, or the same day written later) */
const comesAfter = (a, b) => (a.day === b.day ? a.seq > b.seq : a.day > b.day);
/** a receipt that found nothing open and a LATER invoice of the contact whose open amount equals it exactly: a possible payment in advance. Proposals only (each invoice once, first receipt wins); nothing is linked or moved. → [{ receipt_ref, invoice_ref }] */
function prepaidOf(events, onAccount, open) {
  const byRef = new Map(events.map((event) => [event.ref, event])), used = new Set(), found = [];
  onAccount.filter((row) => row.why === 'nothing open').forEach((row) => {
    const receipt = byRef.get(row.ref);
    const hit = open.find((invoice) => !used.has(invoice.ref) && invoice.open === row.minor && comesAfter(byRef.get(invoice.ref), receipt));
    if (hit) { used.add(hit.ref); found.push({ receipt_ref: row.ref, invoice_ref: hit.ref }); }
  });
  return found;
}
/** a receipt as the plan holds it: its links, and the two said facts (the lodged day of its tax period, the day its own journal was posted) */
const receiptOf = (event) => ({ ref: event.ref, day: event.day, amount: event.amount, links: [], lodgedOn: event.lodgedOn || null, posted: event.posted || null });
/** a receipt whose links are written: not cancelled, or cancelled LATE (after its period was lodged: it stays counted) */
const counted = (receipt) => !receipt.undone || !!receipt.late;
/** one contact's events, in order → { links, onAccount: [receipts not linked], reversed, settled, unpaired: [reversals that cancelled no receipt], prepaidProposals, lateReversals, left: Map invoice ref → still open } */
function planParty(events, currency, maxTwinDays = MAX_TWIN_DAYS) {
  const open = [], paid = [], out = { links: [], onAccount: [], reversed: 0, settled: [], unpaired: [], prepaidProposals: [], lateReversals: [] };
  for (const event of events) {
    const live = open.filter((invoice) => moneyOps.signMinor(invoice.open) > 0);
    if (event.kind === 'inv') open.push({ ref: event.ref, open: event.amount });
    else if (event.kind === 'cn') applyCredit(live, event.amount, currency);
    else if (event.kind === 'unpay') settleReversal(out, pairReversal(paid, out.onAccount, event, currency, maxTwinDays), event);
    else if (event.amount > sumOf(live, currency)) out.onAccount.push({ ref: event.ref, day: event.day, minor: event.amount, why: sumOf(live, currency) ? 'more than the contact has open' : 'nothing open' });
    else {
      const receipt = receiptOf(event);
      matchOf(live, event.amount, currency).forEach((hit) => { hit.invoice.open = moneyOps.diffMinor(hit.invoice.open, hit.minor, currency); receipt.links.push({ invoice: hit.invoice, minor: hit.minor, rule: hit.rule }); });
      paid.push(receipt);
    }
  }
  paid.filter(counted).forEach((receipt) => receipt.links.forEach((link) => out.links.push({ credit_ref: receipt.ref, against_ref: link.invoice.ref, amount_minor: link.minor, date: receipt.day, rule: link.rule })));
  out.prepaidProposals = prepaidOf(events, out.onAccount, open);
  out.left = new Map(open.map((invoice) => [invoice.ref, invoice.open])); /* what each invoice still owes at the end of this pass (planWithoutCancelled reads it; planAssumed does not copy it) */
  return out;
}
/** an event without the lodged fact: the second pass is read with no late pair of its own (it is exactly the plan of a shop where nothing was said) */
const withoutLodged = (event) => (event.lodgedOn ? Object.assign({}, event, { lodgedOn: null }) : event);
/** the late pairs of the first pass that STAND, in the order they were read: each invoice the receipt paid must still be open, in the plan without it, by at least what it paid; room is used up as pairs stand (two late receipts on one invoice never both stand). left = Map invoice ref → still open. → Set of receipt refs */
function standingLate(first, left, currency) {
  const room = new Map(left), standing = new Set();
  first.lateReversals.forEach((row) => {
    const links = first.links.filter((link) => link.credit_ref === row.credit_ref);
    if (!links.length || !links.every((link) => (room.get(link.against_ref) || 0) >= link.amount_minor)) return;
    links.forEach((link) => room.set(link.against_ref, moneyOps.diffMinor(room.get(link.against_ref), link.amount_minor, currency)));
    standing.add(row.credit_ref);
  });
  return standing;
}
/**
 * THE ONE RULE FOR A REVERSED RECEIPT (BAS-X3-NONDET-1 and rule u, lodged period, together):
 * 1. A receipt that a reversal cancelled never holds an invoice in the plan: plan once to see which pairs cancel, then plan again WITHOUT those receipts and reversals (late or not, and with no lodged fact), so a later receipt is not turned away by an
 *    invoice a cancelled receipt only seemed to occupy, and a plan made again over the stored links adds no link.
 * 2. A LATE pair of the first pass (lateDayOf) then STANDS only when that second plan leaves each invoice it paid still open by at least what it paid: its links are written on the receipt's own day and the take-back on the day the reversal was posted, so the
 *    invoice is never paid twice on any day. A late pair that does not stand (a twin or any other receipt took the invoice) is cancelled as before and counted in lateDropped: the lodged period then reads without it, and the owner is told.
 * Known limits, written down and not solved here (PR 2049): (a) a standing pair keeps its first-pass link, read while cancelled receipts of the contact still held invoices; (b) the room is the END of the plan, so a receipt that pays the reopened invoice on or
 * after the posted day, a later equal receipt that takes the oldest equal invoice, or a credit note, also drops the pair; (d) a receipt arriving in a later file, dated before the posted day, can link the reopened invoice (assumed_links `last` plans once and avoids it);
 * (e) a reversal that only the SECOND pass pairs (a twin too far back on account that becomes a linked receipt) is written in no list today (develop, cb-connect's queue), so the next plan over the stored rows pairs it, and with the facts said makes it a
 * late pair the first plan did not write: to be closed before this rule reads real lodged days. Limits b and e are pinned as checks K1..K4 of tests/move-in-late-reversal-1222.test.cjs.
 */
function planWithoutCancelled(sorted, currency, maxTwinDays) {
  const first = planParty(sorted, currency, maxTwinDays);
  if (!first.settled.length) return first;
  const cancelled = new Set(first.settled.flatMap((row) => [row.credit_ref, row.against_ref]));
  const again = planParty(sorted.filter((event) => !cancelled.has(event.ref)).map(withoutLodged), currency, maxTwinDays);
  const standing = standingLate(first, again.left, currency), stands = (row) => standing.has(row.credit_ref);
  const late = first.lateReversals.filter(stands);
  return Object.assign(again, { links: again.links.concat(first.links.filter(stands)), lateReversals: late, lateDropped: first.lateReversals.length - late.length, settled: first.settled, reversed: first.reversed });
}
/** events = [{ kind: 'inv'|'pay'|'unpay'|'cn', party_id, ref, day, amount, seq }] of the receivable side → { links, onAccount, reversed, payments, settled, unpaired, prepaidProposals, lateReversals, lateDropped } (unpaired and prepaidProposals are words only: applyAssumed, noteOf and out.assumed ignore them; lateReversals = the dated take-backs of the late pairs that stand, lateDropped = how many late pairs could not stand (a count for the owner sentence); pure; integer minor units only) */
function planAssumed(events, currency, maxTwinDays = MAX_TWIN_DAYS) {
  const byParty = new Map();
  events.forEach((event) => { if (!byParty.has(event.party_id)) byParty.set(event.party_id, []); byParty.get(event.party_id).push(event); });
  const total = { links: [], onAccount: [], reversed: 0, payments: 0, settled: [], unpaired: [], prepaidProposals: [], lateReversals: [], lateDropped: 0 };
  for (const [party, list] of byParty) {
    const sorted = list.slice().sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : ORDER[a.kind] - ORDER[b.kind] || a.seq - b.seq));
    const partyPlan = planWithoutCancelled(sorted, currency, maxTwinDays);
    partyPlan.links.forEach((link) => total.links.push(Object.assign({ party_id: party }, link)));
    partyPlan.settled.forEach((row) => total.settled.push(Object.assign({ party_id: party }, row)));
    partyPlan.lateReversals.forEach((row) => total.lateReversals.push(Object.assign({ party_id: party }, row)));
    partyPlan.onAccount.forEach((row) => total.onAccount.push(Object.assign({ party_id: party }, row)));
    partyPlan.unpaired.forEach((row) => total.unpaired.push(Object.assign({ party_id: party }, row)));
    total.prepaidProposals.push(...partyPlan.prepaidProposals);
    total.reversed += partyPlan.reversed;
    total.lateDropped += partyPlan.lateDropped || 0;
  }
  total.payments = new Set(total.links.map((link) => link.credit_ref)).size;
  return total;
}

/** which kind of document a row of the debtors control is: from its own sign and the ledgers its entry touched (a bank-side line, an income line) — never from a word in a file */
function kindOfRow(row) {
  const debit = moneyOps.signMinor(row.amount_minor) === 1;
  if (row.ref_kind === 'bill') return debit && row.kind !== 'opening_balance' ? (row.cr_asset && !row.has_other ? 'unpay' : 'inv') : null;
  if (row.ref_kind === 'advance') return 'pay'; /* the books file a credit of kind payment as an advance */
  if (row.ref_kind === 'on_account') return row.dr_asset ? 'pay' : 'cn';
  return null;
}
/** a Xero journal's own number from a moved-in ref (movein-gl:xero:<number>), as a BigInt, or null: only a number made wholly of digits counts, and only Xero's, which it gives in posting order (measured; QuickBooks is not) */
function xeroNumberOf(ref) {
  const hit = /^movein-gl:xero:(\d+)$/.exec(String(ref));
  return hit ? BigInt(hit[1]) : null;
}
/** rows already sorted by day then item_id → the same rows with the ones of one DAY in the order the books were written: Xero rows by their journal number, any other row after them in its import order (a total order: the numbered first, the rest by item_id). The export lists same-day journals in any order, which made a small receipt read before the one that exactly paid the invoice. */
function inJournalOrder(rows) {
  const rank = new Map(rows.map((row, at) => [row, at]));
  return rows.slice().sort((a, b) => {
    if (a.day !== b.day) return a.day < b.day ? -1 : 1;
    const x = xeroNumberOf(a.ref), y = xeroNumberOf(b.ref);
    if (x !== null && y !== null) return x < y ? -1 : x > y ? 1 : rank.get(a) - rank.get(b);
    if (x !== null || y !== null) return x !== null ? -1 : 1;
    return rank.get(a) - rank.get(b);
  });
}

/** the events with the said facts put on them (lodgedOn on a receipt, posted on a journal); an event with none reads as before */
async function withFacts(handle, entity, setting, events, entries) {
  const facts = await require('./move-in-lodged-facts').factsOf(handle, entity, setting, events.map((one) => ({ ref: one.ref, kind: one.kind, day: one.day, entry_id: entries.get(one.ref) })));
  events.forEach((one) => Object.assign(one, facts.get(one.ref) || {}));
  return events;
}
/** the sentence for receipts reversed after their tax period was lodged, or null: they stay counted in the lodged period, and the take-back is dated the day the reversal was posted ("posted" is our reading of "become aware", GST Act 1999 s29-20(1)) */
function lateNoteOf(planned) {
  const count = (planned.lateReversals || []).length;
  if (!count) return null;
  return count === 1
    ? '1 receipt was reversed after its tax period was lodged: it stays counted in that period and is taken back in the period the reversal was posted. Check that day is when you became aware of it.'
    : count + ' receipts were reversed after their tax period was lodged: they stay counted in that period and are taken back in the period each reversal was posted. Check those days are when you became aware of them.';
}
/** the sentence for late pairs that could not stand, or null: they are cancelled as before, so the lodged period reads without them, and the owner is told rather than left to find it. No cause is named: a receipt or a credit note may have taken the room, and which one is our guess */
function lateDroppedNoteOf(planned) {
  const count = planned.lateDropped || 0;
  if (!count) return null;
  return count === 1
    ? '1 receipt was reversed after its tax period was lodged, but the invoice it paid is no longer open for it, so it is cancelled and that lodged period reads without it. This period is lodged; ask your adviser.'
    : count + ' receipts were reversed after their tax period was lodged, but the invoices they paid are no longer open for them, so they are cancelled and those lodged periods read without them. This period is lodged; ask your adviser.';
}
/** the contacts a read is scoped to: a list of uuids, or null = the whole book. A list holding anything that is not a uuid is NOT trimmed (books-store.items would drop it silently and read less): it reads the whole book, which is always safe. */
const scopeOf = (partyIds) => (Array.isArray(partyIds) && partyIds.every((id) => UUID_SHAPE.test(String(id))) ? partyIds.map(String) : null);
/**
 * the moved-in rows of the debtors control, read once, as events with what is STILL open or unspent (an earlier allocation, real or assumed, has already used some):
 * [{ kind, party_id, ref, day, amount, seq }]. A row reversed by the books itself is left out.
 * partyIds (optional): read only those contacts' rows (an import plans only the contacts its file touched: planning is per contact and runs on what is still open, so a contact's plan is the same as in the whole-book read, tests/movein-scope-1220.test.cjs); omitted = the whole book (the returns' readers); an empty list reads nothing.
 * The three ledger-side EXISTS are asked only of the rows whose kind needs them (kindOfRow): measured 20 Dec on sit-grund, the SELECT was 2 s at 28.7k rows and up to the 15 s cap under load.
 */
async function worldOf(handle, entity, chart, currency, partyIds, setting) {
  const control = (chart || []).find((account) => account.role === 'debtors');
  if (!control) return [];
  const scope = scopeOf(partyIds);
  if (scope && !scope.length) return [];
  const prefix = require('./move-in-ledger').MOVED_IN_PREFIX;
  const nets = new Map(), reversed = new Set();
  const all = await require('./books-store').items(handle, entity, scope, control.account_id);
  all.forEach((item) => { nets.set(item.against_ref, moneyOps.addMinor(nets.get(item.against_ref) || 0, item.amount_minor, currency)); if (item.ref_kind === 'reversal') reversed.add(String(item.reverses)); });
  const found = await handle.query(
    `SELECT p.item_id, p.entry_id::text AS entry_id, p.ref, p.party_id::text AS party_id, p.ref_kind, p.kind, p.amount_minor, COALESCE(p.doc_date, e.posting_date)::text AS day,
            (p.ref_kind = 'on_account' AND EXISTS (SELECT 1 FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id WHERE l.entry_id = p.entry_id AND a.account_id <> p.account_id AND a.nature = 'asset' AND l.dr_minor > 0)) AS dr_asset,
            (p.ref_kind = 'bill' AND p.amount_minor > 0 AND EXISTS (SELECT 1 FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id WHERE l.entry_id = p.entry_id AND a.account_id <> p.account_id AND a.nature = 'asset' AND l.cr_minor > 0)) AS cr_asset,
            (p.ref_kind = 'bill' AND p.amount_minor > 0 AND EXISTS (SELECT 1 FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id WHERE l.entry_id = p.entry_id AND a.account_id <> p.account_id AND a.nature <> 'asset')) AS has_other
       FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id
      WHERE p.entity_id = $1 AND p.account_id = $2 AND p.ref = p.against_ref AND p.ref_kind IN ('bill', 'on_account', 'advance') AND e.source_ref LIKE $3 AND ($4::uuid[] IS NULL OR p.party_id = ANY($4::uuid[]))
      ORDER BY COALESCE(p.doc_date, e.posting_date), p.item_id`,
    [entity, control.account_id, prefix + '%', scope]
  );
  const entries = new Map(found.rows.map((row) => [String(row.ref), row.entry_id]));
  const events = inJournalOrder(found.rows.filter((row) => !reversed.has(String(row.ref)))).map((row, seq) => {
    const kind = kindOfRow(row), left = Math.abs(nets.get(String(row.ref)) || 0);
    return kind && moneyOps.signMinor(left) > 0 ? { kind, party_id: row.party_id, ref: String(row.ref), day: row.day, amount: kind === 'unpay' ? Math.abs(moneyOps.addMinor(row.amount_minor, 0, currency)) : left, seq } : null;
  }).filter(Boolean);
  return withFacts(handle, entity, setting, events, entries);
}

/** the sentence the owner is shown, or null when nothing was matched */
function noteOf(result) {
  if (!result.payments) return null;
  const word = result.payments === 1 ? '1 payment' : result.payments + ' payments';
  return word + ' matched to sales invoices by assumption, check them: the books were moved in without the report that says which invoice each payment paid.' +
    (result.onAccount.length ? ' ' + result.onAccount.length + ' larger than what the customer had open stay on account.' : '');
}
/** the contacts a file's planning reads: those it touched (ctx.touchedParties, set by move-in-ledger.applyLedger) PLUS every contact that got a debtors row since the last assumed link was written (an opening-balance or open-bills file, or a file that linked nothing: their rows were never planned), or null = the whole book when no list came or when the book holds NO assumed link yet (a book moved in before this rule, or switched to cash after its files: the first pass plans every contact). Measured 20 Dec on xero1: touched-only changed Q3/Q4 G1 because the open-bills rows of untouched contacts were not planned. */
async function scopeFor(handle, entity, chart, ctx) {
  const control = (chart || []).find((account) => account.role === 'debtors');
  if (!control || !ctx.touchedParties || ctx.links_mode === 'last') return null; /* PLAN-ONCE-1222: the last file of an ordered upload plans the WHOLE book, never only the contacts it touched or that got rows after the last link (an unflagged file between flagged ones moves that mark) */
  const found = await handle.query(
    `SELECT (s.last IS NOT NULL) AS has, (SELECT array_agg(DISTINCT p.party_id::text) FROM party_item p WHERE p.entity_id = $1 AND p.account_id = $2 AND p.created_at > s.last) AS fresh
       FROM (SELECT (SELECT created_at FROM party_item WHERE entity_id = $1 AND account_id = $2 AND note LIKE $3 ORDER BY created_at DESC LIMIT 1) AS last) s` /* the RECORDING order of the rows (not a bill date: last-bill-date-guard is about doc_date) */,
    [entity, control.account_id, STAMP + '%']
  );
  const row = found.rows[0];
  return row && row.has ? [...new Set([...ctx.touchedParties, ...(row.fresh || [])])] : null;
}
/** BEFORE a file posts: the latest day the debtors control already holds of moved-in rows, and the refs the world already reads → { latest, refs } (null for a shop with no debtors control) */
async function snapshotOf(handle, entity, chart, currency, ctx) {
  const control = (chart || []).find((account) => account.role === 'debtors');
  if (!control) return null;
  const found = await handle.query(
    `SELECT MAX(COALESCE(p.doc_date, e.posting_date))::text AS latest FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id
      WHERE p.entity_id = $1 AND p.account_id = $2 AND p.ref = p.against_ref AND e.source_ref LIKE $3`,
    [entity, control.account_id, require('./move-in-ledger').MOVED_IN_PREFIX + '%']
  );
  const refs = new Set((await worldOf(handle, entity, chart, currency, await scopeFor(handle, entity, chart, ctx || {}))).map((one) => one.ref)); /* `latest` stays the whole book's; only the refs are scoped */
  return { latest: (found.rows[0] && found.rows[0].latest) || null, refs };
}
/** BEFORE a file posts: its snapshot, or null for an accrual shop or a file of an ordered upload (assumed_links later/last plans once at the end, so there is no older-file note and no snapshot read) */
function snapshotFor(handle, entity, ctx) {
  return ctx.cashBasis && !ctx.links_mode ? snapshotOf(handle, entity, (ctx.world && ctx.world.chart) || [], ctx.currency, ctx) : null;
}
/** the one sentence when a file's own debtors rows are OLDER than rows already in (strict: the same day is settled by the order rules): the guessed links were planned without it. null when no link was guessed, nothing new came, or no date */
function olderFileNote(before, events, planned) {
  if (!before || !before.latest || !(planned.links.length || planned.settled.length)) return null;
  const days = events.filter((one) => !before.refs.has(one.ref)).map((one) => one.day).filter(Boolean).sort();
  return days.length && days[0] < before.latest
    ? 'This file is older than ones already in; the guessed links were made without it. Move files in oldest first, or check the links.'
    : null;
}
/** a file that waits for the last one: nothing planned, nothing written, the owner told once → null (no plan) */
function deferred(out) {
  out.notes.push('Matching payments to sales invoices waits for the last file of this move-in. Until it comes, these sales read as unpaid.');
  out.assumed = { deferred: true, links: 0, payments: 0, refused: 0, on_account: 0, reversed: 0 };
  return null;
}
/** the shop's setting an import runs under (the planner reads its tax periods), or undefined */
const shopOf = (ctx) => (ctx.world || {}).setting;
/** the planned writes in the order the books need them: the links, then the dated take-backs of the late pairs, then the pairs settled against their reversal */
const writeOrder = (planned) => planned.links.concat(planned.lateReversals.map((one) => Object.assign({ late: true }, one)), planned.settled);
/** one planned write: an allocation (stamped assumed:<rule>), or a late pair's dated take-back (stamped assumed:late) */
function writeLink(handle, entity, ctx, mark, link) {
  const Ledger = require('./move-in-ledger');
  return link.late ? Ledger.lateReverseTo(handle, entity, ctx, mark, Object.assign({ side: 'receivable' }, link)) : Ledger.allocateTo(handle, entity, ctx, mark, Object.assign({ side: 'receivable', note: stampOf(link.rule) }, link));
}
/** apply: each planned link is ONE allocation through the books' one writer (savepoint each); a refusal holds that link only. → the plan with `added` and `refused` */
async function applyAssumed(handle, entity, ctx, out, before) {
  if (!(await require('./books-return-tax-basis').isCashNow(handle, entity))) return null; /* only a cash-basis shop reads payments: an accrual shop's invoices are not touched */
  if (ctx.links_mode === 'later') return deferred(out); /* ORDER-1220: more files follow; the links are planned once, from every journal in date order, by the file that says it is the last */
  const chart = (ctx.world && ctx.world.chart) || [];
  const events = await worldOf(handle, entity, chart, ctx.currency, await scopeFor(handle, entity, chart, ctx), shopOf(ctx)); /* an import file plans the contacts it touched; out.assumed and the note count THIS file's links */
  const planned = planAssumed(events, ctx.currency);
  let step = 0, added = 0;
  const refused = [];
  for (const link of writeOrder(planned)) {
    try {
      await writeLink(handle, entity, ctx, 'mi_as_' + ++step, link);
      added++;
    } catch (error) {
      refused.push({ credit_ref: link.credit_ref, why: String(error.message || error) });
      if (refused.length <= MAX_REFUSED_SHOWN) out.rows.push({ line: 0, what: 'Assumed link ' + link.credit_ref + ' to ' + link.against_ref, why: String(error.message || error), code: 'refused' });
    }
  }
  const sentence = noteOf(Object.assign({}, planned, { payments: new Set(planned.links.map((link) => link.credit_ref)).size - new Set(refused.map((one) => one.credit_ref)).size }));
  out.notes.push(...[sentence, lateNoteOf(planned), lateDroppedNoteOf(planned), olderFileNote(before, events, planned)].filter(Boolean));
  out.assumed = { links: added, payments: planned.payments, refused: refused.length, on_account: planned.onAccount.length, reversed: planned.reversed };
  return Object.assign(planned, { added, refused });
}

/**
 * RULE-E-1218 option A (PM/verify/CASH-BAS-RULE-E-1218.md): the receipts of the period that were MORE than the contact had open, as the SAME planner reads them (planAssumed.onAccount over worldOf): they may be payments of invoices from
 * before the books started, which the cash basis does not count (R11). Words only, no figure moves. → { count, minor } | null when the period holds none (a cheap look first: a moved-in receipt on account dated in the period).
 */
async function excessIn(handle, entity, chart, currency, period) {
  const prefix = require('./move-in-ledger').MOVED_IN_PREFIX;
  const any = await handle.query(
    `SELECT 1 FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id
      WHERE p.entity_id = $1 AND p.side = 'receivable' AND p.ref_kind IN ('on_account', 'advance') AND p.ref = p.against_ref AND e.source_ref LIKE $2
        AND COALESCE(p.doc_date, e.posting_date) BETWEEN $3::date AND $4::date AND NOT EXISTS (SELECT 1 FROM party_item a WHERE a.entity_id = p.entity_id AND a.ref_kind = 'allocation' AND a.ref = p.ref) LIMIT 1`,
    [entity, prefix + '%', period.start, period.end]
  );
  if (!any.rows.length) return null;
  return excessOf(await worldOf(handle, entity, chart, currency), currency, period);
}
/** pure: the planner's receipts-above-what-is-open that fall in the period → { count, minor } | null */
function excessOf(events, currency, period) {
  const inside = planAssumed(events, currency).onAccount.filter((row) => row.day >= period.start && row.day <= period.end);
  return inside.length ? { count: inside.length, minor: moneyOps.sumMinor(inside, currency, (row) => row.minor) } : null;
}
/** the one sentence of the return for those receipts (the return's notes path), or null */
function excessNote(found, moneyWords) {
  if (!found) return null;
  return moneyWords(found.minor) + ' in ' + (found.count === 1 ? '1 receipt' : found.count + ' receipts') + ' is more than the customer had open. It may be payment of invoices from before the books started, which the cash basis does not count. The aged receivables report as at the day before the books start would settle it.';
}

module.exports = { writtenBefore, numberRank, planAssumed, lateNoteOf, lateDroppedNoteOf, worldOf, inJournalOrder, xeroNumberOf, applyAssumed, snapshotFor, snapshotOf, scopeFor, olderFileNote, noteOf, excessIn, excessOf, excessNote, kindOfRow, stampOf, isAssumed, STAMP, MAX_TWIN_DAYS, daysApart };
