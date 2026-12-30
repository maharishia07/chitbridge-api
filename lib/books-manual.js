// @stage tested
// @stage-note [BOOKS v2] The "＋ Entry" events — what the owner keys in by hand: expense, other income, capital, drawings, staff advance. One builder each; the preview and the writer share it.
'use strict';
/**
 * OWNS      the hand-keyed event builders (BUILD), the grid (catalogue) and the typed-lines reader givenLines (minor → major in the shop's currency, ACC-179).
 * CALLED BY routes/books.js (GET /events · POST /preview · POST /events · POST /entries givenLines)
 * FLOW      body ──▶ BUILD[kind] (givenLines · taxedInvoice) ──▶ the engine's event ──▶ lib/books postEntry | previewEntry
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 * lib/books-manual.js — THE EVENTS A PERSON KEYS IN (docs/design/manual-entry/REQUIREMENT.md; CLOUD-TASK-api.md).
 *
 * ⭐ ONE COMPOSITION. An event here is only a BUILDER: a typed request → the posting engine's own event (`expense`, `other_income`, `manual`,
 *   `contra`). Both doors then call lib/books.js — POST /events → postEntry, POST /preview → previewEntry — and BOTH run composeEntry, so the
 *   lines the screen shows are the lines that post. Nothing here computes a debit, a credit or a rupee of tax.
 * ⭐ TAX IS THE TAX ENGINE'S. A bill's lines go through tax-lines.invoiceFor (→ tax.determine → splitLineTax / lineHeads) and come back as
 *   heads; the heads are handed to the engine's `expense` as input_tax. The person never types a tax amount.
 * ⭐ THE GOLDEN RULES are posting.js's header ("personal: Dr the receiver, Cr the giver · real: Dr what comes in, Cr what goes out · nominal: Dr
 *   expenses and losses, Cr incomes and gains"); a line's TYPE is accounts-packs' (accountOf(...).type). GOLDEN below is those six sentences, so the
 *   preview can say which rule placed a line. It decides no side.
 * ⚠️ NO ENGINE EVENT EXISTS for capital, drawings, a staff advance or its recovery. Each is the engine's own `manual` event (owner-only, Dr = Cr, a
 *   narration) with the ledgers its roles name (`capital`, `drawings`, the mode's account) — a composition, not a new rule. `voucher_type` rides
 *   on the event so the entry reads Receipt / Payment beside its MJ number. PENDING lists what could not be composed (see below).
 * ⚠️ s.17(5): the engines carry no list of blocked credits, so the person DECLARES the head (`blocked_credit`); the tax then goes into the expense (it is a cost) and the preview says so. Asking to claim it anyway (`claim_credit: true`) is refused.
 * ⚠️ OWNER-ONLY (SEC-220): the posting route is owner-gated; the preview reads nothing for a co-assist who may not post (actor.reads), only an adviser under a grant sees the lines.
 * ⭐ A SECOND TAP NEVER POSTS TWICE: client_ref → source_ref `ev:<kind>:<ref>`; postEntry answers a repeat with the first entry, duplicate: true.
 */
const books = require('./books');
const booksEngines = require('./books-engines');
const periodLib = require('./books-period');
const { withBankTax, withBankOutputTax, outputTaxOf, withContraFee, refuseBankKeysBeside, bankExpenseSupplier } = require('./books-bank-tax');
const { taxedInvoice, billHeads, billInputTax, withFormBill, expenseTaxFields, shopTaxFacts, claimsTax } = require('./books-manual-bill-tax'); /* a typed bill's tax, on the pack's own heads */
const { ask: askQuestion, refuse } = periodLib; /* the books' one input question and one refusal in words (lib/books-period) */
const GOLDEN = {
  personal: { dr: 'Dr the receiver', cr: 'Cr the giver' },
  real: { dr: 'Dr what comes in', cr: 'Cr what goes out' },
  nominal: { dr: 'Dr expenses and losses', cr: 'Cr incomes and gains' }
};
/** s.17(5) CGST Act — the heads a person may declare; the engines carry none (see the header) */
const BLOCKED = ['food', 'motor_vehicle', 'club', 'beauty_health', 'works_contract', 'personal_use', 'other'];
const BLOCKED_WORD = {
  food: 'food and drink',
  motor_vehicle: 'a motor vehicle',
  club: 'a club or membership',
  beauty_health: 'beauty or health',
  works_contract: 'a works contract',
  personal_use: 'personal use',
  other: 'a blocked item'
};
/** what could not be composed from existing engine events — the PR names them; the grid does not offer them */
const PENDING = [
  { kind: 'drawings_goods', why: 'Goods taken out for the owner need an engine rule (stock side and GST on own use). Not composed here.' },
  { kind: 'advance_from_salary', why: 'Recovering an advance from salary needs a salary event with a deduction. Not composed here.' }
];

