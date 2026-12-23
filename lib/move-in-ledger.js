// @stage tested
// @stage-note [BOOKS · MOVE IN · HISTORY] a practice moves a client's posted journals in from Xero / QuickBooks Online as a journal-shaped file, and proves the books against THEIR trial balance.
'use strict';
/**
 * lib/move-in-ledger.js — THE GENERAL LEDGER OF A MOVE-IN (REQ-MOVE-IN-QB-XERO-HISTORY-2026-12-04, slice 1) and its PROOF against their trial balance.
 * OWNS      the `general_ledger` kind (one row per journal line; the rows of one journal become ONE entry) and the `proof_trial_balance` kind (their closing trial
 *           balance, read as a proof input: it writes nothing) · plan and apply of both · the hold codes of a journal
 * CALLED BY lib/move-in.js (KINDS, PLANNERS, apply) — the file readers, the column guess, the country gate and the proof store are THAT file's, not copied here
 * FLOW      cells ──▶ plan (pure: group by journal, resolve accounts, hold what cannot land) ──▶ apply (each journal = ONE `manual` entry through Books.postEntry,
 *           its own savepoint, strict date) ──▶ proof_trial_balance: our trial balance (Books.trialBalance, the ONE reader) against theirs, every difference named
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-connect
 * RISK      money
 * ⭐ NOTHING HERE COMPUTES TAX OR MONEY: a journal's own lines are posted as they are (their GST line is a line on the GST ledger, never recomputed from a tax name);
 *    a journal that does not balance, names an account the shop lacks, falls outside the dates, or that the books refuse (a locked month) is HELD with its code and
 *    sentence, never guessed and never moved to another date. Owner-only in this slice: the firm seat is slice 3 of the requirement.
 */
const crypto = require('crypto');
const moneyOps = require('./books-money-ops'); /* the ONE place minor units are added and subtracted */
const { known } = require('./knownerr'); /* the ONE translation of a database fault into a registered code and a shop sentence */

const HOLD = { party: 'party', unbalanced: 'unbalanced', account: 'account', amount: 'amount', date: 'date', date_range: 'date_range', before_start: 'before_start', refused: 'refused' };
const MAX_REF = 120;
const MOVED_IN_PREFIX = 'movein-gl:'; /* the ONE home of the source_ref a moved-in journal is posted under */
/** true when an entry's source_ref says it was moved in from their general ledger (the BAS reader asks this, never the string) */
const isMovedIn = (sourceRef) => String(sourceRef || '').startsWith(MOVED_IN_PREFIX);
const trimmed = (value) => String(value == null ? '' : value).trim().replace(/\s+/g, ' ');
const lower = (value) => trimmed(value).toLowerCase();
const upper = (value) => trimmed(value).toUpperCase();
const row_ = (line, what, action, why, data) => ({ line, what: what || '', action, why, data: data || null });
const hold_ = (line, what, code, why, data) => Object.assign(row_(line, what, 'hold', why, data), { code });
/** what this file borrows from lib/move-in (the readers of a cell, the account lookup, the party index) — loaded when asked, the two files call each other */
const depsOf = () => Object.assign({}, require('./move-in'), { row_, hold_, lower, upper, trimmed });

/** the two kinds this file adds to the move-in's KINDS; `trialFields` are the trial balance kind's own (their closing TB reads exactly as an opening one does) */
function kinds(trialFields) {
  return {
    general_ledger: {
      label: 'General ledger (journals)',
      fields: [
        { key: 'date', label: 'Date', req: true, syn: ['date', 'journal date', 'transaction date', 'txn date', 'posting date'] },
        { key: 'account', label: 'Account', req: true, syn: ['account', 'account name', 'ledger', 'account code and name'] },
        { key: 'debit', label: 'Debit', req: false, syn: ['debit', 'dr', 'debit amount', 'debits'] },
        { key: 'credit', label: 'Credit', req: false, syn: ['credit', 'cr', 'credit amount', 'credits'] },
        { key: 'journal', label: 'Journal number', req: false, syn: ['journal number', 'journal no', 'journal', 'journal id', 'journalnumber', 'txn id', 'transaction id', 'num'] },
        { key: 'source', label: 'Source', req: false, syn: ['source', 'source type', 'type', 'transaction type'] },
        { key: 'reference', label: 'Reference', req: false, syn: ['reference', 'ref', 'invoice number', 'doc number', 'number'] },
        { key: 'description', label: 'Description', req: false, syn: ['description', 'memo', 'narration', 'details'] },
        { key: 'contact', label: 'Contact', req: false, syn: ['contact', 'contact name', 'name', 'customer', 'supplier', 'vendor', 'payee'] },
        { key: 'code', label: 'Their code', req: false, syn: ['account code', 'code', 'account number'] },
        { key: 'tax_code', label: 'Tax code', req: false, syn: ['tax code', 'gst code', 'tax rate name', 'gst rate name', 'tax type', 'tax name'] },
        { key: 'posted', label: 'Posted date', req: false, syn: ['posted date', 'date posted', 'posted at', 'posted on'] } /* b959: when THEIR system posted the journal (Xero); stored beside the date, read by no figure yet */
      ]
    },
    proof_trial_balance: { label: 'Their trial balance (proof only)', fields: trialFields }
  };
}

