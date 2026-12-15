/**
 * books-movedin-tax.js — the BAS reading of the journals a practice MOVED IN from Xero or QuickBooks (BAS-FROM-IMPORT-1, slice A).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      relabel(handle, entity, ctx, start, end, rows) → the return's rows changed in place + { moved_in } (or null) · classify(lines, taxKit, cash) (one entry's treatment, pure)
 * CALLED BY lib/books-period.js movementsBetween (after addTaxedRows: the ONE reading of a return's rows, so the Ledger page's reconciling view reads the same)
 * FLOW      the window's moved-in entries (books-store-movedin) ──▶ classify each by its COUNTER lines ──▶ the single GST control ledger's movement is taken out of the plain row and put back as an
 *           OUTPUT row (role gst_collected) and an INPUT row (role gst_paid) ──▶ the pack's own bas() reads them; held entries leave every row they sat in
 * CARD      14-accounting/README
 * ⭐ NO SECOND BAS CALCULATION, NO TAX COMPUTED: the files carry no tax code, only the GST line the journal already holds. It is read as posted; the rate is never worked out or stored.
 *   The box arithmetic stays the pack's bas(); this file only says WHICH row a moved-in line is read as.
 * RULES (what each entry is, by its counter lines, never by whether the GST line is a debit or a credit: a credit note and a refund reduce the side they belong to)
 *   output     an income counter line: the GST is output tax (1A), signed
 *   input      an expense, capital or other asset counter line (stock, prepayment): the GST is input tax (1B), signed; a capital line tags the row for G10
 *   settlement counter lines only money, liabilities (PAYG, loans), equity: a payment to or refund from the tax office, not a supply: the GST line leaves the box
 *   document   (cash basis only) the entry opened a bill on the debtors or creditors control (a party_item): books-cash-docs reads it as a document with its payments (the ONE definition of "the buyer paid"), so it is left exactly as it is, never taken out twice
 *   waiting    (cash basis only) the entry sits on the debtors or creditors control but opened no bill the cash reader knows: EVERY line leaves every box row until slice B matches the payment
 *   undecided  income AND expense counter lines, or a line this file cannot place: held out whole, said in words, never split by a ratio
 *   no_tax_line an income or expense entry with no GST line: its lines leave the sales and purchase rows (GST-free? BAS-excluded? only the owner knows), said in words
 * An entry whose every line is on a tax or money ledger is a settlement already left out by settledOf (the ONE reader of that), so it is skipped here, never taken out twice.
 */
'use strict';
const MoneyOps = require('./books-money-ops'); /* the value-type door: no sum or difference of money is written here */
const { MONEY_ROLES } = require('./cash-roles');
const Store = require('./books-store');
const MovedIn = require('./move-in-ledger');
const CONTROL_ROLES = ['debtors', 'creditors'];
const SUPPLY_NATURES = ['income', 'expense', 'capital'];

const ROLE_NATURES = [['money', MONEY_ROLES], ['control', CONTROL_ROLES]]; /* the ledgers a role names outright */
/** what a line is by its ledger's own nature: income · expense · capital · asset (stock, prepayment, deposit) · other (liability, equity) · unknown */
function ledgerNatureOf(line, taxKit) {
  if (line.nature === 'income' || line.nature === 'expense') return line.nature;
  if (line.nature === 'asset') return taxKit.capitalRoles.includes(line.role) ? 'capital' : 'asset';
  return line.nature === 'liability' || line.nature === 'equity' ? 'other' : 'unknown';
}
/** what one line is for this reading: tax · money · bank (money by its group: an imported second bank account has no role settledOf knows, so an entry with only tax and such lines is a settlement THIS file takes out) · control · then its ledger's nature */
function natureOf(line, taxKit) {
  if (taxKit.taxRoles.includes(line.role)) return 'tax';
  const named = ROLE_NATURES.find((pair) => pair[1].includes(line.role));
  if (named) return named[0];
  return line.is_money ? 'bank' : ledgerNatureOf(line, taxKit);
}

/** which sides an entry's counter lines are on: income · spend (expense, capital) · supplied (any supply or stock line: stock, a prepayment or a deposit paid is a purchase side, never a settlement) */
function sidesOf(natures) {
  const income = natures.has('income'),
    spend = natures.has('expense') || natures.has('capital');
  return { income, spend, supplied: income || spend || natures.has('asset') };
}
/** a line this reader cannot place, both income and expense lines, or a debtors/creditors line with no supply: not guessed (fail-closed) */
const unplaceable = (natures, side) => natures.has('unknown') || (side.income && side.spend) || (natures.has('control') && !side.supplied);

