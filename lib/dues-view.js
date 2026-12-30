// @stage tested
// @stage-note [CB FINANCE] What a cost-blind co-assist may see of a party's dues (RAIL-146i). Pure: an answer in, the same answer out with the
// @stage-note purchase-side money gone. Nothing here reads the books or computes a figure — the callers hand it what the books said.
'use strict';
/**
 * lib/dues-view.js — THE ONE RULE FOR A PARTY BALANCE SHOWN TO AN ACTOR WITHOUT can_see_costs (RAIL-146i; design
 * C:/dev/docs/16-finance/DESIGN-RAIL-146i-dues-cost-blind.md; critic docs/critique/RAIL-146i.md).
 *
 * ⭐ R1 a balance a CUSTOMER owes the shop is sell-side money: a cost-blind co-assist may see it (it is what they collect at the counter).
 * ⭐ R2 a balance the shop owes a SUPPLIER (or paid ahead) is purchase-side money: `balance_minor: null`, `cost_hidden: true` (the RAIL-146 shape).
 * ⭐ R3 a party on BOTH lists nets the two; the customer half alone is a plausible wrong number (the web paints ONE figure with a direction word
 *   from its sign, and the owner's figure is the net), so `side: 'both'` hides too — as RAIL-146b/146e null a partial sum (rollupGroup keeps a
 *   partial sum; that is the OTHER precedent, and dues follows 146e on purpose).
 * ⭐ R3b (FIN-72) a both-sides row's `follow_up` (the days-past-due split of what the customer half owes) goes null with it, and the page's `follow_up_total` goes null with total_minor.
 * ⭐ R4 what is not money stays: `side`, `oldest_due` (a date), `open_side` (a yes/no), `overdue` and the list's count — RAIL-146 §3, counts stand.
 *   The caller computes `overdue` from the real figure first (crm.markLate), then hides.
 * ⭐ R5 supplier TERMS are purchase terms (lib/cost COST_KEYS names supplier_terms): `terms.supplier.credit_limit_minor: null`, `cost_hidden: true`;
 *   `credit_days` stays. Customer terms are untouched.
 * ⭐ R6 the owner and an actor WITH can_see_costs never reach this file: the caller reads cost.isCostBlind ONCE and calls only when it is true.
 * ⚠️ a ledger-off party has `dues: null` and no `terms.supplier`: null stays null, absent stays absent (the critic's probe).
 * ⭐ R7 (RAIL-146m) A PAYMENT TO A SUPPLIER is purchase money in every answer about it: POST /payments/preview · POST /payments (the outcome,
 *   the allocation, the advice, the 409's words) · POST /payments/:id/propose · GET /payments/:id/advice. A payment FROM a customer is R1 (stands).
 *   The answer keeps its SHAPE: every key stays; what is not named in the allowlist below answers null (the rail's lesson — money lives in VALUES,
 *   so a sentence goes whole: words, balance_words, over_words, a note); the root says `cost_hidden: true`. What stays: ids, bill numbers, due
 *   dates, the disputed flag, the warning codes and entry numbers, the counts, the party's name — and nothing the reader typed is re-said
 *   (the amount they paid is in their own request, never echoed in a sentence that also carries the bill's figure).
 *   The advice to the supplier names the bills' figures, so a blind payer may not send or share it (`may.*.ok: false`, why 'cost_blind').
 *
 * ⭐ R8 (RAIL-146h) THE PARTY TIMELINE (GET /api/crm/parties/:id/timeline): a ledger entry's amount_minor is null + cost_hidden unless the party is a customer only
 *   (blindLedgerEntry); a chit entry's `value` follows lib/cost-view hideTimelineChit (per chit, costSideOf). The key stays; the date, ref and kind stand.
 *
 * ⭐ R9 (RAIL-146n) THE BOOKS' READ DOORS (routes/books.js forBooksDoor): GET /party/:id/statement · GET /ledger/:account · GET /cheques — blindBooks (one helper, three kinds; RAIL-146o widens it with pl, trial_balance, bs, daybook); the 409 of a chit's
 *   Mark-paid (routes/chits payFailure) follows R7 by the direction the books' error carries (lib/books.js / lib/books-hooks.js ALREADY_PAID).
 *
 * OWNS  the rule above, for the party list / record (lib/crm), the books' dues page (GET /dues), the payment answers (R7) and the timeline's ledger entries (R8)
 * CALLED BY  routes/crm.js GET /parties/:id/timeline — blindLedgerEntry · lib/crm.js list() · one() — hideParties · routes/books.js GET /dues — blindDuesAnswer · routes/books.js forPayer / alreadyPaid —
 *   blindPayment (the four payment doors, RAIL-146m)
 * FLOW  blind (the caller's one read) ──▶ hideParties(parties, opt) | blindDuesAnswer(answer) ──▶ the same shape, purchase money null, cost_hidden:true
 * // CARD 16-finance/collections
 */
