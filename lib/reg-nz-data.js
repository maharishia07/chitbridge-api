/* ADOPTED from chitbridge-engines v1.116.0 · reg-nz-data · sha256 b06aa6446c6054740eb6df373636e4172e3a9171948f43e637ceae0c04324ae7 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · reg-nz-data. Edited ONLY in chitbridge-engines/src/reg-nz-data.js; every platform adopts a released version of it. */
/*
 * OWNER     cb-country
 * COUNTRY   NZ
 * OWNS      New Zealand's chart DATA for the regulation pack: statement lines, groups, ledgers, expense/income/asset classes, entity bases. Data only, no rule.
 * CALLED BY reg-nz.js (moved out unchanged so that file stays under the 500-line new-file ceiling; no change of data).
 * FLOW      reg-nz.js requires this file ──▶ { LINES, GROUPS, LEDGERS, EXPENSE_CLASSES, INCOME_CLASSES, ASSET_CLASSES, ENTITY_BASES }
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
'use strict';
// @stage poc
// @stage-note [BOOKS · REGULATION PACK] New Zealand chart data moved out of reg-nz.js unchanged.
/* ── the statement lines — 'bs' | 'pl' — IAS 1 wording (the XRB NZ IAS 1 text is not read: GREY list) ── */
const LINES = {
  ppe:                    { st: 'bs', side: 'assets',      label: 'Property, plant and equipment' },
  investments:            { st: 'bs', side: 'assets',      label: 'Investments' },
  inventories:            { st: 'bs', side: 'assets',      label: 'Inventories' },
  trade_receivables:      { st: 'bs', side: 'assets',      label: 'Trade and other receivables' },
  cash:                   { st: 'bs', side: 'assets',      label: 'Cash and cash equivalents' },
  other_current_assets:   { st: 'bs', side: 'assets',      label: 'Other current assets' },
  equity:                 { st: 'bs', side: 'equity',      label: "Share capital / Owner's equity" },
  retained_earnings:      { st: 'bs', side: 'equity',      label: 'Retained earnings' },
  borrowings:             { st: 'bs', side: 'liabilities', label: 'Borrowings' },
  trade_payables:         { st: 'bs', side: 'liabilities', label: 'Trade and other payables' },
  tax_liabilities:        { st: 'bs', side: 'liabilities', label: 'GST and other tax liabilities' },
  other_current_liabilities: { st: 'bs', side: 'liabilities', label: 'Other current liabilities' },
  provisions:             { st: 'bs', side: 'liabilities', label: 'Provisions' },
  suspense:               { st: 'bs', side: 'liabilities', label: 'Suspense (must be nil at close)' },
  revenue:                { st: 'pl', side: 'income',      label: 'Revenue' },
  other_income:           { st: 'pl', side: 'income',      label: 'Other income' },
  cost_of_sales:          { st: 'pl', side: 'expense',     label: 'Cost of sales' },
  changes_inventories:    { st: 'pl', side: 'expense',     label: 'Changes in inventories' },
  employee_benefits:      { st: 'pl', side: 'expense',     label: 'Employee benefits expense' },
  finance_costs:          { st: 'pl', side: 'expense',     label: 'Finance costs' },
  depreciation:           { st: 'pl', side: 'expense',     label: 'Depreciation and amortisation expense' },
  other_expenses:         { st: 'pl', side: 'expense',     label: 'Other expenses' },
};