/** a plan row of one journal (the line is the file's first line of it) */
const journalRow = (deps, group, action, why, data, code) =>
  action === 'hold' ? deps.hold_(group.line, group.what, code, why, data) : deps.row_(group.line, group.what, action, why, data);

/** the rows of the file grouped into journals: their journal number, else date + source + reference (a file with no number) — order kept */
function groupJournals(rows, deps) {
  const groups = new Map();
  rows.forEach((item) => {
    const date = deps.isoDate(item.date);
    const key = deps.trimmed(item.journal) ? 'J:' + deps.trimmed(item.journal) : 'G:' + (date || item.date) + '|' + deps.trimmed(item.source) + '|' + deps.trimmed(item.reference);
    if (!groups.has(key)) groups.set(key, { key, line: item.line, date, number: deps.trimmed(item.journal), source: deps.trimmed(item.source), reference: deps.trimmed(item.reference), posted: null, items: [] });
    const group = groups.get(key);
    group.posted = group.posted || require('./books-source-posted').postedAtOf(item.posted); /* the journal's first line that says one */
    group.items.push(item);
  });
  return Array.from(groups.values());
}

/** the ledger a journal line lands on: THEIR code, else the name, else a control account by the name their system gives it — null when the shop has none */
function accountOf(chart, item, deps) {
  const { account, code } = deps.accountCode(item.account, item.code);
  const found = deps.ledgerOfAccount(chart, code, account);
  return found && !found.is_group ? found : null;
}

/** a line on the customers or suppliers control must name its contact (the books refuse a control line with no party): the shop's own party by name, else the journal is HELD */
function partyOf(ledger, item, parties, deps) {
  const names = parties[ledger.role];
  if (!names) return {};
  const found = names.get(deps.lower(item.contact));
  return found ? { party_id: found.party_id } : { code: HOLD.party, why: 'Line ' + item.line + ' is on ' + ledger.name + ' and needs a contact the shop already has ("' + deps.trimmed(item.contact) + '"): move the contacts in first.' };
}
/** a line's debit and credit in minor units → { debit, credit } or { code, why } when an amount is not a number or both sides are filled */
function amountsOf(item, deps, currency) {
  const debit = deps.trimmed(item.debit) ? deps.toMinor(item.debit, currency) : 0,
    credit = deps.trimmed(item.credit) ? deps.toMinor(item.credit, currency) : 0;
  if (debit === null || credit === null) return { code: HOLD.amount, why: 'Line ' + item.line + ' has an amount that is not a number.' };
  if (debit && credit) return { code: HOLD.amount, why: 'Line ' + item.line + ' has both a debit and a credit.' };
  return { debit, credit };
}