const HIDDEN = { balance_minor: null, cost_hidden: true };
const MONEY_KEY = /(^minor|_(minor|bp|over))$/; /* ACC-357: a change or share of a cost figure (basis points) is as hidden as the figure; so is a change_over flag (it would give the size away) */
/* inside a hidden row or entry, fail closed (ACC-292): sentences that can say an amount, and buckets whose own keys are day bands, go as well */
const WORDS_KEY = /(^|_)words$/;
const BUCKET_KEY = /^buckets/;
const nullAll = (value) => (Array.isArray(value) ? value.map(nullAll) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, nullAll(inner)])) : null);
/** THE ONE cutter: every money key at any depth goes null, the keys stay; `whole` (a hidden row or entry) takes its sentences and buckets too */
const cutter = (whole) => function cut(value) {
  if (Array.isArray(value)) return value.map((member) => cut(member));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => {
    if (inner === undefined) return [key, inner];
    if (MONEY_KEY.test(key) || (whole && WORDS_KEY.test(key))) return [key, null];
    return [key, whole && BUCKET_KEY.test(key) ? nullAll(inner) : cut(inner)];
  }));
};
const nullMoneyTree = cutter(false), hideWhole = cutter(true);
/** the sides whose figure carries what the shop owes: the supplier list, or a both-sides net (R2, R3) */
const purchaseSide = (side) => side === 'supplier' || side === 'both';
/** every key kept, every value null — a bucket object keeps its shape with no figure in it */
const nullValues = (figures) => Object.fromEntries(Object.keys(figures || {}).map((key) => [key, null]));
const byName = (first, second) =>
  String(first.name || '').localeCompare(String(second.name || '')) || String(first.party_id).localeCompare(String(second.party_id));

/** a party's dues object (lib/crm net) for a blind reader: a customer-side figure stands; a supplier or both-sides figure goes */
function blindDues(dues) {
  if (!dues || typeof dues !== 'object' || !purchaseSide(dues.side)) return dues;
  return Object.assign({}, dues, HIDDEN, dues.sides ? { sides: null } : {}); /* net-gross #4: each half carries the supplier money too */
}

/** a party's terms for a blind reader: the supplier's credit limit goes (R5); customer terms and credit_days stay */
function blindTerms(terms) {
  if (!terms || !terms.supplier) return terms;
  return Object.assign({}, terms, { supplier: Object.assign({}, terms.supplier, { credit_limit_minor: null, cost_hidden: true }) });
}

/** a party's dues for a reader the books' own gate refuses (opt.no_money, mayReadMoney false): whatever the side, the figure goes; the date, the side and the yes/no stand (R4) */
function noMoneyDues(dues) {
  if (!dues || typeof dues !== 'object') return dues;
  return Object.assign({}, dues, HIDDEN, dues.sides ? { sides: null } : {});
}