/* ── the chart's groups: the code ranges keep reg-in's numbering (1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx income · 5xxx cost of sales · 6xxx operating expenses) ── */
const GROUPS = [
  { code: 'equity',                  name: 'Equity',                   type: 'personal', nature: 'equity',    side: 'cr', parent: null,                      range: [3000, 3199], line: 'equity' },
  { code: 'current_assets',          name: 'Current assets',           type: 'real',     nature: 'asset',     side: 'dr', parent: null,                      range: [1800, 1899], line: 'other_current_assets' },
  { code: 'current_liabilities',     name: 'Current liabilities',      type: 'personal', nature: 'liability', side: 'cr', parent: null,                      range: [2400, 2899], line: 'other_current_liabilities' },
  { code: 'non_current_assets',      name: 'Non-current assets',       type: 'real',     nature: 'asset',     side: 'dr', parent: null,                      range: [1000, 1099], line: 'ppe' },
  { code: 'investments',             name: 'Investments',              type: 'real',     nature: 'asset',     side: 'dr', parent: null,                      range: [1100, 1199], line: 'investments' },
  { code: 'non_current_liabilities', name: 'Non-current liabilities',  type: 'personal', nature: 'liability', side: 'cr', parent: null,                      range: [2030, 2099], line: 'borrowings' },
  { code: 'suspense',                name: 'Suspense',                 type: 'personal', nature: 'liability', side: 'cr', parent: null,                      range: [2900, 2999], line: 'suspense' },
  { code: 'cost_of_sales',           name: 'Cost of sales',            type: 'nominal',  nature: 'expense',   side: 'dr', parent: null,                      range: [5100, 5999], line: 'cost_of_sales' },
  { code: 'other_income',            name: 'Other income',             type: 'nominal',  nature: 'income',    side: 'cr', parent: null,                      range: [4200, 4999], line: 'other_income' },
  { code: 'operating_expenses',      name: 'Operating expenses',       type: 'nominal',  nature: 'expense',   side: 'dr', parent: null,                      range: [6000, 6999], line: 'other_expenses' },
  { code: 'purchases',               name: 'Purchases',                type: 'nominal',  nature: 'expense',   side: 'dr', parent: null,                      range: [5000, 5099], line: 'cost_of_sales' },
  { code: 'sales',                   name: 'Revenue',                  type: 'nominal',  nature: 'income',    side: 'cr', parent: null,                      range: [4000, 4199], line: 'revenue' },
  { code: 'bank_accounts',           name: 'Bank accounts',            type: 'real',     nature: 'asset',     side: 'dr', parent: 'current_assets',          range: [1500, 1599], line: 'cash' },
  { code: 'bank_overdraft',          name: 'Bank overdraft',           type: 'personal', nature: 'liability', side: 'cr', parent: 'non_current_liabilities', range: [2020, 2029], line: 'borrowings' },
  { code: 'cash_on_hand',            name: 'Cash on hand',             type: 'real',     nature: 'asset',     side: 'dr', parent: 'current_assets',          range: [1400, 1499], line: 'cash' },
  { code: 'tax_liabilities',         name: 'GST and tax liabilities', type: 'personal', nature: 'liability', side: 'cr', parent: 'current_liabilities', range: [2200, 2299], line: 'tax_liabilities' },
  { code: 'advances',                name: 'Advances and prepayments', type: 'personal', nature: 'asset',     side: 'dr', parent: 'current_assets',          range: [1700, 1799], line: 'other_current_assets' },
  { code: 'provisions',              name: 'Provisions',               type: 'personal', nature: 'liability', side: 'cr', parent: 'current_liabilities',     range: [2300, 2399], line: 'provisions' },
  { code: 'retained_earnings',       name: 'Retained earnings',        type: 'personal', nature: 'equity',    side: 'cr', parent: 'equity',                  range: [3200, 3999], line: 'retained_earnings' },
  { code: 'loans',                   name: 'Loans',                    type: 'personal', nature: 'liability', side: 'cr', parent: 'non_current_liabilities', range: [2000, 2019], line: 'borrowings' },
  { code: 'inventory',               name: 'Inventory',                type: 'real',     nature: 'asset',     side: 'dr', parent: 'current_assets',          range: [1200, 1299], line: 'inventories' },
  { code: 'trade_creditors',         name: 'Trade payables',           type: 'personal', nature: 'liability', side: 'cr', parent: 'current_liabilities',     range: [2100, 2199], line: 'trade_payables' },
  { code: 'trade_debtors',           name: 'Trade receivables',        type: 'personal', nature: 'asset',     side: 'dr', parent: 'current_assets',          range: [1300, 1399], line: 'trade_receivables' },
];

