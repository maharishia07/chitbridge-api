/**
 * books-rcm-note.js — ACC-628: a note on a reverse-charge bill takes back what THE BOOKED BILL posted, never what is typed
 * OWNER     cb-accounting
 * RISK      money (a note's ledger lines)
 * OWNS      billOf(handle, entity, ref) → the bill's lines and what was booked as owed under reverse charge, or null · settle(handle, entity, setting, event) → the one rewrite of a purchase_return against such a bill
 *           (supplier rows without tax at the booked rate, reverse-charge rows, input_credit) · askWhichLine · the two codes DEBIT_NOTE_WHICH_LINE and DEBIT_NOTE_BILL_DIFFERS
 * CALLED BY lib/books.js composeEntry (preview and post: the typed note and the supplier's credit note both pass through it) · lib/books-manual.js debit_note (no typed tax on such a bill)
 * FLOW      the bill's frozen invoice (rows, lines) + its booked entries (owed, claimed) + earlier notes on it, read under the supplier's lock ──▶ the share of this note, never above what is left ──▶ the engine turns the rows round
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';

const HEADS = ['cgst', 'sgst', 'igst', 'vat'];
const TAX_HEADS_ON_A_ROW = ['cgst', 'sgst', 'igst', 'cess', 'gst', 'vat'];
const DIFFERS = 'What this bill booked under reverse charge cannot be matched to the bill, or to the notes already on it, so nothing was posted. Reverse the bill and enter it again; if its month is closed or its return is filed, your accountant corrects it with a journal entry.';
const WHICH = 'Which line of the bill is this about? Say it for each line of the note. Nothing was posted.';

const cash = () => require('./books-cashflow');
const money = () => require('./books-money-ops');
const refusal = (words, code, extra) => Object.assign(require('./books-period').refuse(words, code), extra || {});
const differs = () => refusal(DIFFERS, 'DEBIT_NOTE_BILL_DIFFERS');
/** a list of minor figures added, in one currency */
function total(list, currency) {
  const split = money().totalsByCurrency(list, (minor) => minor, () => currency);
  if (split.not_comparable.count) throw differs();
  return split.by_currency.length ? split.by_currency[0].minor : 0;
}
/** debit less credit of the lines on these accounts, at one rate when a rate is named */
function netOf(lines, accountIds, currency, rate) {
  const mine = lines.filter((line) => accountIds.has(String(line.account_id)) && (rate === undefined || Number(line.tax_rate) === Number(rate)));
  return total(mine.map((line) => money().diffMinor(Number(line.dr_minor), Number(line.cr_minor), currency)), currency);
}
/** the shop's chart, and the ledger ids of one side of its tax ledgers, by head */
async function ledgersOf(handle, entity, setting) {
  const books = require('./books'),
    pack = books.packOf(setting),
    chart = await books.chartOf(handle, entity);
  const idsOf = (side, head) => new Set([(pack.taxLedgers[head] || {})[side]].filter((role) => chart.byRole.has(role)).map((role) => String(chart.byRole.get(role).account_id)));
  const heads = (pack.taxHeads || []).filter((head) => HEADS.includes(head));
  return {
    heads,
    rcm: new Map(heads.map((head) => [head, idsOf('rcm', head)])),
    input: new Set([].concat(...heads.map((head) => Array.from(idsOf('input', head))))),
    creditors: new Set([String((chart.byRole.get('creditors') || {}).account_id)])
  };
}
/** the entries that booked a chit bill, whole */
async function entriesOfBill(handle, entity, ref) {
  const store = require('./books-store'),
    found = [];
  for (const part of ['', ':use', ':asset']) {
    const head = await store.entryBySource(handle, entity, 'chit:' + ref + part);
    if (head) found.push(await store.entry(handle, entity, head.entry_id));
  }
  return found.filter(Boolean);
}
/** what the bill booked as owed under reverse charge: 'head|rate' → minor (credit less debit), empty when none */
function owedOf(entries, ledgers, currency) {
  const owed = new Map();
  const lines = [].concat(...entries.map((entry) => entry.lines));
  ledgers.heads.forEach((head) => {
    lines
      .filter((line) => ledgers.rcm.get(head).has(String(line.account_id)))
      .forEach((line) => {
        const key = head + '|' + Number(line.tax_rate);
        owed.set(key, money().diffMinor(owed.get(key) || 0, money().diffMinor(Number(line.dr_minor), Number(line.cr_minor), currency), currency));
      });
  });
  return owed;
}
/** the bill's own invoice, frozen on my copy of the chit → { lines, rows } or null */
async function invoiceOf(handle, entity, ref, currency) {
  const taxCopy = require('./tax-copy');
  const header = await taxCopy.copyOn(handle, ref, entity);
  if (!header) return null;
  const invoice = (await taxCopy.entryFor(header, entity)).invoice;
  const under_charge = invoice && require('./tax').moneyOf(invoice, currency).rcm;
  if (!under_charge || !Array.isArray(under_charge.rows) || !under_charge.rows.length) return null;
  if (under_charge.rows.some((row) => !(Number(row.taxable) > 0))) throw differs(); /* without its taxable value a row moves nothing on the reverse-charge purchases, and nothing would say so */
  const under = new Map(under_charge.lines.map((line) => [Number(line.line), line]));
  const lines = (invoice.ItemList || []).map((item, index) => ({
    ref: String(index),
    name: String(item.PrdDesc || item.PrdNm || 'Line ' + (index + 1)),
    base: cash().toMinor(item.AssAmt, currency),
    rate: under.has(index) ? Number(under.get(index).rate) : Number(item.GstRt),
    itc: under.has(index) ? !!under.get(index).itc : null,
    rcm: under.has(index)
  }));
  return { lines, rows: under_charge.rows };
}
/** the invoice's reverse-charge tax and what the books owe for it must be the same figure, head by head and rate by rate */
function agrees(rows, owed, ledgers, currency) {
  const said = new Map();
  rows.forEach((row) =>
    ledgers.heads.forEach((head) => {
      const minor = cash().toMinor(row[head] || 0, currency);
      if (money().signMinor(minor)) said.set(head + '|' + Number(row.rate), money().addMinor(said.get(head + '|' + Number(row.rate)) || 0, minor, currency));
    })
  );
  const keys = new Set([...said.keys(), ...owed.keys()]);
  return Array.from(keys).every((key) => money().isZeroMinor(money().diffMinor(said.get(key) || 0, owed.get(key) || 0, currency)));
}
/**
 * billOf(handle, entity, setting, ref) → { lines, rows, owed, entries, ledgers, currency, mixed } for a bill in these books that booked reverse charge; null for every other bill (nothing more is read).
 * A booked figure the invoice does not give is refused (DEBIT_NOTE_BILL_DIFFERS), never guessed.
 */