/** a customer-list row for a reader the books refuse (drift 35a, GET /relationships/customers): the figure goes, oldest_due (a date) stays like the CRM's (R4); a ledger-off row with no balance key is left as it was */
function noMoneyRow(row) {
  if (row && row.balance_minor !== undefined) Object.assign(row, HIDDEN);
  return row;
}

/** KYB's risk answer for a reader the books refuse (drift 19b): every amount (value, total) null + cost_hidden:true at every depth of facts.concentration; names, percentages, counts, exposure sentences stand. Returns a copy. */
function noMoneyRisk(answer) {
  const concentration = answer && answer.facts && answer.facts.concentration;
  if (!concentration) return answer;
  const strip = (node) => (Array.isArray(node) ? node.map(strip) : node && typeof node === 'object' ? Object.fromEntries(Object.entries(node).map(([key, val]) => [key, key === 'value' || key === 'total' ? null : strip(val)])) : node);
  return Object.assign({}, answer, { facts: Object.assign({}, answer.facts, { concentration: Object.assign(strip(concentration), { cost_hidden: true }) }) });
}

/**
 * ⭐ CRM-PARTY-MONEY: the CRM row's `dues` is a WHITELIST of output keys, fail closed (design §3): the key set below is the whole answer; a key the reader adds later is not sent until it is listed here.
 * The money keys are the books' named figures; for a reader without cost access (or the books refusing money) they answer null + cost_hidden:true for a supplier, both-sides or any party whose supplier half
 * is not provably 0, so no pair of keys subtracts back to the hidden figure (the merged oldest_due and no_terms are not in the set at all: they mix the two sides).
 */
const CRM_MONEY_KEYS = ['balance_minor', 'net_minor', 'owes_us_minor', 'we_owe_minor', 'net_label', 'foreign', 'customer_disputed_minor'];
const SUPPLIER_KEYS = ['supplier_oldest_due', 'supplier_no_terms', 'supplier_overdue']; /* a supplier's date and late word STAND for a cost-blind reader (rail146i R2: date and flag stay, only the figure goes); gone only for a seat the books refuse */
const CRM_FLAG_KEYS = ['customer_no_terms', 'open_side', 'overdue', 'unknown', 'supplier_no_terms', 'supplier_overdue'];
const CRM_DUES_KEYS = CRM_MONEY_KEYS.concat(SUPPLIER_KEYS, ['customer_oldest_due', 'customer_no_terms', 'side', 'open_side', 'overdue', 'unknown', 'cost_hidden']);
function crmDuesView(dues, noMoney) {
  if (!dues || typeof dues !== 'object') return dues;
  const hide = noMoney || purchaseSide(dues.side) || dues.we_owe_minor !== 0; /* null (unread) is not 0: hidden */
  const out = {};
  CRM_DUES_KEYS.forEach((key) => {
    out[key] = (hide && CRM_MONEY_KEYS.includes(key)) || (noMoney && SUPPLIER_KEYS.includes(key)) ? (CRM_FLAG_KEYS.includes(key) ? false : null) : dues[key] === undefined ? CRM_FLAG_KEYS.includes(key) ? false : null : dues[key];
  });
  out.cost_hidden = hide ? true : !!dues.cost_hidden;
  return out;
}

/** one party row of the CRM list or record, in place (the caller already ran markLate on the real figure); `all` = a reader the books refuse: customer dues go too */
function hideParty(party, all) {
  if (!party || typeof party !== 'object') return party;
  if (party.dues !== undefined) party.dues = party.dues && party.dues.owes_us_minor !== undefined ? crmDuesView(party.dues, !!all) : all ? noMoneyDues(party.dues) : blindDues(party.dues);
  if (party.terms) party.terms = blindTerms(party.terms);
  return party;
}

/** the CRM's page or record rows, in place, when the caller's options say `blind` (lib/crm list · one hand their own options through; no branch there) */
function hideParties(parties, opt) {
  if (opt && (opt.blind || opt.no_money)) (parties || []).forEach((party) => hideParty(party, !!opt.no_money)); /* no_money: Y-F-05 — the seat the books' dues route refuses (OWNER_ONLY) gets the list without the figure */
  return parties;
}

