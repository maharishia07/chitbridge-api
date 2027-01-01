'use strict';
/**
 * lib/books-event-guard.js — R12a + R4: what a typed Day book event (POST /events) meets just before the one writer.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      guardOf(entity, event) → the postEntry options every client_ref write door passes (AX-F-02) · posted(entity, { kind, ev }, door?) → the entry the one writer posted (+ `warnings` when it looks like an earlier one; door.lookBefore false: no look-alike scan, the refusals kept inside the write) · sameLines(composed, stored) · refuseOtherPayment(handle, entity, sent, first) · signature(lines, day)
 *             FIN-207, the bank line: referenceOf · refuseHeldRef (a proposal) · lineStillFree · flagSignedBank (a preview) · holdLine · claimed · takeBankLine (the writer and a payment);
 *             FIN-231: holdLine and takeBankLine also refuse a line whose entry still waits for the owner (refuseWaitingLine)
 * CALLED BY lib/books-action.js prepare · lib/books-manual.js post and preview · lib/books.js recordPayment (AW-F-01) · lib/books-period.js postOwn · routes/books.js POST /write-off (AX-F-02)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * FLOW      the event ──▶ books.previewEntry (the journal it WOULD post, nothing written) ──▶
 *             R12a  same client_ref (source_ref) already posted AND the journal differs  ──▶ 409 EVENT_REF_REUSED naming that entry_no; the same journal replays unchanged (duplicate: true)
 *             R4    another source_ref, same day, same accounts, same amounts, same party within WINDOW_MINUTES ──▶ still posts, answers warnings: [{ code: 'LOOKS_LIKE_EARLIER', entry_no, words }]
 * A journal is the comparison, not the raw body: the body's spelling (rupees or minor units, key order) cannot make one entry look like two, and nothing is hashed or stored anew (no migration).
 * Xero and QuickBooks warn on a probable duplicate and let it through; so does this. Never refuses on a look-alike.
 * ⚠️ Law is not a switch: this is a duplicate check on the typed door, it changes no posting rule.
 */
const WINDOW_MINUTES = 10;
const { sameAmount } = require('./books-same-amount');
const dayOf = (value) => (value ? require('./books-engines').ymd(value) : ''); /* the ONE day reader (books-engines.ymd) */
/** one entry's comparable shape: its day and its lines (account, Dr, Cr, party) in a fixed order */
function signature(lines, day) {
  const rows = (lines || []).map((line) => [line.account_id, Number(line.dr_minor), Number(line.cr_minor), line.party_id || ''].join('|')).sort();
  return day + '#' + rows.join(';');
}
const sameLines = (composed, stored) => signature(composed.lines, dayOf(composed.docDate)) === signature(stored.lines, dayOf(stored.doc_date));
/** the shop's entries made in the last WINDOW_MINUTES (the statement is inline: this module reads only the shop's own rows) */
async function recent(handle, entity) {
  const result = await handle.query(`SELECT entry_id, entry_no, source_ref FROM journal_entry WHERE entity_id = $1 AND created_at > now() - ($2::int * interval '1 minute') ORDER BY created_at DESC LIMIT 25`, [entity, WINDOW_MINUTES]);
  return result.rows || [];
}
/** the ONE comparison: a stored entry under this reference whose journal differs → 409 EVENT_REF_REUSED; the same journal passes (a replay) */
function refuseOther(event, composed, seen) {
  if (!seen || !event.source_ref || !composed || sameLines(composed, seen)) return;
  throw reused(event.source_ref, seen.entry_no);
}
/** the ONE refusal for a reference sent again with another body (events and payments both): 409 EVENT_REF_REUSED in words */
function reused(ref, entryNo) {
  const name = String(ref).replace(/^ev:[a-z_]+:/, ''), fix = entryNo ? 'To change it, reverse entry ' + entryNo + ' and enter it again (the books have no way to edit a posted entry).' : 'Open that payment in the books and check it first: a payment cannot be edited there.';
  return Object.assign(new Error('The reference ' + name + ' is already in the books as ' + (entryNo ? 'entry ' + entryNo : 'a payment') + ', with different details. Nothing was posted this time. ' + fix), { code: 'EVENT_REF_REUSED', refused: true, entry_no: entryNo || null });
}
/**
 * FIN-207: a bank line that already has a live entry under ANOTHER reference (another door or kind) → 409 EVENT_REF_REUSED naming it, never duplicate:true: the person asked for something else than what stands.
 * The entry under the asker's own reference passes (today's replay and compare). The caller holds the line's lock.
 */
