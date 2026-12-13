// @stage tested
// @stage-note [BOOKS v2] The ledger pack's Tally files, written through the connector's Tally adapter (its builders) — never a
// @stage-note second Tally writer. Masters for every ledger and party a voucher names; one voucher per journal entry.
// OWNS  the pack's Tally files (masters + vouchers, one voucher per entry, REMOTEID = the entry id).
// CALLED BY lib/books-pack.
// FLOW  entries → accountingVoucherBody (tally adapter) → vouchers envelope · masters envelope
// CARD 16-finance/books-pack
'use strict';
/**
 * lib/books-tally.js — THE PACK'S TALLY FILES, THROUGH THE ONE TALLY WRITER (critic review M7, 2026-09-29).
 *
 * ⭐ STAY IN THE CONSTRUCT: tools/tally-connector/adapters/tally.js is what has actually been imported into TallyPrime.
 *   This file only MAPS journal entries onto its builders (accountingVoucherBody, ledgerMasterXML, partyLedgerXML,
 *   the two envelopes); it writes no Tally XML of its own.
 * ⭐ ONE VOUCHER PER JOURNAL ENTRY, typed by what happened: Sales · Purchase · Receipt · Payment · Credit Note ·
 *   Debit Note · Journal. A party line carries its bill-wise references from the entry's own party items
 *   (New Ref for a bill, Agst Ref when it settles one, On Account for money not yet matched).
 * ⭐ MASTERS FIRST: every ledger a voucher names, under its Tally group (GST ledgers with their duty head), and every
 *   party under Sundry Debtors / Sundry Creditors, bill-wise on. Import tally-masters.xml, then tally-vouchers.xml.
 * ⚠️ SAID, NOT HIDDEN (the manifest carries all of it):
 *   · only the Receipt voucher has been imported into a real TallyPrime; the other types share its structure and are
 *     unproven there — `proven` names which;
 *   · a Journal that touches cash or a bank (an opening entry, a manual entry, a reversal) is one Tally refuses by
 *     default — each is listed in `needs_review`;
 *   · a payment matched to bills AFTER it was recorded has no journal entry, so Tally sees it On Account — the
 *     bill-wise truth is in the pack's open-items file.
 */
const path = require('path');
const buyerState = require('./buyer-state');

function builders() {
  return require(path.join(__dirname, '..', 'tools', 'tally-connector', 'adapters', 'tally.js')).builders;
}