/** one journal's lines in minor units with their ledgers → { lines } or { code, why } */
function readLines(group, chart, deps, currency, parties, taxOf) {
  const lines = [];
  for (const item of group.items) {
    const amount = amountsOf(item, deps, currency);
    if (amount.code) return amount;
    if (!amount.debit && !amount.credit) continue;
    const named = accountOf(chart, item, deps),
      ledger = named && require('./move-in-names').controlFor(chart, named, item.contact, parties); /* a line that names a known contact goes to the control with that party; one that names none stays on its own ledger */
    if (!ledger) return { code: HOLD.account, why: 'Line ' + item.line + ': the shop has no ledger "' + deps.trimmed(item.account) + '" — move the chart of accounts in first.' };
    const held = partyOf(ledger, item, parties, deps);
    if (held.code) return held;
    const stamped = taxOf(item, ledger);
    if (stamped.code) return stamped;
    lines.push(Object.assign({ line: item.line, code: ledger.code, name: ledger.name, role: ledger.role, nature: ledger.nature, dr_minor: amount.debit, cr_minor: amount.credit, party_id: held.party_id || null }, stamped.stamp));
  }
  return { lines };
}

/** the idempotency key: their journal number, else a hash over the SORTED content (a re-sorted file is the same journal) */
function sourceRefOf(source, group, lines) {
  if (group.number) return (MOVED_IN_PREFIX + source + ':' + group.number).slice(0, MAX_REF);
  const body = lines.map((item) => [group.date, item.code, item.dr_minor, item.cr_minor].join('|')).sort().join(';') + '#' + group.source + '#' + group.reference;
  return MOVED_IN_PREFIX + source + ':h' + crypto.createHash('sha1').update(body).digest('hex').slice(0, 24);
}

/** a journal with no date, or after the end date → { code, why }, else null */
function dateRefusal(group, end) {
  if (!group.date) return { code: HOLD.date, why: 'The date on line ' + group.line + ' is not a date.' };
  const words = (day) => require('./books').dateWords(day);
  return end && group.date > end ? { code: HOLD.date_range, why: words(group.date) + ' is after the end date ' + words(end) + '. Set the end date (as_at) to ' + words(group.date) + ' or later and check again.' } : null;
}

/** the ONE sentence for an end date nobody gave (the door read it as the start of the financial year): [] when the owner declared it, or none is known */
function undeclaredEndNote(input) {
  if (input.as_at_declared !== false || !input.as_at) return [];
  return ['No end date was given, so your journals are read up to ' + require('./books').dateWords(input.as_at) + ', the start of your financial year. Set the end date (as_at) to the last day of your file and check again.'];
}

/** the entry's narration: where it came from and which journal (at most 200 characters) */
function narrationOf(srcWord, group) {
  const parts = ['Moved in from ' + srcWord, group.source, group.reference && group.reference, group.number && 'journal ' + group.number];
  return parts.filter(Boolean).join(' · ').slice(0, 200);
}

/** one journal's plan row: add, skip (nil) or hold with its code — the date, the lines (accounts, contacts, amounts), the balance, in that order */
function planJournal(group, input, ctx) {
  const { deps, chart, currency, parties, srcWord } = ctx;
  group.what = 'Journal ' + (group.number || group.reference || group.date || 'line ' + group.line);
  const dated = dateRefusal(group, input.as_at);
  if (dated) return journalRow(deps, group, 'hold', dated.why, null, dated.code);
  if (ctx.first && group.date < ctx.first) return journalRow(deps, group, 'hold', require('./books').dateWords(group.date) + ' is before your books start (' + require('./books').dateWords(ctx.first) + '). Start your books earlier to move it in.', null, HOLD.before_start);
  const read = readLines(group, chart, deps, currency, parties, ctx.taxOf);
  if (read.code) return journalRow(deps, group, 'hold', read.why, null, read.code);
  if (!read.lines.length) return journalRow(deps, group, 'skip', 'Nil: every line is 0.00, nothing to post.', null);
  const debitTotal = moneyOps.sumMinor(read.lines, currency, (item) => item.dr_minor),
    creditTotal = moneyOps.sumMinor(read.lines, currency, (item) => item.cr_minor);
  if (debitTotal !== creditTotal) return journalRow(deps, group, 'hold', 'The lines do not balance: debits ' + deps.moneyWords(debitTotal, currency) + ', credits ' + deps.moneyWords(creditTotal, currency) + '.', null, HOLD.unbalanced);
  const narration = narrationOf(srcWord, group);
  const data = { date: group.date, posted_at: group.posted, lines: read.lines, source_ref: sourceRefOf(input.source, group, read.lines), narration, dr_minor: debitTotal, cr_minor: creditTotal, document: documentOf(group, read.lines), receipt: receiptOf(read.lines) };
  return journalRow(deps, group, 'add', deps.moneyWords(debitTotal, currency) + ' on ' + read.lines.length + ' lines, ' + group.date + '.', data);
}