/** one /dues row for a blind reader: a supplier or both-sides row loses every money figure it holds, whatever its key; counts, dates, names and refs stay (ACC-292) */
function blindDuesRow(row) {
  if (!row || !purchaseSide(row.side)) return row;
  const out = Object.assign({}, hideWhole(row), HIDDEN, { disputed_minor: null });
  if (row.sides) out.sides = null; /* each list's own figure carries the supplier money too */
  if (row.follow_up !== undefined) out.follow_up = null; /* FIN-72: a both-sides row's follow-up money goes whole; a supplier row's follow-up is the same money (W15-94: every row carries one) */
  return out;
}

/** the creditors control line of the answer with its values nulled (it is purchase money, the keys stay); the answer as it was when it has none (FC-M10) */
function blindControl(answer) {
  const supplier = answer && answer.tb_control && answer.tb_control.supplier;
  if (!supplier) return answer;
  return Object.assign({}, answer, { tb_control: Object.assign({}, answer.tb_control, { supplier: nullValues(supplier) }) });
}

/** the figures beside the rows, for a page that hid a row: everything is cut, then what is the customer side's own stands (R1); the group and net figures follow the hidden total and go whole */
function blindAggregates(answer) {
  const rest = Object.assign({}, answer);
  delete rest.parties;
  const out = hideWhole(rest);
  for (const key of ['aged_totals', 'needs', 'tb_control']) if (answer[key] && answer[key].customer !== undefined) out[key] = Object.assign({}, out[key], { customer: answer[key].customer });
  if (answer.aged_totals && answer.aged_totals.supplier) out.aged_totals.supplier = nullValues(answer.aged_totals.supplier); /* W21: the supplier aged total row is purchase money, keys stay */
  for (const key of ['side_groups', 'side_net', 'groups', 'follow_up_total']) if (answer[key] !== undefined) out[key] = null; /* PG-1, FIN-250, FIN-72: figures that follow total_minor */
  return out;
}

/**
 * the whole GET /dues answer for a blind reader: priced rows keep the route's order; hidden rows follow, by name (their rank by amount must not show);
 * the page total is null + cost_hidden when any row hid. A page with no purchase row, payables or supplier total comes back as it was.
 */
function blindDuesAnswer(answer) {
  answer = blindControl(answer);
  const rows = ((answer && answer.parties) || []).map(blindDuesRow);
  const hidden = rows.filter((party) => party.cost_hidden);
  if (!hidden.length) {
    /* a page with no purchase row still carries purchase money in its payables and supplier totals */
    if (answer.payables === undefined && !(answer.aged_totals && answer.aged_totals.supplier)) return answer;
    return Object.assign({}, answer, blindAggregates(answer), { parties: rows, cost_hidden: true });
  }
  const priced = rows.filter((party) => !party.cost_hidden);
  return Object.assign({}, answer, blindAggregates(answer), { parties: priced.concat(hidden.sort(byName)), total_minor: null, cost_hidden: true });
}