async function billOf(handle, entity, setting, ref) {
  const currency = require('./books').curOf(setting);
  const entries = await entriesOfBill(handle, entity, ref);
  if (!entries.length) return null;
  const ledgers = await ledgersOf(handle, entity, setting);
  const owed = owedOf(entries, ledgers, currency);
  if (!owed.size) return null;
  const invoice = await invoiceOf(handle, entity, ref, currency);
  const read = invoice && agrees(invoice.rows, owed, ledgers, currency) ? invoice : fromBooks(entries, owed, ledgers, currency);
  if (!read) throw differs();
  const kinds = new Set(read.lines.map((line) => (line.rcm ? line.rate + '|' + line.itc : 'ordinary')));
  return Object.assign({ owed, entries, ledgers, currency, mixed: kinds.size > 1 }, read);
}
/** what the bill entries owe or paid the supplier: every credit that is not reverse-charge tax. A reverse-charge line's supplier charged no tax, so this is its value */
function supplierAmount(entries, ledgers, currency) {
  const own = new Set([].concat(...Array.from(ledgers.rcm.values(), (ids) => Array.from(ids))));
  const credits = [].concat(...entries.map((entry) => entry.lines)).filter((line) => !own.has(String(line.account_id)));
  return total(credits.map((line) => Number(line.cr_minor)), currency);
}
/**
 * the road when the invoice cannot give the booked figure (not frozen and since changed, or gone): a bill with ONE reverse-charge rate, read from its own ledger lines → { lines, rows }, else null.
 * The rate is the line's, never worked out. The value is the supplier's booked amount where it stands alone for that tax (tax / rate, within a round-off); a bill with other lines on it does not, and stays unread.
 */