async function refuseTakenLine(handle, entity, line, self) {
  const held = await require('./bank-source-ref').liveEntryOfBankLine(handle, entity, line, self);
  if (!held || held.source_ref === self.source_ref) return;
  throw lineTaken(held);
}
/** the one refusal of a books door for a line that is taken (a sale not yet in the books carries no number) */
function lineTaken(held) {
  const words = held.entry_no
    ? 'This bank line is already in the books as entry ' + held.entry_no + '. Nothing was posted this time. Reverse it first to change it.'
    : 'This bank line already has a sale of yours waiting. Nothing was posted this time. Open or cancel that sale first.';
  return Object.assign(new Error(words), { code: 'EVENT_REF_REUSED', refused: true }, require('./bank-source-ref').entryFields(held));
}
/** FIN-231: a bank line with an entry waiting for the owner is answered there and nowhere else → 409; `approves` = the action being approved, which may post its own line */
async function refuseWaitingLine(handle, entity, line, approves) {
  const waiting = await require('./books-action').waitingOn(handle, entity, line);
  if (!waiting || waiting === approves) return;
  const words = 'This bank line has an entry waiting for your OK. Nothing was posted this time. Open what is waiting, then approve it or return it.';
  throw Object.assign(new Error(words), { code: 'EVENT_REF_REUSED', refused: true, action_id: waiting });
}
/** before an event is read for a replay: its source's lock and its bank line's, then the refusal when the line has a live entry under another reference */
async function holdLine(handle, entity, event) {
  const line = require('./bank-source-ref').bankRefOfEvent(event);
  if (line || event.source_ref) await require('./books-store').lockSourceRef(handle, entity, event.source_ref, line);
  if (!line) return;
  await refuseTakenLine(handle, entity, line, { source_ref: event.source_ref });
  await refuseWaitingLine(handle, entity, line, event.approves);
}
/** after an entry is written, in its transaction: the line is claimed for it (b971), or the whole write is refused → the written answer */
async function claimed(handle, entity, event, written) {
  const line = require('./bank-source-ref').bankRefOfEvent(event);
  if (!line || !written || !written.entry_id || written.duplicate) return written;
  const held = await require('./bank-line-claim').claim(handle, entity, line, { entry_id: written.entry_id }, { source_ref: event.source_ref }, event.claim_side);
  if (held) throw lineTaken(held);
  return written;
}
/** a payment from a bank line takes that line's lock, then: the same press that waited here is answered with the first payment (replay); a line taken another way is refused → the replay | null */
async function takeBankLine(handle, entity, payment, replay) {
  if (!/^bank:/.test(String(payment.client_ref || ''))) return null;
  await require('./books-store').lockSourceRef(handle, entity, null, payment.client_ref);
  const again = await replay(handle, entity, payment);
  if (again) return again;
  await refuseTakenLine(handle, entity, payment.client_ref, {});
  await refuseWaitingLine(handle, entity, payment.client_ref, undefined);
  return again;
}
/** AW-F-01: POST /payments meets its first payment under the same client_ref. The same party, side, currency and amount replay unchanged; any other body is the same 409 as a Day book event. The stored row is the comparison: a refund, a foreign payment or a held cheque has no journal a preview could recompose.
 *  A BANK LINE ('bank:…') is compared on more: its day and the bills it settles too, and the refusal says it in words ("This bank line is already in the books as …"). */