/* ── R7 · a payment to a supplier (RAIL-146m) ─────────────────────────────────────────────────────────────────────────────────── */
/** the side a payment's money is on: the DERIVED side when the caller has it (FIN-146b: books.paySide, the one reader — a refund out to a customer is the customer side, a refund in from a supplier the supplier side); else the usual side of the direction (in → customer, out → supplier), which is also the fail-closed answer */
const paymentSide = (direction, side) => side || (direction === 'out' ? 'supplier' : 'customer');
/** an allowlist node: KEEP (a primitive passes; an object or a list under it does not — no pass-through leaf), or a nested spec; built without a prototype */
const KEEP = 'keep';
const spec = (keys, nested) => Object.freeze(Object.assign(Object.create(null), Object.fromEntries(keys.map((key) => [key, KEEP])), nested || {}));
const BILL_ROW = spec(['against_ref', 'bill_no', 'due_date', 'disputed']);
const WARNING = spec(['code', 'entry_no', 'payment_id']);
const VERDICT = spec(['ok']);
const ADVICE = spec(['payment_id'], { party: spec(['party_id', 'name', 'on_rail']), advice: spec(['chit_id', 'state', 'shared_at']), may: spec([], { send_advice: VERDICT, share_advice: VERDICT }) });
const PAYMENT_KEEP = Object.freeze({
  preview: spec(['currency', 'bills_currency'], { party: ADVICE.party, proposal: BILL_ROW, skipped: spec(['against_ref', 'why']), warnings: WARNING }),
  propose: spec(['payment_id'], { proposal: BILL_ROW, skipped: spec(['against_ref', 'why']) }),
  record: spec(['ok'], {
    payment: spec(['payment_id', 'status', 'duplicate']),
    posted: spec(['ok', 'entry_id', 'entry_no', 'posting_date', 'doc_date', 'moved', 'lines', 'items']),
    allocation: spec(['ok', 'items'], { settled: spec(['against_ref']) }),
    outcome: spec([], { settled: spec(['against_ref', 'bill_no']) }),
    advice: ADVICE
  }),
  advice: spec(['currency'], ADVICE),
  refusal: spec([], { warnings: WARNING })
});
const isPrimitive = (value) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
/** the same keys, at every depth; a value survives only where its spec says KEEP and it is a primitive (a list maps each member through its spec) */
function keepShape(value, node) {
  if (Array.isArray(value)) return value.map((member) => keepShape(member, node));
  if (node === KEEP) return isPrimitive(value) ? value : null;
  if (!node || !value || typeof value !== 'object') return value === undefined ? undefined : null;
  return Object.fromEntries(Object.keys(value).map((key) => [key, keepShape(value[key], Object.hasOwn(node, key) ? node[key] : null)]));
}
const ADVICE_REFUSED = Object.freeze({ ok: false, why: 'cost_blind', say: 'This advice names what the bills cost — the account owner sends it.' });
/** the advice's two verdicts for a blind payer: neither send nor share (the words, body and share link are gone) */
const refuseAdvice = (advice) => (advice && advice.may ? Object.assign(advice, { may: { send_advice: ADVICE_REFUSED, share_advice: ADVICE_REFUSED } }) : advice);
/**
 * ⭐ blindPayment(kind, answer, direction, side?) → the payment answer a cost-blind reader gets (R7). kind: preview · propose · record · advice · refusal. `side` = the derived side (books.paySide), when the door has it.
 * A customer-side payment (direction 'in' with no derived side, or a derived customer side), a null answer or a kind with no allowlist comes back as it is (same reference) — R1 and fail-closed for
 * an unknown kind is the CALLER's test: it names its kind. The owner's object is never mutated.
 */
function blindPayment(kind, answer, direction, side) {
  if (!answer || typeof answer !== 'object' || !purchaseSide(paymentSide(direction, side))) return answer;
  if (!Object.hasOwn(PAYMENT_KEEP, kind)) throw new Error('dues-view.blindPayment: no allowlist for ' + kind);
  const out = keepShape(answer, PAYMENT_KEEP[kind]);
  if (kind === 'record') refuseAdvice(out.advice);
  if (kind === 'advice') refuseAdvice(out);
  return Object.assign(out, { cost_hidden: true });
}

/* ── R8 · the party timeline (RAIL-146h) ───────────────────────────────────────────────────────────────────────────────────── */
/**
 * a timeline LEDGER entry for a blind reader (R8): the figure stays only where the party is a customer and NOT a supplier (R1). A supplier, a both-sides party
 * (R3: one row cannot say which half it is) and a party on neither list (fail closed) answer amount_minor null + cost_hidden:true; every other key stands.
 * `roles` = the party record's { customer, supplier }. A kept entry comes back as it is (same reference).
 */