function fromBooks(entries, owed, ledgers, currency) {
  const rates = new Set(Array.from(owed.keys(), (key) => Number(key.split('|')[1])));
  const rate = Array.from(rates)[0];
  if (rates.size !== 1 || !(rate > 0)) return null;
  const taxOwed = total(Array.from(owed.values()), currency);
  const perTenThousand = money().percentMinor(10000, rate, currency);
  const worked = money().ratioMinor(BigInt(taxOwed) * 10000n, perTenThousand);
  const supplied = supplierAmount(entries, ledgers, currency);
  if (Math.abs(money().diffMinor(supplied, worked, currency)) > cash().toMinor(1, currency)) return null;
  const row = { rate, itc: true, taxable: cash().fromMinor(supplied, currency) };
  owed.forEach((minor, key) => (row[key.split('|')[0]] = cash().fromMinor(minor, currency)));
  return { lines: [{ ref: '0', name: 'Reverse charge', base: supplied, rate, itc: true, rcm: true }], rows: [row] };
}
/** the question of a mixed bill: its own lines, by name and amount, and who charged the tax on each */
function askWhichLine(bill) {
  const words = (line) => line.name + ' · ' + require('./money-words').moneyNamed(line.base, bill.currency) + (line.rcm ? ' · tax you pay yourself' : ' · tax charged by the supplier');
  return refusal(WHICH, 'DEBIT_NOTE_WHICH_LINE', { needs: 'bill_line', bills: bill.lines.map((line) => ({ ref: line.ref, words: words(line) })) });
}
/** the refs of the earlier notes set against this bill, or kept beside it when nothing was open (books-refund-link) */
async function noteRefs(handle, entity, items, ref) {
  const credits = Array.from(new Set(items.map((row) => String(row.ref)).filter((own) => own !== ref)));
  const kept = await require('./books-refund-link').read(require('./books-store'), handle, entity, credits, 'purchase_return');
  const named = items.filter((row) => String(row.against_ref) === ref && String(row.ref) !== ref).map((row) => String(row.ref));
  return new Set(named.concat(credits.filter((own) => String(kept.get(own)) === ref)));
}
/** each earlier note on the bill, live only: { value, taken: 'head|rate' → minor, taxed } — a reversed note nets to nothing and is left out. Read under the supplier's lock, so two notes cannot both take the same tax */
async function earlierNotes(handle, entity, party, bill, ref) {
  const store = require('./books-store'),
    account = Array.from(bill.ledgers.creditors)[0];
  await store.lockParty(handle, entity, party, account);
  const items = await require('./books-payment-advice').partyItems(handle, entity, party, account);
  const refs = await noteRefs(handle, entity, items, ref),
    notes = [];
  for (const own of refs) {
    const ids = Array.from(new Set(items.filter((row) => String(row.ref) === own && row.entry_id).map((row) => row.entry_id))),
      entries = [];
    for (const id of ids) entries.push(await store.entry(handle, entity, id));
    if (!entries.some((entry) => entry && entry.event_type === 'purchase_return')) continue; /* a payment names the bill too */
    notes.push(noteFigures([].concat(...entries.filter(Boolean).map((entry) => entry.lines)), bill));
  }
  return notes.filter((note) => money().signMinor(note.value));
}
/** what one earlier note took: its value at the supplier and the reverse-charge tax it took back */
function noteFigures(lines, bill) {
  const taken = new Map();
  bill.owed.forEach((minor, key) => {
    const [head, rate] = key.split('|');
    taken.set(key, netOf(lines, bill.ledgers.rcm.get(head), bill.currency, rate));
  });
  const took = Array.from(taken.values()).some((minor) => money().signMinor(minor));
  return { value: netOf(lines, bill.ledgers.creditors, bill.currency), taken, took, taxed: !money().isZeroMinor(netOf(lines, bill.ledgers.input, bill.currency)) };
}
/** the reverse-charge parts of this note: 'rate|itc' → minor. An unmixed bill: the whole note. A mixed one: by the line each part names, or by the note's own reverse-charge rows; else it asks */
function partsOf(event, bill, noteTotal) {
  const parts = new Map();
  const addPart = (line, minor) => parts.set(line.rate + '|' + line.itc, money().addMinor(parts.get(line.rate + '|' + line.itc) || 0, minor, bill.currency));
  if (!bill.mixed) {
    addPart(bill.lines.find((line) => line.rcm), noteTotal);
    return parts;
  }
  if (Array.isArray(event.rcm_parts)) {
    event.rcm_parts.forEach((part) => {
      const line = bill.lines.find((own) => own.ref === String(part.bill_line));
      if (!line) throw askWhichLine(bill);
      if (line.rcm) addPart(line, cash().toMinor(part.taxable, bill.currency));
    });
    return parts;
  }
  if (!Array.isArray(event.rcm) || !event.rcm.length) throw askWhichLine(bill);
  event.rcm.forEach((row) => {
    const same = bill.lines.filter((line) => line.rcm && line.rate === Number(row.rate) && line.itc === !!row.itc);
    if (!same.length) throw askWhichLine(bill);
    addPart(same[0], cash().toMinor(row.taxable, bill.currency));
  });
  return parts;
}
/** how much of the base at one rate the earlier notes already took: their value when the bill is unmixed (exact); on a mixed bill, read back from the tax they took */
function priorBase(notes, bill, rate, base) {
  if (!bill.mixed) return total(notes.map((note) => note.value), bill.currency);
  const key = Array.from(bill.owed.keys()).find((own) => Number(own.split('|')[1]) === rate);
  const taken = total(notes.map((note) => note.taken.get(key) || 0), bill.currency);
  return money().ratioMinor(BigInt(taken) * BigInt(base), bill.owed.get(key));
}
/** one reverse-charge row of the note: its share of the booked row, cumulative, never above what the bill booked (ratioMinor rounds once, per head) */
function rowBack(bill, key, part, notes, claimed) {
  const [rate, claimable] = [Number(key.split('|')[0]), key.split('|')[1] === 'true'];
  const row = bill.rows.find((own) => Number(own.rate) === rate && !!own.itc === claimable);
  if (bill.rows.filter((own) => Number(own.rate) === rate).length > 1 && notes.length) throw differs(); /* two claims at one rate: what an earlier note took of each cannot be told apart */
  const base = cash().toMinor(row.taxable, bill.currency),
    before = Math.min(base, priorBase(notes, bill, rate, base));
  const left = money().diffMinor(base, before, bill.currency),
    moved = Math.min(part, left);
  const after = money().addMinor(before, moved, bill.currency);
  const whole = money().diffMinor(base, after, bill.currency) <= (bill.mixed ? money().ratioMinor(base, cash().toMinor(row.taxable, bill.currency)) : 0);
  const back = { rate: row.rate, itc: claimable && claimed, taxable: cash().fromMinor(moved, bill.currency) };
  bill.ledgers.heads.forEach((head) => {
    const booked = cash().toMinor(row[head] || 0, bill.currency);
    if (!money().signMinor(booked)) return;
    const target = whole ? booked : money().ratioMinor(BigInt(booked) * BigInt(after), base);
    const had = total(notes.map((note) => note.taken.get(head + '|' + rate) || 0), bill.currency);
    back[head] = cash().fromMinor(Math.max(0, money().diffMinor(target, had, bill.currency)), bill.currency);
  });
  return { back, moved };
}
/** the supplier's rows: the part under reverse charge carries no tax and sits at the booked rate, so the engine can move its value off the reverse-charge purchases */
function supplierRows(byRate, moved, currency) {
  const taxFree = (row) => TAX_HEADS_ON_A_ROW.every((head) => !Number(row[head]));
  const carried = TAX_HEADS_ON_A_ROW.filter((head) => byRate[0] && byRate[0][head] !== undefined);
  const shape = Object.fromEntries(carried.map((head) => [head, 0]));
  let left = total(Array.from(moved.values()), currency);
  const rows = [];
  byRate.forEach((row) => {
    if (!taxFree(row)) return rows.push(row);
    const minor = cash().toMinor(row.taxable, currency),
      take = Math.min(left, minor),
      rest = money().diffMinor(minor, take, currency);
    left = money().diffMinor(left, take, currency);
    if (money().signMinor(rest)) rows.push(Object.assign({}, row, { taxable: cash().fromMinor(rest, currency) }));
  });
  if (money().signMinor(left)) throw differs(); /* the rows left as they are carry tax, so adding the part again would count the note twice */
  moved.forEach((minor, rate) => rows.push(Object.assign({}, shape, { rate, taxable: cash().fromMinor(minor, currency) })));
  return rows;
}
/** earlier notes that took nothing back were made before this repair: their share must not silently move onto the next note */
function refuseUntraced(notes, bill) {
  if (notes.some((note) => !note.took && (!bill.mixed || !note.taxed))) throw differs();
}
/** the sentence the answer carries */
function saidOf(rows, bill) {
  const minor = total([].concat(...rows.map((row) => bill.ledgers.heads.map((head) => cash().toMinor(row[head] || 0, bill.currency)))), bill.currency);
  return money().signMinor(minor) ? 'The supplier charged no tax on this bill. The tax you owe on it falls by ' + require('./money-words').moneyNamed(minor, bill.currency) + '.' : null;
}
/** the rewrite itself: the event's supplier rows, its reverse-charge rows and whether input tax comes back */
async function rewrite(handle, entity, event, bill, ref) {
  const noteTotal = total(event.by_rate.map((row) => cash().toMinor(row.taxable, bill.currency)), bill.currency);
  const parts = partsOf(event, bill, noteTotal);
  const notes = await earlierNotes(handle, entity, event.party, bill, ref);
  refuseUntraced(notes, bill);
  const ids = bill.entries.map((entry) => entry.entry_id);
  const claimed = (await require('./books-manual-bill-tax').claimedOn({ entity, s: bill.setting, cur: bill.currency }, ids)) === true;
  const moved = new Map(),
    rows = [];
  parts.forEach((part, key) => {
    const made = rowBack(bill, key, part, notes, claimed);
    if (!money().signMinor(made.moved)) return;
    rows.push(made.back);
    moved.set(made.back.rate, money().addMinor(moved.get(made.back.rate) || 0, made.moved, bill.currency));
  });
  event.by_rate = supplierRows(event.by_rate, moved, bill.currency);
  if (rows.length) event.rcm = rows;
  else delete event.rcm;
  if (!claimed && !bill.mixed) event.input_credit = false;
  event.said = saidOf(rows, bill);
}
/**
 * settle(handle, entity, setting, event): a purchase_return that names a bill which booked reverse charge is rewritten from that bill, in place and once. Every other event, and a replay of a posted one, is left as it is.
 * Called where the entry is composed, so the preview, the typed note and the supplier's credit note give one answer.
 */