async function refuseOtherPayment(handle, entity, sent, first) {
  if (!first) return;
  const bank = /^bank:/.test(String(sent.client_ref || ''));
  if (bank) await refuseReversedLine(handle, entity, first);
  const changed = await changedBody(handle, entity, sent, first, bank);
  if (!changed) return;
  const store = require('./books-store'), entry = await store.entryBySource(handle, entity, 'pay:' + first.payment_id);
  if (bank) throw bankLineReused(entry, first, ((await store.parties(handle, entity, [first.party_id]))[0] || {}).name, changed === 'later');
  throw reused(sent.client_ref, entry && entry.entry_no);
}
/** true when the body is another one than the stored payment (true), a bank line whose bills moved on since ('later'), or the same (false) */
async function changedBody(handle, entity, sent, first, bank) {
  if (!sameBody(sent, first)) return true;
  if (!(await require('./books-pay-account').sameAccount(handle, entity, sent, first))) return true; /* BANK-SECOND-ACCOUNT-1: another ledger under the same ref is another body */
  return bank ? bankLineChanged(handle, entity, sent, first) : false;
}
/** the stored payment and the body agree on party, side, currency, way and amount (a field one of them does not carry is not held against it) */
function sameBody(sent, first) {
  const same = (a, b) => a == null || b == null || String(a) === String(b);
  return ['party_id', 'direction', 'currency', 'mode'].every((key) => same(first[key], sent[key])) && sameAmount(first.amount_minor, sent.amount_minor, first.currency || sent.currency);
}
/** the line's first payment was reversed: answering it as a replay would say "added" when nothing is (a silent yes) → 409 in words naming both entries; until the line can be posted again under a derived ref */
async function refuseReversedLine(handle, entity, first) {
  const store = require('./books-store'), entry = await store.entryBySource(handle, entity, 'pay:' + first.payment_id);
  const back = entry && (await store.entryBySource(handle, entity, 'reverse:' + entry.entry_id));
  if (!back) return;
  throw Object.assign(new Error('This line was added as entry ' + entry.entry_no + ' and reversed as ' + back.entry_no + '. It cannot be added again from here yet. Record the payment under Receivables or Payables.'), { code: 'EVENT_REF_REUSED', refused: true, entry_no: entry.entry_no, reversed_by: back.entry_no });
}
/** a bank line sent again with another day or other bills → true. LIKE WITH LIKE: the bills the books hold now (own currency, reversed rows netted out) against the bills the body NAMES (amount above 0); the
 *  money left on account (an excess) is no bill and is in neither. A foreign line is compared on the bills it names (its figures are the bank's currency, the rows the books'). Anything the compare cannot tell
 *  (a body that names no bills and no "none", a foreign line with several bills) is a doubt: true, the 409 with the entry (harmless), never a replay. */