/** ⭐ THE LEDGERS THE POSTING RULES NAME (by role) — every role regulation.REQUIRED_ROLES lists, the tax ledgers, and the country's own (GST101A Box 6 and the exempt kind) */
const LEDGERS = [
  { role: 'stock',                  code: '1200', name: 'Inventory on hand',                               group: 'inventory' },
  { role: 'ppe_plant',              code: '1020', name: 'Plant and equipment',                             group: 'non_current_assets' },
  { role: 'accdep_plant',           code: '1021', name: 'Accumulated depreciation — plant and equipment',  group: 'non_current_assets' },
  { role: 'ppe_furniture',          code: '1030', name: 'Furniture and fittings',                          group: 'non_current_assets' },
  { role: 'accdep_furniture',       code: '1031', name: 'Accumulated depreciation — furniture and fittings', group: 'non_current_assets' },
  { role: 'ppe_computers',          code: '1060', name: 'Computers',                                       group: 'non_current_assets' },
  { role: 'accdep_computers',       code: '1061', name: 'Accumulated depreciation — computers',            group: 'non_current_assets' },
  { role: 'debtors',                code: '1300', name: 'Customers (Trade receivables)',                   group: 'trade_debtors' },
  { role: 'cash',                   code: '1400', name: 'Cash on hand',                                    group: 'cash_on_hand' },
  { role: 'bank',                   code: '1500', name: 'Business bank account',                           group: 'bank_accounts' },
  { role: 'card',                   code: '1520', name: 'Card settlements',                                group: 'bank_accounts' },
  { role: 'prepaid_expenses',       code: '1810', name: 'Prepayments',                                     group: 'current_assets' },
  { role: 'accrued_income',         code: '1820', name: 'Accrued income',                                  group: 'current_assets' },
  { role: 'supplier_advance',       code: '1700', name: 'Advances to suppliers',                           group: 'advances' },
  { role: 'creditors',              code: '2100', name: 'Suppliers (Trade payables)',                      group: 'trade_creditors' },
  { role: 'secured_loan',           code: '2000', name: 'Secured loans',                                   group: 'loans' },
  { role: 'unsecured_loan',         code: '2010', name: 'Unsecured loans',                                 group: 'loans' },
  { role: 'bank_od',                code: '2020', name: 'Bank overdraft',                                  group: 'bank_overdraft' },
  /* the output and input ledgers of the one GST head (GST101A Boxes 8 and 12) */
  { role: 'output_gst',          code: '2200', name: 'Output GST',                              group: 'tax_liabilities' },
  { role: 'input_gst',           code: '2210', name: 'Input GST',                               group: 'tax_liabilities' },
  { role: 'customer_advance',       code: '2400', name: 'Customer deposits (advances)',                    group: 'current_liabilities' },
  { role: 'accrued_expenses',       code: '2410', name: 'Accrued expenses',                                group: 'current_liabilities' },
  { role: 'wages_payable',          code: '2420', name: 'Wages and salaries payable',                      group: 'current_liabilities' },
  { role: 'income_in_advance',      code: '2430', name: 'Income received in advance',                      group: 'current_liabilities' },
  { role: 'suspense',               code: '2900', name: 'Suspense',                                        group: 'suspense' },
  { role: 'capital',                code: '3000', name: "Owner's capital / Share capital",                 group: 'equity' },
  { role: 'drawings',               code: '3100', name: 'Drawings',                                        group: 'equity' },
  { role: 'retained',               code: '3900', name: 'Retained earnings',                               group: 'retained_earnings' },
  { role: 'sales',                  code: '4000', name: 'Sales (taxable at 15%)',                          group: 'sales' },
  /* GST101A Box 6 (zero-rated supplies: exports, going concern …) — IR375 p.7; Box 5 includes them, Box 7 takes them out */
  { role: 'sales_zero_rated',       code: '4010', name: 'Zero-rated sales',                                group: 'sales' },
  /* exempt supplies are in NO box of the return (IR375 p.38: "You do not show income from the exempt supply in your GST return") */
  { role: 'sales_exempt',           code: '4030', name: 'Exempt sales',                                    group: 'sales' },
  /* a sale at 0% whose kind (zero-rated or exempt) was never said waits here, in no box, until the owner answers (as AE 4040) */
  { role: 'sales_unanswered',       code: '4040', name: 'Sales at 0%, kind not yet said',                  group: 'sales' },
  { role: 'sales_returns',          code: '4090', name: 'Sales returns and allowances',                    group: 'sales' },
  { role: 'interest_received',      code: '4200', name: 'Interest received',                               group: 'other_income' },
  { role: 'gain_on_disposal',       code: '4250', name: 'Gain on disposal of assets',                      group: 'other_income' },
  { role: 'purchases',              code: '5000', name: 'Purchases',                                       group: 'purchases' },
  { role: 'purchase_returns',       code: '5090', name: 'Purchase returns',                                group: 'purchases' },
  { role: 'changes_in_inventories', code: '5050', name: 'Changes in inventories',                          group: 'purchases', line: 'changes_inventories' },
  { role: 'discount_allowed',       code: '6800', name: 'Discounts allowed',                               group: 'operating_expenses' },
  { role: 'bad_debts',              code: '6850', name: 'Bad debts written off',                           group: 'operating_expenses' },
  { role: 'depreciation',           code: '6200', name: 'Depreciation',                                    group: 'operating_expenses', line: 'depreciation' },
  { role: 'loss_on_disposal',       code: '6210', name: 'Loss on disposal of assets',                      group: 'operating_expenses' },
  { role: 'round_off',              code: '6900', name: 'Rounding',                                        group: 'operating_expenses' },
];