async function settle(handle, entity, setting, event) {
  if (!event || event.type !== 'purchase_return' || !event.against_ref || !event.party || event.rcm_settled) return;
  if (event.source_ref && (await require('./books-store').entryBySource(handle, entity, event.source_ref))) return;
  const ref = String(event.against_ref);
  const bill = await billOf(handle, entity, setting, ref);
  if (!bill) return;
  await rewrite(handle, entity, event, Object.assign({ setting }, bill), ref);
  event.rcm_settled = true;
}

/**
 * the typed note's side (books-manual debit_note), before any tax question → { lines, extra(invoice) }: the typed lines and what the event carries besides. A bill without reverse charge gives the lines back as typed.
 * lines = the typed lines with no tax on the ones under reverse charge (the supplier charged none, so none is asked about); a mixed bill asks which line each is about.
 */
async function typedBill(x, supplier, against_ref, lines) {
  const read = await require('./books-debit-check').billRead(x.entity, supplier, against_ref);
  const asTyped = { lines, extra: () => ({}) };
  if (!read || !read.ref) return asTyped;
  const bill = await require('../db').withEntity(x.entity, (handle) => billOf(handle, x.entity, x.s, read.ref));
  if (!bill) return asTyped;
  const lineOf = (typed) => bill.lines.find((own) => own.ref === String(typed.bill_line));
  if (bill.mixed && !lines.every(lineOf)) throw askWhichLine(bill);
  const under = (typed) => !bill.mixed || lineOf(typed).rcm;
  return {
    lines: lines.map((typed) => (under(typed) ? Object.assign({}, typed, { gst_rate: 0 }) : typed)),
    extra: (invoice) => ({ rcm_parts: bill.mixed ? lines.map((typed, index) => ({ bill_line: typed.bill_line, taxable: invoice.ItemList[index].AssAmt })) : undefined })
  };
}

module.exports = { settle, billOf, typedBill, askWhichLine, DIFFERS, WHICH };
