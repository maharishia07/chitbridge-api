/* ADOPTED from chitbridge-engines v1.150.0-au1215test · reg-au-v106 · sha256 0a08d2f45cd8e77aaca625e2141ad0583c578a923f2a08a0415193356359c250 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v106.js — Australia's pack 1.0.6 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.6 adds to 1.0.5: returns.basis (CASH-BASIS GST: the ONE reader that turns documents and their payments into the ledger rows reg-au bas() reads, the held cases and their words)
 * CALLED BY reg-au.js (overlay → the 1.0.6 pack); gst-returns.returnFor reads returns.basis when opts.basis is 'cash'. Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58).
 * FLOW      reg-au.js builds the 1.0.5 pack exactly as written ──▶ overlay(PACK_1_0_5) ──▶ returns.basis; 1.0.0 to 1.0.5 stay registered as written (previous)
 *           host (api) hands documents + allocations + the dated basis timeline ──▶ attribute() ──▶ { rows, waiting } ──▶ bas({ period }, rows): the box arithmetic is NOT touched
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.6 (4 Dec 2026, REQ-CASH-BASIS-GST-AU-2026-12-04). Pure; no clock. Only the READ rules are coded; every other case is HELD and named in `waiting`, never guessed.
  /**
   * THE RULES, as data. status 'read' = the text was opened by cb-country on 4 Dec 2026 (GST Act 1999, compilation 96, legislation.gov.au C2004A00446/2026-01-01);
   * status 'held' = no primary text was read (the ATO pages answered 403): no code reads them, the case is listed in `waiting` and shown in words.
   */
  var RULES = Object.freeze({
    R1: { status: 'read', cite: 's 29-5(2)(a)-(c) GST Act 1999: cash basis, GST on a taxable supply is attributable to the period of receipt, to the extent the consideration is received in it' },
    R2: { status: 'read', cite: 's 29-10(2)(a)-(c): cash basis, the input tax credit is attributable to the period in which the consideration is provided, to the extent provided' },
    R4: { status: 'page', cite: 'ATO, Identify your accounting basis (last updated 14 Sep 2026): cash reports GST, credits, sales and purchases in the period of payment or part payment' },
    R5: { status: 'read', cite: 's 21-5(2) and s 21-15(2): no bad-debt adjustment for a supply accounted on a cash basis' },
    R7: { status: 'read', cite: 's 29-40(1) (effect from the first day of the tax period chosen), s 29-50(2) (ceasing: from the first day of the next tax period)' },
    R8: { status: 'read', cite: 'Division 159: s 159-5(1) and s 159-10 (cash to accrual: the unattributed part goes to the transition period), s 159-20(1) (accrual to cash: amounts already attributable to earlier periods stay there)' }
  });
  /** the held cases: code → { rule, words }. A document in one of these states is attributed NOTHING and is listed. */
  var HELD = Object.freeze({
    mixed_part_paid: { rule: 'R10', words: 'Part paid, and the sale has more than one kind of line (taxable, GST-free or input-taxed). How a part payment is split between them is not confirmed yet (ATO GSTR 2000/29 not read), so it is not counted.' },
    credit_note: { rule: 'R9', words: 'A credit note or refund is on this document. How it counts on the cash basis, and the BAS box it goes at, is not confirmed yet (ATO adjustments page not read), so the document is not counted.' },
    reversed: { rule: 'R9', words: 'A payment or the document itself was reversed. A reversal on the cash basis is not confirmed yet, so the document is not counted.' },
    credit_wait: { rule: 'R6', words: 'A purchase with no tax invoice held. On the cash basis its credit waits and is not counted yet.' },
    opening: { rule: 'R11', words: 'Carried in from another system and not confirmed as reported on cash there, so it is not counted.' },
    unallocated: { rule: 'R13', words: 'A payment not yet allocated to an invoice (payment on account or advance). It is not counted until it is.' },
    foreign: { rule: 'R13', words: 'Paid in a foreign currency. Not counted on the cash basis yet.' },
    unbalanced: { rule: 'R13', words: 'Its lines do not add up to what is owed on it (a rounding or an extra line), so it is not counted on the cash basis.' },
    overpaid: { rule: 'R13', words: 'More was allocated to this document than it is worth. Not counted until it is corrected.' }
  });
  var TAX_ROLES = ['gst_collected', 'gst_paid'];

  /** a day text 'YYYY-MM-DD' or null */
  function day_(value) {
    var text = String(value == null ? '' : value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
  }
  /** the day before a day: YYYY-MM-DD, by the calendar (UTC arithmetic only) */
  function before_(day) {
    var d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  /** the basis in force on a day: the last dated row whose `from` is on or before it; accrual when none (an absent value reads accrual) */
  function basisOn(timeline, day) {
    var found = 'accrual', best = '';
    (timeline || []).forEach(function (row) {
      var from = day_(row && row.from);
      if (from && from <= day && from >= best && (row.basis === 'cash' || row.basis === 'accrual')) { best = from; found = row.basis; }
    });
    return found;
  }
  /** the first day of the cash stretch that holds `day`, or null when `day` is not on cash: the dated rows are walked in order and a stretch starts at a cash row that follows accrual (or nothing) */
  function cashStart_(timeline, day) {
    var rows = (timeline || []).filter(function (r) { return day_(r && r.from) && (r.basis === 'cash' || r.basis === 'accrual'); }).sort(function (x, y) { return day_(x.from) < day_(y.from) ? -1 : 1; });
    var start = null;
    rows.forEach(function (r) {
      if (day_(r.from) > day) return;
      if (r.basis === 'cash') { if (start === null) start = day_(r.from); } else start = null;
    });
    return start;
  }
  /** round-half-up of (amount x part / whole) with BigInt (an A$90 million amount passes 2^53 once multiplied), sign kept; whole 0 → 0 */
  function share_(amount, part, whole) {
    if (!whole) return 0;
    var a = BigInt(amount), neg = a < 0n, mag = neg ? -a : a, p = BigInt(part), w = BigInt(whole),
      q = (2n * mag * p + w) / (2n * w);
    return Number(neg ? -q : q);
  }
  /** a line's amount in its natural direction: a sale's lines are credits, a purchase's are debits */
  function nat_(line, kind) {
    return kind === 'purchase' ? Number(line.dr_minor || 0) - Number(line.cr_minor || 0) : Number(line.cr_minor || 0) - Number(line.dr_minor || 0);
  }
  /** what has been paid to the document on or before `day` (never negative); null when the allocations name a reversal or an over-allocation (held) */
  function paidBy_(allocs, day) {
    var sum = 0;
    allocs.forEach(function (item) { if (day_(item.on) && day_(item.on) <= day) sum += Number(item.amount_minor || 0); });
    return sum;
  }
  /** the first day any part of the document counts on the accrual basis: the earlier of its invoice day and its first payment (s 29-5(1)) */
  function accrualDay_(doc, allocs) {
    var days = allocs.map(function (a) { return day_(a.on); }).filter(Boolean);
    days.push(day_(doc.date));
    return days.filter(Boolean).sort()[0] || null;
  }
  /** the ex-GST lines' labels: the distinct ones (a line with no label is 'taxable') */
  function labelsOf_(doc) {
    var seen = {};
    doc.lines.forEach(function (line) { if (TAX_ROLES.indexOf(line.role) < 0 && String(line.role) !== 'debtors' && String(line.role) !== 'creditors') seen[line.label || 'taxable'] = 1; });
    return Object.keys(seen);
  }
  /** the document's money lines: the ex-GST lines and the GST lines, the party control lines left out */
  function moneyLines_(doc) {
    return doc.lines.filter(function (line) { return line.role !== 'debtors' && line.role !== 'creditors'; });
  }
  /** a held code for a document, or null: the host's own flag first, then the cases the engine can see itself */
  function heldCode_(doc, allocs) {
    if (doc.held && HELD[doc.held]) return doc.held;
    if (allocs.some(function (a) { return a.reversed; }) || doc.reversed) return 'reversed';
    if (doc.gross_minor != null && Number(doc.gross_minor) !== grossOf_(doc)) return 'unbalanced';
    if (allocs.some(function (a) { return a.currency && doc.currency && a.currency !== doc.currency; })) return 'foreign';
    return null;
  }
  /**
   * documentRows_(doc, allocs, upTo, from) → the rows the document carries for the days [from..upTo]: the paid share to `upTo` minus the paid share to the day before `from`.
   * The GROSS paid is the paid amount itself; each GST line is rounded half up from its own amount; the ex-GST lines take the rest (so G1, ex-GST plus GST, equals what was paid
   * to the cent), shared out by their own sizes with the last line taking the remainder. The shares are CUMULATIVE, so every period adds up to the document exactly.
   */
  function documentRows_(doc, allocs, from, upTo, excludeBefore) {
    var lines = moneyLines_(doc), gross = 0;
    lines.forEach(function (line) { gross += nat_(line, doc.kind); });
    if (!(gross > 0)) return { rows: [], held: 'reversed' };
    var paidTo = Math.min(paidBy_(allocs, upTo), gross + 1), paidFrom = from ? paidBy_(allocs, before_(from)) : 0;
    if (paidTo > gross || paidFrom > gross) return { rows: [], held: 'overpaid' };
    var cumAt = function (paid) { return cumulative_(lines, doc.kind, gross, paid); };
    var cumulativeEnd = cumAt(paidTo), cumulativeStart = cumAt(paidFrom), rows = [];
    lines.forEach(function (line, index) {
      var delta = cumulativeEnd[index] - cumulativeStart[index];
      if (!delta) return;
      var row = { role: line.role, dr_minor: 0, cr_minor: 0, ref: doc.ref };
      if (line.for) row.for = line.for; if (line.code != null) row.code = String(line.code); /* the ledger travels with the line: the per-ledger split adds up (BAS-G1-LINES-1) */
      var debit = (doc.kind === 'purchase') === (delta > 0);
      row[debit ? 'dr_minor' : 'cr_minor'] = Math.abs(delta);
      rows.push(row);
    });
    return { rows: rows, held: null, excludeBefore: excludeBefore };
  }
  /** the cumulative natural amount of each line once `paid` of `gross` is paid: GST lines rounded from their own amount, ex-GST lines share the rest, the last taking the remainder */
  function cumulative_(lines, kind, gross, paid) {
    var out = lines.map(function () { return 0; }), taxIdx = [], exIdx = [], taxSum = 0, exTotal = 0;
    lines.forEach(function (line, index) {
      if (TAX_ROLES.indexOf(line.role) >= 0) taxIdx.push(index); else exIdx.push(index);
    });
    taxIdx.forEach(function (index) { out[index] = share_(nat_(lines[index], kind), paid, gross); taxSum += out[index]; });
    exIdx.forEach(function (index) { exTotal += nat_(lines[index], kind); });
    var exShare = paid - taxSum, used = 0;
    exIdx.forEach(function (index, k) {
      if (k === exIdx.length - 1) out[index] = exShare - used;
      else { out[index] = share_(nat_(lines[index], kind), exShare, exTotal); used += out[index]; }
    });
    return out;
  }
  /** the amount of GST + ex-GST the document is worth (for a held document's listing) */
  function grossOf_(doc) {
    var gross = 0;
    moneyLines_(doc).forEach(function (line) { gross += nat_(line, doc.kind); });
    return gross;
  }
  /** a document dated or allocated after the period is not this period's */
  function started_(doc, allocs, end) {
    var first = accrualDay_(doc, allocs);
    return !!first && first <= end;
  }
  /**
   * attribute({ period: {start,end}, timeline: [{ from, basis }], documents: [{ ref, kind: 'sale'|'purchase', date, currency?, held?, reversed?, lines: [{ role, dr_minor, cr_minor, label?, for? }] }],
   *             allocations: [{ doc, on, amount_minor, reversed?, currency? }] })
   *   → { ok, mode: 'cash' | 'transition' | 'accrual', basis, rows, waiting: [{ ref, code, rule, words, amount_minor }], cite }
   * mode 'cash'        the period is on cash: `rows` REPLACE the period's rows of the credit documents; the host keeps the rest of its posted rows (immediate sales and purchases are cash already).
   * mode 'transition'  the period is the first after a cash stretch (s 159-5): `rows` are ADDED to the period's accrual rows (what cash left unattributed, once).
   * mode 'accrual'    nothing here: the accrual rows are the posted ones.
   * A document whose accrual day (invoice or first payment) is before the cash stretch began was attributed then and stays there (s 159-20(1)).
   */
  function attribute(input) {
    var given = input || {}, period = given.period || {}, start = day_(period.start), end = day_(period.end), timeline = given.timeline || [];
    if (!start || !end || start > end) return { ok: false, why: 'The cash basis reads one period: { start, end } as days.' };
    var basis = basisOn(timeline, start), before = basisOn(timeline, before_(start));
    var out = { ok: true, mode: 'accrual', basis: basis, rows: [], waiting: [], cite: [RULES.R1.cite, RULES.R2.cite, RULES.R8.cite] };
    if (basis === 'accrual' && before !== 'cash') return out;
    var byDoc = {};
    (given.allocations || []).forEach(function (item) { if (item && item.doc != null) (byDoc[item.doc] = byDoc[item.doc] || []).push(item); });
    var cashFrom = basis === 'cash' ? cashStart_(timeline, start) : cashStart_(timeline, before_(start));
    out.mode = basis === 'cash' ? 'cash' : 'transition';
    (given.documents || []).forEach(function (doc) {
      if (!doc || !Array.isArray(doc.lines)) return;
      var allocs = byDoc[doc.ref] || [], first = accrualDay_(doc, allocs);
      if (!started_(doc, allocs, basis === 'cash' ? end : before_(start))) return;
      if (first < cashFrom) return; /* attributed on accrual before the cash stretch: it stays in those periods (s 159-20(1)) */
      var code = heldCode_(doc, allocs);
      if (!code && labelsOf_(doc).length > 1) {
        var gross = grossOf_(doc), paidEnd = paidBy_(allocs, end), paidBefore = paidBy_(allocs, before_(start));
        var whole = basis === 'cash' && paidBefore === 0 && paidEnd === gross, none = paidEnd === 0 && basis === 'cash';
        if (!whole && !none && basis === 'cash') code = 'mixed_part_paid';
      }
      if (code) { if (basis === 'cash') out.waiting.push(waiting_(doc, code)); return; }
      if (basis === 'cash') {
        var cash = documentRows_(doc, allocs, start, end);
        if (cash.held) out.waiting.push(waiting_(doc, cash.held)); else out.rows = out.rows.concat(cash.rows);
      } else {
        var rest = remainder_(doc, allocs, before_(start));
        if (rest) out.rows = out.rows.concat(rest);
      }
    });
    return out;
  }
  /** what cash left unattributed up to `through` (the day before the transition): the document's whole less its paid share, as rows (R8, s 159-5(1), s 159-10) */
  function remainder_(doc, allocs, through) {
    var lines = moneyLines_(doc), gross = grossOf_(doc);
    if (!(gross > 0)) return null;
    var paid = Math.min(paidBy_(allocs, through), gross), cumulativeEnd = cumulative_(lines, doc.kind, gross, gross), cumulativeStart = cumulative_(lines, doc.kind, gross, paid), rows = [];
    lines.forEach(function (line, index) {
      var delta = cumulativeEnd[index] - cumulativeStart[index];
      if (!delta) return;
      var row = { role: line.role, dr_minor: 0, cr_minor: 0, ref: doc.ref };
      if (line.for) row.for = line.for; if (line.code != null) row.code = String(line.code); /* the ledger travels with the line: the per-ledger split adds up (BAS-G1-LINES-1) */
      row[(doc.kind === 'purchase') === (delta > 0) ? 'dr_minor' : 'cr_minor'] = Math.abs(delta);
      rows.push(row);
    });
    return rows;
  }
  /** one waiting entry: the document, the held code, its rule number and words, its gross */
  function waiting_(doc, code) {
    return { ref: doc.ref, code: code, rule: HELD[code].rule, words: HELD[code].words, amount_minor: grossOf_(doc) };
  }

  /**
   * pending({ asOf, timeline, documents, allocations }) → { ok, rows }: what is NOT yet attributed on the cash basis at `asOf`, as the rows the documents posted (the GST still sitting in the tax ledgers for unpaid
   * sales and purchases). The GST close reads the ledger balance, which holds all invoiced GST, so a cash shop's close takes THESE rows off the balance (balance less pending = attributed and not yet set off).
   * A held document is wholly pending; a mixed document counts only when paid in full; a document the accrual basis already attributed before the cash stretch is pending nothing (s 159-20(1)).
   */
  function pending(input) {
    var given = input || {}, asOf = day_(given.asOf), timeline = given.timeline || [];
    if (!asOf) return { ok: false, why: 'The cash basis reads pending GST as at a day.' };
    var cashFrom = cashStart_(timeline, asOf), byDoc = {}, rows = [];
    if (cashFrom === null) return { ok: true, rows: rows };
    (given.allocations || []).forEach(function (item) { if (item && item.doc != null) (byDoc[item.doc] = byDoc[item.doc] || []).push(item); });
    (given.documents || []).forEach(function (doc) {
      if (!doc || !Array.isArray(doc.lines)) return;
      var allocs = byDoc[doc.ref] || [], first = accrualDay_(doc, allocs);
      if (!first || first > asOf || first < cashFrom) return;
      var held = heldCode_(doc, allocs) || (labelsOf_(doc).length > 1 && paidBy_(allocs, asOf) !== grossOf_(doc) ? 'mixed_part_paid' : null);
      var rest = remainder_(doc, held ? [] : allocs, asOf);
      if (rest) rows = rows.concat(rest);
    });
    return { ok: true, rows: rows };
  }
  /**
   * merge(movements, documents, result) → the period's rows the BAS reads. cash: the posted rows LESS the lines the credit documents posted in this period (`doc.posted`, [{ role, dr_minor, cr_minor }]),
   * PLUS the attributed rows (a sale or purchase paid at once is not a credit document: its posted rows stay, it is cash already); transition: the posted rows plus what cash left unattributed;
   * accrual: the posted rows as they are. onlyCode (optional): keep only the rows of that ledger code, so a ledger's share of the return is its own rows, never another ledger's documents.
   */
  function merge(movements, documents, result, onlyCode) {
    var rows = (movements || []).slice();
    if (!result || result.mode === 'accrual') return rows;
    if (result.mode === 'cash') {
      (documents || []).forEach(function (doc) {
        (doc.posted || []).forEach(function (line) { var row = { role: line.role, dr_minor: Number(line.cr_minor || 0), cr_minor: Number(line.dr_minor || 0), for: line.for }; if (line.code != null) row.code = String(line.code); rows.push(row); });
      });
    }
    return onlyCode == null ? rows.concat(result.rows) : rows.concat(result.rows).filter(function (row) { return String(row.code) === String(onlyCode); }); /* onlyCode: ONE ledger's rows (the return's split by account) */
  }
  /**
   * read(movements, given) → { ok, rows, answer: { tax_basis, cash_waiting } } | { ok: false, why }: what gst-returns.returnFor asks of opts.basis 'cash'. given = { start, end, timeline, documents, allocations };
   * rows = merge() of the posted movements; the box arithmetic stays the pack's bas(). No documents is a refusal in words.
   */
  function read(movements, given) {
    if (!given || !Array.isArray(given.documents)) return { ok: false, why: 'The cash basis reads the documents and their payments: pass opts.cash = { start, end, timeline, documents, allocations }.' };
    var result = attribute({ period: { start: given.start, end: given.end }, timeline: given.timeline, documents: given.documents, allocations: given.allocations });
    if (!result.ok) return { ok: false, why: result.why };
    var held = result.waiting || [];
    return { ok: true, rows: merge(movements || [], given.documents, result, given.only_code), answer: { tax_basis: result.basis, cash_waiting: { count: held.length, amount_minor: held.reduce(function (sum, item) { return sum + item.amount_minor; }, 0), items: held } } };
  }
  /** overlay(pack105) → { returns }: returns.basis added, nothing else changes; bas() is the 1.0.5 one */
  function overlay(pack105) {
    var basis = Object.freeze({ bases: Object.freeze(['accrual', 'cash']), attribute: attribute, pending: pending, merge: merge, read: read, basisOn: basisOn, rules: RULES, held: HELD, status: 'rules R1 R2 R5 R7 R8 read from the Act; R4 from the ATO page; R6 R9 R10 R11 R12 R13 held' });
    return { returns: Object.assign({}, pack105.returns, { basis: basis }) };
  }

  var EXPORTS = { overlay: overlay, attribute: attribute, pending: pending, merge: merge, basisOn: basisOn, RULES: RULES, HELD: HELD };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV106 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV106 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
