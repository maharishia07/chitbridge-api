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
 *              SETTLEMENT-WORDS-1219: one with a bank line and a liability or equity ledger with no role (a loan, a payroll clearing account) is also NAMED in the words with its GST (`against` on its treatment, `settlement_gst` { count, tax_minor }); no figure moves
 *   document   (cash basis only) the entry opened a bill on the debtors or creditors control (a party_item): books-cash-docs reads it as a document with its payments (the ONE definition of "the buyer paid"), so it is left exactly as it is, never taken out twice
 *   waiting    (cash basis only) the entry sits on the debtors or creditors control but opened no bill the cash reader knows: EVERY line leaves every box row until slice B matches the payment
 *   undecided  income AND expense counter lines, or a line this file cannot place: held out whole, said in words, never split by a ratio
 *   no_tax_line an income or expense entry with no GST line: its lines leave the sales and purchase rows (GST-free? BAS-excluded? only the owner knows), said in words
 * PURCHASES (MOVEIN-GBOX-1): an imported expense ledger has NO role, so the pack's G11 read none of it. In an INPUT entry (one that carries the GST input line) each role-less expense line is put back as a row of the
 *   new row role `purchases_other`, keyed on the posted GST line, never on the ledger's name or group: wages, super, depreciation, interest and bank fees carry no GST line and never enter. A refund (credit) nets. Switched on only for a
 *   period the pack's dated row `returns.movedin_purchases` covers (rowAsOf), which also names the row roles and the fixed-asset group, so a period prepared before the row is read as before. A role-less ASSET line with GST (equipment, stock) is NOT read into G10 or G11 (the pack has no cost role
 *   for it): carried and said as `asset_unread`. The amounts are carried in `expense` ({ total, read, not_read, other }: total is one sum over the window's lines, the three parts are by entry treatment, they must tie).
 * An entry whose every line is on a tax or money ledger is a settlement already left out by settledOf (the ONE reader of that), so it is skipped here, never taken out twice.
 */
'use strict';
const MoneyOps = require('./books-money-ops'); /* the value-type door: no sum or difference of money is written here */
const { MONEY_ROLES } = require('./cash-roles');
const Store = require('./books-store');
const MovedIn = require('./move-in-ledger');
const { CONTROL_ROLES } = require('./move-in-merge');
const SUPPLY_NATURES = ['income', 'expense', 'capital'];

const ROLE_NATURES = [['money', MONEY_ROLES], ['control', CONTROL_ROLES]]; /* the ledgers a role names outright */
/** an imported fixed asset: no role of its own, under the group the pack's dated row names (set only when that row is on for the period) */
const inCapitalGroup = (line, taxKit) => !line.role && !!taxKit.capitalGroup && line.group_code === taxKit.capitalGroup;
/** what a line is by its ledger's own nature: income · expense · capital · asset (stock, prepayment, deposit) · other (liability, equity) · unknown */
function ledgerNatureOf(line, taxKit) {
  if (line.nature === 'income' || line.nature === 'expense') return line.nature;
  if (line.nature === 'asset') return taxKit.capitalRoles.includes(line.role) || inCapitalGroup(line, taxKit) ? 'capital' : 'asset';
  return line.nature === 'liability' || line.nature === 'equity' ? 'other' : 'unknown';
}
/** what one line is for this reading: tax · money · bank (money by its group: an imported second bank account has no role settledOf knows, so an entry with only tax and such lines is a settlement THIS file takes out) · control · then its ledger's nature */
function natureOf(line, taxKit) {
  if (taxKit.taxRoles.includes(line.role)) return 'tax';
  if (line.unreported) return 'other'; /* BAS-EXCLUDED-1218: see settlementShaped */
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
/** SETTLEMENT-WORDS-1219: a settlement that moved MONEY against a liability or equity ledger with no role of its own (a loan, a payroll clearing account) is named on the return; a ledger with a role (PAYG) or no bank line (an ATO set-off) is not. Known false positive, said in the PR: a role-less imported ATO ledger paid from the bank. */
const againstLooseLedger = (lines, natures) => (natures.has('money') || natures.has('bank')) && lines.some((line) => (line.nature === 'liability' || line.nature === 'equity') && !line.role && !line.is_money);

/**
 * BAS-EXCLUDED-1218 (xero3, entry movein-gl:xero:50254): the ATO set-off journal Dr ATO 15,712.00 / Cr GST 15,331.00 / Cr Fuel Tax Credit 381.00. The income line sat on a ledger the source marks "BAS Excluded"
 * (ledger_account.source_tax_code, b951), so it is no supply: with no money, bank, debtors or creditors line beside it, the entry is a payment to or from the tax office and reads as a settlement (its GST leaves 1A and G1).
 * The same two facts (a flagged ledger, no money line) leave that ledger out of G1 in books-store-source-tax.taxedIncomeLines. A flagged ledger in a sale (a bank line present) is still the sale it says.
 */
function settlementShaped(lines, taxKit) {
  const placed = lines.map((line) => natureOf(line, taxKit)),
    paid = placed.some((word) => word === 'money' || word === 'bank' || word === 'control');
  return paid ? lines : lines.map((line) => (line.nature === 'income' && OUT_OF_BAS.includes(line.source_tax_code) ? Object.assign({}, line, { unreported: true }) : line));
}
/** one entry's treatment from its lines (see RULES): 'shaped' | 'document' | 'output' | 'input' | 'settlement' | 'waiting' | 'undecided' | 'no_tax_line' | 'plain', with `capital` when an input row is for G10 */
/** a GST line that moves nothing (QuickBooks payroll journals carry one at 0.00) is no GST line: wages must not read as an entry that carried GST */
const movesTax = (line, taxKit) => !taxKit.taxRoles.includes(line.role) || !MoneyOps.isZeroMinor(Number(line.dr_minor)) || !MoneyOps.isZeroMinor(Number(line.cr_minor));
function classify(allLines, taxKit, cash) {
  const lines = settlementShaped(allLines.filter((line) => movesTax(line, taxKit)), taxKit),
    natures = new Set(lines.map((line) => natureOf(line, taxKit)));
  if (Array.from(natures).every((word) => word === 'tax' || word === 'money')) return { kind: 'shaped' };
  if (cash && lines.some((line) => line.is_document)) return { kind: 'document' };
  if (natures.has('tax')) { const kind = taxedKind(natures, cash); return kind.kind === 'settlement' && againstLooseLedger(lines, natures) ? Object.assign(kind, { against: true }) : kind; }
  return { kind: natures.has('income') || natures.has('expense') || natures.has('capital') ? 'no_tax_line' : 'plain' };
}

/** take an amount out of the first return row of a ledger code (the preferred role first); nothing when the ledger has no row (it was never in the return) */
function takeOut(rows, code, amount, currency, prefer, only) {
  const hits = rows.filter((row) => String(row.code) === String(code) && row.role),
    row = hits.find((item) => item.role === prefer) || (only ? null : hits[0]); /* `only`: the line's own row or nothing (a line the return never read into a row has nothing to take out) */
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

/** the dated row of the pack that switches the purchase read on for a period starting on `day` (null: off, the period is read as before) */
function purchasesRowOn(pack, day) {
  const rows = pack.returns && pack.returns.movedin_purchases;
  return Array.isArray(rows) ? require('./tax-packs').rowAsOf(rows, day) : null;
}
/** the pack row names the group by its KEY (non_current_assets); a shop's chart holds it under its own code (G1000: the ONE derivation, books-engines.groupCode, as move-in.js reads it) */
function chartGroupCode(pack, key) {
  const group = (pack.groups || []).find((item) => item.code === key);
  return group ? require('./books-engines').groupCode(group) : null;
}
/** G11-GST-FREE-1217 (AU 1.0.13): the pack row's value 'tax_code' reads a role-less expense line by its OWN tax code, journal_line.tax_rate: a rate or '0' (stated with no GST: GST-free or input-taxed) COUNTS, no code is HELD and asked, never guessed */
const codedMode = (purchases) => !!purchases && purchases.value === 'tax_code';
const zeroCoded = (line) => line.tax_rate != null && /^0+([.]0+)?$/.test(String(line.tax_rate).trim());
/** a role-less expense line the pack row may count (the row names, once, the roles that are never purchases; a line with one of those roles is never read as a purchase) */
const countable = (line, purchases) => !line.role && !line.is_money && line.nature === 'expense' && !(purchases.exclude_roles || []).includes(line.role);
/** the net debit of a line list (expense debit less credit), as money */
const netOf = (lines, currency) => { const sum = totalOf(lines, currency); return MoneyOps.diffMinor(sum.dr, sum.cr, currency); };
const isExpense = (line) => line.nature === 'expense';

/** the moved-in lines grouped by entry: Map(entry_id → lines) */
function byEntry(lines) {
  const map = new Map();
  lines.forEach((line) => { if (!map.has(line.entry_id)) map.set(line.entry_id, []); map.get(line.entry_id).push(line); });
  return map;
}

/** the GST of one entry as an amount: its debit-credit gap in whichever direction it runs (a payment and a refund are both an amount, never netted against each other) */
function gstOf(taxLines, currency) {
  const sum = totalOf(taxLines, currency), gap = MoneyOps.diffMinor(sum.dr, sum.cr, currency);
  return MoneyOps.signMinor(gap) < 0 ? MoneyOps.diffMinor(sum.cr, sum.dr, currency) : gap;
}
/** the GST line leaves the plain row it sat in; a held entry's supply lines leave their rows too (an invoice waiting for payment is out of G1 and G11 as well as 1A and 1B) */
function takeEntryOut(state, entryLines, treatment) {
  const { rows, currency, taxKit } = state,
    taxLines = entryLines.filter((line) => taxKit.taxRoles.includes(line.role)),
    supply = entryLines.filter((line) => SUPPLY_NATURES.includes(natureOf(line, taxKit)));
  if (treatment.kind === 'no_tax_line') {
    supply.forEach((line) => takeOut(rows, line.code, totalOf([line], currency), currency, line.role, true)); /* BAS-TAKEOUT-1218: out of the row of the line's OWN role; xero3 Dec 2023: six untaxed credit notes (A$28,653.83) were taken from sales_taxed_other, which never held them */
    state.held.no_tax_line.push({ supply });
    return;
  }
  taxLines.forEach((line) => takeOut(rows, line.code, totalOf([line], currency), currency, line.role));
  if (treatment.kind === 'settlement') { state.settled++; if (treatment.against) state.liabilityGst.push(gstOf(taxLines, currency)); return; }
  supply.forEach((line) => takeOut(rows, line.code, totalOf([line], currency), currency, 'sales_taxed_other'));
  state.held[treatment.kind].push({ supply, tax: totalOf(taxLines, currency) });
}
/** P1-CLOSE-1217 (realbooks row 10): an entry whose every non-tax line is a supply or asset line (income, expense, capital, asset) - no money, bank, debtors, creditors or liability line: GST sits between the ledgers with no payment or bill behind it. Said, never changed. */
const betweenLedgers = (entryLines, taxKit) => entryLines.filter((line) => !taxKit.taxRoles.includes(line.role)).every((line) => ['income', 'expense', 'capital', 'asset'].includes(natureOf(line, taxKit)));
/** an output or input entry between ledgers: its GST line's total is carried by side (the same totalOf the held entries use) */
function tallyHand(state, entryLines, treatment) {
  const { currency, taxKit } = state;
  if (betweenLedgers(entryLines, taxKit)) state.hand[treatment.kind].push({ tax: totalOf(entryLines.filter((line) => taxKit.taxRoles.includes(line.role)), currency) });
}
/** an output or input entry: its GST line leaves the plain row and goes back as a row of its side (a capital line tags the input row for G10) */
function putEntryBack(state, entryLines, treatment) {
  const { rows, currency, taxKit } = state,
    role = treatment.kind === 'output' ? taxKit.outputRole : taxKit.inputRole;
  tallyHand(state, entryLines, treatment);
  entryLines.filter((line) => taxKit.taxRoles.includes(line.role)).forEach((line) => {
    takeOut(rows, line.code, totalOf([line], currency), currency, line.role);
    const key = [line.code, role, treatment.capital ? 'capital' : ''].join('|'),
      row = state.added.get(key) || { code: String(line.code), role, name: 'Moved in: ' + (treatment.kind === 'output' ? 'tax on sales' : 'tax on purchases'), dr_minor: 0, cr_minor: 0 };
    if (treatment.capital) row.for = 'capital';
    row.dr_minor = MoneyOps.addMinor(row.dr_minor, Number(line.dr_minor), currency);
    row.cr_minor = MoneyOps.addMinor(row.cr_minor, Number(line.cr_minor), currency);
    state.added.set(key, row);
  });
  if (treatment.kind === 'input') putPurchasesBack(state, entryLines, treatment);
}
/** a role-less line leaves the plain row it sat in (that row has no role, so no box reads it, but the Ledger page's reconciling view sums every row of the code: it must show the debit once) */
function takePlainOut(rows, line, currency) {
  const row = rows.find((item) => String(item.code) === String(line.code) && !item.role);
  if (!row) return;
  row.dr_minor = MoneyOps.diffMinor(Number(row.dr_minor), Number(line.dr_minor), currency);
  row.cr_minor = MoneyOps.diffMinor(Number(row.cr_minor), Number(line.cr_minor), currency);
}
/** one role-less line goes back as a row of the pack's role (one row per ledger code), named by its ledger */
function putLineBack(state, line, role) {
  const key = [line.code, role].join('|'), { currency } = state,
    row = state.added.get(key) || { code: String(line.code), role, name: line.name || ('Moved in: ' + line.code), dr_minor: 0, cr_minor: 0 };
  row.dr_minor = MoneyOps.addMinor(row.dr_minor, Number(line.dr_minor), currency);
  row.cr_minor = MoneyOps.addMinor(row.cr_minor, Number(line.cr_minor), currency);
  state.added.set(key, row);
  takePlainOut(state.rows, line, currency);
}
/**
 * an input entry's role-less lines when the pack's dated row is on: expense lines → the row's expense role (G11), imported fixed-asset lines → its capital role (G10), both read by the GST line the entry carries.
 * An entry that also holds a capital line has ALL its GST tagged for G10, so its expense lines are not put back (G10 + G11 would split one entry two ways): carried as unread. A role-less asset line that is not a
 * fixed asset (stock, a prepayment) and a line while the row is off are only counted.
 */
function putPurchasesBack(state, entryLines, treatment) {
  const { currency, taxKit, purchases } = state,
    roleless = (line) => !line.role && !line.is_money && !taxKit.taxRoles.includes(line.role),
    open = entryLines.filter(roleless),
    unread = [];
  open.forEach((line) => {
    if (purchases && inCapitalGroup(line, taxKit)) return putLineBack(state, line, purchases.roles.capital);
    if (purchases && isExpense(line) && !treatment.capital) return putLineBack(state, line, purchases.roles.expense);
    if (line.nature === 'asset' || (purchases && isExpense(line))) unread.push(line);
  });
  if (unread.length) state.held.asset_unread.push({ supply: unread, tax: totalOf(entryLines.filter((line) => taxKit.taxRoles.includes(line.role)), currency) });
}
/** the entry's expense net goes to ONE part: read (an input entry whose role-less lines are put back), not_read (an input entry while the pack's row is off), other (held, settled, or the cash reader's own) */
function tallyExpense(state, entryLines, treatment) {
  const net = netOf(entryLines.filter(isExpense), state.currency);
  if (MoneyOps.isZeroMinor(net)) return;
  const part = treatment.kind === 'input' ? (state.purchases && !treatment.capital ? 'read' : 'not_read') : 'other';
  state.expense[part] = MoneyOps.addMinor(state.expense[part], net, state.currency);
}
/**
 * G11-GST-FREE-1217: an income-free entry with NO GST line whose role-less expense lines carry a stated zero rate: those lines count at G11 (GST-free or input-taxed purchases, no GST in the price), by the one putLineBack.
 * A line with no code stays held and asked (words below), an asset line with no GST line is never read here, a mixed income and expense entry stays held whole, and on the cash basis a bill on the creditors is the cash reader's.
 * → true when it read the entry (the caller must not read it again), false when the entry takes its old path.
 */
function readCodedPurchases(state, entryLines, treatment, cash) {
  const { taxKit, purchases } = state, natures = new Set(entryLines.map((line) => natureOf(line, taxKit)));
  if (!codedMode(purchases) || treatment.kind !== 'no_tax_line' || natures.has('income') || (cash && natures.has('control'))) return false;
  const coded = entryLines.filter((line) => countable(line, purchases) && zeroCoded(line));
  if (!coded.length) return false;
  coded.forEach((line) => putLineBack(state, line, purchases.roles.expense));
  state.expense.read = MoneyOps.addMinor(state.expense.read, netOf(coded, state.currency), state.currency);
  const rest = entryLines.filter((line) => !coded.includes(line));
  state.expense.other = MoneyOps.addMinor(state.expense.other, netOf(rest.filter(isExpense), state.currency), state.currency);
  if (rest.some((line) => SUPPLY_NATURES.includes(natureOf(line, taxKit)))) takeEntryOut(state, rest, treatment);
  return true;
}
/** the tax kinds an income line may carry with NO GST line and still be a supply of the BAS (the pack's ids; journal_line.tax_code, b945): GST-free and input-taxed. not_reported (BAS excluded, out of scope) is no supply; an absent or taxable code is the person's to answer. */
const SALE_KINDS = ['gst_free', 'input_taxed'], OUT_OF_BAS = ['not_reported', 'bas_excluded', 'out_of_scope'];
/** G1-ROLELESS-1219: the ONE predicate of a coded sale's row role, read by the accrual return (readCodedSales) and the cash documents (books-cash-docs): an income line on a ledger with no role that carries a supply tax code reads as sales_<code> (G1 and G3 or G4); else null */
const codedSaleRoleOf = (line) => (!line.role && line.nature === 'income' && SALE_KINDS.includes(line.tax_code) ? 'sales_' + line.tax_code : null);
/** MOVEIN-BAS-1217 (A): the income lines of an entry with NO GST line that carry their own tax code. A GST-free or input-taxed line COUNTS in G1 (a ledger with no role goes back as the pack's sales_<kind> row; a ledger that already holds a sales role is already in its row, so it is left where it is);
 *  a line coded as no supply (BAS excluded, out of scope) is read as nothing, never asked; a line with no code stays held and asked as before. → true when it read the entry. */
function readCodedSales(state, entryLines, treatment, cash) {
  const { taxKit } = state, natures = new Set(entryLines.map((line) => natureOf(line, taxKit)));
  if (treatment.kind !== 'no_tax_line' || !natures.has('income') || (cash && natures.has('control'))) return false;
  const income = entryLines.filter((line) => line.nature === 'income'), coded = income.filter((line) => SALE_KINDS.includes(line.tax_code)), none = income.filter((line) => OUT_OF_BAS.includes(line.tax_code));
  if (!coded.length && !none.length) return false;
  coded.filter((line) => !line.role).forEach((line) => putLineBack(state, line, codedSaleRoleOf(line)));
  const rest = entryLines.filter((line) => !coded.includes(line) && !none.includes(line));
  state.expense.other = MoneyOps.addMinor(state.expense.other, netOf(rest.filter(isExpense), state.currency), state.currency);
  if (rest.some((line) => SUPPLY_NATURES.includes(natureOf(line, taxKit)))) takeEntryOut(state, rest, treatment);
  return true;
}
/** true when the entry carries a GST line that moves tax (an output OR an input line): the ONE gate of "no GST line at all", read by the accrual coded-sale reading and by the cash documents (books-cash-docs) */
const carriesTaxLine = (entryLines, taxKit) => entryLines.some((line) => taxKit.taxRoles.includes(line.role) && !(MoneyOps.isZeroMinor(Number(line.dr_minor)) && MoneyOps.isZeroMinor(Number(line.cr_minor))));
/** G1-ROLELESS-1219 (decision 15): on the cash basis a sale DOCUMENT never reaches no_tax_line (classify says 'document'), so an income line of a document with no GST line, on a ledger with no role and with no supply or no-supply tax code, was neither read nor asked.
 *  It is held here as no_tax_line, by the same lists readCodedSales reads, so both bases ask the same question. */
function holdUncodedSales(state, entryLines) {
  if (carriesTaxLine(entryLines, state.taxKit)) return;
  const open = entryLines.filter((line) => line.nature === 'income' && !line.role && !SALE_KINDS.includes(line.tax_code) && !OUT_OF_BAS.includes(line.tax_code));
  if (open.length) state.held.no_tax_line.push({ supply: open });
}
/** one moved-in entry read into the return's rows by its treatment (see RULES) */
function readEntry(state, entryLines, treatment, cash) {
  if (treatment.kind === 'document') holdUncodedSales(state, entryLines);
  if (readCodedSales(state, entryLines, treatment, cash) || readCodedPurchases(state, entryLines, treatment, cash)) return;
  tallyExpense(state, entryLines, treatment);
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
  const purchases = purchasesRowOn(ctx.pack, start);
  taxKit.capitalGroup = purchases ? chartGroupCode(ctx.pack, purchases.capital_group) : null;
  const lines = await Store.movedInLines(handle, entity, start, end, MovedIn.MOVED_IN_PREFIX),
    posted = purchases ? await Store.postedPurchaseLines(handle, entity, start, end, MovedIn.MOVED_IN_PREFIX, taxKit.inputRole, MONEY_ROLES) : [];
  if (!lines.length && !posted.length) return null;
  const cash = await cashOf(handle, entity, ctx.pack, start),
    state = { rows, currency: ctx.pack.currency, taxKit, added: new Map(), settled: 0, liabilityGst: [], purchases, expense: { read: 0, not_read: 0, other: 0 }, held: { waiting: [], undecided: [], no_tax_line: [], asset_unread: [] }, hand: { input: [], output: [] } };
  for (const entryLines of byEntry(lines).values()) readEntry(state, entryLines, classify(entryLines, taxKit, cash), cash);
  readPostedPurchases(state, posted, cash);
  state.added.forEach((row) => rows.push(row));
  if (!lines.length) return null; /* nothing moved in: the rows are read, the moved-in block (its words, its tie) is for moved-in books only */
  const moved = summaryOf(state.held, state.settled, state.currency, expenseOf(state, lines), state.hand, state.liabilityGst, require('./pack-words').wordsFor(ctx.pack).taxName); /* the pack's own word for the tax, never typed here */
  if (!purchases && !MoneyOps.isZeroMinor(moved.expense.not_read_minor)) moved.words.push(beforeRowWords(ctx.pack));
  return { moved_in: moved };
}
/**
 * BIZ-new-5 (16 Dec): the SAME purchase reading for the entries posted AFTER the move-in on a moved-in (role-less) ledger: a role-less expense line goes back as the pack's expense role (G11), a fixed-asset-group line as its capital role (G10),
 * keyed on the entry's GST input line, by putPurchasesBack (ONE rule). These are ordinary postings, so ONLY the purchase lines are read: their GST row is already read by its role (never put back, never doubled), and an entry that is a bill on
 * the cash basis stays out (its purchase counts when it is paid, the cash reader's own). Nothing here is held or said: an entry without a GST line never reaches this reader.
 */
function readPostedPurchases(state, posted, cash) {
  const { taxKit } = state;
  for (const entryLines of byEntry(posted).values()) {
    if (cash && entryLines.some((line) => line.is_document || CONTROL_ROLES.includes(line.role))) continue;
    if (!entryLines.some((line) => taxKit.taxRoles.includes(line.role))) { /* no GST line: only a line with a stated zero rate counts (the pack row's tax_code reading); the rest is not read, never guessed */
      if (codedMode(state.purchases)) entryLines.filter((line) => countable(line, state.purchases) && zeroCoded(line)).forEach((line) => putLineBack(state, line, state.purchases.roles.expense));
      continue;
    }
    putPurchasesBack({ ...state, held: { asset_unread: [] } }, entryLines, { capital: entryLines.some((line) => natureOf(line, taxKit) === 'capital') });
  }
}

/** the one plain sentence when a period is before the pack's dated row: the moved-in purchases of that period are not in the boxes, and from when they are */
function beforeRowWords(pack) {
  const rows = pack.returns && pack.returns.movedin_purchases,
    first = Array.isArray(rows) && rows.length ? rows[0].from : null;
  return first ? 'Moved-in purchases are read from ' + first + ' on: a quarter before that reads zero for them in the purchase boxes.' : 'This pack does not read moved-in purchases into the purchase boxes yet.';
}
/** the expense figures, carried: the window's total (one sum over every moved-in expense line) and its three parts by treatment; the two must tie (a test and the BAS note read them, nothing is worked out twice) */
function expenseOf(state, lines) {
  const total = netOf(lines.filter(isExpense), state.currency);
  return { total_minor: total, read_minor: state.expense.read, not_read_minor: state.expense.not_read, other_minor: state.expense.other, ties: MoneyOps.sumMinor(Object.values(state.expense), state.currency, (item) => item) === total };
}
/** the net of a list of held entries' supply lines (income credit, expense or capital debit, as positive money) and the GST lines they carried */
function heldFigures(list, currency) {
  const supply = list.flatMap((item) => item.supply),
    income = totalOf(supply.filter((line) => line.nature === 'income'), currency),
    spent = totalOf(supply.filter((line) => line.nature !== 'income'), currency);
  return { count: list.length, net_minor: MoneyOps.addMinor(MoneyOps.diffMinor(income.cr, income.dr, currency), MoneyOps.diffMinor(spent.dr, spent.cr, currency), currency), tax_minor: MoneyOps.sumMinor(list, currency, (item) => (item.tax ? MoneyOps.diffMinor(item.tax.cr, item.tax.dr, currency) : 0)) };
}
/** the one sentence (or none) for the between-ledgers journals: a count only, the amounts ride beside it in by_hand; no source package is blamed */
const handWords = (byHand) => (byHand.count ? [byHand.count + (byHand.count === 1 ? ' moved-in journal carries' : ' moved-in journals carry') + ' tax with no bank, debtors or creditors line (a journal between your ledgers). It is in your tax account and counted in the boxes as posted; the return of the package you moved from may count it differently.'] : []);
/** the one sentence (or none) for the settlements that moved money against a liability or equity ledger with no class: the count and the GST; it states, it asks nothing (the entries stay out of the boxes as before) */
const looseWords = (found, currency, taxName) => (found.count ? [found.count + (found.count === 1 ? ' moved-in entry pays or receives' : ' moved-in entries pay or receive') + ' money against a liability or equity ledger with no class and ' + (found.count === 1 ? 'carries' : 'carry') + ' ' + taxName + ' (' + require('./money-words').moneyWords(found.tax_minor, currency) + ' in all). That ' + taxName + ' is left out of the boxes as a settlement; the return of the package you moved from may count it differently.'] : []);
/** the GST of the between-ledgers journals, by side, from the tax lines the reader already totalled (input: debit less credit; output: credit less debit); the figures are carried beside the sentence, never inside it */
function handFigures(hand, currency) {
  const side = (list, from, to) => MoneyOps.sumMinor(list, currency, (item) => MoneyOps.diffMinor(item.tax[from], item.tax[to], currency));
  return { count: hand.input.length + hand.output.length, input_tax_minor: side(hand.input, 'dr', 'cr'), output_tax_minor: side(hand.output, 'cr', 'dr') };
}
/** the answer's `moved_in` block: the held counts and amounts, and the words that say what is not in the boxes and why */
function summaryOf(held, settled, currency, expense, hand, liabilityGst, taxName) {
  const waiting = heldFigures(held.waiting, currency),
    undecided = heldFigures(held.undecided, currency),
    noTax = heldFigures(held.no_tax_line, currency),
    assets = heldFigures(held.asset_unread, currency),
    words = [];
  if (waiting.count) words.push(waiting.count + (waiting.count === 1 ? ' moved-in invoice or bill is' : ' moved-in invoices and bills are') + ' waiting for payment: on the cash basis its sale or purchase and its GST are not in the boxes until its payment is matched to it.');
  if (undecided.count) words.push(undecided.count + (undecided.count === 1 ? ' moved-in entry has' : ' moved-in entries have') + ' both income and expense lines with GST on them: it is held out of the boxes until you say which way its GST goes.');
  if (noTax.count) words.push(noTax.count + (noTax.count === 1 ? ' moved-in income or expense entry carries' : ' moved-in income and expense entries carry') + ' no GST line: GST-free, or outside the BAS? It is left out of the sales and purchase boxes until you say which.');
  if (assets.count) words.push(assets.count + (assets.count === 1 ? ' moved-in purchase of an asset (equipment, stock) sits' : ' moved-in purchases of assets (equipment, stock) sit') + ' on a ledger with no class: its tax is counted, its cost is in no purchase box until the ledger is given a class.');
  const byHand = handFigures(hand, currency);
  words.push(...handWords(byHand));
  const onLoose = { count: liabilityGst.length, tax_minor: MoneyOps.sumMinor(liabilityGst, currency, (item) => item) };
  words.push(...looseWords(onLoose, currency, taxName));
  return { currency, waiting, undecided, no_tax_line: noTax, asset_unread: assets, by_hand: byHand, settlement_gst: onLoose, expense, settled_n: settled, needs_answer: undecided.count + noTax.count > 0, words };
}

module.exports = { relabel, classify, natureOf, kitOf, codedSaleRoleOf, carriesTaxLine, OUT_OF_BAS, UNREPORTED_IDS: OUT_OF_BAS }; /* one list, two names: the move-in's own file may not spell the country's tax word */