/* ── small readers ────────────────────────────────────────────────────────────────────────────────────────────── */
const modeOf = (x, body, key, dflt) => {
  const mode = String(body[key] == null || body[key] === '' ? dflt || '' : body[key]).toLowerCase();
  const offered = periodLib.modesOf(x.s); /* ACC-300: the country pack's payment modes, the one list (books-period modesOf): the grid offers it, modeOf checks it, modeAcct posts it */
  if (offered.indexOf(mode) < 0) throw askQuestion('How was it paid? ' + periodLib.modeList(offered) + '.');
  return mode;
};
const modeAcct = (x, mode) => books.packOf(x.s).chart.paymentModes[mode]; /* the pack's own mode → ledger role (modeOf has already checked the mode is one of its keys) */
const narr = (body, dflt) => require('./books-input').narration(body.narration) || dflt; /* over the limit or not text → 422, never cut */
const sourceRef = (kind, body) => {
  return require('./bank-source-ref').sourceRefOf('ev', periodLib.refOf(body), kind);
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ACC-311 / ACC-276: an amount in minor units is a whole number (bounds.minor: a fraction is refused) below the one chit ceiling (chit-ceiling 'total' × the 2-digit scale = the engine's 10^15). Signed on
   purpose: a negative figure keeps the ledger engine's own refusal. */
const bounds = require('./bounds');
const WHOLE_MINOR = bounds.minor({ column: 'total', signed: true });
/** a typed minor-unit figure as given when it is a whole number inside the ceiling, else BOOKS_REFUSED (422) naming the field: never rounded to one, never cut to it. Text the engine cannot read is its own refusal. */
function wholeMinor(value, field) {
  const figure = Number(require('./books-input').minorOnly(value, field));
  if (!Number.isFinite(figure) || bounds.holds(WHOLE_MINOR, figure)) return value;
  const reason = Number.isInteger(figure) ? 'is beyond what a ledger line holds' : 'is not a whole number of minor units (paise, cents): it is not rounded';
  throw refuse('The ' + field + ' ' + String(value).slice(0, 24) + ' ' + reason + '. Nothing was posted: send a whole number of minor units.');
}
/**
 * the rate a typed journal line states it is on, as the books keep it (text), or undefined when it states none. A reclass of a 0% sale (Dr 4000 at '0') carries its rate, so the books' 0% reading
 * (zeroRateSales: needs_answer) nets it to nothing; without it the Dr line has no rate and the note never clears (EGM-T1). A rate that is not 0 to 100 is refused in words, never booked.
 */
function lineRate(item) {
  const raw = item.rate;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return undefined;
  const figure = typeof raw === 'string' ? Number(raw.trim()) : raw;
  if (typeof figure !== 'number' || !Number.isFinite(figure) || figure < 0 || figure > 100) throw refuse('The rate of a line must be a number from 0 to 100 (percent). Nothing was posted.');
  return String(figure);
}
/** MONEY-01 A12: a journal line's party — the id of the customer or supplier, or none; an id that is not one is REFUSED in words (it used to become "no party" and the control account drifted from the party statements) */
function partyOf(item) {
  const sent = item.party != null && item.party !== '' ? item.party : item.party_id;
  if (sent == null || sent === '') return undefined;
  if (!UUID.test(String(sent))) throw refuse('That party is not recognised. Pick the customer or supplier from the list. Nothing was posted.');
  return String(sent);
}

/** the free journal's lines as the screen sends them — { code, dr_minor | cr_minor, party?, rate? } or rupees — into the engine's rows. The one reader; POST /entries uses it too. */
function givenLines(list, currency) {
  require('./books-input').lineShape(list); /* a null or non-object line is a 422, never a 500 */
  const cells = require('./currency-cells');
  cells.assertSame(cells.journalCellsOf(list), currency); /* CUR-1 · ACC-332: a line that names another currency than the shop's is refused, never booked as its money */
  const majorOnly = require('./books-input').majorOnly, fromMinor = require('./books-cashflow').fromMinor; /* ACC-179: the currency's own decimals (it was Math.pow(10, 2) for every currency) */
  return (Array.isArray(list) ? list : []).map((item) => ({
    account: String(item.account || item.code || ''),
    dr: item.dr_minor != null ? fromMinor(wholeMinor(item.dr_minor, 'dr_minor'), currency) : Number(majorOnly(item.dr, 'dr', currency) || 0),
    cr: item.cr_minor != null ? fromMinor(wholeMinor(item.cr_minor, 'cr_minor'), currency) : Number(majorOnly(item.cr, 'cr', currency) || 0),
    party: partyOf(item),
    rate: lineRate(item), note: require('./books-line-note').noteIn(item.note)
  }));
}

/** the engine's `manual` event with the person's own voucher type beside it */
function manual(x, options) {
  return {
    type: 'manual',
    owner: true,
    voucher_type: options.voucher,
    date: options.date,
    currency: x.cur,
    narration: options.narration,
    lines: options.lines,
    source_ref: options.source_ref,
    strict_date: true,
    by: x.by
  };
}
/** l16 banklock: a bank line dated in a LOCKED month may post on the first day of the next open month (body.if_locked 'next_open', set by the owner's own press), its own date kept as doc_date; every other caller keeps the strict rule: a typed date in a locked month is refused */
const ownerEvent = (x, event) => Object.assign({ owner: true, strict_date: !x.moveIfLocked, note_if_moved: !!x.moveIfLocked, by: x.by }, event);

/** a shop ledger under Loans & Advances (Asset) — picked, never typed: the person adds one per employee (POST /accounts) and picks it here */
async function staffLedger(x, body) {
  const code = String(body.ledger || body.code || '').trim();
  if (!code) throw askQuestion('Which staff ledger? Add one for the person first.');
  const chart = await require('../db').withEntity(x.entity, (handle) => books.chartOf(handle, x.entity)); /* AX-F-01: the chart is read on a handle (the store reads db.query; a null handle was a 500 for every staff body once a staff ledger existed) */
  const pack = booksEngines.packWith(books.packOf(x.s), chart.chart);
  const account = booksEngines.packs().accountOf(pack, code);
  if (!account || account.group !== 'loans_advances_asset' || account.role) throw askQuestion('Pick a ledger the shop added under Loans and advances.');
  return account;
}

const UUID_ASK = (value, question) => {
  if (!UUID.test(String(value || ''))) throw askQuestion(question);
  return String(value);
};
const endOf = (x, body, key, dflt) => require('./books-pay-account').endOf(x.entity, x.cur, periodLib.modesOf(x.s), body[key] == null || body[key] === '' ? dflt : body[key], () => modeOf(x, body, key, dflt)); /* FW4-02: an expense's paid_from, an income's into, card takings' into: a pack mode, else a bank ledger the shop added by its code (books-pay-account.endOf, the one fit); the builders that move money in or out by a chosen account call it */
/** who paid an expense: a supplier on credit (an id) or the money mode / bank ledger it left from */
async function payerOf(x, event, body) {
  const supplier = body.supplier || body.party_id || null;
  if (!supplier) event.paid_from = await endOf(x, body, 'paid_from', body.how);
  else if (UUID.test(String(supplier))) event.supplier = String(supplier);
  else throw askQuestion('Which supplier?');
}
/** R106: what a debit note is for — the reason rides the narration; the lines say the money */
const DEBIT_REASONS = { rate: 'Rate difference', returned: 'Goods returned', other: 'Difference' };
/** P2-12: the ref a debit note settles (the held one, else what was typed) and the words the narration says for it (the bill's own number, else that ref) */
const heldNames = (held, typed) => ({ ref: (held && held.ref) || typed, shown: (held && held.shown) || (held && held.ref) || typed });

/** an expense that comes with its bill: the bill's heads, the blocked-credit answer and whether the input tax is claimed, written onto the event and its meta (s.17(5): a blocked credit goes into the expense) */
function expenseFromBill(x, body, event, meta, credit) {
  const heads = billHeads(x, body.bill, x.cur, credit);
  const reason = body.blocked_credit ? String(body.blocked_credit) : null;
  if (reason && BLOCKED.indexOf(reason) < 0) throw askQuestion('Which blocked credit? ' + BLOCKED.join(', ') + '.');
  const claims = require('./books-input').flagOf(body.claim_credit, 'claim_credit') === true; /* MONEY-01 A10: read once, refused when not true/false */
  if (reason && claims) throw refuse('The GST on ' + BLOCKED_WORD[reason] + ' cannot be claimed as input credit (s.17(5)). It goes into the expense.');
  meta.bill = { taxable: heads.taxable, cgst: heads.cgst, sgst: heads.sgst, igst: heads.igst, cess: heads.cess, total: heads.total };
  if (reason) {
    event.amount = heads.total; /* MONEY-01 A11: the bill's own total (one calculation, round-off included): the tax is a cost, the whole bill to the expense, no input credit */
    meta.credit = 'blocked';
    meta.flag = 'The GST on ' + BLOCKED_WORD[reason] + ' is not claimable (s.17(5)). It goes into the expense.';
  } else {
    event.amount = heads.taxable;
    event.input_tax = billInputTax(x, heads);
    meta.credit = credit === false ? (event.input_credit = false, 'none') : 'claimed'; /* R16 F1: an unregistered shop's tax goes into the cost by the ONE no-credit rule the purchase hook uses (books-hooks.withBuyerCredit) */
  }
}
/* ── the builders: a typed request → the engine's event ───────────────────────────────────────────────────────── */
const BUILD = {
  /** expense paid — the engine's `expense` (Dr the class + input tax · Cr what paid it, or the supplier on credit) */
  async expense(x, body) {
    const klass = String(body.class || body.expense_class || '').trim();
    if (!klass) throw askQuestion('What was it for? Pick the kind of expense.');
    refuseBankKeysBeside(body, 'expense');
    const date = periodLib.dateOf(body, 'date', periodLib.today(x.s));
    const event = ownerEvent(x, { type: 'expense', class: klass, date, currency: x.cur, narration: narr(body, 'Paid ' + require('./books-input').classWords(books.packOf(x.s), 'expense_classes', klass)), source_ref: sourceRef('expense', body) });
    await payerOf(x, event, body);
    const meta = { credit: null, bill: null };
    if (body.bill && typeof body.bill === 'object') { const billTax = require('./books-manual-bill-tax'); expenseFromBill(x, body, event, meta, (await billTax.noCreditOf(x)).input_credit); Object.assign(event, await billTax.noCreditOf(x, event)); /* ACC-593: nobody said and it carries tax: asked */ }
    else {
      const netMinor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much was it?' });
      event.amount = periodLib.toRupees(netMinor, x.cur);
      if (body.input_tax_minor !== undefined) await withBankTax(x, body, netMinor, event, meta);
    }
    return { ev: event, meta };
  },
  bank_expense_supplier: (x, body) => bankExpenseSupplier(x, body, BUILD.expense, UUID_ASK), /* BB-P1-3: a bank line paid to a NAMED supplier, ONE entry (lib/books-bank-tax) */
  /** other income received — the engine's `other_income` (Dr where it came in · Cr the income class) */
  async other_income(x, body) {
    const klass = String(body.class || body.income_class || '').trim();
    if (!klass) throw askQuestion('What was it for? Pick the kind of income.');
    const netMinor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much came in?' });
    const event = ownerEvent(x, {
      type: 'other_income',
      class: klass,
      into: await endOf(x, body, 'into', body.how),
      date: periodLib.dateOf(body, 'date', periodLib.today(x.s)),
      currency: x.cur,
      amount: periodLib.toRupees(netMinor, x.cur),
      narration: narr(body, 'Income received: ' + require('./books-input').classWords(books.packOf(x.s), 'income_classes', klass)),
      source_ref: sourceRef('other_income', body)
    });
    const meta = {};
    if (body.output_tax_minor !== undefined) await withBankOutputTax(x, body, netMinor, event, meta); /* BNK-new-6: a bank line's own output tax, inside the bank figure */
    return { ev: event, meta };
  },
  bank_sales_return: (x, body) => require('./books-bank-return').bankSalesReturn(x, body, { own: ownerEvent, narr, sourceRef }), bank_customer_sale: (x, body) => require('./books-bank-sale').bankCustomerSale(x, body, { own: ownerEvent, narr, sourceRef }), /* FIN-175: a sale paid by bank (lib/books-bank-sale); */ /* a refund paid to a customer from a bank line is a SALES RETURN (Athi 4 Dec 2026): the engine's return event */
  bank_sale: (x, body) => require('./books-bank-tax').bankSaleEvent(x, body, { own: ownerEvent, modeOf: endOf, narr, sourceRef }), /* W-56: card takings paid into the bank, recorded as sales (lib/books-bank-tax) */ ...require('./books-manual-invoice').kinds({ ownerEvent, narr, sourceRef, expense: (x, body) => BUILD.expense(x, body) }), /* W-17: sale_invoice and supplier_bill (lib/books-manual-invoice) */
  /**
   * the tax paid to the tax office (the ATO BAS payment on a bank line): the engine's `tax_payment` — Dr the tax liability ledger of the pack's ONE tax head · Cr where it was paid from. The whole figure goes to
   * that head (the ledger the BAS reads), nothing is worked out here and no tax is added. A pack with several heads is refused in words: the gst/pay door asks which (POST /gst/pay).
   */
  async tax_payment(x, body) {
    const pack = books.packOf(x.s);
    if (!Array.isArray(pack.payHeads) || pack.payHeads.length !== 1) throw refuse('This country has several taxes to pay, so say which one through the tax payment door (POST /gst/pay).');
    const minor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much was paid?' }),
      split = await require('./books-remit-heads').bankPayment(x, pack, minor, { refuse, toRupees: periodLib.toRupees }); /* W-32: AU pays GST and PAYG withholding by ONE lodged BAS, else asks */
    return {
      ev: ownerEvent(x, {
        type: 'tax_payment',
        mode: modeOf(x, body, 'paid_from', body.how),
        heads: split ? split.heads : { [pack.payHeads[0]]: periodLib.toRupees(minor, x.cur) }, tax_period: split ? split.tax_period : undefined, date: periodLib.dateOf(body, 'date', periodLib.today(x.s)),
        currency: x.cur,
        narration: narr(body, 'Tax paid to the tax office'),
        source_ref: sourceRef('tax_payment', body)
      }),
      meta: {}
    };
  },
  /** capital introduced — Dr where it came in · Cr Capital (a Receipt) */
  async capital(x, body) {
    const into = await endOf(x, body, 'into', body.how), account = modeAcct(x, into) || into,
      minor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much did you put in?' }), amount = periodLib.toRupees(minor, x.cur);
    return {
      money_in: { account, minor },
      ev: manual(x, {
        voucher: 'Receipt',
        date: periodLib.dateOf(body, 'date', periodLib.today(x.s)),
        narration: narr(body, 'Capital put in'),
        source_ref: sourceRef('capital', body),
        lines: [
          { account, dr: amount, cr: 0 },
          { account: 'capital', dr: 0, cr: amount }
        ]
      }),
      meta: {}
    };
  },
  /** drawings in cash — Dr Drawings · Cr where it left from (a Payment). Goods: see PENDING. */
  async drawings(x, body) {
    if (String(body.what || 'cash') === 'goods') throw refuse(PENDING[0].why);
    const from = await endOf(x, body, 'from', body.paid_from || body.how),
      amount = periodLib.toRupees(periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much did you take?' }), x.cur);
    return {
      ev: manual(x, {
        voucher: 'Payment',
        date: periodLib.dateOf(body, 'date', periodLib.today(x.s)),
        narration: narr(body, 'Drawings'),
        source_ref: sourceRef('drawings', body),
        lines: [
          { account: 'drawings', dr: amount, cr: 0 },
          { account: modeAcct(x, from) || from, dr: 0, cr: amount }
        ]
      }),
      meta: {}
    };
  },
  staff_payment: (x, body) => require('./books-staff-payment').build(x, body, { askQuestion, manual, narr, sourceRef, modeOf, modeAcct, own: ownerEvent }), /* PPL-54 part 2: paying staff (lib/books-staff-payment) */ pay_run: (x, body) => require('./books-pay-run').build(x, body, { ownerEvent, narr, sourceRef }), /* BAS W1 / W2: one summary journal per pay run (lib/books-pay-run.js) */
  /** a salary advance — Dr the staff ledger · Cr where it left from (a Payment) */
  async staff_advance(x, body) {
    const ledger = await staffLedger(x, body),
      mode = modeOf(x, body, 'from', body.paid_from || body.how),
      amount = periodLib.toRupees(periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much was the advance?' }), x.cur);
    return {
      ev: manual(x, {
        voucher: 'Payment',
        date: periodLib.dateOf(body, 'date', periodLib.today(x.s)),
        narration: narr(body, 'Advance: ' + ledger.name),
        source_ref: sourceRef('staff_advance', body),
        lines: [
          { account: ledger.code, dr: amount, cr: 0 },
          { account: modeAcct(x, mode), dr: 0, cr: amount }
        ]
      }),
      meta: {}
    };
  },
  /** an advance recovered in money — Dr where it came in · Cr the staff ledger (a Receipt) */
  async advance_recovered(x, body) {
    const advanceLedger = await staffLedger(x, body),
      mode = modeOf(x, body, 'into', body.how),
      amount = periodLib.toRupees(periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much came back?' }), x.cur);
    return {
      ev: manual(x, {
        voucher: 'Receipt',
        date: periodLib.dateOf(body, 'date', periodLib.today(x.s)),
        narration: narr(body, 'Advance back: ' + advanceLedger.name),
        source_ref: sourceRef('advance_recovered', body),
        lines: [
          { account: modeAcct(x, mode), dr: amount, cr: 0 },
          { account: advanceLedger.code, dr: 0, cr: amount }
        ]
      }),
      meta: {}
    };
  },
  /**
   * ⭐ R106 — a DEBIT NOTE I raise against a supplier's bill (a rate difference, goods sent back): the engine's own `purchase_return`, the SAME
   * event a supplier's credit-note chit posts (books-hooks) — Dr the supplier · Cr purchase returns per rate · Cr input tax back (the pack's rule).
   * Raised only against money BOOKED (OPS-60): a short delivery is never a debit note — the bill posts at the count with the gap noted.
   * `against_ref` (the bill's ref, as Payables lists it) sets it against that bill (postEntry → confirmItems); `client_ref` is REQUIRED so a
   * second tap never posts twice (ev:debit_note:<ref>). Lines are typed as the difference (qty × the rate difference), taxed by the one engine.
   */
  async debit_note(x, body) {
    const supplier = UUID_ASK(body.supplier || body.party_id, 'Which supplier?');
    let against_ref = String(body.against_ref || '').trim();
    if (!against_ref) throw askQuestion('Which bill? Give its reference.');
    const source_ref = sourceRef('debit_note', body);
    if (!source_ref) throw askQuestion('A reference (client_ref) is needed, so a second tap never posts twice.');
    const reason = DEBIT_REASONS[String(body.reason || 'other')] || DEBIT_REASONS.other;
    const lines = Array.isArray(body.lines) ? body.lines : [];
    const noted = await require('./books-rcm-note').typedBill(x, supplier, against_ref, lines); /* ACC-628: the supplier charged no tax on a reverse-charge line, so none is typed back */
    const noCredit = await require('./books-manual-bill-tax').noCreditOf(x), taxed = noCredit.input_credit !== false && noted.lines.some((line) => Number(line.gst_rate) > 0); /* R16 F1: an unregistered shop reverses no credit it never claimed */
    const invoice = taxedInvoice(x, Object.assign(body.my_gstin ? {} : await shopTaxFacts(x), body, { lines: noted.lines }), x.cur, { taxed, what: 'the difference', taxWhy: 'reverse', purpose: 'debit_note' });
    const made = require('./books-hooks').byRateOf(invoice), by_rate = made.rows;
    const held = await require('./books-debit-check').holds(x.entity, { supplier, against_ref, total_minor: require('./books-cashflow').toMinor(made.total, x.cur), currency: x.cur });
    const named = heldNames(held, against_ref);
    against_ref = named.ref;
    const shown = named.shown; /* P2-12: the narration says the bill's number, never its raw id */ /* B6-14 · AW-F-05: the ref the bill is held under (a keyed bill: ev:expense:<its reference>) */
    const date = periodLib.dateOf(body, 'date', periodLib.today(x.s));
    return {
      ev: ownerEvent(x, Object.assign({ type: 'purchase_return', party: supplier, by_rate, date, currency: x.cur, against_ref, source_ref, narration: narr(body, reason + ' against bill ' + shown), note: reason + ', noted' }, await require('./books-manual-bill-tax').noteCreditOf(x, held, { by_rate }), noted.extra(invoice))), /* ACC-593: what was claimed on the original */
      meta: { against_ref, reason }
    };
  },
  /** cash ↔ bank ↔ UPI — the engine's `contra`, built by books-period's own contraEvent (the POST /contra route's builder) */
  async contra(x, body) {
    const ev = ownerEvent(x, periodLib.contraEvent(x.s, body)),
      meta = {}; await require('./books-suspense').guardPark(x.entity, ev, body.client_ref); /* SUSPENSE: a park comes only from a statement line, never into a signed-off month */
    if (body.fee !== undefined) await withContraFee(x, body, ev, meta); /* BB-04: a card settlement net of the acquirer's fee */
    ev.ask = require('./own-transfer').askOf(body, 'contra') || undefined; /* requirement 5: whose statement the line is on, and the person's answer to "same transfer or another" */
    return { ev, meta };
  },
  /** "Write a journal" — the engine's `manual`, the lines as given (the POST /entries route's own builder) */
  async journal(x, body) {
    return {
      ev: manual(x, {
        voucher: body.voucher_type,
        date: periodLib.dateOf(body, 'date', periodLib.today(x.s)),
        narration: narr(body, undefined), /* MONEY-01 A24: bounded on every door */
        source_ref: sourceRef('journal', body),
        lines: await require('./books-manual-tax-ledger').checkedLines(x.entity, x.s, givenLines(body.lines, x.cur)) /* NW-L-02: the ONE check, shared with POST /entries */
      }),
      meta: {}
    };
  }
};
const { innerOf, kindOf } = require('./books-event-kind'); /* FW24-W01: the ONE reader of the kind a body names; the approval gate (books-action-personal.isPersonal) reads the same one */
/* ── the grid (GET /events): what the screen draws, so it holds no rules ──────────────────────────────────────── */
const FIELD = {
  amount: { key: 'amount', kind: 'amount', required: true },
  date: { key: 'date', kind: 'date', required: false, default: 'today' },
  note: { key: 'narration', kind: 'text', required: false },
  paid: (key, req) => ({ key, kind: 'pick', pick: 'mode', options: null, required: req !== false }) /* options: filled from the pack in catalogue() */
};
const CATALOGUE = [
  {
    kind: 'expense',
    words: 'Pay expense',
    icon: 'receipt',
    band: 'paid',
    voucher: 'Payment',
    ledger_group: 'expense',
    bill: true,
    fields: [{ key: 'class', kind: 'pick', pick: 'expense_class', required: true }, FIELD.amount, FIELD.paid('paid_from'), FIELD.date, FIELD.note]
  },
  {
    kind: 'other_income',
    words: 'Other income',
    icon: 'coins',
    band: 'received',
    voucher: 'Receipt',
    ledger_group: 'income',
    fields: [{ key: 'class', kind: 'pick', pick: 'income_class', required: true }, FIELD.amount, FIELD.paid('into'), FIELD.date, FIELD.note]
  },
  {
    kind: 'tax_payment',
    words: 'Pay tax',
    icon: 'receipt',
    band: 'paid',
    voucher: 'Payment',
    ledger_group: 'tax',
    fields: [FIELD.amount, FIELD.paid('paid_from'), FIELD.date, FIELD.note]
  },
  {
    kind: 'capital',
    words: 'Put money in',
    icon: 'wallet-in',
    band: 'owner',
    voucher: 'Receipt',
    ledger_group: 'capital',
    fields: [FIELD.amount, FIELD.paid('into'), FIELD.date, FIELD.note]
  },
  {
    kind: 'drawings',
    words: 'Took money out',
    icon: 'wallet-out',
    band: 'owner',
    voucher: 'Payment',
    ledger_group: 'capital',
    fields: [FIELD.amount, FIELD.paid('from'), FIELD.date, FIELD.note]
  },
  {
    kind: 'staff_advance',
    words: 'Staff advance',
    icon: 'person-out',
    band: 'staff',
    voucher: 'Payment',
    ledger_group: 'loans_advances_asset',
    fields: [{ key: 'ledger', kind: 'pick', pick: 'ledger', group: 'loans_advances_asset', required: true }, FIELD.amount, FIELD.paid('from'), FIELD.date, FIELD.note]
  },
  {
    kind: 'advance_recovered',
    words: 'Advance back',
    icon: 'person-in',
    band: 'staff',
    voucher: 'Receipt',
    ledger_group: 'loans_advances_asset',
    fields: [{ key: 'ledger', kind: 'pick', pick: 'ledger', group: 'loans_advances_asset', required: true }, FIELD.amount, FIELD.paid('into'), FIELD.date, FIELD.note]
  },
  {
    kind: 'debit_note',
    words: 'Note a difference',
    icon: 'receipt-minus',
    band: 'bought',
    voucher: 'Debit note',
    ledger_group: 'purchases',
    fields: [
      { key: 'supplier', kind: 'pick', pick: 'supplier', required: true },
      { key: 'against_ref', kind: 'text', required: true },
      { key: 'reason', kind: 'pick', pick: 'debit_reason', options: Object.keys(DEBIT_REASONS), required: false },
      { key: 'lines', kind: 'lines', required: true },
      { key: 'supplier_gstin', kind: 'text', required: false, step: 3, label: null }, /* C-F-06: the supplier's tax number, asked where a taxed note needs it; label = the pack's word (catalogue) */
      FIELD.date,
      FIELD.note
    ]
  },
  {
    kind: 'contra',
    words: 'Move money',
    icon: 'swap',
    band: 'money',
    voucher: 'Contra',
    ledger_group: null,
    fields: [FIELD.paid('from'), FIELD.paid('to'), FIELD.amount, FIELD.date, FIELD.note]
  },
  {
    kind: 'journal',
    words: 'Write a journal',
    icon: 'pen',
    band: 'adjust',
    voucher: 'Journal',
    ledger_group: null,
    fields: [{ key: 'lines', kind: 'lines', required: true }, { key: 'narration', kind: 'text', required: true }, FIELD.date]
  }
];
/** events with their own routes today (books-period) — listed so the grid is complete; the screen calls `route`, and there is no preview for them yet */
const ROUTED = [
  { kind: 'asset', words: 'Bought an asset', icon: 'box', band: 'bought', route: 'POST /assets', preview: false, ledger_group: 'fixed_assets' },
  { kind: 'loan', words: 'Loan taken', icon: 'bank', band: 'loan', route: 'POST /loans', preview: false, ledger_group: 'loans_liability' },
  { kind: 'loan_emi', words: 'Instalment paid', icon: 'bank', band: 'loan', route: 'POST /loans/:ref/emi', preview: false, ledger_group: 'loans_liability' },
  { kind: 'closing_stock', words: 'Closing stock', icon: 'stock', band: 'adjust', route: 'POST /closing-stock', preview: false, ledger_group: null },
  { kind: 'accrual', words: 'Owed or prepaid', icon: 'clock', band: 'adjust', route: 'POST /accruals', preview: false, ledger_group: null },
  { kind: 'depreciation', words: 'Depreciation', icon: 'trend-down', band: 'adjust', route: 'POST /depreciation/run', preview: false, ledger_group: null },
  { kind: 'write_off', words: 'Bad debt', icon: 'x', band: 'adjust', route: 'POST /write-off', preview: false, ledger_group: null }
];
/** GET /events → the grid. Expense and income classes are the pack's own (EXPENSE_CLASSES / INCOME_CLASSES), so a country with other classes changes nothing here. */
function catalogue(settings) {
  const pack = books.packOf(settings);
  const klass = (list) => (list || []).map((item) => ({ role: item.role, code: item.code, name: item.name }));
  const modes = periodLib.modesOf(settings);
  return {
    events: require('./books-manual-invoice').gridEvents(CATALOGUE.concat(require('./books-pay-run').catalogueRow(FIELD)), { FIELD, pack, modes, settings, expenseFields: expenseTaxFields(settings) }).concat(ROUTED),
    picks: { mode: modes, expense_class: klass(pack.expense_classes), income_class: klass(pack.income_classes), blocked_credit: BLOCKED, debit_reason: Object.keys(DEBIT_REASONS) }, /* restored: AE-F-18 (53933c11c) dropped it with the events line; GET /events carries it */
    pending: PENDING,
    golden: GOLDEN
  };
}
/* ── the two doors ────────────────────────────────────────────────────────────────────────────────────────────── */
/** the body as sent: fields beside the kind, or inside `event` */
function readInput(input) {
  const payload = input && typeof input === 'object' ? input : {};
  const inner = innerOf(payload);
  return { payload, inner, body: Object.assign({}, inner ? Object.assign({}, payload, inner) : payload) };
}
/** what rides on the built event beside its figures: the statement link, a suspense clear, "another payment" */
function markBuilt(entity, settings, kind, body, built, options) {
  if (built.ev) Object.assign(built.ev, require('./bank-statement-undo').fileIdOf(body)); /* b942: the statement link rides the ENGINE event (built.ev), what postEntry writes the header from */
  if (body.clears_suspense && built.ev) built.clearing = require('./books-suspense').clearGuard(entity, settings, body, built.ev, options.clearing); /* stamps the link now, before any look at the reference; whoever posts runs .before */
  if (kind !== 'contra' && built.ev) Object.assign(built.ev, { ask: require('./own-transfer').anotherOf(body) }); /* requirement 5: "another payment", not the other side of a move */
}
/** { kind } or a bare kind string, with the fields beside it (or inside `event`) → the engine's event, built */
async function eventOf(entity, settings, input, by, options) {
  const { payload, inner, body } = readInput(input);
  const kind = kindOf(payload, inner);
  if (!kind || !Object.prototype.hasOwnProperty.call(BUILD, kind)) throw askQuestion('What happened? ' + Object.keys(BUILD).filter((name) => require('./books-bank-return').BANK_ONLY_KINDS.indexOf(name) < 0 && !require('./books-manual-invoice').DOCUMENT_KINDS.includes(name)).join(', ') + '.'); /* the Bank page's own kind is not one a person types: the frozen sentence stays */
  refuseBankKeysBeside(body, kind); require('./books-suspense').refuseEventInto(settings, kind, body, options && options.clearing); /* only the park (a contra) and a clearing journal may name Suspense */
  const shop = { entity, s: settings, cur: books.curOf(settings), by: by || null, moveIfLocked: body.if_locked === 'next_open' };
  const built = await BUILD[kind](shop, await withFormBill(shop, kind, body)); /* AE-F-18: an expense form's tax answer (tax_rate) becomes a typed bill: the tax engine's split */
  markBuilt(entity, settings, kind, body, built, options);
  return Object.assign({ kind }, await require('./payee-memo').attach(shop, kind, body, built)); /* FIN-128: the payee memo (no money), checked and put on the event */
}

/** POST /events — the entry, posted by the one writer. A repeat of the same client_ref answers the first entry, duplicate: true. `door` { lookBefore: false, setting } is the batch door's (lib/books-events-batch): see books-event-guard.posted. */
async function post(entity, settings, input, by, door) {
  const built = await eventOf(entity, settings, input, by, door && door.lookBefore === false ? undefined : { clearing: {} }); /* the batch door (no look before) takes no clearing */
  if (built.ev && built.ev.ask && built.ev.ask.same_entry) return require('./own-transfer').takeSame(entity, built); /* "same transfer": claims the line, posts nothing */
  const out = await require('./books-event-guard').posted(entity, built, door); /* R12a: a reused client_ref with another body is refused · R4: a look-alike is warned */
  if (out.ok) await require('./payee-memo').answer(out, entity, built, out.duplicate && out.entry_id); /* FIN-128: the memo this entry holds (a replay: the stored one) */
  await answerPlaceOfPost(out, entity, built);
  return out;
}
/** L1-INV-POS: the place the entry was taxed under, assumed or not, on a posted answer */
async function answerPlaceOfPost(out, entity, built) {
  if (built.meta && built.meta.place_of_supply && out.ok) await require('./place-of-supply-tag').answerPlace(out, entity, built.meta.place_of_supply, out.duplicate && out.entry_id);
}

const isRefusal = (failure, codes) => !!failure && (failure.refused || codes.indexOf(failure.code) >= 0); /* a failure the preview answers as a plain sentence: a refusal in words, or one of the named codes */
/** the lines of a previewed entry as the screen reads them: the ledger's name, its type and the rule that put the amount on that side (the golden rule of the account type) */
function previewLinesOf(composed, packs) {
  return composed.lines.map((item) => {
    const account = packs.accountOf(composed.pack, item.code),
      side = item.dr_minor ? 'dr' : 'cr';
    return {
      code: item.code,
      ledger: (composed.C.byCode.get(String(item.code)) || {}).name || (account && account.name) || item.code,
      party: item.party_id || undefined,
      dr_minor: item.dr_minor,
      cr_minor: item.cr_minor,
      type: account ? account.type : null,
      rule: account && GOLDEN[account.type] ? GOLDEN[account.type][side] : null
    };
  });
}
/** the empty preview answer: nothing refused yet, nothing composed (the shape of POST /preview) */
function blankPreview() {
  return {
    ok: false, kind: null, voucher: null, date: null, lines: [], balanced: false, totals: { dr_minor: 0, cr_minor: 0 }, credit: null, bill: null, flags: [],
    refusals: [], needs: null, /* C-F-06: the box a refusal points at, named in the contract (set by refused() below) */
    code: null, duplicate: null
  };
}
/** runs one step of a preview: a refusal the step says in words (isRefusal) goes to `refused` and answers null; any other failure is thrown */
async function stepOrRefusal(step, refusalCodes, refused) {
  try { return await step(); } catch (failure) {
    if (!isRefusal(failure, refusalCodes)) throw failure;
    refused(failure); return null;
  }
}
/** the composed entry written into the preview answer: voucher, date, lines, totals and the balanced / ok verdict */
async function fillPreview(entity, composed, out) {
  out.voucher = { series: composed.voucher.series, type: composed.voucher.type };
  out.date = composed.when.date; out.duplicate = composed.duplicate;
  out.lines = previewLinesOf(composed, booksEngines.packs());
  out.totals = { dr_minor: composed.posted.totals.dr_minor, cr_minor: composed.posted.totals.cr_minor };
  out.balanced = require('./books-same-amount').sameAmount(out.totals.dr_minor, out.totals.cr_minor, composed.posted.currency); await require('./books-event-guard').flagSignedBank(entity, composed, out); /* the entry's own currency (CUR-1 D0) · R7-09: a back-dated entry into a signed bank month is warned */
  out.ok = out.balanced && !out.refusals.length;
  return out;
}
/** the preview's kind, credit and bill, from what the builder made */
const builtFacts = (built) => ({ kind: built.kind, credit: built.meta.credit || null, bill: built.meta.bill || null });
/** the code a refusal names on the preview: none for the two generic ones, so the screen branches only on a named code */
const namedCodeOf = (failure) => (failure.code && failure.code !== 'BOOKS_REFUSED' && failure.code !== 'BOOKS_BAD_REQUEST' ? failure.code : null);
/** what the composed entry is told and judged by before it is written into the preview */
async function judgeComposed(entity, built, composed, { actorInfo, out, refused }) {
  const said = built.clearing && !composed.duplicate && (await stepOrRefusal(() => require('./books-suspense').judgedNote(entity, built.clearing, actorInfo.reader), ['BOOKS_REFUSED'], refused)); /* the preview never runs the writer's own look */
  if (said) out.flags.push(said);
  const duplicateOf = composed.duplicate && composed.duplicate.entry_id; await require('./payee-memo').answer(out, entity, built, duplicateOf);
  if (out.place_of_supply) await require('./place-of-supply-tag').answerPlace(out, entity, out.place_of_supply, duplicateOf);
  await require('./books-staff-payment').previewGate(entity, built, composed, out, refused); /* PPL-54c: a staff payment is judged against what is owed, as the post does */
}
/**
 * POST /preview — the journal the event WOULD post, from the same composeEntry; nothing is written and no number is taken.
 * → { ok, kind, voucher: { series, type }, date, lines: [{ code, ledger, party?, dr_minor, cr_minor, type, rule }], balanced, totals, credit, bill?, flags, refusals, code, duplicate }
 * A refusal (a locked month, a blocked credit, a missing answer, a co-assist) is a plain sentence in `refusals` with `ok: false` — a question the screen can show, not an error.
 */
async function preview(entity, settings, input, actor) {
  const actorInfo = actor || {}, out = blankPreview(), mine = () => { if (actorInfo.owner === false) out.refusals.push('Only the owner may record this.'); };
  const refused = (failure) => {
    out.refusals.push(failure.message); out.needs = out.needs || failure.needs || null;
    out.code = out.code || namedCodeOf(failure);
  };
  if (actorInfo.reads !== true) { mine(); return out; } /* SEC-220: before any read — a preview answers what is owed (one employee's pay) */
  const clearing = actorInfo.auditor ? undefined : { ref: 'preview', firm: !!actorInfo.firm };
  const built = await stepOrRefusal(() => eventOf(entity, settings, input, actorInfo.by, { clearing }), ['BOOKS_BAD_REQUEST', 'BOOKS_REFUSED'], refused);
  if (!built) return out;
  Object.assign(out, builtFacts(built));
  if (built.meta.place_of_supply) out.place_of_supply = built.meta.place_of_supply;
  if (built.meta.flag) out.flags.push(built.meta.flag); mine();
  await stepOrRefusal(() => require('./books-event-guard').lineStillFree(entity, built.ev), ['EVENT_REF_REUSED'], refused); /* FIN-207: said before Save, so nobody types for nothing */
  const composed = await stepOrRefusal(() => books.previewEntry(null, entity, built.ev), ['PERIOD_LOCKED', 'BOOKS_REFUSED'], refused);
  if (!composed) return out;
  if (composed.off) { out.refusals.push('The ledger is off.'); return out; }
  await judgeComposed(entity, built, composed, { actorInfo, out, refused });
  return fillPreview(entity, composed, out);
}
module.exports = { flagSignedBank: require('./books-event-guard').flagSignedBank, BUILD, GOLDEN, BLOCKED, PENDING, modesOf: periodLib.modesOf, DEBIT_REASONS, catalogue, eventOf, post, preview, givenLines, taxedInvoice, claimsTax };