/**
 * CON-203: what a journal is to the customers / suppliers control — a BILL (a sale or purchase), or a PAYMENT / RECEIPT of one — with the number it names (Xero Reference, QBO Ref No).
 * → { reference, side, party_id, amount_minor, kind } or null (no number, no party control line, or neither).
 */
function documentOf(group, lines) {
  const control = lines.find((line) => line.party_id && (line.role === 'debtors' || line.role === 'creditors'));
  if (!group.reference || !control) return null;
  const receivable = control.role === 'debtors';
  const payment = /payment|receipt/i.test(group.source);
  const bill = moneyOps.signMinor(receivable ? control.dr_minor : control.cr_minor) === 1;
  return payment || bill ? { reference: group.reference, side: receivable ? 'receivable' : 'payable', party_id: control.party_id, amount_minor: control.dr_minor || control.cr_minor, kind: payment ? 'payment' : 'bill' } : null;
}

/**
 * CASH-BAS-LINKS-1218: a customer RECEIPT read from its own lines, whatever the file calls it (a Xero journal export has no source word): a credit to the debtors control with a contact, against a debit to a bank or other
 * asset ledger and none to income. It is filed as a payment (credit_kind), so the cash basis can be told which invoice it paid; a credit note (debit to income) and a write-off (debit to an expense) are not receipts.
 */
function receiptOf(lines) {
  const control = lines.find((line) => line.role === 'debtors' && line.party_id && !moneyOps.isZeroMinor(line.cr_minor));
  const toAsset = lines.some((line) => line.role !== 'debtors' && line.nature === 'asset' && !moneyOps.isZeroMinor(line.dr_minor));
  return !!control && toAsset && !lines.some((line) => line.nature === 'income' && !moneyOps.isZeroMinor(line.dr_minor));
}

/** MOVEIN-PAST-YEAR-1: the ledger's first day the dry run holds a journal against (books.ledgerStart of the setting the plan is made with: the lowered copy in a preview); null = not known */
function ledgerFirstDay(world) {
  const setting = world && world.setting;
  if (!setting) return null;
  const Books = require('./books');
  return Books.ledgerStart(setting, Books.packOf(setting));
}
/** the earliest journal day of the file (a day with no date reads as none); null for an empty file */
function earliestDay(rows) {
  const days = groupJournals(rows || [], depsOf()).map((group) => group.date).filter(Boolean).sort();
  return days[0] || null;
}

/** the dry run of the general ledger: one row per journal */
function planLedger(input) {
  const deps = depsOf();
  const ctx = {
    deps,
    chart: deps.chartIndex(input.world),
    currency: input.currency || input.pack.currency,
    first: ledgerFirstDay(input.world),
    srcWord: input.source === 'qbo' ? 'QuickBooks' : 'Xero',
    taxOf: (item, ledger) => require('./move-in-tax-code').stampOf(input.map, input.source, item.tax_code, ledger, item.line),
    parties: { debtors: deps.billParties_(input.world || {}, 'customer', input.source).byName, creditors: deps.billParties_(input.world || {}, 'supplier', input.source).byName }
  };
  const rows = groupJournals(input.rows, deps).map((group) => planJournal(group, input, ctx));
  return { rows, refusal: null, notes: ['History is posted as the journals stand: nothing is recomputed, a journal the books refuse is held with its reason.'].concat(undeclaredEndNote(input)) };
}

/** the tax codes the plan read for a journal's lines, as the store matches them: the ledger's code and the amounts */
const taxCodesOf = (data) => data.lines.filter((line) => line.tax_code).map((line) => ({ code: String(line.code), dr_minor: line.dr_minor, cr_minor: line.cr_minor, tax_code: line.tax_code }));

