/* ADOPTED from chitbridge-engines v1.176.0 · reg-nz · sha256 59213143a96cf886ee21fdd47e1efdc3e1e8988ffa57f82b7d02cb2bb9aeee40 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-nz. Edited ONLY in chitbridge-engines/src/reg-nz.js; every platform adopts a released version of it. */
(function (root) {
'use strict';
/* the shared country helpers (R1) — src/pack-kit.js, loaded before this pack */
var KIT = (root && root.CBPackKit) || (typeof require === 'function' ? require('./pack-kit') : null);
/* New Zealand's Xero move-in map (src/reg-nz-movein.js), loaded before this pack */
var MOVE_IN_MAP = (root && root.CBRegNZMoveIn) || (typeof require === 'function' ? require('./reg-nz-movein') : null); var V103 = (root && root.CBRegNZV103) || (typeof require === 'function' ? require('./reg-nz-v103') : null); /* pack 1.0.3 member (W-120) */
var refuse_ = KIT.refuse, pad2_ = KIT.pad2, ymd_ = KIT.ymd, lastDay_ = KIT.lastDay;
// @stage poc
// @stage-note [BOOKS · REGULATION PACK] New Zealand · GST: the chart of accounts, the statement lines, GST as data, and the country's own rule functions.
// @stage-note Scaffolded by tools/new-pack.cjs from packs/TEMPLATE.md — DATA first, small rule functions beside it; the SHAPE of reg-au / reg-ae, not their content.
/**
 * reg-nz.js — THE NEW ZEALAND · GST REGULATION PACK.
 *
 * ⭐ HOW THIS PACK IS MADE AND CHANGED: C:/dev/docs/15-tax-and-country-packs/RUNBOOK-ADD-A-COUNTRY.md (the steps, in order, and what each proves).
 *   Facts first (runbook §1, one file per country beside the runbook, every line cited); a caller never names this country — it asks
 *   CBCountry (src/country.js) for the standard members below (taxId · returns · invoice · connectors · numbering · words).
 *
 * The facts this pack is built from, every line with its source, quote and read date: chitbridge docs/country/NZ-RULES-READ-2026-11-26.md (docs branch req/nz-pack).
 * Short names: IR375 = IRD "GST guide" IR375 March 2026 · GST101A = IRD GST return form, April 2023 · PIE = IRD PIE File Upload Specification V1.3 (21 Mar 2022) · IRD-5c = IRD Tax Technical
 * article "Removal of 5 cent coins from circulation: effect on GST tax invoices", 31 Jul 2006 · OIA = IRD OIA 26OIA2099, 10 Apr 2026.
 * ⚠️ `verified: false` until a local accountant has read it. NO MONEY RULE IS LIVE until Athi's one yes (RULE-WATCH): this pack is on branch feat/reg-nz, not adopted.
 * ⚠️ WHAT THE PACK LEAVES OUT (the GREY list of the rules-read file, never guessed): the NZBN check digit (GS1 mod-10, official page blocked: format only) · the IRD-number upper bound
 *    (the 2022 spec says 150,000,000, newer sources 200,000,000: not enforced) · statute section numbers (legislation.govt.nz blocks automated reads: cite rows are search-only) ·
 *    public holidays in due dates (weekends roll, holidays are not guessed) · IRD depreciation rates (IAS 16 policy lives) · XRB statement wording (IAS 1 names) · the payments and hybrid
 *    GST bases (invoice basis only in this slice) · supply-correction contents, reverse charge, penalties, payroll (scope.out).
 *
 * The shape a pack must have is written and checked in regulation.js (CBRegulation.validate); packs/TEMPLATE.md walks every member.
 *
 * ── ZERO DEPENDENCIES · DATA (and small rule functions) · NO CLOCK ──────────────────────────────────────────
 */

const DATA = (root && root.CBRegNZData) || (typeof require === 'function' ? require('./reg-nz-data') : null);
const { LINES, GROUPS, LEDGERS, EXPENSE_CLASSES, INCOME_CLASSES, ASSET_CLASSES, ENTITY_BASES, STANDARD_MEMBERS: SM } = DATA;
/* ── the tax pack (the object tax-packs.PACKS.NZ is): the Goods and Services Tax Act 1985, as IRD publishes it. Every figure: docs/country/NZ-RULES-READ-2026-11-26.md ── */

/** when the GST on a sale or purchase is reported — IR375 p.7: invoice basis (the default), payments, hybrid. THIS SLICE builds the invoice basis only: payments and hybrid are named in scope.partial. */
const SOURCE_NOTE = 'IRD GST guide IR375 (March 2026), GST101A (April 2023), PIE File Upload Specification V1.3 (21 Mar 2022), IRD Tax Technical article of 31 Jul 2006, IRD OIA 26OIA2099 (10 Apr 2026); read 2026-11-26. Statute text (legislation.govt.nz) could not be opened: section numbers are search-only.';
const READ = 'read';

/** the 3/23 fraction (IR375 p.5): GST-inclusive x 3 / 23 = the GST at 15% — the form's own rule for Boxes 8 and 12, applied ONCE to the BOX TOTAL (KIT.inclusiveTaxMinor, half away from zero) */
const FRACTION = Object.freeze({ numerator: 3, denominator: 23, cite: 'IR375 p.5: "Using the fraction method (multiplying by 3 and then dividing by 23) will always provide you with an accurate answer."; GST101A Boxes 8 and 12', status: READ });

/**
 * ⭐ THE FILING CALENDAR AS DATA (the shape tax.filing_calendar has for India; read by gst-returns.returnsDue AND by periods() below — ONE table, two readers).
 * The return is due the 28th of the month after the period ends, except the periods that END in March (due 7 May), October (due 30 November) and November (due 15 January).
 * A weekend moves the date to the next working day (IR375 p.6); a PUBLIC HOLIDAY is not guessed (GREY list): add a dated `overrides` row.
 */
const FILING_CALENDAR = Object.freeze({
  schemes: Object.freeze(['periodic']),
  groups: Object.freeze({}),
  rules: Object.freeze([
    Object.freeze({
      form: 'GST101A', scheme: 'periodic', day: 28,
      month_due: Object.freeze({ 3: Object.freeze({ month: 5, day: 7 }), 10: Object.freeze({ month: 11, day: 30 }), 11: Object.freeze({ month: 1, day: 15 }) }),
      source: 'IR375 p.6 (28th; 30 Nov -> 15 Jan; 31 Mar -> 7 May); ird.govt.nz › File your GST return (period ending 31 Oct -> 30 Nov), read 2026-11-26',
      status: READ
    })
  ]),
  overrides: Object.freeze([])
});

const TAX = Object.freeze({
    country: 'NZ',
    scheme: 'GST',
    registrationForm: { partyIds: ['IRD', 'NZBN', 'TIN', 'VAT'], schemes: ['regular'], idCheck: null, secondIds: [['NZBN', 'nzbn']], extraIds: [], hintTags: [], railReturn: false },
    /* WHEN tax is reported: invoice basis only in this slice (payments and hybrid are scope.partial). IR375 p.7. */
    timing: Object.freeze({
      bases: Object.freeze(['invoice']),
      offered: SM.timing_offered,                        /* the bases the law offers; the OWNER chooses, no default (owner_must_choose); bases above is the BUILT subset */
      opening: Object.freeze({ invoice: 'already_reported' }),
      cite: 'IR375 p.7: "If you do not choose an accounting basis when you register, we\'ll put you on the invoice basis."; payments basis (sales NZ$2 million or less) and hybrid are not built in this slice',
      status: READ
    }),
    rcm: SM.rcm,                                         /* DATA ONLY (round 3): the engine path is not wired — see the PR's leak list */
    supply: 'border',                                    /* a border tax: one head on a domestic supply, nothing across the border */
    rates: Object.freeze([0, 15]),
    standard_rate: 15,                                   /* ird.govt.nz › Charging GST: "charge GST at 15% on most taxable supplies you make"; IR375 p.5 */
    invoice_round_to: 0.01,                              /* the cent; the RETURN rounds the box total once (FRACTION), the bill rounds per line: the cent between them is shown in the return's notes */
    prices_include_tax: true,                            /* the shelf-price convention (GST-inclusive); the consumer-law source for it is not read (GREY list) */
    fraction: FRACTION,
    filing_calendar: FILING_CALENDAR,
    /**
     * ⭐ THE THREE SUPPLY KINDS AS DATA (IR375 p.7 and p.38). `box` is the GST101A box the sale is reported in; `credit` whether the GST on what was bought to make the supply may be claimed.
     * taxable -> Box 5 (and Box 8 at 3/23) · zero_rated -> Box 5 and Box 6 (0%, credits allowed) · exempt -> NO box, no credits ("You do not show income from the exempt supply in your GST return").
     * There is NO food class: basic food is taxed at 15% (IRD OIA 26OIA2099, 10 Apr 2026); unlike Australia.
     */
    supplyKinds: Object.freeze({
      taxable: Object.freeze({ id: 'taxable', name: 'Taxable supply', short: 'Taxable', rate: 15, credit: true, box: '5', why: 'GST at 15% applies (IR375 p.5).', cite: 'ird.govt.nz › Charging GST; IR375 p.5, p.12' }),
      zero_rated: Object.freeze({
        id: 'zero_rated', name: 'Zero-rated supply', short: 'Zero-rated', rate: 0, credit: true, box: '6',
        why: 'Zero-rated: GST is charged at 0% on this line, it is in Box 5 and Box 6 of the GST return, and the GST on what was bought to make it may still be claimed (exports, going concern, land where the criteria are met).',
        cite: 'IR375 p.7: "Some goods and services are not exempt supplies, but GST is charged at 0%... If you have zero-rated supplies you can claim GST on your expenses."'
      }),
      exempt: Object.freeze({
        id: 'exempt', name: 'Exempt supply', short: 'Exempt', rate: 0, credit: false, box: null,
        why: 'Exempt: no GST is charged on this line, it is in no box of the GST return, and no GST on what was bought to make it may be claimed (financial services, rent of a home, penalty interest).',
        cite: 'IR375 p.7 and p.38: "GST is not charged on exempt supplies, and they\'re not included in your GST return"'
      })
    }),
    /**
     * ⭐ TAXABLE SUPPLY INFORMATION (IR375 p.1 and p.9-10) — from 1 April 2023 it REPLACED the tax invoice: records, not one document. Bands by the GST-inclusive total:
     * up to $200 · over $200 to $1,000 · over $1,000 (the buyer's details only when the buyer is GST-registered). A registered buyer may ask for it within 28 days (over $200).
     */
    taxInvoice: Object.freeze({
      rows: Object.freeze([
        Object.freeze({
          from: '2023-04-01', to: null, upto_low_minor: 20000, upto_mid_minor: 100000,
          cite: 'IR375 p.1 ("From 1 April 2023, the requirement to use tax invoices has been replaced by ... taxable supply information") and p.10 (the three bands)',
          status: READ
        })
      ]),
      upto_low_minor: 20000, upto_mid_minor: 100000, within_days: 28,
      cite: 'IR375 p.1, p.9-10; "If the sale is $200 or less (including GST), you do not need to provide taxable supply information to the buyer"'
    }),
    /** when a business must register (IR375 p.4): over NZ$60,000 in the last 12 months, or expected over NZ$60,000 in the next 12; voluntary below */
    registration: Object.freeze({
      turnover_minor: 6000000,
      cite: 'IR375 p.4: "was over $60,000 for the last 12 months, or is expected to go over $60,000 for the next 12 months."',
      status: READ
    }),
    source: SOURCE_NOTE
});

/** supplyKindOf(line) → the kind row a line names (`supply_kind` | `tax_kind`), taxable when it names none, null when it names one the pack does not know */
function supplyKindOf(line) {
  var l = line || {}, k = String(l.supply_kind || l.tax_kind || 'taxable').trim().toLowerCase().replace(/-/g, '_');
  return Object.prototype.hasOwnProperty.call(TAX.supplyKinds, k) ? TAX.supplyKinds[k] : null;
}

/**
 * ⭐ taxInvoice(total_minor, { buyer_registered?, dated?, row? }) → what the taxable supply information for this total must hold, read from TAX.taxInvoice (IR375 p.9-10):
 *   { required, band: 'to_200' | 'to_1000' | 'over_1000', buyer_identity, must: [...], within_days, cite }
 *   required         false up to $200 incl GST (nothing need be given to the buyer; both sides still keep their own records); true above
 *   buyer_identity   over $1,000 AND the buyer is GST-registered: the buyer's name and one identifier
 */
function taxInvoice(totalMinor, opt) {
  var t = TAX.taxInvoice, m = Math.abs(Number(totalMinor) || 0), o = opt || {};
  var row = o.dated ? o.row : t.rows[t.rows.length - 1];
  if (!row) return { required: false, band: null, buyer_identity: false, within_days: t.within_days, must: [], cite: t.cite, why: 'No taxable-supply-information rule is in force on the date of this bill (the row we hold starts 1 Apr 2023).' };
  var band = m <= row.upto_low_minor ? 'to_200' : m <= row.upto_mid_minor ? 'to_1000' : 'over_1000';
  var must = ["the seller's name or trade name", 'the date of the invoice, or the time of supply if there is none', 'a description of the goods or services', 'the consideration for the supply'];
  if (band !== 'to_200') must = must.concat(["the seller's GST number", 'the GST-exclusive amount, the GST and the GST-inclusive amount; or the GST-inclusive amount with a statement that GST is included, charged at the standard rate for all the goods and services listed']);
  var buyer = band === 'over_1000' && o.buyer_registered === true;
  if (buyer) must.push("the buyer's name and one or more of: address, phone number, email address, trading name, NZBN or website");
  return { required: band !== 'to_200', band: band, buyer_identity: buyer, within_days: t.within_days, must: must, cite: row.cite };
}

/* ── the identifiers ───────────────────────────────────────────────────────────────────────────────────────── */
/**
 * ⭐ IRD NUMBER — IRD PIE File Upload Specification V1.3 (21 Mar 2022), Appendix 5.1 (read 2026-11-26): 8 or 9 digits, the last is the check digit; the base is 8 digits (a 7-digit base gets a leading zero);
 * weights 3,2,7,6,5,4,3,2; check = 11 - (sum mod 11), or 0 when the remainder is 0; a check of 10 is recomputed with 7,4,3,2,5,2,7,6 and is invalid if it is 10 again.
 * The spec's range test says a number below 10,000,000 or above 150,000,000 is invalid; the LOWER bound is enforced, the UPPER is NOT (GREY: newer sources report 200,000,000; no newer IRD text read).
 * This is a FORMAT check: whether the number is issued is IRD's answer, never this file's.
 */
const IRD_W1 = [3, 2, 7, 6, 5, 4, 3, 2], IRD_W2 = [7, 4, 3, 2, 5, 2, 7, 6];
function irdDigit(base, weights) {
  var sum = 0, r;
  for (var i = 0; i < 8; i++) sum += Number(base[i]) * weights[i];
  r = sum % 11;
  return r === 0 ? 0 : 11 - r;
}
function irdCheck(v) {
  var s = String(v == null ? '' : v).replace(/[\s-]/g, '');
  if (!/^\d{8,9}$/.test(s)) return { ok: false, ird: null, formatted: null, why: 'An IRD number is 8 or 9 digits.' };
  if (Number(s) < 10000000) return { ok: false, ird: s, formatted: null, why: 'An IRD number is 10,000,000 or more.' };
  var base = s.slice(0, -1).padStart(8, '0'), want = Number(s[s.length - 1]), d = irdDigit(base, IRD_W1);
  if (d === 10) d = irdDigit(base, IRD_W2);
  if (d === 10 || d !== want) return { ok: false, ird: s, formatted: null, why: 'The IRD number check digit does not match — a digit is wrong or two are swapped.' };
  var f = s.length === 9 ? s.slice(0, 3) + '-' + s.slice(3, 6) + '-' + s.slice(6) : s.slice(0, 2) + '-' + s.slice(2, 5) + '-' + s.slice(5);
  return { ok: true, ird: s, formatted: f, why: null };
}
const IRD = { valid: function (v) { return irdCheck(v).ok; }, check: irdCheck, weights: IRD_W1, secondary_weights: IRD_W2, range: Object.freeze({ min: 10000000, max_enforced: false, max_in_spec_v1_3: 150000000, max_per_ird_notice: 200000000, notice: Object.freeze({ title: 'IRD news "Increase to IRD number validation upper limit" (10 Feb 2026): the maximum valid IRD number will increase from 150,000,000 to 200,000,000; numbers stay 9 digits; no effective date stated', url: 'https://www.ird.govt.nz/updates/news-folder/2026/increase-to-ird-number-validation-upper-limit', date: '2026-12-01', primary: true }) }),
  cite: 'IRD PIE File Upload Specification V1.3 (21 Mar 2022), Appendix 5.1 (read 2026-11-26)', status: READ };

/**
 * NZBN — 13 digits, a Global Location Number (nzbn.govt.nz › About the NZBN, read 2026-11-26). The pack ENFORCES THE FORMAT ONLY: the GS1 mod-10 check digit is held in gs1Ok() and tested, but
 * the official GS1 page could not be read (403), so the check is GREY and `check` does not refuse on it.
 */
function gs1Ok(digits13) {
  var s = String(digits13), sum = 0;
  if (!/^\d{13}$/.test(s)) return false;
  for (var i = 0; i < 12; i++) sum += Number(s[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(s[12]);
}
function nzbnCheck(v) {
  var s = String(v == null ? '' : v).replace(/[\s-]/g, '');
  if (!/^\d{13}$/.test(s)) return { ok: false, nzbn: null, why: 'An NZBN is 13 digits.' };
  return { ok: true, nzbn: s, gs1_check_ok: gs1Ok(s), why: null };
}
const NZBN = { check: nzbnCheck, gs1Ok: gs1Ok, cite: 'nzbn.govt.nz › About the NZBN: "Each NZBN is a Global Location Number (GLN)"; "a unique 13 digit identifier"; GS1 mod-10 not enforced (GREY)', status: 'format-only' };

/* ── the return periods and due dates ──────────────────────────────────────────────────────────────────────── */
const MONTHS_ = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DUE_RULE = 'the 28th of the month after the period, except a period ending 31 March (due 7 May), 31 October (due 30 November) and 30 November (due 15 January) (IR375 p.6, ird.govt.nz › File your GST return); a weekend moves it to the next working day; a public holiday is NOT applied here (add an overrides row)';
/** the statutory due date of a period ending in (year, month) — from FILING_CALENDAR, the table returnsDue reads */
function dueOf(endYear, endMonth) {
  var rule = FILING_CALENDAR.rules[0], md = rule.month_due[endMonth];
  if (md) return ymd_(md.month < endMonth ? endYear + 1 : endYear, md.month, md.day);
  return endMonth === 12 ? ymd_(endYear + 1, 1, rule.day) : ymd_(endYear, endMonth + 1, rule.day);
}
/** a Saturday or Sunday moves to the Monday (IR375 p.6); public holidays are not known to this file */
function nextWorkingDay(iso) {
  var p = iso.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1, p[2])), w = d.getUTCDay();
  if (w === 6) d = new Date(d.getTime() + 2 * 86400000); else if (w === 0) d = new Date(d.getTime() + 86400000);
  return ymd_(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}
/**
 * periods({ year, frequency, stagger?, balance_month? }) → the periods that END in that calendar year, each { period, label, frequency, start, end, due, due_working, due_rule }.
 *   frequency 'monthly'                    — every month (required over NZ$24 million, open to anyone; IR375 p.6)
 *   frequency '2-monthly' + stagger 'A'|'B' — A: periods end in Jan, Mar, May, Jul, Sep, Nov (the March-balance-date pattern IR375 p.6 shows); B: end in Feb, Apr, Jun, Aug, Oct, Dec ("odd or even months aligned to your balance date")
 *   frequency '6-monthly' + balance_month  — two periods a year ending in balance_month and six months on (a 31 March balance date: September and March, IR375 6-monthly example)
 * The stagger and the balance month are read from the registration, never guessed (the AE pattern).
 */
function periods(o) {
  var x = o || {}, y = parseInt(String(x.year || ''), 10), f = String(x.frequency || '').toLowerCase();
  if (!(y > 0)) throw refuse_('GST periods need the calendar year they end in (year: 2026).');
  var span, ends = [];
  if (f === 'monthly') { span = 1; for (var m = 1; m <= 12; m++) ends.push(m); }
  else if (f === '2-monthly') {
    var st = String(x.stagger == null ? '' : x.stagger).toUpperCase();
    if (st !== 'A' && st !== 'B') throw refuse_('A 2-monthly filer sits on one of two cycles: say stagger A (periods end Jan, Mar, May, Jul, Sep, Nov) or B (Feb, Apr, Jun, Aug, Oct, Dec) as on the IRD registration — it is never guessed.');
    span = 2; for (var k = (st === 'A' ? 1 : 2); k <= 12; k += 2) ends.push(k);
  } else if (f === '6-monthly') {
    var bm = parseInt(String(x.balance_month || ''), 10);
    if (!(bm >= 1 && bm <= 12)) throw refuse_('A 6-monthly period ends in the balance-date month and six months on: say balance_month (3 for 31 March) as on the IRD registration — it is never guessed.');
    span = 6; ends = [bm % 6 === 0 ? 6 : bm % 6, (bm % 6 === 0 ? 6 : bm % 6) + 6];
  } else throw refuse_("Say the filing frequency: 'monthly', '2-monthly' or '6-monthly' (IR375 p.6).");
  return ends.map(function (em) {
    var sm0 = em - span + 1, sy = y + Math.floor((sm0 - 1) / 12), sm = ((sm0 - 1) % 12 + 12) % 12 + 1;
    var id = span === 1 ? y + '-' + pad2_(em) : sy + '-' + pad2_(sm) + '/' + y + '-' + pad2_(em);
    var due = dueOf(y, em);
    return {
      period: id, label: span === 1 ? MONTHS_[em - 1] + ' ' + y : MONTHS_[sm - 1] + '–' + MONTHS_[em - 1] + ' ' + (sy === y ? y : sy + '/' + y),
      frequency: f, start: ymd_(sy, sm, 1), end: ymd_(y, em, lastDay_(y, em)), due: due, due_working: nextWorkingDay(due), due_rule: DUE_RULE
    };
  });
}

/* ── THE RETURN: GST101A (April 2023 form; IR375 p.12-14) ───────────────────────────────────────────────────── */
const BOX_LABELS = {
  5: 'Total sales and income for the period (including GST and any zero-rated supplies)',
  6: 'Zero-rated supplies included in Box 5',
  7: 'Subtract Box 6 from Box 5',
  8: 'GST on sales and income: Box 7 x 3 / 23',
  9: 'Adjustments from your calculation sheet',
  10: 'Total GST collected on sales and income (Box 8 + Box 9)',
  11: 'Total purchases and expenses (including GST), excluding imported goods',
  12: 'GST on purchases and expenses: Box 11 x 3 / 23',
  13: 'Credit adjustments from your calculation sheet',
  14: 'Total GST credit for purchases and expenses (Box 12 + Box 13)',
  15: 'Difference between Box 10 and Box 14: GST refund or GST to pay'
};
/** the roles Box 11 reads: what the shop bought (stock, expenses, assets); the host narrows them to the entries that carried Input GST (returns.taxedOnly) */
const BOX11_ROLES = ['purchases', 'purchase_returns'].concat(EXPENSE_CLASSES.map(function (e) { return e.role; }), ASSET_CLASSES.map(function (c) { return c.cost_role; }));
/**
 * ⭐ gst101a({ period }, rows) — the return's boxes READ FROM THE POSTED LEDGERS of the period (invoice basis): `rows` are the period's movements by role, [{ role, dr_minor, cr_minor }]
 * in CENTS. Box 8 and Box 12 are the FORM'S FORMULA on the box total (x 3 / 23, rounded once, KIT.inclusiveTaxMinor) — NOT the sum of the GST the bills printed. The two can differ by a few
 * cents (ten bills of $0.10: 0.10 of GST posted, 0.13 by the form); `ledger_gst` shows both and the cent between them is for the shop's accountant, never hidden.
 *   5  = sales + sales_returns (net credit) + sales_zero_rated + Output GST (net credit): everything sold, GST included. Exempt sales and sales not yet given a kind are in NO box (IR375 p.38).
 *   6  = sales_zero_rated.   7 = 5 - 6.   8 = 7 x 3/23.   9 and 13 = 0: the adjustment sheet (bad debts, change of use, supply correction) is the shop's own figure, said in `adjustments`.
 *   10 = 8 + 9.   11 = the purchases, expenses and assets bought (net debit) + Input GST (net debit).   12 = 11 x 3/23.   14 = 12 + 13.   15 = 10 - 14 (negative = refund).
 */
function gst101a(o, rows) {
  var x = o || {}, byRole = Object.create(null);
  if (!x.period || !/^\d{4}-\d{2}(\/\d{4}-\d{2})?$/.test(String(x.period))) throw refuse_("A GST return needs its period ('2026-04/2026-05' or '2026-04', as returns.periods names them).");
  (rows || []).forEach(function (item) {
    if (!item || !item.role) return;
    var a = byRole[item.role] || (byRole[item.role] = { dr: 0, cr: 0 });
    a.dr += KIT.int(item.dr_minor, item.role, 'cents'); a.cr += KIT.int(item.cr_minor, item.role, 'cents');
  });
  var cr = function (r) { var a = byRole[r]; return a ? a.cr - a.dr : 0; }, dr = function (r) { var a = byRole[r]; return a ? a.dr - a.cr : 0; };
  var sum = function (roles, f) { return roles.reduce(function (t, r) { return t + f(r); }, 0); };
  var b5 = sum(['sales', 'sales_returns', 'sales_zero_rated', 'output_gst'], cr), b6 = cr('sales_zero_rated'), b7 = b5 - b6;
  var b8 = KIT.inclusiveTaxMinor(b7, TAX.standard_rate), b9 = 0, b10 = b8 + b9;
  var b11 = sum(BOX11_ROLES, dr) + dr('input_gst'), b12 = KIT.inclusiveTaxMinor(b11, TAX.standard_rate), b13 = 0, b14 = b12 + b13, b15 = b10 - b14;
  var boxes = { 5: b5, 6: b6, 7: b7, 8: b8, 9: b9, 10: b10, 11: b11, 12: b12, 13: b13, 14: b14, 15: b15 };
  return {
    form: 'GST101A', period: x.period, boxes: boxes, payable_minor: Math.max(0, b15), refund_minor: Math.max(0, -b15),
    ledger_gst: { output_minor: cr('output_gst'), input_minor: dr('input_gst'), box8_difference_minor: b8 - cr('output_gst'), box12_difference_minor: b12 - dr('input_gst') },
    unanswered_minor: cr('sales_unanswered'), exempt_minor: cr('sales_exempt'),
    basis: 'invoice',
    adjustments: "Boxes 9 and 13 are 0: the adjustment calculation sheet (bad debts, change of use, supply corrections, private use) is the shop's own figure, enter it by hand",
    rounding: 'Boxes 8 and 12 are the form\'s formula (x 3 / 23) on the box total, rounded once; the GST posted bill by bill can differ by a few cents (ledger_gst shows both)',
    cite: 'GST101A (April 2023) Boxes 5-15; IR375 p.12-14 (read 2026-11-26)'
  };
}
/** returns.build(pack, period, movements, opts) → the GST101A in the ONE screen shape gst-returns.returnFor promises (as AE's buildReturn) */
function buildReturn(pack, period, movements) {
  var v = gst101a({ period: period }, movements), R = pack.returns, boxes = [];
  var roleOf = { 5: ['sales', 'sales_returns', 'sales_zero_rated', 'output_gst'], 6: ['sales_zero_rated'], 7: ['sales', 'sales_returns', 'output_gst'], 8: ['output_gst'], 11: BOX11_ROLES.concat(['input_gst']), 12: ['input_gst'] };
  var notes = { 8: 'the form\'s formula on Box 7' + (v.ledger_gst.box8_difference_minor !== 0 ? ': ' + cents_(v.ledger_gst.box8_difference_minor) + ' against the GST posted (' + cents_(v.ledger_gst.output_minor) + ')' : ''),
    9: 'not read from the ledgers: enter the adjustments sheet by hand', 13: 'not read from the ledgers: enter the adjustments sheet by hand',
    12: 'the form\'s formula on Box 11' + (v.ledger_gst.box12_difference_minor !== 0 ? ': ' + cents_(v.ledger_gst.box12_difference_minor) + ' against the GST posted (' + cents_(v.ledger_gst.input_minor) + ')' : ''),
    15: v.refund_minor > 0 ? 'GST refund (Box 14 is larger than Box 10)' : v.payable_minor > 0 ? 'GST to pay (Box 10 is larger than Box 14)' : 'nil return: file it by the due date' };
  Object.keys(BOX_LABELS).forEach(function (n) { boxes.push(KIT.returnRow(n, BOX_LABELS[n], v.boxes[n], null, roleOf[n] || [], notes[n] || null)); });
  return {
    ok: true, pack: pack.id, form: R.id, name: R.name, short: R.short, authority: R.authority, portal: R.portal, period: v.period, currency: pack.currency,
    columns: ['amount'], boxes: boxes, payable_minor: v.payable_minor, refund_minor: v.refund_minor, net_minor: v.boxes[15],
    notes: [v.rounding, v.adjustments, 'invoice basis: GST is reported when the invoice is posted. Payments and hybrid bases are not built yet',
      v.unanswered_minor > 0 ? 'NZ$' + (v.unanswered_minor / 100).toFixed(2) + ' of sales at 0% have no kind yet. They are in no box: say zero-rated (Box 5 and 6) or exempt (no box) for each item, then they count.' : null].filter(Boolean),
    cite: v.cite, detail: v
  };
}
function cents_(m) { return (m < 0 ? '-' : '') + 'NZ$' + (Math.abs(m) / 100).toFixed(2); }

/** voucher series — the same standard prefixes as every pack (Athi, 2026-10-02: "Follow the standard"); 'MJ' is a person's own entry */
const VOUCHER_SERIES = { Sales: 'SV', Purchase: 'PV', Receipt: 'RV', Payment: 'PY', Contra: 'CV', 'Credit note': 'CN', 'Debit note': 'DN', Journal: 'JV' };
const MANUAL_SERIES = 'MJ';

/** accountExtras(row, group, pack) → the fields of a chart account that are this country's own: the group's name, the statement line, its label and statement */
function accountExtras(r, g, pack) { return KIT.lineExtras(r, g, pack || PACK); }

/** ⭐ THE TAX HEADS: ONE — `gst`; no reverse-charge ledger until the round that builds it (the core refuses reverse charge by name) */
const TAX_HEADS = ['gst'];
const TAX_LEDGERS = { gst: { output: 'output_gst', input: 'input_gst', rcm: null } };

/** setOff({ output, input }, minor) → { utilised, payable, carried, refund } — ONE head: input GST against output GST (Box 14 against Box 10); what is left of the input is a refund (IR375 p.13: "If Box 14 is bigger than Box 10 the difference is your GST refund") */
function setOff(o, minor) {
  return KIT.singleHeadSetOff(o, minor, { head: 'gst', leftover: 'refund',
    negative: 'A GST balance is never negative here — pass the credit balance of Output GST and the debit balance of Input GST.' });
}
const EVENT_ALIASES = {};
const MESSAGES = {
  nothingToSetOff: 'Nothing to set off: no Input GST meets Output GST this period.',
  payHeadUnknown: 'A GST payment is one head — gst.',
  rcmHeadUnknown: 'Reverse-charge GST is one head — gst.',
  paymentEmpty: 'A GST payment needs the gst head with an amount.',
  rcmNotBuilt: { gst: 'Reverse charge is not built in this pack yet — post it as a manual entry.' },
  paymentRef: { label: 'Payment reference', ask: 'Which payment? Give the payment reference from the GST101A payment slip or myIR.', hint: 'The payment reference on the GST payment slip (your IRD number and the period)', narration: 'GST payment' },
  setOffNarration: 'GST set-off',
};

/** depreciation.compute(rows, base, ctx) → { total, rate, per } for ONE asset class — IAS 16 straight-line over a POLICY life, pro rata by days, never below nil (IRD's own rates are not read: GREY list) */
function depreciationCompute(rs, base, ctx) {
  var asked = ctx && ctx.method;
  if (asked && base.methods && base.methods.indexOf(asked) < 0) throw refuse_('"' + String(asked).slice(0, 40) + '" is not a depreciation method here — ' + base.methods.join(' or ') + '.');
  if (asked === 'diminishing_value') throw refuse_('Diminishing value is one of the two methods IRD offers, but its rates are not held in this pack yet (the IR265 tables cannot be read reliably) — choose straight line or add the rates.');
  var c = rs[0].c, diy = ctx.diy, rate = Math.round(10000 / c.life) / 100;
  var per = rs.map(function (r) {
    if (r.cost === null && r.wdv === null) throw refuse_('Depreciation needs the cost or the opening value of asset ' + r.id + '.');
    var open = r.wdv !== null && r.wdv !== undefined ? r.wdv : r.cost, cost = r.cost !== null && r.cost !== undefined ? r.cost : open;
    var ch = Math.min(cost * r.days / diy / c.life, Math.max(0, open));
    return Math.round(Number(ch.toPrecision(15)));
  });
  return { total: per.reduce(function (s, v) { return s + v; }, 0), rate: rate, per: per };
}

const AGE = [['not_due', null], ['lt_1m', [0, 1]], ['m1_2', [1, 2]], ['m2_3', [2, 3]], ['gt_3m', [3, null]]];
const PRESENTATION = {
  lines: LINES,
  lineOf: function (a) { return a.line; },
  labelOf: function (a) { return a.line_label; },
  placed: function (a, key) { return Object.assign({}, a, { line: key, line_label: LINES[key] ? LINES[key].label : null }); },
  taxNetting: [{ output: 'output_gst', input: 'input_gst', creditRole: 'gst_recoverable', payableRole: 'gst_payable', creditName: 'GST recoverable', payableName: 'GST payable' }],
  creditLine: 'other_current_assets', payableLine: 'tax_liabilities', profitLine: 'retained_earnings',
  ownerCapitalBases: ['sole_trader', 'partnership'],
  ageing: { receivable: AGE, payable: AGE },
  labels: {
    advancesFromCustomers: 'Customer deposits', advancesToSuppliers: 'Advances to suppliers',
    profitToDate: 'Profit for the year to date', profitLine: 'Retained earnings',
    openingCapital: 'Opening capital', netProfitToDate: 'Add: Net profit for the year to date', netLossToDate: 'Less: Net loss for the year to date', drawings: 'Less: Drawings', capitalAccount: "Owner's equity",
    openingStock: 'Opening inventory', closingStock: 'Closing inventory',
  },
};
/** the groups the core reads by KIND, and how a payment mode lands — payment rails: cash, bank transfer, cheque, card (no UPI) */
const CHART = {
  paymentModes: { cash: 'cash', bank: 'bank', transfer: 'bank', cheque: 'bank', card: 'card' },
  kinds: { tax: 'tax_liabilities', stock: 'inventory', cash: 'cash_on_hand', bank: 'bank_accounts',
           loans: ['non_current_liabilities', 'loans', 'bank_overdraft'],
           sales: 'sales', purchases: 'purchases', directIncome: 'sales', directExpense: 'cost_of_sales',
           indirectIncome: 'other_income', indirectExpense: 'operating_expenses' },
};
/** the words a refusal quotes — IAS 2 (NZ IAS 2 is the same text; the XRB wording is not read: GREY list) */
const CITE = { inventoryFormula: 'IAS 2 para 25', lowerOfCostNrv: 'IAS 2 para 9' };
function accrualPayableFor(a) { return a && a.line === 'employee_benefits' ? 'wages_payable' : 'accrued_expenses'; }

/* bank statements: the amount prefixes and the whole words a narration uses — no preset until checked against a real NZ bank file */
const BANK = {
  amountPrefixes: ['nzd'], minorUnit: 'minor units', presets: {},
  keywords: { default: { charges: ['CHARGES', 'FEE', 'FEES'], interest: ['INTEREST'], atm: ['ATM', 'WITHDRAWAL'], cash_deposit: ['CASH DEPOSIT'], cheque_return: ['RETURNED', 'REVERSAL'], transfer: ['TRANSFER'] } },
};

/** the fiscal year — the standard balance date is 31 March: the year runs 1 April to 31 March (IRD › Balance dates, extract read 2026-11-26); a shop whose year starts elsewhere says so in its own books setting; the REGISTERED pack carries only fiscalYear */
const FISCAL_YEAR = { startMonth: 4, label: 'split' };

/** ⭐ THE PACK — the regulation contract (regulation.js) in one object; `sch3` is the contract's NAME for the statement-line table */
const PACK = {
  id: 'NZ', version: '1.0.0', name: 'New Zealand · GST', verified: false,
  country: 'NZ', basis: 'IAS 1 statement lines · IAS 16 policy-life depreciation · GST101A on the invoice basis', currency: 'NZD',
  sch3: LINES, groups: GROUPS, ledgers: LEDGERS,
  expense_classes: EXPENSE_CLASSES, income_classes: INCOME_CLASSES,
  asset_classes: ASSET_CLASSES, entity_bases: ENTITY_BASES,
  fiscalYear: FISCAL_YEAR,
  accountExtras: accountExtras,
  presentation: PRESENTATION, chart: CHART,
  depreciation: { assetClasses: ASSET_CLASSES, entityBases: ENTITY_BASES, compute: depreciationCompute, methodAliases: SM.depreciation_aliases },
  bank: BANK,
  cite: CITE, accrualPayableFor: accrualPayableFor,
  setOff: setOff, eventAliases: EVENT_ALIASES, messages: MESSAGES,
  taxHeads: TAX_HEADS, payHeads: TAX_HEADS, optionalHeads: [], taxLedgers: TAX_LEDGERS,
  voucherSeries: VOUCHER_SERIES, manualSeries: MANUAL_SERIES, voucherFormat: '{series}/{fy}/{n:6}',
  tax: TAX,
  /* the country's own rule functions (none is called by the core; the api / web read them by name) */
  supplyKindOf: supplyKindOf,
  /* ⭐ THE STANDARD MEMBERS (runbook §2 E3; CBCountry reads them — no caller names this country) */
  /* the IRD number IS the GST number (registers: true), unlike Australia's ABN; the NZBN is a second, optional identifier (format only) */
  taxId: { name: 'IRD number', hint: 'IRD number · 8 or 9 digits (also your GST number)', registers: true, check: function (v) { var r = irdCheck(v); return { ok: r.ok, value: r.ird, why: r.why }; }, ird: IRD, nzbn: NZBN },
  taxInvoice: taxInvoice,
  /* IRD-5c (31 Jul 2006): a CASH total rounds to the nearest 10c at the supplier's own policy, the rounding is shown on the receipt and "the adjusted amount of tax is to be included in the appropriate GST return".
     It is guidance, not a rate in statute: `custom`, like AU's 5c. ⚠️ THE TAX EFFECT (round-off moves the GST by up to a cent) is a named test for cb-counter; this row only says the step. Needs Athi's yes. */
  cashRounding: Object.freeze({
    step_minor: 10, tender: 'cash', status: 'custom',
    cite: 'cash totals round to the nearest 10c (IRD Tax Technical article "Removal of 5 cent coins from circulation: effect on GST tax invoices", 31 Jul 2006): the rounding shows on the receipt and the adjusted GST goes in the GST return; guidance, not a rate in statute ⚠ custom; card and other tenders pay the exact total'
  }),
  locale: { format: 'en-NZ', langs: ['en', 'mi'], cur: ['NZD'] },
  timeZones: ['Pacific/Auckland', 'Pacific/Chatham'],
  /* ⭐ THE RETURN: GST101A. `short` is what a screen calls it; ChitBridge prepares, the shop files in myIR */
  returns: {
    id: 'GST101A',
    name: 'Goods and services tax return (GST101A)',
    short: 'GST return',
    authority: 'IRD',
    portal: 'myIR',
    frequencies: ['monthly', '2-monthly', '6-monthly'],
    staggers: Object.freeze({ A: 'periods end Jan, Mar, May, Jul, Sep, Nov', B: 'periods end Feb, Apr, Jun, Aug, Oct, Dec' }),
    labels: BOX_LABELS,
    penalties: SM.penalties,                              /* flat late-filing penalties by basis, DATED rows (from: null = the page states none); lives under `returns` because the standard has no penalties row (proposal for Athi in the PR) */
    periods: periods,
    gst101a: gst101a,
    build: buildReturn,
    taxedOnly: [{ box: '11', tax_role: 'input_gst', roles: BOX11_ROLES }],
    unknownKind: KIT.unknownKind({
      name: 'Sale at 0% with no GST kind',
      role: 'sales_unanswered',
      kinds: ['taxable', 'zero_rated', 'exempt'],
      boxes: ['5', '6'],
      ask: 'Is this sale taxable, zero-rated or exempt?',
      why: 'A sale at 0% that names no kind waits on its own ledger (4040), so GST101A Box 5 and Box 6 do not count it until the kind is said. We never assume zero-rated or exempt: it is a list in the law, not a default.',
      cite: 'IR375 p.7 and p.38 (zero-rated and exempt supplies)'
    })
  },
  thresholds: {
    registration: TAX.registration,
    monthly_over_minor: 2400000000,
    six_monthly_under_minor: 50000000,
    payments_basis_up_to_minor: 200000000,
    taxable_supply_information: { upto_low_minor: 20000, upto_mid_minor: 100000 },
    cite: 'IR375 p.4 (NZ$60,000), p.6 (monthly over NZ$24 million, 6-monthly under NZ$500,000), p.7 (payments basis NZ$2 million or less), p.10 (NZ$200 and NZ$1,000)'
  },
  retentionYears: 7,
  /* the dated record-keeping years BY TAX (standard row `retention`); the date `from` is not read, so null: a dated row is added when the Act's commencement is read. Source: IRD GST guide IR375 p.9, read 2026-11-30 (docs/research/COUNTRY-NZ-FACTS.md row 13) */
  retention: Object.freeze([
    Object.freeze({
      kind: 'gst', label: 'GST and business records', years: 7, from: null, to: null,
      cite: 'IR375 p.9: "Keep business records for 7 years."; IR260 "at least 7 years"',
      source: Object.freeze({ title: 'IRD GST guide IR375 (March 2026), p.9', url: 'https://www.ird.govt.nz/-/media/project/ir/home/documents/forms-and-guides/ir300---ir399/ir375/ir375.pdf', date: '2026-11-30', primary: true }),
      status: 'read'
    })
  ]),
  records: { years: { standard: 7 }, language: 'English or Maori unless IRD approves another', cite: 'IR375 p.9: "Keep business records for 7 years."; "Records must be in English or Maori unless Inland Revenue has approved keeping your records in another language." (the statute, Tax Administration Act 1994 s.22, was not opened: search-only)' },
  /* what this pack LEAVES OUT and why — read by tools/country-matrix.cjs; a key names a member of the standard */
  scope: {
    out: {
      payroll: 'PAYE, payday filing, KiwiSaver and ACC levies are OUT OF SCOPE — named so they are not forgotten',
      einvoice: 'no B2B or B2C e-invoicing mandate was confirmed from an official page (MBIE / OpenPeppol pages not read): a watch row, no build',
      penalty_unit: 'late-filing and shortfall penalties: not read, out of this pack',
      payments: 'no official page lists tender types (a list of ways to pay is not law): none carried',
      latePayment: 'no statutory late-payment check between businesses was read (the IRD late payment penalty rows sit in returns.penalties)',
      export: 'the books-export formats (code book, accountant file) were not read; the zero-rated export rule is in tax.supplyKinds and docs/research/COUNTRY-NZ-FACTS.md',
      moveIn: 'Xero NZ / MYOB NZ maps are cb-connect connector code and need their tax-code tables read: none built',
      retired: 'none: a new pack, no ledger has moved code'
    },
    partial: {
      bank: 'amount prefixes and keywords only; no bank CSV preset until a real NZ statement is read',
      basis: 'the law offers invoice, payments and hybrid and the owner must choose (tax.timing.offered); only the INVOICE basis is BUILT (tax.timing.bases): the payments basis and the hybrid basis are not built',
      'tax.rcm': 'DATA ONLY (imported services, low-value goods): not wired to the engine (no pack.rcm path, no rcm ledger, no GST101A box named by a page read)',
      depreciation: "IAS 16 straight-line POLICY lives only; the law offers straight line and diminishing value (entity_bases[*].methods), the owner must choose; no IR265 rate is held (tables garbled)",
      'formats.phone': 'mobile bounds read from a garbled ITU table: verified false',
      sch3: 'IAS 1 line names; NZ IAS 1 paras 54 and 82 READ (XRB text issued Nov 2007 incl. amendments to 31 Jan 2021, https://www.xrb.govt.nz/dmsdocument/3125/): the pack labels match them; the current version (periods from 1 Jan 2024) was not opened',
      taxId: 'the IRD number: check digit and the 10,000,000 lower bound enforced; the upper bound is NOT enforced (the 2022 spec says 150,000,000; IRD news of 10 Feb 2026 says it rises to 200,000,000 with no effective date: held in taxId.ird.range, enforcing it needs a yes from Athi); the NZBN: 13 digits only (the GS1 check digit is held, not enforced)',
      'returns.periods': 'the statutory date and the weekend-adjusted date; a public holiday is not applied (add a dated overrides row)'
    }
  },
  invoice: { requiredLines: ['trade_name'] },             /* the GST number is required on the information only above NZ$200: taxInvoice() says so */
  connectors: [],                                         /* Xero NZ / MYOB NZ move-in: a later round, cb-connect's */
  words: { taxName: 'GST' }, slip: SM.slip, fx: SM.fx,
  numbering: SM.numbering, creditNote: SM.creditNote, language: SM.language, holidays: SM.holidays, formats: SM.formats, /* penalties: under returns.penalties; round 3 members: each row cites its official page */
};

/* NZ pack 1.0.1 (2 Dec 2026, W-43): 1.0.0 stays as written in `previous`; the one new member is returns.periodChoices (src/reg-nz-data.js) */ const PACK_1_0_1 = Object.assign({}, PACK, { version: '1.0.1', returns: Object.assign({}, PACK.returns, { periodChoices: DATA.PERIOD_CHOICES }), previous: Object.freeze((PACK.previous || []).concat([PACK])) });

/* ⭐ NZ pack 1.0.2 (5 Dec 2026, W-57): 1.0.0 and 1.0.1 stay as written in `previous`; the one new member is `moveIn`, the Xero NZ map (src/reg-nz-movein.js). Data only, no tax rule: it says where a Xero export's code and account land; a code it does not map is held. */
const PACK_1_0_2 = Object.assign({}, PACK_1_0_1, { version: '1.0.2', moveIn: MOVE_IN_MAP.moveIn(PACK.tax.supplyKinds), scope: Object.assign({}, PACK.scope, { out: Object.assign({}, PACK.scope.out, { moveIn: 'a Xero NZ map (accounts, system accounts, three tax codes); NONE and GST on Imports are recognised but unmapped; MYOB NZ and QBO have no sourced table: none built' }) }), previous: Object.freeze(PACK_1_0_1.previous.concat([PACK_1_0_1])) });
const PACK_1_0_3 = Object.assign({}, PACK_1_0_2, V103.overlay(PACK_1_0_2));
/* NZ pack 1.0.4 (23 Dec 2026, legalforms-1223): 1.0.3 stays as written in `previous`; the one new member is legalForms (asked at Country setup). Every value is a key of entity_bases (guard: tests/legal-forms.test.js). */
const LEGAL_FORMS_NZ = Object.freeze([{ value: 'sole_trader', label: 'Sole trader' }, { value: 'partnership', label: 'Partnership' }, { value: 'company', label: 'Company' }].map(Object.freeze));
const EXPORTS = Object.assign({}, PACK_1_0_3, { version: '1.0.4', legalForms: LEGAL_FORMS_NZ, previous: Object.freeze(PACK_1_0_3.previous.concat([PACK_1_0_3])) }); /* NZ pack 1.0.3 (W-120): the fx_gain_loss ledger, src/reg-nz-v103.js */

/* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page, the TV and the shop PC take window.CBRegNZ. */
if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
if (root && typeof root.window !== 'undefined') root.window.CBRegNZ = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