/** what a shop pays for that is not stock */
const EXPENSE_CLASSES = [
  { role: 'wages',          code: '5100', name: 'Wages',                     group: 'cost_of_sales',      line: 'employee_benefits' },
  { role: 'rent',           code: '6010', name: 'Rent',                      group: 'operating_expenses' },
  { role: 'salary',         code: '6020', name: 'Salaries',                  group: 'operating_expenses', line: 'employee_benefits' },
  { role: 'electricity',    code: '6030', name: 'Electricity and water',     group: 'operating_expenses' },
  { role: 'telephone',      code: '6040', name: 'Telephone and internet',    group: 'operating_expenses' },
  { role: 'transport',      code: '6050', name: 'Freight and delivery',      group: 'operating_expenses' },
  { role: 'repairs',        code: '6060', name: 'Repairs and maintenance',   group: 'operating_expenses' },
  { role: 'bank_charges',   code: '6090', name: 'Bank and merchant fees',    group: 'operating_expenses', line: 'finance_costs' },
  { role: 'professional',   code: '6120', name: 'Accounting and legal fees', group: 'operating_expenses' },
  { role: 'insurance',      code: '6140', name: 'Insurance',                 group: 'operating_expenses' },
  { role: 'interest_paid',  code: '6150', name: 'Interest paid',             group: 'operating_expenses', line: 'finance_costs' },
  { role: 'sundry_expense', code: '6190', name: 'Sundry expenses',           group: 'operating_expenses' },
];
/** money that comes in and is not a sale. interest_received IS the ledger 4200. */
const INCOME_CLASSES = [
  { role: 'interest_received',   code: '4200', name: 'Interest received',   group: 'other_income' },
  { role: 'commission_received', code: '4210', name: 'Commission received', group: 'other_income' },
  { role: 'discount_received',   code: '4230', name: 'Discounts received',  group: 'other_income' },
  { role: 'sundry_income',       code: '4290', name: 'Sundry income',       group: 'other_income' },
];

/** ⭐ DEPRECIATION AS DATA — IAS 16 straight-line with POLICY lives (policy: true): IRD's depreciation rates are not read (GREY list) */
const ASSET_CLASSES = [
  { class: 'plant',     cost_role: 'ppe_plant',     acc_role: 'accdep_plant',     life: 10, policy: true, cite: 'IAS 16 policy life; IRD general depreciation rates not read (GREY list), so no tax rate is claimed' },
  { class: 'furniture', cost_role: 'ppe_furniture', acc_role: 'accdep_furniture', life: 5,  policy: true, cite: 'IAS 16 policy life; IRD general depreciation rates not read (GREY list), so no tax rate is claimed' },
  { class: 'computers', cost_role: 'ppe_computers', acc_role: 'accdep_computers', life: 3,  policy: true, cite: 'IAS 16 policy life; IRD general depreciation rates not read (GREY list), so no tax rate is claimed' },
];
const ENTITY_BASES = {
  company:     { basis: 'straight_line', methods: ['straight_line', 'diminishing_value'], built_methods: ['straight_line'], prorata: 'days', owner_must_choose: true, source: 'IRD IR265 (March 2026) p.2: the guide sets out the general depreciation rates for both diminishing value (DV) and straight line (SL); p.3: whichever method is used, depreciation cannot exceed the cost', source_status: 'read', from: null, rates: 'not held: the IR265 rate tables do not extract to rows we can verify (columns shift); only the straight-line POLICY life is built, diminishing value is refused in a sentence' },
  sole_trader: { basis: 'straight_line', methods: ['straight_line', 'diminishing_value'], built_methods: ['straight_line'], prorata: 'days', owner_must_choose: true, source: 'IRD IR265 (March 2026) p.2: the guide sets out the general depreciation rates for both diminishing value (DV) and straight line (SL); p.3: whichever method is used, depreciation cannot exceed the cost', source_status: 'read', from: null, rates: 'not held: the IR265 rate tables do not extract to rows we can verify (columns shift); only the straight-line POLICY life is built, diminishing value is refused in a sentence' },
  partnership: { basis: 'straight_line', methods: ['straight_line', 'diminishing_value'], built_methods: ['straight_line'], prorata: 'days', owner_must_choose: true, source: 'IRD IR265 (March 2026) p.2: the guide sets out the general depreciation rates for both diminishing value (DV) and straight line (SL); p.3: whichever method is used, depreciation cannot exceed the cost', source_status: 'read', from: null, rates: 'not held: the IR265 rate tables do not extract to rows we can verify (columns shift); only the straight-line POLICY life is built, diminishing value is refused in a sentence' },
};