/** one journal posted as ONE manual entry on its own savepoint → the books' answer; a refusal rolls back to the savepoint and is thrown on */
async function postJournal(handle, entity, data, ctx, mark) {
  const fromMinor = require('./books-cashflow').fromMinor;
  await handle.query('SAVEPOINT ' + mark);
  try {
    const posted = await require('./books-source-posted').within(data.posted_at, () => require('./books-line-tax-code').within(taxCodesOf(data), () => require('./books').postEntry(handle, entity, {
      type: 'manual',
      owner: true,
      strict_date: true,
      date: data.date,
      currency: ctx.currency,
      narration: data.narration,
      source_ref: data.source_ref,
      credit_kind: (data.document && data.document.kind === 'payment') || (data.receipt && ctx.cashBasis) ? 'payment' : undefined,
      by: ctx.by || null,
      lines: data.lines.map((line) => Object.assign({ account: line.code, dr: fromMinor(line.dr_minor, ctx.currency), cr: fromMinor(line.cr_minor, ctx.currency), party: line.party_id || undefined }, line.rate === undefined ? {} : { rate: line.rate }))
    })));
    await handle.query('RELEASE SAVEPOINT ' + mark);
    return posted;
  } catch (error) {
    await handle.query('ROLLBACK TO SAVEPOINT ' + mark);
    throw error;
  }
}

/** the books' answer to one journal, counted on the outcome: added · already moved in (skipped) · not switched on / refused (held, with the code and the books' own reason) */
function countAnswer(out, item, posted) {
  if (posted.duplicate) {
    out.skipped++;
    out.rows.push({ line: item.line, what: item.what, why: 'Already moved in as ' + (posted.entry_no || 'an earlier entry') + ' — nothing was posted twice.' });
  } else if (posted.ok === false) {
    out.held++;
    out.rows.push({ line: item.line, what: item.what, why: 'The books are not switched on.', code: HOLD.refused });
  } else out.added++;
}

const documentKey = (document) => [document.side, document.party_id, String(document.reference).toLowerCase()].join('|');
/** a payment journal that names a bill moved in (this file's journals, or an open bill already in the books) settles it through the books' allocation writer; a bill journal is remembered */
async function settleDocument(handle, entity, item, ctx, { bills, out, mark }) {
  const document = item.data.document;
  if (!document) return;
  if (document.kind === 'bill') return void bills.set(documentKey(document), item.data.source_ref);
  const target = bills.get(documentKey(document)) || (await openBillRef(handle, entity, ctx, document));
  const said = (why) => out.notes.push('Payment ' + document.reference + ' (' + item.what + ') stays on account: ' + why);
  if (!target) return said('no invoice or bill with that number was moved in for this contact.');
  try {
    await allocateTo(handle, entity, ctx, mark, { side: document.side, party_id: document.party_id, credit_ref: item.data.source_ref, date: item.data.date, against_ref: target, amount_minor: document.amount_minor });
  } catch (error) {
    said(heldWhy(error).why);
  }
}
/** THE ONE WRITER OF A MOVED-IN LINK: one payment applied to one bill through the books' allocation door, on its own savepoint; a refusal rolls back to it and is thrown on (CON-203 and the payment-links kind both call this) */
async function allocateTo(handle, entity, ctx, mark, link) {
  await handle.query('SAVEPOINT ' + mark);
  try {
    await require('./books-item-stamp').within(link.note, () => require('./books').postEntry(handle, entity, { /* the stamp (assumed:<rule>) rides on the allocation's party rows */
      type: 'allocation', side: link.side, party: link.party_id, credit_ref: link.credit_ref, date: link.date, currency: ctx.currency, by: ctx.by || null,
      allocations: [{ against_ref: link.against_ref, amount_minor: link.amount_minor }]
    }));
    await handle.query('RELEASE SAVEPOINT ' + mark);
  } catch (error) {
    await handle.query('ROLLBACK TO SAVEPOINT ' + mark);
    throw error;
  }
}
/** a receipt taken back AFTER its tax period was lodged (rule u, lodged period): the DATED reversal rows of its assumed allocations, through the books' one writer (savepoint, like allocateTo); the stamp assumed:late rides on the rows */
async function lateReverseTo(handle, entity, ctx, mark, link) {
  await handle.query('SAVEPOINT ' + mark);
  try {
    await require('./books-item-stamp').within(require('./books-allocation-sql').LATE_NOTE, () => require('./books').postEntry(handle, entity, { type: 'allocation_reversal', side: link.side, party: link.party_id, credit_ref: link.credit_ref, date: link.date, currency: ctx.currency, by: ctx.by || null }));
    await handle.query('RELEASE SAVEPOINT ' + mark);
  } catch (error) {
    await handle.query('ROLLBACK TO SAVEPOINT ' + mark);
    throw error;
  }
}
/** an open bill of that number already in the books for that contact (moved in by the open bills file): its ref, or null */
async function openBillRef(handle, entity, ctx, document) {
  const control = (ctx.world.chart || []).find((account) => account.role === (document.side === 'payable' ? 'creditors' : 'debtors'));
  const owners = control ? await require('./books-store').itemOwners(handle, entity, control.account_id, [String(document.reference)]) : [];
  return owners.some((owner) => String(owner.party_id) === String(document.party_id)) ? String(document.reference) : null;
}