const TYPE = {
  walkin_day: 'Sales',
  sale_bill: 'Sales',
  purchase_bill: 'Purchase',
  payment_received: 'Receipt',
  other_income: 'Receipt',
  payment_made: 'Payment',
  bank_expense_supplier: 'Payment', /* BB-P1-3: money left the bank */
  credit_given: 'Payment',
  /* the engine's posting-voucher KIND_OF types too (review money-02 M6): a loan, a challan, a bounced cheque, a contra were all Journals and sat in needs_review */
  loan_taken: 'Receipt',
  loan_repaid: 'Payment',
  tax_payment: 'Payment',
  gst_payment: 'Payment',
  cheque_dishonoured: 'Payment',
  contra: 'Contra',
  debit_note: 'Debit Note',
  return: 'Credit Note',
  credit_note: 'Credit Note',
  purchase_return: 'Debit Note',
  write_off: 'Journal',
  opening: 'Journal',
  manual: 'Journal',
  reversal: 'Journal'
};
const MONEY_GROUPS = { 'Cash-in-Hand': 1, 'Bank Accounts': 1, 'Bank OD A/c': 1 };
const DUTY = { output_cgst: 'CGST', input_cgst: 'CGST', output_sgst: 'SGST/UTGST', input_sgst: 'SGST/UTGST', output_igst: 'IGST', input_igst: 'IGST' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** a bill's name in Tally: the customer's own bill number when known, else the connector's CB-<first 8> for a chit id */
function billName(ref, nos) {
  const r = String(ref);
  return (nos && nos[r]) || (UUID.test(r) ? 'CB-' + r.slice(0, 8) : r.slice(0, 60));
}

/** the party items of one document set, grouped by "entry|party" — status rows and items with no entry are not bill-wise references */
function groupItemsByEntryParty(items) {
  const grouped = new Map();
  (items || []).forEach((item) => {
    if (item.entry_id == null || item.ref_kind === 'status') return;
    const key = item.entry_id + '|' + item.party;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(item);
  });
  return grouped;
}
/** how one bill reference sits against its party line: New Ref (the entry made the bill), On Account (it only touched it), else Agst Ref */
function billRefType(ownItems, ref) {
  if (ownItems.some((entry) => String(entry.ref) === ref && entry.ref_kind === 'bill')) return 'New Ref';
  return ownItems.some((entry) => String(entry.ref) === ref) ? 'On Account' : 'Agst Ref';
}
/**
 * the bill-wise references of one party line: this entry's own party items netted per document.
 * ⚠️ the references must add up to the line, or Tally refuses the voucher: when they do not, one On Account row.
 */
function billRefsOf(ownItems, lineMinor, entryNo, billNos) {
  const netByDocument = new Map();
  ownItems.forEach((entry) => netByDocument.set(String(entry.against_ref), (netByDocument.get(String(entry.against_ref)) || 0) + Number(entry.amount_minor)));
  const bills = [];
  netByDocument.forEach((minor, ref) => {
    if (!minor) return;
    bills.push({ name: billName(ref, billNos), type: billRefType(ownItems, ref), minor: Math.abs(minor) });
  });
  if (!bills.length || bills.reduce((total, entry) => total + entry.minor, 0) !== lineMinor) return [{ name: billName(entryNo), type: 'On Account', minor: lineMinor }];
  return bills;
}
/** the voucher type of an entry; a Journal that touches a cash or bank line is pushed on `review` (Tally refuses it unless the company allows it) */
function voucherTypeOf(entry, acct, review) {
  let vtype = TYPE[entry.event_type] || 'Journal';
  const money = (entry.lines || []).some((item) => MONEY_GROUPS[(acct.get(String(item.code)) || {}).tally_group]);
  if (entry.event_type === 'expense') vtype = money ? 'Payment' : 'Journal'; /* an expense on credit has no cash line */
  if (vtype === 'Journal' && money)
    review.push({
      entry_no: entry.entry_no,
      why: 'a Journal with a cash or bank line (' + entry.event_type + ') — Tally refuses these unless the company allows it'
    });
  return vtype;
}
/**
 * one journal line → the voucher entry Tally reads (a plain ledger, or a party ledger with its bill-wise references); notes the ledgers and parties used in `ctx`.
 * Refuses (throws) a line naming a ledger or party that is in neither list.
 */
function voucherEntryOf(ctx, entry, line) {
  const ledger = ctx.acct.get(String(line.code));
  if (!ledger) throw new Error('Entry ' + entry.entry_no + ' names ledger ' + line.code + ', which is not in the chart.');
  const isDebit = Number(line.dr_minor) > 0,
    amount = ctx.dec(isDebit ? Number(line.dr_minor) : Number(line.cr_minor));
  const party = line.party_id ? ctx.party.get(String(line.party_id)) : null;
  if (line.party_id && !party) throw new Error('Entry ' + entry.entry_no + ' names a party that is on neither list (' + line.party_id + ').');
  if (!party) {
    ctx.usedLedgers.set(ledger.name, ledger);
    return isDebit ? { ledger: ledger.name, dr: amount } : { ledger: ledger.name, cr: amount };
  }
  return partyEntryOf(ctx, entry, line, party, ledger, amount);
}
/** a party line → the party ledger entry with its bill-wise references; notes the party and its Sundry parent in `ctx` */
function partyEntryOf(ctx, entry, line, party, ledger, amount) {
  const isDebit = Number(line.dr_minor) > 0;
  const parent = ledger.role === 'creditors' ? 'Sundry Creditors' : 'Sundry Debtors';
  ctx.usedParties.set(String(line.party_id) + '|' + parent, { party, parent });
  const lineMinor = isDebit ? Number(line.dr_minor) : Number(line.cr_minor);
  const bills = billRefsOf(ctx.itemsBy.get(entry.entry_id + '|' + line.party_id) || [], lineMinor, entry.entry_no, ctx.billNos);
  const partyEntry = { ledger: ctx.partyLedger(party), is_party: true, bills: bills.map((bill) => ({ name: bill.name, type: bill.type, amount: ctx.dec(bill.minor) })) };
  if (isDebit) partyEntry.dr = amount;
  else partyEntry.cr = amount;
  return partyEntry;
}
/** the ledger and party master XML for what the vouchers used: ledgers by code, each party ledger once */
function mastersOf(tallyXml, ctx) {
  const masters = [];
  Array.from(ctx.usedLedgers.values())
    .sort((first, second) => String(first.code).localeCompare(String(second.code)))
    .forEach((item) => masters.push(tallyXml.ledgerMasterXML(item.name, item.tally_group || 'Suspense A/c', DUTY[item.role] || undefined)));
  const seen = new Set();
  ctx.usedParties.forEach(({ party, parent }) => {
    const name = ctx.partyLedger(party);
    if (seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    masters.push(
      tallyXml.partyLedgerXML(
        { name: party.legal_name || party.name, gstin: party.gstin || null, state_code: party.state_code || buyerState.stateOfGstin(party.gstin) || '', reg_type: 'Regular' },
        parent
      )
    );
  });
  return masters;
}

/** one entry → its voucher body (Tally's accounting voucher) and its voucher type; the voucher's party is the first party ledger on its lines */
function voucherOf(tallyXml, ctx, entry, review) {
  const vtype = voucherTypeOf(entry, ctx.acct, review);
  let head = null;
  const entries = (entry.lines || []).map((line) => {
    const voucherEntry = voucherEntryOf(ctx, entry, line);
    if (voucherEntry.is_party) head = head || voucherEntry.ledger;
    return voucherEntry;
  });
  const body = tallyXml.accountingVoucherBody({
    vtype,
    date: require('./books-engines').ymd(entry.posting_date).replace(/-/g, ''), /* posting_date can be a pg Date: ymd, never String(Date).slice */
    ref: entry.entry_no,
    remote_id: entry.entry_id,
    narration: (entry.narration || entry.event_type || '') + ' · ChitBridge ' + entry.entry_no,
    party: head,
    entries
  });
  return { vtype, body };
}
/** the summary the pack's manifest carries: counts, what is proven, what needs review, how to import */
function summaryOf(voucherCount, byType, masterCount, review) {
  return {
    status: 'adapter',
    vouchers: voucherCount,
    by_type: byType,
    masters: masterCount,
    proven:
      'Only the Receipt voucher has been imported into a real TallyPrime. Sales, Purchase, Payment, Credit Note, Debit Note and Journal here use the same structure and are not yet proven there — import into a TEST company first.',
    needs_review: review,
    notes: [
      'Import tally-masters.xml first, then tally-vouchers.xml.',
      'A payment matched to bills after it was recorded shows On Account here; the bill-wise record is open-items in this pack.',
      'Stock is not carried: every voucher is a ledger-only voucher (no inventory lines).'
    ]
  };
}
/**
 * build({ entries: [{ entry_id, entry_no, posting_date, event_type, narration, lines: [{ code, party_id, dr_minor, cr_minor }] }],
 *         accounts: [{ code, name, tally_group, role, is_group }], parties: [{ party_id, name, legal_name, gstin, state_code, customer, supplier }],
 *         items: [{ entry_id, party (id), account code?, ref, against_ref, ref_kind, amount_minor }], bill_nos?, company?, dec(minor) })
 *   → { files: [{ name, data, rows }], summary: { status: 'adapter', vouchers, by_type, masters, proven, needs_review, notes } }
 */
function build(input) {
  const tallyXml = builders(),
    given = input || {},
    exactDecimal = given.dec;
  if (typeof exactDecimal !== 'function') throw new Error('books-tally needs the exact-decimal function (CBBookPack.dec).');
  const ctx = {
    dec: exactDecimal,
    billNos: given.bill_nos,
    acct: new Map((given.accounts || []).map((item) => [String(item.code), item])),
    party: new Map((given.parties || []).map((item) => [String(item.party_id), item])),
    itemsBy: groupItemsByEntryParty(given.items),
    usedLedgers: new Map(),
    usedParties: new Map(),
    partyLedger: (party) => tallyXml.partyLedgerName({ name: party.legal_name || party.name, gstin: party.gstin })
  };
  const bodies = [],
    byType = {},
    review = [];
  for (const entry of given.entries || []) {
    const voucher = voucherOf(tallyXml, ctx, entry, review);
    bodies.push(voucher.body);
    byType[voucher.vtype] = (byType[voucher.vtype] || 0) + 1;
  }
  const masters = mastersOf(tallyXml, ctx);
  const opt = { company: given.company || null };
  return {
    files: [
      { name: 'tally-masters.xml', data: tallyXml.mastersEnvelope(masters, opt) + '\n', rows: masters.length },
      { name: 'tally-vouchers.xml', data: tallyXml.vouchersEnvelope(bodies, opt) + '\n', rows: bodies.length }
    ],
    summary: summaryOf(bodies.length, byType, masters.length, review)
  };
}

module.exports = { build, billName, TYPE };