/* ══ THE STANDARD MEMBERS ADDED IN ROUND 3 (30 Nov 2026). Every row: an OFFICIAL page read on 2026-11-30 (url, and the page's own "last updated" date where it shows one). `from: null` = the page states no commencement.
   `verified: false` = the value came from an official page that could not be fully parsed. Statute text (legislation.govt.nz) answers 403 to automated reads: no section number is cited unless an IRD document read quotes it. ══ */
const SRC = {
  taxableSupply: { title: 'IRD "How taxable supply information for GST works" (last updated 31 Mar 2026)', url: 'https://www.ird.govt.nz/gst/tax-invoices-for-gst/how-tax-invoices-for-gst-work', date: '2026-11-30', primary: true },
  correction: { title: 'IRD "Supply correction information" (last updated 01 Apr 2023)', url: 'https://www.ird.govt.nz/gst/tax-invoices-for-gst/credit-and-debit-notes', date: '2026-11-30', primary: true },
  ir375: { title: 'IRD GST guide IR375 (March 2026)', url: 'https://www.ird.govt.nz/-/media/project/ir/home/documents/forms-and-guides/ir300---ir399/ir375/ir375.pdf', date: '2026-11-30', primary: true },
  latePage: { title: 'IRD "Late filing penalties" (last updated 17 Nov 2025)', url: 'https://www.ird.govt.nz/managing-my-tax/penalties-and-interest/penalties-and-debt/late-filing-penalties', date: '2026-11-30', primary: true },
  latePay: { title: 'IRD "Late payment penalties" (last updated 05 Sep 2024)', url: 'https://www.ird.govt.nz/managing-my-tax/penalties-and-interest/penalties-and-debt/late-payment-penalties', date: '2026-12-01', primary: true },
  zeroRated: { title: 'IRD "Zero-rated supplies" (last updated 22 Jun 2026)', url: 'https://www.ird.govt.nz/gst/charging-gst/zero-rated-supplies', date: '2026-12-01', primary: true },
  nzpost: { title: 'NZ Post "Postcodes"', url: 'https://www.nzpost.co.nz/personal/sending-in-nz/postcodes', date: '2026-11-30', primary: true },
  upu: { title: 'UPU postal addressing: New Zealand (including the Ross dependency), NZ Post entry (PDF created 8 Jun 2020)', url: 'https://www.upu.int/UPU/media/upu/PostalEntitiesFiles/addressingUnit/nzlEn.pdf', date: '2026-11-30', primary: true },
  itu: { title: 'ITU Operational Bulletin: New Zealand (+64) dialling plan, MBIE communication of 18 Nov 2025 (plan dated 21 Jul 2025)', url: 'https://www.itu.int/dms_pub/itu-t/oth/02/02/T02020000990003PDFE.pdf', date: '2026-11-30', primary: true },
  holidays: { title: 'Employment New Zealand "Public holidays and anniversary dates"', url: 'https://www.employment.govt.nz/leave-and-holidays/public-holidays/public-holidays-and-anniversary-dates', date: '2026-11-30', primary: true },
  special: { title: 'IRD "Special supplies" (last updated 01 Apr 2026)', url: 'https://www.ird.govt.nz/gst/charging-gst/special-supplies', date: '2026-11-30', primary: true },
  lowValue: { title: 'Inland Revenue special report "GST on low-value imported goods" (August 2019)', url: 'https://www.taxpolicy.ird.govt.nz/-/media/project/ir/tp/publications/2019/2019-sr-gst-low-value-imported-goods/2019-sr-gst-low-value-imported-goods-pdf.pdf', date: '2026-11-30', primary: true },
  ir265: { title: 'IRD IR265 General depreciation rates (March 2026)', url: 'https://www.ird.govt.nz/-/media/project/ir/home/documents/forms-and-guides/ir200---ir299/ir265/ir265-march-2026.pdf', date: '2026-11-30', primary: true }
};
const STANDARD_MEMBERS = {
  /* no IRD page read requires a document number: law 'none_found'; the scheme is the books' own (as SG/MY/US/JP) */
  numbering: { default: { dating: 'fy', resets: 'never', dayRollHour: 0 }, law: 'none_found', cite: 'IRD taxable supply information, three value bands: no invoice or document number is required in any band (page last updated 31 Mar 2026)', source: SRC.taxableSupply, status: 'read' },
  /* from 1 Apr 2023 the credit AND the debit note are ONE thing: supply correction information. The brief named GST Act s25; legislation.govt.nz was not reachable, so the IRD page is the source and no section is cited. */
  creditNote: {
    title: 'Supply correction information', from: '2023-04-01',
    must: ["the seller's name (or trade name) and GST number", 'the date the correction was provided', 'details identifying the taxable supply information (for example, an invoice number)', 'the correction to the taxable supply information including, if relevant, a correction to the amount of tax charged for the supply'],
    debit_note: 'the same document: IRD names one thing, "supply correction information", for the old credit note and debit note',
    when: 'to correct an error in the taxable supply information; it does not matter if the buyer has already paid; it goes in the GST return for the period it was provided',
    cite: 'IRD "Supply correction information" (01 Apr 2023); IR375 p.1', source: SRC.correction, status: 'read'
  },
  language: { document: 'not_prescribed_in_sources_read', records: 'English or Maori unless Inland Revenue has approved another language', cite: 'IR375 (March 2026), Record keeping: "Records must be in English or Maori unless Inland Revenue has approved keeping your records in another language." (no language rule for the supply information itself on the pages read)', source: SRC.ir375, status: 'read' },
  /* the standard row says SOURCE, never a kept list: who publishes it and the rules, no dates copied */
  holidays: {
    publisher: 'Employment New Zealand (MBIE)', url: SRC.holidays.url, source: SRC.holidays,
    rule: { mondayised: ['Waitangi Day', 'Anzac Day', "New Year's Day", "Day after New Year's Day", 'Christmas Day', 'Boxing Day'], note: 'when the day falls on a weekend and the employee would not have worked it, the holiday moves to the following Monday (sometimes Tuesday)' },
    regional: "provincial anniversary days are generally the Monday nearest the actual day; some regions differ (Taranaki, Hawke's Bay): check the local council",
    cite: 'Employment NZ page read 2026-11-30: it lists the dated national holidays for 2026 only (no later year), so no list is kept here; Matariki dates beyond 2026 not reachable (legislation.govt.nz 403)', status: 'read'
  },
  formats: {
    postalCode: { has_postcode: true, digits: 4, pattern: '^[0-9]{4}$', keep_leading_zero: true, separators: false, position: 'after the town or city, one or two spaces between', cite: 'NZ Post "Postcodes": "Postcodes are four digits"; "If the postcode contains a leading zero, this zero must be included."; "The postcode must not include separators or spaces."', source: SRC.nzpost, status: 'read' },
    address: {
      lines: ['addressee', 'premises and street (or PO Box / Private Bag / RD)', 'sub-locality', 'locality and postcode', 'country'], country_line: 'NEW ZEALAND',
      delivery_types: ['urban', 'po_box', 'private_bag', 'rural_delivery'], region_in_address: false,
      cite: 'UPU addressing entry for NZ (NZ Post): postcode "4 digits to the right of the town or city name"; example "WELLINGTON 6011 / NEW ZEALAND"; "province names, regions and nearby cities must not be used"; the address needs a street with house number, PO Box, Private Bag or rural delivery number', source: SRC.upu, status: 'read'
    },
    phone: {
      country_code: '64',
      geographic: { nsn_digits: 8, cite: 'ITU dialling plan: the geographic number-group rows (32 to 39, 42 to 47, 62, 63, 65 ...) each show maximum 8 and minimum 8 digits (excluding the country code and the trunk 0)', status: 'read' },
      mobile: { ndc_prefix: '2', nsn_min: 8, nsn_max: 10, cite: 'ITU dialling plan rows 21, 22, 27 to 29 (mobile) show 8 to 10 digits; the PDF table columns do not extract cleanly, so the bounds are a read of a garbled table', status: 'read', verified: false },
      limits: { min_digits: 3, max_digits: 14, cite: 'ITU communication of 18 Nov 2025: minimum 3 and maximum 14 digits excluding the country code' },
      source: SRC.itu
    }
  },
  /* a flat amount by accounting basis (no "unit"): home: returns.penalties (the existing `returns` member; the 3 proposed standard rows are listed in the PR body 'for Athi', none added) */
  penalties: {
    late_filing: [
      { from: null, to: null, basis: ['payments'], amount_minor: 5000, cite: 'IRD: "There is a late filing penalty of $50 if you\'re on the payments basis."; IR375 (March 2026) "Late filing penalties": $50 for each return on the payments basis', source: SRC.latePage, status: 'read' },
      { from: null, to: null, basis: ['invoice', 'hybrid'], amount_minor: 25000, cite: 'IRD: "There is a $250 penalty for late filing on the hybrid or invoice basis."; IR375 (March 2026): $250 for each return on the invoice or hybrid basis', source: SRC.latePage, status: 'read' }
    ],
    late_payment: [
      { from: null, to: null, stage: 1, pct: 1, when: 'the day after the due date', cite: 'IRD: "Late payment penalties start from the day after the payment due date."; 1% on the day after the due date', source: SRC.latePay, status: 'read' },
      { from: null, to: null, stage: 2, pct: 4, when: 'the 7th day after the due date, on the remaining tax including penalties', cite: 'IRD late payment penalties page: 4% on the remaining tax, including penalties, on the 7th day after the due date', source: SRC.latePay, status: 'read' },
      { from: null, to: null, stage: 3, pct: 1, when: 'each month the remaining tax stays unpaid: NOT charged on GST (nor income tax)', applies_to_gst: false, cite: 'IRD late payment penalties page: the monthly 1% penalty "does not apply to GST, income tax (including provisional tax), or Working for Families overpayments"', source: SRC.latePay, status: 'read' }
    ],
    note: 'per late return, by the basis you are on when the return is due; generally payable on the 28th of the month after the return was due. The page states NO commencement date (from: null): a dated row is added when one is read. Late payment: the page (last updated 05 Sep 2024) states no commencement date and a first-late-payment grace period is not modelled; use-of-money interest and shortfall penalties: not read.'
  },
  /* the words on the counter slip. IRD prescribes no title (it speaks of "taxable supply information"): the titles are OUR words, status custom, never a statute quote */
  slip: {
    langs: ['en'],
    titles: { tax: { en: 'Tax invoice' }, credit_note: { en: 'Supply correction information' }, held: { en: 'Bill' }, plain: { en: 'Receipt' } },
    cite: 'IRD "How taxable supply information for GST works" prescribes the CONTENT by value band, no document title (page last updated 31 Mar 2026); credit_note = IRD own term "supply correction information" (from 1 Apr 2023); tax, held and plain are our words (status custom)',
    source: SRC.taxableSupply, status: 'custom'
  },
  /* which exchange rate the GST value of a foreign-currency supply uses: never a number */
  fx: {
    standard: 'NZ IAS 21 (same text as IAS 21; the XRB wording is not read)',
    tax_rate_source: 'supply_time',
    tax_rate_rule: 'IRD special supplies: "If payment for goods or services is made in a foreign currency, convert it to New Zealand dollars using the exchange rate applying at the time the goods or services were supplied."; "To claim a GST credit, you must hold sufficient records to support the New Zealand currency amount."',
    official_name: 'none named: IRD names no single published rate for this (an older ruling BR Pub 04/01 speaks of a bank buy rate: found by search, NOT opened)',
    source: SRC.special, status: 'read'
  },
  /* the bases the LAW offers (IR375 p.7); the owner decides, there is no silent default (Athi, DECISIONS 13cf8f56c, 34a05f487) */
  timing_offered: {
    offered: [
      { id: 'invoice', eligible: 'anyone', report: 'sales when invoiced; purchases when invoiced and the taxable supply information is held' },
      { id: 'payments', eligible: 'total sales NZ$2 million or less in the last 12 months, or likely to be in any 12-month period', report: 'when paid or received' },
      { id: 'hybrid', eligible: 'anyone', report: 'sales on the invoice basis, expenses on the payments basis' }
    ],
    owner_must_choose: true, default_if_unchosen: null,
    note: 'IRD itself puts a registrant on the invoice basis if none is chosen at registration (IR375 p.7); ChitBridge does not: the owner chooses.',
    cite: 'IR375 p.7 (accounting basis table)', source: SRC.ir375, status: 'read'
  },
  /* DATA ONLY: the engine path (pack.rcm, taxLedgers.rcm) is NOT wired: see the leak list in PR #186 */
  rcm: {
    /* the shape engines #187 defines for `rcmBase` (a ledger role, or null = the base stays on the bill's own base). NZ has NO reverse-charge ledger (taxLedgers.gst.rcm is null), so by #187's rule a pack without one declares none/null; declared here under tax.rcm because a top-level member the standard does not name fails tests/country-standard.test.js (the standard row is #187's, for Athi) */
    rcmBase: null,
    source: 'IRD "Special supplies" (01 Apr 2026); Inland Revenue special report "GST on low-value imported goods" (Aug 2019)',
    categories: [
      { id: 'imported_services', kind: 'service', name: 'Services from a non-resident supplier', rate: 15, taxable_use_below_pct: 95, from: null,
        recipient: 'a New Zealand-resident consumer, registered for GST or not', applies_when: 'intended or actual taxable use is below 95%, and the services would be taxable if a registered person supplied them in New Zealand',
        cite: 'IRD special supplies: "The reverse charge requires you to pay GST of 15% based on the price of the services."; tested at acquisition (estimate) or at the end of the adjustment period (actual)', source: SRC.special, status: 'read' },
      { id: 'distantly_taxable_goods', kind: 'goods', name: 'Low-value goods from a non-resident (distantly taxable goods)', value_up_to_minor: 100000, taxable_use_below_pct: 95, from: '2019-12-01',
        supplier_registers_above_minor: 6000000,
        applies_when: 'a GST-registered recipient with intended or actual taxable use below 95%; the supplier (non-resident, marketplace, redeliverer) registers and charges GST when its supplies exceed NZ$60,000 in 12 months',
        cite: 'IRD special report Aug 2019 paras 2-3, 7-8, 31: goods of NZ$1,000 or less, from 1 Dec 2019; the report (fn 29) says the reverse charge for goods was drafted too widely and a later amendment was intended: the CURRENT wording is not read', source: SRC.lowValue, status: 'read', verified: false }
    ]
  },
  /* the words a shop's preselect may still carry from the India/Australia settings, read ONLY as the shop preselect (REQ-DEPRECIATION-METHOD, engines #188/#189 shape): a pack-declared alias list, never a default */
  depreciation_aliases: { slm: 'straight_line', sl: 'straight_line', prime_cost: 'straight_line', wdv: 'diminishing_value', dv: 'diminishing_value' },
};

/** NZ pack 1.0.1 (W-43): the period CHOICES a shop is asked at setup (value · label · frequency · stagger): what periods() accepts — monthly · 2-monthly + stagger A|B · 6-monthly (IR375 p.6) */
const PERIOD_CHOICES = Object.freeze([
  Object.freeze({ value: 'monthly', label: 'Every month', frequency: 'monthly' }),
  Object.freeze({ value: '2-monthly-A', label: 'Every two months (periods end Jan, Mar, May, Jul, Sep, Nov)', frequency: '2-monthly', stagger: 'A' }),
  Object.freeze({ value: '2-monthly-B', label: 'Every two months (periods end Feb, Apr, Jun, Aug, Oct, Dec)', frequency: '2-monthly', stagger: 'B' }),
  Object.freeze({ value: '6-monthly', label: 'Every six months', frequency: '6-monthly' })
]);
const EXPORTS = { LINES, GROUPS, LEDGERS, EXPENSE_CLASSES, INCOME_CLASSES, ASSET_CLASSES, ENTITY_BASES, STANDARD_MEMBERS, PERIOD_CHOICES };
/* ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegNZData (loaded before reg-nz). */
if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
if (root && typeof root.window !== 'undefined') root.window.CBRegNZData = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