/** why one journal was held, in the shop's words: a refusal thrown on purpose keeps its own sentence; a database fault (a statement timeout) is answered by knownerr with its REGISTERED code (STATEMENT_TIMEOUT), never the driver's text; anything else says only that nothing was saved */
const NOT_SAVED = 'This journal could not be saved just now. Nothing was changed. Try the file again.';
function heldWhy(error) {
  if (error && error.refused === true && error.message) return { why: String(error.message), code: HOLD.refused };
  const answer = known(error);
  return answer ? { why: String(answer.body.message), code: answer.body.code } : { why: NOT_SAVED, code: HOLD.refused };
}

/** the contacts a journal names (its lines' party, and its document's): the ones this import file touches, whose assumed links are planned after it (a superset: a held or duplicate journal's contacts count too) */
function partiesOf(data) {
  return [].concat((data.lines || []).map((line) => line.party_id), data.document ? [data.document.party_id] : []).filter(Boolean).map(String);
}
/** apply: each journal ONE manual entry on the caller's transaction, its own savepoint — a refusal (a locked month, a date before the books) holds THAT journal only */
async function applyLedger(handle, entity, planned, ctx, out) {
  /* A0-14: a nil journal is a SKIPPED one in the count too, so added + skipped + held = the journals in the file */
  planned.rows.filter((item) => item.action === 'skip').forEach((item) => {
    out.skipped++;
    out.rows.push({ line: item.line, what: item.what, why: item.why });
  });
  ctx.cashBasis = await require('./books-return-tax-basis').isCashNow(handle, entity); /* only a cash-basis shop files a customer receipt as a payment (the assumed links read it) */
  ctx.touchedParties = new Set(planned.rows.filter((row) => row.action === 'add').flatMap((row) => partiesOf(row.data)));
  const before = await require('./move-in-assumed-links').snapshotFor(handle, entity, ctx); /* what was in BEFORE this file: the older-file note reads it (none on a file of an ordered upload) */
  let step = 0, duplicates = 0;
  const bills = new Map();
  const journalCount = planned.rows.filter((row) => row.action === 'add').length;
  for (const item of planned.rows.filter((row) => row.action === 'add')) {
    try {
      const posted = await postJournal(handle, entity, item.data, ctx, 'mi_gl_' + ++step);
      countAnswer(out, item, posted);
      if (posted.duplicate) duplicates++;
      if (!posted.duplicate) await settleDocument(handle, entity, item, ctx, { bills, out, mark: 'mi_al_' + step });
    } catch (error) {
      out.held++;
      out.rows.push(Object.assign({ line: item.line, what: item.what }, heldWhy(error)));
    }
  }
  if (journalCount > 0 && duplicates === journalCount) return out; /* BAS-X3-NONDET-1: a file whose every journal was already in plans no links (a replay is a no-op, never a second planning pass) */
  await require('./move-in-assumed-links').applyAssumed(handle, entity, ctx, out, before); /* CASH-BAS-LINKS-1218: the customer receipts of the moved-in sales, matched to invoices by assumption (cash-basis shops only), shown to the owner as such */
  return out;
}

/** one row of their trial balance: the ledger it lands on here (or null) and their net (Dr +) */
function proofRow(item, chart, deps, currency) {
  const { account, code } = deps.accountCode(item.account, item.code);
  if (/^(total|totals|grand total)$/i.test(account) || (!account && !code)) return deps.row_(item.line, account || 'Total', 'skip', 'A total row.');
  const amount = amountsOf(item, deps, currency);
  if (amount.code) return deps.row_(item.line, account, 'skip', 'Not an amount.');
  const ledger = accountOf(chart, item, deps),
    balance = moneyOps.diffMinor(amount.debit, amount.credit, currency);
  return deps.row_(item.line, account || code, 'add', 'Their balance ' + deps.moneyWords(Math.abs(balance), currency) + (balance >= 0 ? ' debit' : ' credit') + '.', { code: ledger ? ledger.code : null, their_name: account || code, net_minor: balance });
}