function blindLedgerEntry(entry, roles, all) {
  const sales = !all && !!(roles && roles.customer && !roles.supplier);
  return sales || !entry || entry.amount_minor === undefined ? entry : Object.assign({}, entry, { amount_minor: null, cost_hidden: true });
}

/* ── R9 · the books' read doors (RAIL-146n) ───────────────────────────────────────────────────────────────────────────────────── */
/** the money keys of a statement / ledger line; the date, the words, the ids and the source stay */
const LINE_MONEY = ['dr_minor', 'cr_minor', 'running_minor', 'unapplied_minor'];
const nullKeys = (row, keys) => Object.assign({}, row, Object.fromEntries(keys.filter((key) => row && row[key] !== undefined).map((key) => [key, null])));
/** an account on the SALES side (what customers owe, what the shop earned) stays plain to a blind reader; every other account carries purchase, stock, cash-out or payables money */
const salesAccount = (account) => !!account && (account.role === 'debtors' || account.nature === 'income');
/**
 * ⭐ R9 (RAIL-146n) blindBooks(kind, answer, opt) → the answer a cost-blind reader gets from GET /party/:id/statement · GET /ledger/:account · GET /cheques.
 * The SHAPE stays (every key, every line); the money goes null and the root says `cost_hidden: true`. The caller reads cost.isCostBlind ONCE and calls only
 * when it is true (R6). Fail closed: a kind with no rule throws.
 *   statement  opt.roles = the party's { customer, supplier }: a customer only stands (R1); a supplier, both sides or neither: opening, closing and each line's money null.
 *   ledger     opt.account = the account row: a sales-side account stands; any other: opening, closing, page figures, totals and each line's money null.
 *   cheques    a cheque the shop PAYS (direction 'out') answers amount_minor null; a cheque it receives stands (the post-dated reminders are all receipts).
 */
const nullLines = (list) => (Array.isArray(list) ? list.map((line) => nullKeys(line, LINE_MONEY)) : list);
/** a party statement for a cost-blind reader: a customer-only statement stays, any purchase-side one loses its balances and line money */
function blindStatement(answer, roles) {
  const memos = Array.isArray(answer.payee_entries) && answer.payee_entries.length ? { payee_entries: answer.payee_entries.map(hidePayeeEntry), cost_hidden: true } : {}; /* FIN-128: a payee memo is a payment the shop made: purchase money on any party */
  if (roles && roles.customer && !roles.supplier) return memos.payee_entries ? Object.assign({}, answer, memos) : answer; /* nothing to hide: the same object (R9) */
  return Object.assign({}, nullKeys(answer, ['opening_minor', 'closing_minor']), { lines: nullLines(answer.lines), cost_hidden: true }, memos);
}
/** a payee memo row for a cost-blind reader: the row stands (entry, day, whether reversed); the amount and the words (a bank line's words can carry it) go null with cost_hidden, the RAIL-146 form */
const hidePayeeEntry = (entry) => Object.assign({}, entry, { total_minor: null, what: null, cost_hidden: true });
/** a ledger answer for a cost-blind reader: a sales-side ledger stays, any other loses its balances, totals and line money */
function blindLedger(answer, account) {
  if (salesAccount(account)) return answer;
  const totals = answer.totals ? nullKeys(answer.totals, ['dr_minor', 'cr_minor']) : answer.totals;
  return Object.assign({}, nullKeys(answer, ['opening_minor', 'closing_minor', 'page_opening_minor']), { return_reading: nullMoneyTree(answer.return_reading), parties_check: answer.parties_check === undefined ? undefined : null, lines: nullLines(answer.lines), months: Array.isArray(answer.months) ? answer.months.map((band) => nullKeys(band, ['debit_minor', 'credit_minor', 'closing_minor'])) : answer.months, totals, cost_hidden: true }); /* ACC-381: the month bands are as hidden as the lines */
}
/** the cheques list for a cost-blind reader: the cheques paid out lose their amount */
function blindCheques(answer) {
  if (!(answer.cheques || []).some((cheque) => cheque.direction === 'out')) return answer;
  const hide = (cheque) => (cheque.direction === 'out' ? Object.assign({}, cheque, { amount_minor: null, cost_hidden: true }) : cheque);
  return Object.assign({}, answer, { cheques: answer.cheques.map(hide), cost_hidden: true });
}
/* ⭐ RAIL-146o (SEC-119): the books' REPORT reads. pl / trial_balance / bs: every figure of the report is cost-bearing by construction (purchases, stock, payables, profit),
   so every `*_minor` key at any depth goes null; `balanced` and the words stay. daybook: an entry whose event_type is not a known sales-side event
   (an unknown type fails closed) carries null dr/cr; the page totals go null as soon as one entry is hidden. */