/** the treatment of an entry that HAS a GST line, from the natures of its counter lines (see RULES) */
function taxedKind(natures, cash) {
  const side = sidesOf(natures);
  if (unplaceable(natures, side)) return { kind: 'undecided' };
  if (!side.supplied) return { kind: 'settlement' };
  if (cash && natures.has('control')) return { kind: 'waiting' };
  return side.income ? { kind: 'output' } : { kind: 'input', capital: natures.has('capital') };
}

/** one entry's treatment from its lines (see RULES): 'shaped' | 'document' | 'output' | 'input' | 'settlement' | 'waiting' | 'undecided' | 'no_tax_line' | 'plain', with `capital` when an input row is for G10 */
function classify(lines, taxKit, cash) {
  const natures = new Set(lines.map((line) => natureOf(line, taxKit)));
  if (Array.from(natures).every((word) => word === 'tax' || word === 'money')) return { kind: 'shaped' };
  if (cash && lines.some((line) => line.is_document)) return { kind: 'document' };
  if (natures.has('tax')) return taxedKind(natures, cash);
  return { kind: natures.has('income') || natures.has('expense') || natures.has('capital') ? 'no_tax_line' : 'plain' };
}

/** take an amount out of the first return row of a ledger code (the preferred role first); nothing when the ledger has no row (it was never in the return) */
function takeOut(rows, code, amount, currency, prefer) {
  const hits = rows.filter((row) => String(row.code) === String(code) && row.role),
    row = hits.find((item) => item.role === prefer) || hits[0];
  if (!row) return;
  row.dr_minor = MoneyOps.diffMinor(Number(row.dr_minor), amount.dr, currency);
  row.cr_minor = MoneyOps.diffMinor(Number(row.cr_minor), amount.cr, currency);
}
/** the sum of a line list's debits and credits */
const totalOf = (lines, currency) => ({ dr: MoneyOps.sumMinor(lines, currency, (item) => Number(item.dr_minor)), cr: MoneyOps.sumMinor(lines, currency, (item) => Number(item.cr_minor)) });

/** the tax kit of the pack: its ONE tax head's output and input roles, and its capital cost roles; null for a pack that is not single-head (India reads documents, not these rows) */
function kitOf(pack) {
  const heads = Object.values(require('./books-remit-heads').taxLedgersOf(pack) || {}).filter((head) => head && typeof head.output === 'string' && typeof head.input === 'string');
  if (heads.length !== 1) return null;
  return { outputRole: heads[0].output, inputRole: heads[0].input, taxRoles: [heads[0].output, heads[0].input], capitalRoles: (pack.asset_classes || []).map((item) => item.cost_role).filter(Boolean) };
}
/** is the shop on the cash basis for a period starting on `day`? the ONE reading (books-return-tax-basis.cashAt) */
async function cashOf(handle, entity, pack, day) {
  const Basis = require('./books-return-tax-basis'),
    timeline = Basis.timelineOf(await Basis.heldAsked(handle, entity));
  return timeline.some((row) => row.basis === 'cash') && Basis.cashAt(timeline, pack, day);
}

/** the moved-in lines grouped by entry: Map(entry_id → lines) */
function byEntry(lines) {
  const map = new Map();
  lines.forEach((line) => { if (!map.has(line.entry_id)) map.set(line.entry_id, []); map.get(line.entry_id).push(line); });
  return map;
}