/** the dry run of their closing trial balance: every row with the ledger it lands on; a row with no ledger here is kept as `unmapped` */
function planProof(input) {
  const deps = depsOf();
  const chart = deps.chartIndex(input.world),
    currency = input.currency || input.pack.currency;
  const rows = input.rows.map((item) => proofRow(item, chart, deps, currency));
  return { rows, refusal: null, notes: ['Proof only: nothing is written. Our trial balance as at the end date is set against theirs, account by account.'] };
}

/** matched when nothing differs, explained when every difference carries a code, else unexplained */
function stateOf(differences) {
  if (!differences.length) return 'matched';
  return differences.some((item) => item.explained_by === 'unexplained') ? 'unexplained' : 'explained';
}

/** the nets of two lists by code: theirs (rows with a ledger here) and ours (Dr +), plus their rows that have no ledger here */
function netsOf(theirRows, ourRows, currency) {
  const theirs = new Map(),
    ours = new Map(),
    unmapped = [];
  theirRows.forEach((item) => (item.code === null ? unmapped.push(item) : theirs.set(item.code, moneyOps.addMinor(theirs.get(item.code) || 0, item.net_minor, currency))));
  ourRows.forEach((item) => ours.set(String(item.code), moneyOps.diffMinor(item.debit_minor || 0, item.credit_minor || 0, currency)));
  return { theirs, ours, unmapped };
}

/** the difference table: per ledger, theirs against ours (Dr +) — every row with a difference carries the code that explains it, else `unexplained` */
function compare(theirRows, ourRows, suspenseCode, currency) {
  const { theirs, ours, unmapped } = netsOf(theirRows, ourRows, currency);
  const differences = [];
  new Set([...theirs.keys(), ...ours.keys()]).forEach((code) => {
    const mine = ours.get(code) || 0,
      their = theirs.get(code) || 0;
    if (mine !== their) differences.push({ code, theirs_minor: their, ours_minor: mine, difference_minor: moneyOps.diffMinor(mine, their, currency), explained_by: code === suspenseCode ? 'suspense' : 'unexplained' });
  });
  unmapped.forEach((item) => differences.push({ code: null, name: item.their_name, theirs_minor: item.net_minor, ours_minor: 0, difference_minor: moneyOps.diffMinor(0, item.net_minor, currency), explained_by: 'unmapped_account' }));
  const total = moneyOps.sumMinor(differences, currency, (item) => item.difference_minor);
  return { state: stateOf(differences), differences, difference_total_minor: total, compared: theirs.size };
}

/** apply of the proof kind: reads, never writes — our trial balance through the books' one reader against theirs → out.compare */
async function applyProof(handle, entity, planned, ctx, out) {
  const Books = require('./books');
  const ours = await Books.trialBalance(handle, entity, ctx.as_at);
  const suspense = (ctx.world.chart || []).find((item) => item.role === 'suspense');
  const theirs = planned.rows.filter((item) => item.action === 'add').map((item) => item.data);
  const folded = require('./move-in-unnamed').foldProof(theirs, ours.rows || [], ctx.world.chart || [], ctx.currency);
  out.compare = compare(folded.theirs, folded.ours, suspense ? String(suspense.code) : null, ctx.currency); /* ACC-new-2: the not-named ledger and a sibling receivable ledger are part of the control line, both sides */
  out.proof_state = out.compare.state;
  out.notes = out.notes.concat(['Proof ' + out.compare.state + ': ' + out.compare.differences.length + ' account(s) differ from their trial balance.'].concat(folded.notes));
  return out;
}

module.exports = { allocateTo, lateReverseTo, receiptOf, kinds, earliestDay, planLedger, planProof, applyLedger, partiesOf, applyProof, compare, groupJournals, sourceRefOf, isMovedIn, MOVED_IN_PREFIX, HOLD, heldWhy };