const SALES_EVENTS = ['walkin_day', 'sale_bill', 'payment_received', 'credit_given', 'other_income', 'return', 'credit_note'];
/** a daybook answer for a cost-blind reader: non-sales entries lose dr/cr, and the range totals go null (they include purchases), with cost_hidden; sales-only unpaged pages come back as they are */
function blindDaybook(answer) {
  let hidden = false;
  const entries = (answer.entries || []).map((entry) => {
    if (SALES_EVENTS.includes(entry.event_type)) return entry;
    hidden = true;
    /* ACC-292: the whole entry, fail closed; P2WAVE-SEC GF-platform-03#L84: the narration of a purchase entry carries its amounts (a shortfall's words) */
    const hide = hideWhole(entry);
    return entry.narration === undefined ? hide : Object.assign(hide, { narration: null, no_narration: true });
  });
  const paged = !!answer.totals; /* a page's totals are the whole range's Dr / Cr (purchases included), however few entries the page shows */
  if (!hidden && !paged) return answer;
  const rest = Object.assign({}, answer);
  delete rest.entries;
  return Object.assign({}, answer, hideWhole(rest), { entries, cost_hidden: true }); /* the range's totals and its Dr / Cr by day include purchases */
}
/** the months list for a cost-blind reader: a month's sales stand, every other figure (profit: income less what was bought) goes */
function blindPeriods(answer) {
  if (!(answer.periods || []).some((month) => month.profit_minor !== undefined)) return answer;
  const periods = answer.periods.map((month) => Object.assign(hideWhole(month), month.sales_minor === undefined ? {} : { sales_minor: month.sales_minor }));
  const rest = Object.assign({}, answer);
  delete rest.periods;
  return Object.assign({}, answer, hideWhole(rest), { periods, cost_hidden: true });
}
/** the waiting list for a cost-blind reader: a shortfall's figures go, and a reason that says a number (an amount rides in it) goes whole; what is asked of the person stays */
function blindWaiting(answer) {
  const waiting = (answer.waiting || []).map((row) => (row.short || /\d/.test(row.reason || '') ? Object.assign({}, row, { short: null, reason: null, cost_hidden: true }) : row));
  return Object.assign({}, answer, { waiting, cost_hidden: true });
}
/* /todo (CB Accounts' home): two money cells ride the rows — the advice item of a payment the shop MADE (direction 'out') and the GST row's owed_minor; the rest is counts, words
   and sales-side figures. Those go null and the item says cost_hidden; every other row stands. */