/** the GST line leaves the plain row it sat in; a held entry's supply lines leave their rows too (an invoice waiting for payment is out of G1 and G11 as well as 1A and 1B) */
function takeEntryOut(state, entryLines, treatment) {
  const { rows, currency, taxKit } = state,
    taxLines = entryLines.filter((line) => taxKit.taxRoles.includes(line.role)),
    supply = entryLines.filter((line) => SUPPLY_NATURES.includes(natureOf(line, taxKit)));
  if (treatment.kind === 'no_tax_line') {
    supply.forEach((line) => takeOut(rows, line.code, totalOf([line], currency), currency));
    state.held.no_tax_line.push({ supply });
    return;
  }
  taxLines.forEach((line) => takeOut(rows, line.code, totalOf([line], currency), currency, line.role));
  if (treatment.kind === 'settlement') { state.settled++; return; }
  supply.forEach((line) => takeOut(rows, line.code, totalOf([line], currency), currency, 'sales_taxed_other'));
  state.held[treatment.kind].push({ supply, tax: totalOf(taxLines, currency) });
}
/** an output or input entry: its GST line leaves the plain row and goes back as a row of its side (a capital line tags the input row for G10) */
function putEntryBack(state, entryLines, treatment) {
  const { rows, currency, taxKit } = state,
    role = treatment.kind === 'output' ? taxKit.outputRole : taxKit.inputRole;
  entryLines.filter((line) => taxKit.taxRoles.includes(line.role)).forEach((line) => {
    takeOut(rows, line.code, totalOf([line], currency), currency, line.role);
    const key = [line.code, role, treatment.capital ? 'capital' : ''].join('|'),
      row = state.added.get(key) || { code: String(line.code), role, name: 'Moved in: ' + (treatment.kind === 'output' ? 'tax on sales' : 'tax on purchases'), dr_minor: 0, cr_minor: 0 };
    if (treatment.capital) row.for = 'capital';
    row.dr_minor = MoneyOps.addMinor(row.dr_minor, Number(line.dr_minor), currency);
    row.cr_minor = MoneyOps.addMinor(row.cr_minor, Number(line.cr_minor), currency);
    state.added.set(key, row);
  });
}
/** one moved-in entry read into the return's rows by its treatment (see RULES) */
function readEntry(state, entryLines, treatment) {
  if (['shaped', 'plain', 'document'].includes(treatment.kind)) return;
  if (treatment.kind === 'output' || treatment.kind === 'input') return putEntryBack(state, entryLines, treatment);
  takeEntryOut(state, entryLines, treatment);
}

/**
 * relabel(handle, entity, ctx, start, end, rows): see the header. rows is the return's movement rows (changed in place); → null when the shop has none moved in or the pack is not single-head,
 * else { moved_in } = { currency, waiting, undecided, no_tax_line: { count, net_minor, tax_minor }, settled_n, needs_answer, words } (counts and amounts CARRIED, nothing worked out twice).
 */
async function relabel(handle, entity, ctx, start, end, rows) {
  const taxKit = kitOf(ctx.pack);
  if (!taxKit) return null;
  const lines = await Store.movedInLines(handle, entity, start, end, MovedIn.MOVED_IN_PREFIX);
  if (!lines.length) return null;
  const cash = await cashOf(handle, entity, ctx.pack, start),
    state = { rows, currency: ctx.pack.currency, taxKit, added: new Map(), settled: 0, held: { waiting: [], undecided: [], no_tax_line: [] } };
  for (const entryLines of byEntry(lines).values()) readEntry(state, entryLines, classify(entryLines, taxKit, cash));
  state.added.forEach((row) => rows.push(row));
  return { moved_in: summaryOf(state.held, state.settled, state.currency) };
}

/** the net of a list of held entries' supply lines (income credit, expense or capital debit, as positive money) and the GST lines they carried */
function heldFigures(list, currency) {
  const supply = list.flatMap((item) => item.supply),
    income = totalOf(supply.filter((line) => line.nature === 'income'), currency),
    spent = totalOf(supply.filter((line) => line.nature !== 'income'), currency);
  return { count: list.length, net_minor: MoneyOps.addMinor(MoneyOps.diffMinor(income.cr, income.dr, currency), MoneyOps.diffMinor(spent.dr, spent.cr, currency), currency), tax_minor: MoneyOps.sumMinor(list, currency, (item) => (item.tax ? MoneyOps.diffMinor(item.tax.cr, item.tax.dr, currency) : 0)) };
}
/** the answer's `moved_in` block: the held counts and amounts, and the words that say what is not in the boxes and why */
function summaryOf(held, settled, currency) {
  const waiting = heldFigures(held.waiting, currency),
    undecided = heldFigures(held.undecided, currency),
    noTax = heldFigures(held.no_tax_line, currency),
    words = [];
  if (waiting.count) words.push(waiting.count + (waiting.count === 1 ? ' moved-in invoice or bill is' : ' moved-in invoices and bills are') + ' waiting for payment: on the cash basis its sale or purchase and its GST are not in the boxes until its payment is matched to it.');
  if (undecided.count) words.push(undecided.count + (undecided.count === 1 ? ' moved-in entry has' : ' moved-in entries have') + ' both income and expense lines with GST on them: it is held out of the boxes until you say which way its GST goes.');
  if (noTax.count) words.push(noTax.count + (noTax.count === 1 ? ' moved-in income or expense entry carries' : ' moved-in income and expense entries carry') + ' no GST line: GST-free, or outside the BAS? It is left out of the sales and purchase boxes until you say which.');
  return { currency, waiting, undecided, no_tax_line: noTax, settled_n: settled, needs_answer: undecided.count + noTax.count > 0, words };
}

module.exports = { relabel, classify, natureOf, kitOf };