async function bankLineChanged(handle, entity, sent, first) {
  if (sent.received_at && dayOf(first.received_at) !== dayOf(sent.received_at)) return true;
  const named = (Array.isArray(sent.allocations) ? sent.allocations : []).filter((item) => require('./money').compareMinor(item.amount_minor, 0, sent.currency) === 1);
  if (!named.length && sent.allocate !== 'none') return true;
  const stored = await require('./books-store').paymentAllocations(handle, entity, first.payment_id);
  if (!named.length) return stored.length ? 'later' : false; /* sent as "on account": the books hold bills for it now (settled in Dues since) - the person did nothing wrong, the line is in the books */
  return billsDiffer(stored, named, sent.currency);
}
/** the bills the books hold against the bills the body names: true when they differ; a foreign line (its figures are the bank's currency) is compared on the one bill it names */
function billsDiffer(stored, named, currency) {
  if (stored.some((row) => row[2] !== String(currency))) return !(named.length === 1 && stored.length === 1 && stored[0][0] === String(named[0].against_ref));
  return stored.map((row) => row[0] + ':' + row[1]).join(';') !== askedBills(named, currency);
}
/** the bills a body names, one amount per bill (a bill named twice is added by the engine's strict sum), as the same sorted text the books' rows make */
function askedBills(allocations, currency) {
  const by = new Map();
  allocations.forEach((item) => by.set(String(item.against_ref), (by.get(String(item.against_ref)) || []).concat(item)));
  return [...by.keys()].sort().map((ref) => ref + ':' + require('./money').sumMinor(by.get(ref), currency, (item) => Number(item.amount_minor))).join(';');
}
/** the ONE refusal for a bank line already in the books: 409 EVENT_REF_REUSED, the entry to open named in the words and in entry_no; `later`: the books moved on since (money kept on account, settled in Dues) - nothing the person changed, so no "reverse it first" */
function bankLineReused(entry, first, partyName, later) {
  const entryNo = entry && entry.entry_no, amount = require('./money-words').moneyNamed(Number(first.amount_minor), first.currency);
  return Object.assign(new Error('This bank line is already in the books as ' + (entryNo ? 'entry ' + entryNo : 'a payment') + ': ' + amount + (partyName ? ', ' + partyName : '') + (later ? '.' : '. Reverse it first to change it.')), { code: 'EVENT_REF_REUSED', refused: true, entry_no: entryNo || null });
}
/** FIN-128: a replay whose payee memo is another one (or a payee_id where none was kept) is the same 409 as another journal; a replay that sends none keeps the first memo */
async function refuseOtherPayee(handle, entity, event, seen) {
  if (!(await require('./payee-memo').isOther(handle, entity, event, seen.entry_id))) return;
  const entryNo = seen.entry_no || ((await require('./books-store').entry(handle, entity, seen.entry_id)) || {}).entry_no; /* the lock's `seen` names the entry; the number is read only to say it */
  throw reused(event.source_ref, entryNo);
}
/** called by postEntry INSIDE its transaction after it took the reference's lock: compares the body with the COMMITTED winner */
async function onSeen(handle, entity, event, seen) {
  let composed;
  await refuseOtherPayee(handle, entity, event, seen);
  if (await require('./own-transfer').otherAccount(handle, entity, event)) throw reused(event.source_ref, seen.entry_no);
  /* AV-F-03: the body is compared BEFORE any lock answer — a replay with another amount in a hard-locked month is the same 409 as in an open one (ignoreLock: the journal, not its landing month) */
  try { composed = await require('./books').previewEntry(handle, entity, event, { ignoreLock: true }); } catch (error) { return noPreview(error); }
  if (composed && composed.ok) refuseOther(event, composed, await require('./books-store').entry(handle, entity, seen.entry_id));
}
/** the preview could not compose the journal: nothing to compare, logged; the real write meets the refusal and says it to the person */
function noPreview(error) {
  require('./logger').fellBack('books-event-guard: the preview did not compose; the one writer answers the person', error);
  return null;
}
/** the look-alike judgement before the write: the stored entry under this ref is compared (a different journal is refused), else a recent look-alike's entry_no → { later } or null */
async function judge(entity, event) {
  const books = require('./books'), store = require('./books-store');
  return require('../db').withEntity(entity, async (handle) => {
    let composed;
    try { composed = await books.previewEntry(handle, entity, event); } catch (error) { return noPreview(error); }
    if (!composed || !composed.ok) return null;
    const seen = event.source_ref && composed.duplicate ? await store.entry(handle, entity, composed.duplicate.entry_id) : null;
    refuseOther(event, composed, seen); /* a released line's preview names no duplicate (books-source-gen.released), so nothing is compared */
    if (seen) await refuseOtherPayee(handle, entity, event, seen);
    return { later: seen ? null : await lookalike(handle, entity, event, composed, store) };
  });
}
/** the first recent entry (another reference) whose day, accounts, amounts and party are the same → its entry_no, else null */
async function lookalike(handle, entity, event, composed, store) {
  for (const row of await recent(handle, entity)) {
    if (row.source_ref && row.source_ref === event.source_ref) continue;
    const other = await store.entry(handle, entity, row.entry_id);
    if (other && sameLines(composed, other)) return other.entry_no;
  }
  return null;
}
/** AX-F-02: the options a client-keyed write door hands postEntry so a reused ref with another journal is the same 409 (the ONE way a door asks for the guard; tests/books-ref-guard-scan.test.cjs lists the doors) */
const guardOf = (entity, event) => ({ onSeen: (handle, seen) => onSeen(handle, entity, event, seen) });
/** the door's own judgement, run inside the posting transaction after a replay was answered: a refund's cap, or a staff payment's owed figure (never both) */
function beforeOf(entity, built) {
  if (built.clearing) return { before: built.clearing.before }; /* a clearing journal: what is left of the item, judged under its lock */
  if (built.refund_of) return { before: require('./books-refund-cap').beforePost(entity, built.refund_of, built.ev.by) };
  if (built.numbering) return { before: require('./books-invoice-number').beforePost(entity, built) }; /* a keyed invoice with no typed number: the next number of the seller's invoice series, taken after the replay check */
  if (built.pay_run) return require('./pay-run-redo').steps(entity, built.pay_run, built.ev); /* a pay run redone, taken back, or for people: the money on it follows */
  return built.staff_payment ? require('./books-staff-payment').steps(entity, built.staff_payment) : {};
}
/** ⭐ EVERY reversal by an entry id (books.reverseEntry: the press, a held one, a statement undone): the pay money's refusals before, the advances that follow a payment after */
function reversalOpts(entity, entryId, options) {
  const redo = require('./pay-run-redo');
  return {
    before: async (handle) => {
      const why = (await redo.plainRefusals(handle, entity, [String(entryId)])).get(String(entryId));
      if (why) throw Object.assign(new Error(why.words), { code: why.code, status: 409, refused: true });
      if (options.before) await options.before(handle);
    },
    after: (handle, written) => redo.afterPaymentReversal(handle, entity, entryId, { date: written.posting_date, by: options.by })
  };
}
/** the one writer's answer; a series number taken for a post that did not write goes back (refused, or a lost race answered as the winner's entry) */
async function postedOrGiveBack(entity, built, opts) {
  let out;
  try {
    out = await require('./books').postEntry(null, entity, built.ev, opts);
  } catch (failure) {
    await require('./books-invoice-number').giveBackIf(entity, built, null);
    throw failure;
  }
  await require('./books-invoice-number').giveBackIf(entity, built, out);
  return out;
}
/** the options of a door that makes no look before the write: the request's own settings row (read once by the books gate; this request only, never kept across requests) */
const lookInsideOptions = (door) => ({ setting: door.setting || undefined });
/** a door's own look before the write and record after it; an event that already has a look keeps it, and the second one is a mistake */
function addDoorHooks(opts, door) {
  if (door.before) {
    if (opts.before) throw new Error('books-event-guard: this event already has its own check before the write (refund, numbering or wage); a second one would replace it');
    opts.before = door.before;
  }
  if (door.after) opts.after = then(opts.after, door.after);
}
/** two records after the write, the event's own first */
const then = (own, more) => (own ? async (handle, written) => { await own(handle, written); await more(handle, written); } : more);
/** a line answered as anything else that is the other side of a move between own banks: asked inside the writing transaction, on the lines just written; the refusal undoes the write */
function askAboutOtherSide(entity, event, opts) {
  if (!require('./bank-source-ref').bankRefOfEvent(event)) return;
  const own = opts.after;
  opts.after = async (handle, written) => {
    await require('./own-transfer').guardOtherAnswer(handle, entity, event, written.entry_id);
    if (own) await own(handle, written);
  };
}
/** a move between two of the shop's banks, from a statement line: asked about before the write (lib/own-transfer), ahead of any look the door itself brought */
function askAboutTransfer(entity, event, opts) {
  if (event.type !== 'contra') return askAboutOtherSide(entity, event, opts);
  const own = opts.before;
  opts.before = async (handle) => {
    await require('./own-transfer').guard(handle, entity, event);
    if (own) await own(handle);
  };
}
/** ⭐ THE STEPS BEFORE POSTING, the one list every door takes (a direct entry here; a held one through lib/books-held-post): the door's own check or number, a move between own banks, money already in the books */
function writeSteps(entity, built, opts, door) {
  Object.assign(opts, beforeOf(entity, built)); /* a refund naming a sale, or a payment of wages or super: the cap or the owed figure judged inside the posting transaction */
  addDoorHooks(opts, door || {});
  askAboutTransfer(entity, built.ev, opts);
  require('./bank-money-in-guard').askIfMoneyStands(entity, built, opts); /* money in as a sale or as the owner's money: not counted twice */
  return opts;
}
/**
 * post through the one writer; a look-alike rides on the answer as a non-blocking warning.
 * door.lookBefore === false (lib/books-events-batch, a statement's lines in one request): NO look before the write. Its two outcomes are kept another way: the reused-reference refusal is made inside the posting
 * transaction (onSeen, for a live entry; a reversed bank line holds nothing), and the look-alike warning was never in a batch answer (the batch row carries no warnings), so its scan is not run.
 */