function blindTodo(rows) {
  if (!Array.isArray(rows)) return rows;
  /* the supplier-payment advice amount, and the GST row's owed_minor (output tax LESS input credit: a blind reader could back the purchase GST out of it, so it is hidden whole) */
  const hide = (item) => {
    if (!item || typeof item !== 'object') return item;
    if (item.owed_minor !== undefined) return Object.assign({}, item, { owed_minor: null, cost_hidden: true });
    if (item.direction === 'out' && item.amount_minor !== undefined) return Object.assign({}, item, { amount_minor: null, cost_hidden: true });
    return item;
  };
  return rows.map((row) => (row && Array.isArray(row.items) ? Object.assign({}, row, { items: row.items.map(hide) }) : row));
}
/* a party's change history: what the supplier's limit was and became is the same figure as the limit (R5) */
const supplierLimit = (event) => String(event && event.field).startsWith('supplier.credit_limit');
const blindHistory = (events) => events.map((event) => (supplierLimit(event) ? Object.assign({}, event, { old: null, new: null }) : event));
/** which cut GET /terms needs: the supplier side the whole answer; else only a history that holds a supplier's limit; '' = none */
const termsCutFor = (side, party, events) => (side === 'supplier' && party ? 'terms' : (events || []).some(supplierLimit) ? 'terms_history' : '');
/* the actions queue: as in the day book, only a sales-side entry stands; every other action keeps its row and loses its body and figures (fail closed) */
const salesAction = (view) => view.kind === 'event' && SALES_EVENTS.includes(require('./books-event-kind').kindOfBody(view.body));
const blindAction = (view) => (salesAction(view) ? view : Object.assign(hideWhole(view), { body: null, total_minor: null, cost_hidden: true }));
/** the queue page: its totals run over the whole queue, purchases included, so they go */
const blindActions = (answer) => Object.assign({}, answer, { actions: (answer.actions || []).map(blindAction), cost_hidden: true }, answer.totals ? { totals: [] } : {});
/** blindBooks(kind, answer, opt) → the books answer for a cost-blind reader; one rule per kind, an unknown kind throws (never an unhidden answer) */
const REPORT_KINDS = ['pl', 'trial_balance', 'bs', 'attention', 'terms']; /* attention: W15-102 — the counts stand, the entries' totals go null */
const BLIND_RULES = {
  daybook: (answer) => blindDaybook(answer),
  periods: (answer) => blindPeriods(answer),
  waiting: (answer) => blindWaiting(answer),
  todo: (answer) => blindTodo(answer),
  statement: (answer, opt) => blindStatement(answer, opt && opt.roles),
  ledger: (answer, opt) => blindLedger(answer, opt && opt.account),
  cheques: (answer) => blindCheques(answer),
  action: (answer) => blindAction(answer),
  actions: (answer) => blindActions(answer),
  terms_history: (answer) => Object.assign({}, answer, { events: blindHistory(answer.events || []), cost_hidden: true })
};
/** the one door: any books answer for a cost-blind reader, by kind (the daybook, to-do, statement, ledger, cheques and the report kinds) */
function blindBooks(kind, answer, opt) {
  if (!answer || typeof answer !== 'object') return answer;
  if (REPORT_KINDS.includes(kind)) {
    const blind = Object.assign(nullMoneyTree(answer), { cost_hidden: true });
    if (kind === 'terms' && Array.isArray(answer.events)) blind.events = blindHistory(answer.events);
    /* rank 9: a bank line of the trial balance is a statement figure: a cost-blind reader gets the state "not_shared", never a figure or a state the Bank page refuses them */
    if (kind === 'trial_balance' && Array.isArray(answer.bank)) blind.bank = blind.bank.map((line) => Object.assign({}, line, { state: 'not_shared', period_to: null, signed_at: null })); /* the keys stay (every *_minor is already null above), the state and the day are hidden too */
    return blind;
  }
  if (!BLIND_RULES[kind]) throw new Error('dues-view.blindBooks: no rule for ' + kind);
  return BLIND_RULES[kind](answer, opt);
}

module.exports = { SALES_EVENTS, crmDuesView, CRM_DUES_KEYS, CRM_MONEY_KEYS, noMoneyRow, noMoneyRisk, blindBooks, termsCutFor, blindLedgerEntry, blindDues, blindTerms, hideParty, hideParties, blindDuesRow, blindDuesAnswer, purchaseSide, paymentSide, blindPayment, PAYMENT_KEEP };