async function posted(entity, built, door) {
  const lookInside = !!door && door.lookBefore === false;
  const found = lookInside ? null : await judge(entity, built.ev);
  const opts = Object.assign({ onSeen: (handle, seen) => onSeen(handle, entity, built.ev, seen) }, lookInside ? lookInsideOptions(door) : {});
  writeSteps(entity, built, opts, door);
  const out = Object.assign({ kind: built.kind }, await postedOrGiveBack(entity, built, opts));
  noteAndWarn(out, built, door, found);
  return out;
}
/** what rides on a posted answer: the clearing's note and the look-alike warning */
function noteAndWarn(out, built, door, found) {
  const said = built.clearing && out.ok ? built.clearing.note(door && door.reader) : null;
  if (said) out.note = [out.note, said].filter(Boolean).join(' ');
  if (found && found.later && !out.duplicate && out.ok) out.warnings = [{ code: 'LOOKS_LIKE_EARLIER', entry_no: found.later, words: 'This looks like ' + found.later + ': the same day, accounts, amounts and party within minutes. It was posted; if it was a repeat, reverse it.' }];
}
/** the bank line a prepared body names ('bank:…'), else null */
const bankLineOfBody = (body) => (body && /^bank:/.test(String(body.client_ref || '')) ? require('./books-input').clientRef(body.client_ref) : null);
/** FIN-207: a bank line is asked of the one reader: every door and kind, and only a LIVE entry → throws ACTION_REF_POSTED (the prepare door's own refusal, handed in) */
async function refuseTakenBankRef(handle, store, ref, refusal) {
  await require('./books-store-locks').lockSourceRef(handle, store, null, ref);
  const held = await require('./bank-source-ref').liveEntryOfBankLine(handle, store, ref);
  if (held) throw refusal('ACTION_REF_POSTED', 409, 'This reference already holds entry ' + held.entry_no + '. It is not prepared again.');
}
/** the reference an action is filed under. FIN-207: a proposal for a bank line takes the line's own, whatever else the caller sent; a staff press with no reference is the same action while it waits; else null */
function referenceOf(input, body, hash, staff) {
  return bankLineOfBody(body) || require('./books-input').clientRef(input.client_ref) || (staff ? 'held-' + hash.slice(0, 24) : null);
}
/** the writer's own question about a bank line, asked for a preview: the same function and the same words as Save (nothing is locked past this read, nothing written) */
async function lineStillFree(entity, event) {
  const line = require('./bank-source-ref').bankRefOfEvent(event);
  if (!line) return;
  await require('../db').withEntity(entity, (handle) => require('./books-event-guard').refuseTakenLine(handle, entity, line, { source_ref: event.source_ref }));
}
/** R7-09: add the flag BANK_MONTH_SIGNED to a preview whose date falls inside a bank sign-off of an account the entry touches (a warning, never a refusal; the sign-off then reads as out of date) */
async function flagSignedBank(entity, c, out) {
  const ids = [...new Set(c.lines.map((item) => (c.C.byCode.get(String(item.code)) || {}).account_id).filter(Boolean))];
  if (!ids.length || !c.when || !c.when.date) return;
  const over = await require('../db').withEntity(entity, (handle) => require('./bank-rec-log').signedOver(handle, entity, ids, c.when.date)); /* (test: both seams are replaceable) */
  if (!over.length) return;
  out.flags.push({ code: 'BANK_MONTH_SIGNED', message: 'The bank was signed off for ' + over[0].period_from + ' to ' + over[0].period_to + ' and this entry is dated ' + c.when.date + ' inside it. If you save it, that sign-off will show as out of date until the bank is reconciled again.' });
}
/** a proposal's reference that already holds an entry → 409 ACTION_REF_POSTED: a bank line is asked of its one reader, any other reference of the entries filed under it */
async function refuseHeldRef(handle, store, ref, refusal) {
  if (/^bank:/.test(ref)) return refuseTakenBankRef(handle, store, ref, refusal);
  const posted = await handle.query(`SELECT entry_no FROM journal_entry WHERE entity_id = $1 AND (source_ref = $2 OR (source_ref LIKE 'ev:%' AND right(source_ref, length($4::text) + 1) = ':' || $4::text) OR source_ref IN (SELECT 'action:' || action_id::text FROM books_action_step WHERE store = $1 AND action_ref = $3 AND step = 'accepted') OR source_ref IN (SELECT 'manual:suspense-clear:' || btrim(COALESCE(body->>'clears_suspense', body->'event'->>'clears_suspense')) || ':action-' || action_id::text FROM books_action_step WHERE store = $1 AND action_ref = $3 AND step = 'prepared' AND COALESCE(body->>'clears_suspense', body->'event'->>'clears_suspense') IS NOT NULL)) LIMIT 1` /* a queued clear carries the action inside its link to the item */, [store, require('./bank-source-ref').sourceRefOf('manual', ref), ref, ref]);
  if (posted.rows.length) throw refusal('ACTION_REF_POSTED', 409, 'This reference already holds entry ' + posted.rows[0].entry_no + '. It is not prepared again.');
}

/** a door's own judgement, inside this transaction, after a replay was answered (suspense clears) */
async function ownCheckBefore(handle, opts) {
  if (opts && opts.before) await opts.before(handle);
}
/** a door's own record of the post, in this transaction: its failure means no entry (called outside the catch, so it is never answered as a repeat) */
async function ownRecordAfter(handle, written, opts) {
  if (opts && opts.after) await opts.after(handle, written);
}
module.exports = { reversalOpts, writeSteps, ownCheckBefore, ownRecordAfter, referenceOf, refuseHeldRef, lineStillFree, flagSignedBank, holdLine, claimed, takeBankLine, refuseTakenLine, lineTaken, sameBody, posted, onSeen, refuseOtherPayee, guardOf, refuseOther, refuseOtherPayment, sameLines, signature, WINDOW_MINUTES };
