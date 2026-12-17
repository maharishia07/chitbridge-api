// @stage tested
// @stage-note [BOOKS v2] The posting hooks: a saved chit → the event it posts (or nothing), after the commit, never able
// @stage-note to fail the chit. A walk-in bill waits for its counter's day close. What cannot post waits in books_outbox, named.
'use strict';
/**
 * OWNS      the posting hooks (a saved chit → its event), the outbox park, the shop's day (dayOf), and classify's major → minor (toMinor: the api's one, books-cashflow).
 * FLOW      chit saved ──▶ classify (pure) ──▶ postEntry | park in books_outbox, named
 * CALLED BY routes/chits.js (send · receive · pay post their entries), routes/till.js · books.js · governance.js, lib/chit-move (a cancel takes its posting back), lib/books-nightly ·
 *           books-period · books-todo · books-pack · books-manual, lib/books · tax-copy · crm · crm-calls · crm-followups · home-facts ·
 *           shop-clock · capture · forms · finance-terms · network-offers · repeat-supply · dev-otp — mostly for the shop's day (dayOf · dayBounds · zoneOf). Found by `require('./books-hooks')`.
 * CARD 16-finance/books-posting
 * lib/books-hooks.js — ENTRY POINTS INTO THE LEDGER (SPEC-books-v2 §3).
 *
 * ⚠️⚠️⚠️ A POSTING FAILURE NEVER FAILS THE CHIT. The hooks run after the chit's own commit, are never awaited by the
 *   route, and swallow everything — what could not post is written to books_outbox with the reason, and the reason is
 *   what the Ledger screen and GET /api/books/health show ("named on the to-do list"). If even the outbox cannot be
 *   written (tables not created), it is logged, never silent. [[feedback-silence-is-the-bug]]
 * ⭐ OFF COSTS ONE CACHED READ. With the shop's books off, afterChit() returns after a cached look at books_setting
 *   (60 s; 10 min when the table does not exist yet) — the chit path is the hottest in the product.
 * ⚠️⚠️ A READ THAT FAILED IS NOT "OFF" (critic M3): it is never cached, it is logged, and the last known answer stands.
 * ⭐ WHAT THE HOOK MISSED IS SWEPT UP (critic M6): lib/books-nightly finds the chits of the closed days that never reached
 *   the ledger (a deploy between commit and hook, a client retry, a failed read) and posts them through postChit() here.
 *
 * WHAT POSTS (classify(), pure, tests/books-hooks.test.cjs):
 *   counter bill, walk-in (no party, no GSTIN, not on credit)  → waits for the day close (grain 'day'/'shift'),
 *                                                                or its own walk-in entry (grain 'bill')
 *   counter bill to a known party / on credit / with a GSTIN   → sale_bill, per bill
 *   an invoice I send                                          → sale_bill (the other party owes it)
 *   an invoice I receive / a counter bill another shop billed ME → purchase_bill (I owe the seller) — ONLY once I accepted
 *                                                                it on the rail, no dispute open, the seller on my supplier
 *                                                                list (buyerGate; until then it waits on Waiting, named)
 *   a credit note I issue / receive                            → return / purchase_return
 *   an expense / an income chit                                → expense / other_income, by class
 *   a counter's day summary chit                               → the walk-in day entry for that counter and day
 *   the counter's "money received" chit (business_json.payment_received — its own R/… series, NOT a bill)
 *                                                              → a payment, through books.recordPayment; a cheque is HELD
 *                                                                (a status row) until POST /cheques/:id/status clears it
 * A credit bill's business_json.terms.due_date is the bill's due date; credit_override stays on the chit (it posts nothing).
 * ⚠️ Every event carries a real YYYY-MM-DD date and amounts rounded by money.round — a chit without a usable date is
 *   QUEUED with that reason (CBPosting v1.8.1 refuses an undated event; the refusal is named on the to-do, never swallowed).
 *   anything else (orders, inquiries, drafts, general)         → nothing: an order is a promise, not a transaction
 */
const booksLib = require('./books');
const cbLog = require('./logger');
const engines = require('./books-engines');
const booksStore = require('./books-store');
const Assets = require('./books-assets');
const { refWords } = require('./books-bill-ref'); // P-D: a sentence never says a bill's id
const { registrationWait, saleUndecided, withRegistration } = require('./books-sale-waits'); // ACC-198: when a sale waits for a tax answer (lib/books-sale-waits.js)
const billPick = require('./counter-bill'); /* ACC-206 B: the ONE pick of a bill's total (pickOf) — books-hooks reads it, never a field of its own */
const { againstOf } = require('./credit-cap'); /* the ONE reader of a credit note's `against` (an id/bill-no string, or the rail's { chit_id, invoice_no, … } object) */
const lockedWait = require('./books-locked-wait'); /* AW-F-02 / AM-F-05: a locked-month item waits for the owner */
const moneyCheck = require('./money-check'); /* ACC-206 B: compare stored copies, raise a support ticket to us when they disagree */

const { chitWithdrawn, chitWithdrawnSaid, isBooksRefusal, reverseIfPosted, alreadyReversed, wasTakenBack } = require('./books-hooks-reverse'); /* the take-backs (a part file: its helpers are read from here at call time) */
const { receiptSupplierName, receiptSupplierOf, receiptLinesWait, receiptUnreadableWait } = require('./books-hooks-receipt'); /* a receipt's own waits (a part file) */
let log = null;
/** the logger, required on first use; if it cannot be loaded, a silent stand-in so a hook never fails on its own logging */
function loggerOf() {
  if (!log) {
    try {
      log = require('./logger');
    } catch (_) {
      log = { info() {}, warn() {} };
    }
  }
  return log;
}
function withEntity(e, fn) {
  return require('../db').withEntity(e, fn);
}

/* ── is this shop's ledger on? cached, because every chit asks ───────────────────────────────────────────────── */
const onCache = new Map();
/**
 * isOn(entity, db?) → the shop's setting when its ledger is on, else null. `db`: a handle the caller already holds (the
 * counter's snapshot reads it inside its own transaction — settingOf keeps to a savepoint, so a failure cannot abort it).
 * ⚠️⚠️ ONLY AN ANSWER IS CACHED (critic M3, 2026-09-30). This used to catch ANY error and cache "off" for ten minutes: one
 *   pool timeout and every chit that shop saved for ten minutes returned { off: true } — nothing queued, nothing logged.
 *   Now: "no" is cached 60 s, "the table is not there" (42P01 → null) ten minutes, and a read that THREW is not cached
 *   at all — it is logged, and the last known answer stands (a shop that was on is still tried; the post parks itself).
 */
async function isOn(entity, db) {
  const cacheKey = String(entity),
    cached = onCache.get(cacheKey),
    now = Date.now(); /* clock-ok: a cache TTL, not a posting date */
  if (cached && cached.until > now) return cached.s;
  let setting;
  try {
    setting = db ? await booksLib.settingOf(db, entity) : await withEntity(entity, (handle) => booksLib.settingOf(handle, entity));
  } catch (e) {
    return unreadSwitchAnswer(entity, e, cached);
  }
  const enabledSetting = setting && setting.enabled ? setting : null;
  onCache.set(cacheKey, { s: enabledSetting, until: now + (setting === null ? 600000 : 60000) });
  return enabledSetting;
}
/** isOn's failed read: counted and logged, never cached; the last known answer stands (null when there is none) */
function unreadSwitchAnswer(entity, error, cached) {
  swallowed('switch_unread');
  loggerOf().warn('books.switch-unread', {
    entity_id: entity,
    error: String(error && error.message).slice(0, 200),
    assumed: lastKnownWords(cached)
  });
  return cached ? cached.s : null;
}
/** what a failed switch read assumed, in words, for the log line */
function lastKnownWords(cached) {
  if (!cached) return 'off (never read)';
  return cached.s ? 'on (last known)' : 'off (last known)';
}
/** ACC-266: the three places a posting failure used to be one log line — counted per process (GET /health), so a silent path is visible even when the reconciler heals it */
function swallowed(which) {
  require('./books-reconcile').swallowed(which); /* a counter that cannot throw: it only adds one */
}
function forget(entity) {
  onCache.delete(String(entity));
}
/** tests: the cached answer is now stale (kept as the last known one) — true when there was one */
function _expire(entity) {
  const cached = onCache.get(String(entity));
  if (cached) cached.until = 0;
  return !!cached;
}

/* ═══ classify — pure ═══════════════════════════════════════════════════════════════════════════════════════════ */
/** a tender's words → the mode the posting rules know; 'credit' = not paid now (the party owes it); null = unknown */
function modeOf(tender) {
  const words = String(tender || '')
    .toLowerCase()
    .trim();
  if (!words) return null;
  if (/card|visa|master|rupay|amex|pos\b/.test(words)) return 'card';
  if (/upi|gpay|google ?pay|phone ?pe|paytm|bhim|\bqr\b/.test(words)) return 'upi';
  if (/cheque|check/.test(words)) return 'cheque';
  if (/bank|neft|rtgs|imps|transfer/.test(words)) return 'bank';
  if (/credit|udhaar|udhar|due|on account|later|khata/.test(words)) return 'credit';
  if (/cash/.test(words)) return 'cash';
  return null;
}
/* ⭐ money.round — THE one rounder (half away from zero, the currency's own decimals); never a copy of the rule here */
const MONEY = require('./money');
const MoneyOps = require('./books-money-ops'); /* CUR-1: the sums over minor units, each carrying its currency */
/** F2 (EL-MONEY, 21 Nov): the currency's own minor unit (KWD 3, JPY 0), never a fixed 2 — pass the currency wherever it is known (none = 2 dp, counted by money.decimals).
    An ABSENT value (undefined, null, '') is 0; a value that is there and not a finite number (NaN, text) is refused BY NAME, never swallowed into 0.00 */
const roundMoney = (value, currency) => {
  if (value === undefined || value === null || value === '') return 0;
  const number = Number(value);
  if (!Number.isFinite(number)) throw Object.assign(new Error('books-hooks.roundMoney: ' + JSON.stringify(value) + ' is not an amount'), { code: 'MONEY_NOT_A_NUMBER', status: 422 });
  return MONEY.round(number, currency);
};
/** ACC-200 + ACC-215 (Athi 2026-11-07, HALF step): the gap the pack lets cash take as round-off, in minor units — ceil(step_minor/2)-1 when a part was
    paid in its tender (AU 5c -> 2c: the most nearest-step rounding can make); a bigger gap is a real short/over. None = 0, exact. Derived from the pack, never a typed 2. */
function cashStepMinor(pack, modes) {
  const rounding = pack && pack.cashRounding;
  if (!rounding || !(rounding.step_minor > 0)) return 0;
  return modes[rounding.tender || 'cash'] ? Math.ceil(rounding.step_minor / 2) - 1 : 0;
}
/**
 * ⭐ ACC-200: a counter bill's payments against its tax invoice, compared in minor units (never floats). It posts the gap as the
 * round-off only inside the HALF of the books pack's cash step, ceil(step/2)-1 (ACC-215; reg-in has none: a rounded figure is never posted, so India is exact to the
 * paisa); the invoice's own declared RndOffAmt is its figure, never a gap. Outside it the bill WAITS with the gap named. null = posts.
 */
function paymentGapWait(charged, invoiceTotal, invoice, modes, setting, currency, ref) {
  const declared = toMinor((invoice && invoice.ValDtls && invoice.ValDtls.RndOffAmt) || 0, currency);
  const gapMinor = toMinor(charged, currency) - toMinor(invoiceTotal, currency) - declared;
  if (Math.abs(gapMinor) <= cashStepMinor(booksPack(setting), modes)) return null;
  const moneyWords = (minor) => require('./bill-privacy').money(minor, currency);
  const side = gapMinor < 0 ? 'short by ' : 'over by ';
  const figures = ': paid ' + moneyWords(toMinor(charged, currency)) + ', tax invoice ' + moneyWords(toMinor(invoiceTotal, currency)) + '.';
  const sentence = 'Bill ' + refWords(ref) + ' is ' + side + moneyWords(Math.abs(gapMinor)) + figures;
  return { kind: 'queue', gap_minor: gapMinor, why: sentence + ' Check the payment, or record the difference by hand.' };
}

/**
 * ⭐ REVERSE CHARGE (CGST s.9(3)/(4); engines v1.20.0): a purchase whose frozen invoice carries RCM lines posts the BUYER's own tax. The tax was
 * computed ONCE by the tax engine when the bill was assessed and frozen on the invoice (Rcm* on the line); this only READS it —
 * tax.moneyOf(inv).rcm.rows — and hands it to the posting engine as `rcm` (Dr input credit or cost · Cr RCM payable 2204–2206; the supplier is
 * credited WITHOUT it). It is paid in cash only at the GST close / pay (routes /gst/close, /gst/pay), never here. Absent → undefined → the event is unchanged.
 */
function rcmOf(invoice, currency) {
  let moneyBlock = null;
  try {
    moneyBlock = require('./tax').moneyOf(invoice, currency || null);
  } /* RCM-POST: the chit's stated money, never INR by name (T2-NATDEF); moneyOf only labels the block with it */ catch (e) {
    cbLog.fellBack('books-hooks rcmOf: the helper failed — carried on without it', e);
    return undefined;
  }
  return moneyBlock && moneyBlock.rcm && Array.isArray(moneyBlock.rcm.rows) && moneyBlock.rcm.rows.length ? moneyBlock.rcm.rows : undefined;
}
/** put the invoice's RCM rows on the FIRST purchase_bill of a bill's events; false when there is none to carry them (own-use only) */
function withRcm(events, invoice, currency) {
  const rows = rcmOf(invoice, currency);
  if (!rows) return true;
  const first = events.find((e) => e.type === 'purchase_bill');
  if (!first) return false;
  first.rcm = rows;
  return true;
}
/** the regulation pack of the country the BOOKS were opened on (as postsHead) — handed to the posting engine's daySummary, which otherwise
    resolves its DEFAULT, India: an Australian day's GST was dropped silently (Findings B5, counter audit 17 Oct). null → the engine's own answer. */
function booksPack(setting) {
  try {
    return require('./regulation').packFor(String((booksLib.packOf(setting) || {}).country || '').toUpperCase()) || null;
  } catch (e) {
    cbLog.fellBack('books-hooks booksPack: the helper failed — the engine resolves its own', e);
    return null;
  }
}
/** does the shop's ledger post this tax head? — the regulation pack of the country its BOOKS were opened on (booksLib.packOf: the accounts pack, which
    falls back to India for a country it does not carry), never the country the shop says it is in */
function postsHead(setting, head) {
  try {
    const regulation = require('./regulation'),
      regPack = regulation.packFor(String((booksLib.packOf(setting) || {}).country || '').toUpperCase());
    return !!(regPack && Array.isArray(regPack.taxHeads) && regPack.taxHeads.indexOf(head) >= 0);
  } catch (e) {
    cbLog.fellBack('books-hooks postsHead: the helper failed — answered no', e);
    return false;
  }
}
/** a line's amounts summed into its row (cess only when there is one, so every other invoice keeps its shape) */
function sumIntoRow_(row, line, currency) {
  const cess = roundMoney((row.cess || 0) + (line.CesAmt || 0), currency);
  if (cess) row.cess = cess;
  row.taxable = roundMoney(row.taxable + (line.AssAmt || 0), currency);
  row.cgst = roundMoney(row.cgst + (line.CgstAmt || 0), currency);
  row.sgst = roundMoney(row.sgst + (line.SgstAmt || 0), currency);
  row.igst = roundMoney(row.igst + (line.IgstAmt || 0), currency);
}
/* ⭐ WX-R2R (2026-10-13): the ONE head of a scheme that does not split (AU GST, a VAT) is the line's TaxAmt, named as lib/tax.moneyOf names it —
   the frozen invoice's _cb.scheme in lower case (`gst`, the AU pack's taxHeads) — so the books post by_rate[rate].gst as they post India's cgst.
   Before this every AU bill (engines v1.34 freezes TaxAmt) was queued as "a non-GST tax" and no AU sale posted. No scheme → `other`, as before. */
/** one invoice line added to its row (rate + supply kind); returns the tax this line carried that is not the scheme's one head */
function addLineToRow_(rows, line, kind, single, currency) {
  const rate = String(line.GstRt == null ? 0 : line.GstRt),
    key = rate + (kind ? '|' + kind : '');
  const row = rows.get(key) || Object.assign({ rate: Number(rate), taxable: 0, cgst: 0, sgst: 0, igst: 0 }, kind ? { kind } : {});
  sumIntoRow_(row, line, currency);
  rows.set(key, row);
  if (single && line.TaxAmt) {
    row[single] = roundMoney((row[single] || 0) + line.TaxAmt, currency);
    return 0;
  } /* absent when nil, like cess */
  return line.TaxAmt || 0;
}
/**
 * MK-C option 2: the applied offer of a frozen invoice (its bridge's `offer` steps, lib/tax.js bridgeOfMoney_) as a trace tag on every row — when exactly ONE distinct offer applied.
 * Several offers on one bill stay untagged here (a limit said in docs/12-marketing/MK-C-PLAN.md); no offer, or a bridge-less invoice, changes nothing.
 */
function tagOffer_(rows, invoice) {
  const steps = (invoice && invoice._cb && invoice._cb.bridge && invoice._cb.bridge.steps) || [],
    ids = [...new Set(steps.filter((step) => step && step.name === 'offer' && step.offer_id != null && String(step.offer_id) !== '').map((step) => String(step.offer_id)))];
  if (ids.length === 1) rows.forEach((row) => { row.offer = ids[0]; });
}
/**
 * the invoice's lines, summed per rate. CESS (v1.16.0, posting 2203/2213) is READ from the frozen invoice's CesAmt per rate — never recomputed
 * (Athi, 2026-10-02: the computation happens once, in billing). `other` is only a non-GST tax (TaxAmt) the rules still cannot carry.
 */
function byRateOf(invoice, currency) {
  const lookup = new Map();
  let other = 0;
  const engineNotes = (invoice && invoice._cb) || {}; /* what the engine wrote beside the lines: scheme · kinds · export */
  const single = engineNotes.scheme ? String(engineNotes.scheme).toLowerCase() : null;
  /* A5 (engines v1.64.0): a line that named its supply kind keeps it — two kinds at one rate (AU GST-free and input-taxed, both 0%) are two rows, and
     posting lands each on its own sales ledger (sales_gst_free …), so BAS G3 and VAT201 boxes 4/5 read them; lines with no kind group as before */
  const kindOfLine = {};
  (engineNotes.kinds || []).forEach((entry) => {
    kindOfLine[entry.line] = entry.kind;
  });
  /* G-F-01 (21 Nov, UAE FTA VAT 201 box 4 / ATO BAS G2): a sale that STATES it is an export (the engine's _cb.export === 'stated', which only a charged-nothing line gets) lands on the pack's
     export ledger (sales_export 4020 AE · 4010 AU) when the line named no kind of its own; a pack with no such ledger keeps the line on sales (kindBase_ falls back). Never read from the buyer's address. */
  const exportStated = engineNotes.export === 'stated';
  ((invoice && invoice.ItemList) || []).forEach((line, index) => {
    const kind = kindOfLine[index] || (exportStated && !line.TaxAmt ? 'export' : null);
    other = roundMoney(other + addLineToRow_(lookup, line, kind, single, currency), currency);
  });
  const rows = Array.from(lookup.values());
  tagOffer_(rows, invoice); /* MK-C: the offer a discounted sale came from rides its rows as a trace tag; no amount changes */
  const total = roundMoney(rows.reduce((sum, item) => sum + item.taxable + item.cgst + item.sgst + item.igst + (item.cess || 0) + ((single && item[single]) || 0), 0), currency);
  return { rows, total, other };
}
/**
 * ⭐ WHAT A BILL I RECEIVED IS FOR, line by line (lib/bill-use effective(): lines[i] is the invoice's ItemList[i] — the
 * same order, removed lines left out). No `uses` (a caller that did not ask) → everything resale, exactly as before.
 */
function usesSplit(uses, invoice) {
  const items = (invoice && invoice.ItemList) || [],
    out = { resale: [], use: [], asset: [], _cb: invoice && invoice._cb }; /* _cb: the scheme byRateOf names a single head by */
  items.forEach((item, index) => {
    const lineUse = uses && Array.isArray(uses.lines) && uses.lines[index] ? uses.lines[index].use : 'resale';
    (out[lineUse] || out.resale).push(item);
  });
  return out;
}
const useEvents = (...args) => require('./books-hooks-use').useEvents({ byRateOf, roundMoney, sumOf: (list, field) => sumMajor(list.map((item) => item[field] || 0), args[1] && args[1].currency) }, ...args); /* a bill for the shop's own use: its events (a part file); sumOf stays here, where the money scan counts it */
/**
 * a tender's parts → the amount per tender the posting rules know (modes), and the words of those they do not (unknown).
 * `holdBack` (FIN-58, my own counter bill only): a UPI part with confirmed === false is NOT money received yet — it goes to `waiting` (same shape as modes), not to modes.
 * Without it, or with confirmed absent / true, every part is counted as ever (the refund and the bought-bill readers never ask).
 */
function modesOf(parts, holdBack, currency) {
  const out = {},
    waiting = {},
    unknown = [];
  const waitingRule = holdBack ? require('./upi-waiting') : null;
  for (const part of parts || []) {
    const mode = modeOf(part.how);
    const amount = roundMoney(part.amount, currency);
    if (!amount) continue;
    if (!mode) {
      unknown.push(part.how);
      continue;
    }
    const into = waitingRule && waitingRule.isWaitingPart(part, modeOf) ? waiting : out;
    into[mode] = sumMajor([into[mode] || 0, amount], currency);
  }
  return { modes: out, waiting, unknown };
}
/**
 * ⭐⭐ THE SHOP'S DAY — ONE RULE (M210, "day-close breaks past midnight"). A moment buckets into the SHOP's calendar day, in the
 * shop's own IANA zone (identities.timezone, b176) — never the server's clock, never the database's. Every day close, day report,
 * sweep, to-do and pack asks dayOf / dayBounds; nothing else slices a timestamp to a date.
 *   zone — an IANA name ('Asia/Kolkata', 'Australia/Sydney': DST included, Intl does the table), a country code of a
 *          single-zone country (the b176 guess, COUNTRY_ZONE), or the row that carries both — the books setting or the
 *          identity row ({ timezone, country }). Nothing known → UTC: no country's clock for an unstated country (T2-NATDEF).
 *   ts   — a Date (what node-pg hands back for timestamptz, and for `timestamp without time zone` once db/index.js reads it as
 *          UTC), ms, or a string. ⚠️ A string WITHOUT a zone designator ('2026-10-11 18:35:00', what a naive column holds before
 *          b301 converts it) is read as a UTC wall clock — the storage convention db/index.js pins on every connection — so the
 *          answer is the same before and after the migration, on a UTC server and on an IST one. A bare YYYY-MM-DD is that day.
 * (decision #5 "bizDay everywhere" still open — the shop-day cut is midnight.)
 */
const COUNTRY_ZONE = {
  IN: 'Asia/Kolkata',
  AU: 'Australia/Sydney',
  AE: 'Asia/Dubai',
  SG: 'Asia/Singapore',
  GB: 'Europe/London',
  FR: 'Europe/Paris',
  DE: 'Europe/Berlin',
  SA: 'Asia/Riyadh'
}; /* WX-R2R: AU was missing — an AU shop's day closed on India's clock */
const fmtCache = {};
/** the cached date formatter for a zone (an unknown zone falls to UTC) */
function fmtOf(zone) {
  if (fmtCache[zone]) return fmtCache[zone];
  const opt = { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' };
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: zone }, opt));
  } catch (_) {
    formatter = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'UTC' }, opt));
  } /* a zone Intl does not know → UTC, no country's */
  return (fmtCache[zone] = formatter);
}
/** the zone a caller means: an IANA name, a single-zone country, or a row carrying `timezone` / `country` */
function zoneOf(zoneSpec) {
  if (zoneSpec && typeof zoneSpec === 'object') return zoneOf(zoneSpec.timezone || zoneSpec.country);
  const text = String(zoneSpec || '').trim();
  if (text.indexOf('/') > 0 || text === 'UTC') return text;
  return packZone(text.toUpperCase()) || COUNTRY_ZONE[text.toUpperCase()] || 'UTC'; /* T2-NATDEF: unstated → UTC, never India's midnight */
}
/* CX2 (A6): a registered pack names its zones (engines v1.42 `timeZones`; the setup step sets identities.timezone from them) — an Australian shop with
   no zone saved yet is cut at its pack's first zone (Sydney), never at India's midnight. A country with no pack keeps the b176 table above. */
function packZone(code) {
  let pack;
  try {
    pack = require('./regulation').lookup(code);
  } catch (e) {
    cbLog.fellBack('books-hooks packZone: the helper failed — answered with nothing', e);
    return null;
  }
  return pack && !pack.fallback && pack.id === code && Array.isArray(pack.timeZones) && pack.timeZones[0] ? pack.timeZones[0] : null;
}
/** the wall clock of a moment in a zone — { y, m, d, H, M, S } */
function wallOf(moment, zone) {
  const wall = {};
  for (const piece of fmtOf(zone).formatToParts(new Date(moment))) if (piece.type !== 'literal') wall[piece.type] = Number(piece.value);
  return { y: wall.year, m: wall.month, d: wall.day, H: wall.hour === 24 ? 0 : wall.hour, M: wall.minute, S: wall.second };
}
/** ms between the zone's wall clock and UTC at that moment (+19,800,000 for India) */
function offsetAt(moment, zone) {
  const wall = wallOf(moment, zone);
  return Date.UTC(wall.y, wall.m - 1, wall.d, wall.H, wall.M, wall.S) - Math.floor(moment / 1000) * 1000;
}
const NAIVE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
/** the instant a timestamp names (ms), or NaN — a zone-less string is a UTC wall clock (see above) */
function momentOf(ts) {
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === 'number') return ts;
  const text = String(ts == null ? '' : ts).trim();
  return NAIVE.test(text) ? Date.parse(text.replace(' ', 'T') + 'Z') : Date.parse(text);
}
const pad2 = (value) => (value < 10 ? '0' : '') + value;
/** the shop's calendar day (YYYY-MM-DD) of a moment, in the shop's zone — null when it is not a moment */
function dayOf(ts, zone) {
  if (typeof ts === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ts.trim())) return ts.trim(); /* a day is already a day */
  const moment = momentOf(ts);
  if (!isFinite(moment)) return null;
  const wall = wallOf(moment, zoneOf(zone));
  return wall.y + '-' + pad2(wall.m) + '-' + pad2(wall.d);
}
/** the instant (ms) the shop's day BEGINS — local midnight; on a day whose midnight a DST jump skipped, the first minute that exists */
function dayStartMs(shopDay, zone) {
  const zoneName = zoneOf(zone),
    guess = Date.parse(shopDay + 'T00:00:00Z');
  let startMs = guess - offsetAt(guess, zoneName);
  const again = guess - offsetAt(startMs, zoneName);
  if (again !== startMs) startMs = again; /* the offset changed between the guess and the answer (a DST edge) */
  for (let index = 0; index < 3 && dayOf(startMs, zoneName) < shopDay; index++) startMs += 3600000; /* midnight itself was skipped — the day starts an hour on */
  return startMs;
}
/** [from, to) of the shop's day as ISO instants — a DST day is 23 or 25 hours long, so `to` is the NEXT day's start, never +24h */
function dayBounds(shopDay, zone) {
  const zoneName = zoneOf(zone),
    date = new Date(Date.parse(shopDay + 'T00:00:00Z') + 86400000);
  const next = date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
  return { from: new Date(dayStartMs(shopDay, zoneName)).toISOString(), to: new Date(dayStartMs(next, zoneName)).toISOString() };
}
/**
 * The shape of a counter's billed_at the books honour — an ISO date, then a time (T or a space). ONE definition: postingMoment() tests it, and the GST return's
 * SQL window (tax-copy POSTED_AT_SQL) is built from the same source, so a malformed free-text value falls back to the send in BOTH and never throws in SQL.
 */
const BILLED_AT_SHAPE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[T ]([01]\d|2[0-3]):[0-5]\d/;
/**
 * ACC-330 · how far past the server's own send (else creation) clock a counter's billed_at may sit before the books stop believing it, in hours. ONE number:
 * postingMoment() (the books day) and tax-copy POSTED_AT_SQL (the GST month) both read it, so a till with a wrong clock cannot post a bill in 2030 in one and
 * 2026 in the other. 24 h because a till sends a zone-less local time that is read as UTC and the widest zone gap is 14 h. A queued offline bill is older than
 * its send, never newer, so it is unaffected; the bill is never refused (a 4xx would strand the till queue) — it posts on the send day, with a note.
 */
const BILLED_AT_FUTURE_SLACK_HOURS = 24;
/** a billed_at the books would honour by shape: the text, or null (a malformed free-text value is no moment) */
function billedAtOf(row) {
  const billed = row.business_json && row.business_json.billed_at;
  return typeof billed === 'string' && BILLED_AT_SHAPE.test(billed) ? billed : null;
}
/** ms of an ISO-ish moment; a zone-less text is read as UTC (as the till and the SQL session do), never as this machine's zone */
function msOfMoment(text) {
  const value = String(text);
  return Date.parse(/(Z|[+-]\d\d(:?\d\d)?)$/.test(value) ? value : value.replace(' ', 'T') + 'Z');
}
/** ACC-330 · is this copy's billed_at later than its send (else creation) plus the slack — the counter's clock is ahead, the books use the send instead */
function billedAtInFuture(copy) {
  const row = copy || {},
    billed = billedAtOf(row),
    reference = row.sent_at || row.created_at;
  if (!billed || !reference) return false;
  return msOfMoment(billed) > msOfMoment(reference) + BILLED_AT_FUTURE_SLACK_HOURS * 3600000;
}
/** ACC-330 · the narration line that says the counter's clock was ahead, so the owner can see why the bill sits on the send day */
function clockNote(existing, billedAt, postedDay) {
  const said = 'The counter sent the date ' + billedAt + ', which is ahead of the day it was sent, so this bill is posted on ' + postedDay + ' (the day it was sent).';
  return existing ? existing + ' · ' + said : said;
}
/**
 * ⭐ THE MOMENT A CHIT IS POSTED AT — the counter's own billed_at (unless it is further ahead of the send than the slack), else the send, else the creation. ONE definition: classify() cuts the books'
 * day from it, and tax-copy cuts the GST return's month from the same value (Fable review 2026-10-23, finding 2; its SQL twin is POSTED_AT_SQL).
 */
function postingMoment(copy) {
  const row = copy || {};
  return (billedAtInFuture(row) ? null : billedAtOf(row)) || row.sent_at || row.created_at;
}
/**
 * L-F-05 (1128, coordinator decision, Xero / QuickBooks lock-date practice) · a SENDER-TYPED billed_at on or before the books' LOCK DATE posts on the first open day (the lock date + 1), never back in the
 * closed period. `setting.lock_date` is the books' one lock line (lockDateOf below; booksLockLine's rule). A moment the books do not honour (clock ahead, malformed) or a copy with none is
 * never moved here (it posts on its send). → the day it moves to, or null.
 */
function lockMoveDay(copy, day, setting) {
  const lock = setting && setting.lock_date;
  if (!lock || !day || !billedAtOf(copy || {}) || billedAtInFuture(copy) || day > lock) return null;
  return engines.addDays(lock, 1); /* the next calendar day: the one day reader (red1128: no private toISOString slice) */
}
/** L-F-05 · the narration line that says why the bill sits on a later day than the one typed — said in the books note, never silent */
function lockNote(existing, billedDay, postedDay, lockDate) {
  const said = 'The date typed on the bill, ' + billedDay + ', is in a locked period (locked to ' + lockDate + '), so this bill is posted on ' + postedDay + ', the first open day.';
  return existing ? existing + ' · ' + said : said;
}
/** L-F-05 · the books' lock date ('YYYY-MM-DD' or null): the last day of the unbroken run of locked months from the first month that holds an entry (W22) — ONE read, a failure answers null (the engine's own lock still holds) */
async function lockDateOf(entity) {
  try {
    const rows = await withEntity(entity, (db) =>
      db.query(
        `SELECT p.fiscal_year, p.period, to_char(p.start_date,'YYYY-MM-DD') AS start_date, to_char(p.end_date,'YYYY-MM-DD') AS end_date, p.status FROM fiscal_period p
          WHERE p.entity_id = $1 AND p.period >= 1 ORDER BY p.fiscal_year, p.period`, [entity]));
    const figures = await withEntity(entity, (db) => booksStore.periodFigures(db, entity));
    return require('./books-month-advice').booksLockLine(rows.rows, figures).lock_date;
  } catch (e) {
    loggerOf().warn('books.lock-date-unread', { entity_id: entity, error: String(e && e.message) }); /* an unread lock date means no lock line: the bill posts on its own day */
    return null;
  }
}
function partyFromCustomer(customer) {
  return customer && (customer.party_id || customer.identity_id || customer.entity_id) ? String(customer.party_id || customer.identity_id || customer.entity_id) : null;
}

/**
 * ⭐⭐⭐ THE BUYER'S COPY POSTS ONLY ONCE THE BUYER HAS ACCEPTED IT ON THE RAIL (Athi, 2026-10-01: "it should not be
 * automatic, it has to have a checking mechanism in the rail to allow it to the sundry creditor — the material received
 * status and so on"). A bill I RECEIVE (a counter bill another shop billed me, an invoice a supplier sent) is a claim
 * until I confirm the goods: the acceptance is the chit's OWN status on my copy (chit_status.current_status, moved by
 * PUT /api/chits/:id/status — the step the Intake folder drives), never a ledger-only flag.
 *   accepted · in_progress · completed → may post (supplier list permitting — the hook checks, postChit)
 *   rejected · cancelled               → never posts (a dispute settled in the buyer's favour ends here)
 *   an OPEN dispute on the chit        → waits, whatever the status (settled for the seller + accepted → posts)
 *   anything else (delivered, read, pending, partial) → waits, with the sentence the Waiting list shows
 */
const ACCEPTED = /^(accepted|in_progress|partial|completed)$/, /* partial: reached only through in_progress; the SAME four words lib/rail-status TAKEN reads (tests/ts-settle.test.cjs pins both) */
  REFUSED = /^(rejected|cancelled)$/;
/* FX-F10W2: a bill I rejected / cancelled never posts — and its Waiting row closes with that sentence (postChit → closeDone), no retry needed */
function refusedNone(input, copy) {
  const statusText = String(input.status || (copy && copy.current_status) || '');
  return { kind: 'none', done: true, why: (/^cancelled$/.test(statusText) ? 'Cancelled' : 'Rejected') + ' — not posted' };
}
/**
 * ACC-223 · is MY copy of this chit cancelled / rejected? The ONE test classify opens with, so every purpose (my counter bill, sent invoice, credit note,
 * expense, income, a payment received) answers refusedNone — not only a bill I RECEIVED (buyerGate). A summary chit is the record itself, never refused here.
 */
function refusedOwnCopy(input, copy) {
  const isSummary = String(copy.purpose || '') === 'general' && !!copy.business_json && typeof copy.business_json.summary === 'object';
  return !isSummary && REFUSED.test(String(input.status || copy.current_status || ''));
}
/** what stops classify before any rule is read: my copy cancelled / rejected (refusedNone), else the money hold (moneyHold) → a verdict or null; a post that goes on carries the note of a counter clock that was ahead (ACC-330) */
function stopBeforeRules(input, copy, business, base) {
  const held = refusedOwnCopy(input, copy) ? refusedNone(input, copy) : moneyHold(copy, business, base);
  if (!held && billedAtInFuture(copy)) base.narration = clockNote(base.narration, business.billed_at, base.date); /* ACC-330: a counter clock that is ahead is said, never silent */
  if (!held && base.lock_moved) base.narration = lockNote(base.narration, base.lock_moved.from, base.date, base.lock_moved.lock); /* L-F-05: a bill moved out of a locked period says so */
  delete base.lock_moved;
  return held;
}
function sellerNameOf(entry) {
  return (entry && entry.seller && (entry.seller.LglNm || entry.seller.TrdNm)) || 'the seller';
}
/** a bill I RECEIVED: refused → never posts; disputed → waits for the settlement; not yet accepted → waits for me; else null (may post). A supplier credit note rides the SAME gate (TS-1) with options.noun 'credit note': only the words change. */
function buyerGate(input, entry, ref, options) {
  const statusText = String(input.status || (input.chit && input.chit.current_status) || '');
  const noun = (options && options.noun) || 'bill';
  const said = gateSubject(noun);
  const what = '(' + noun + ' ' + refWords(ref) + ' from ' + sellerNameOf(entry) + ')';
  if (REFUSED.test(statusText)) return refusedNone(input, input.chit);
  if (input.disputed) return { kind: 'queue', wait: 'dispute', why: 'Disputed — this posts once the dispute is settled and you confirm ' + said.settled + what + '.' };
  if (!ACCEPTED.test(statusText)) return { kind: 'queue', wait: 'acceptance', todo: 'accept', why: 'Waiting for you to confirm ' + said.waiting + what };
  return null;
}
/** what the buyer is asked to confirm, by the kind of paper: a bill is "the goods"; anything else (a supplier credit note, TS-1) is "it" */
function gateSubject(noun) {
  return noun === 'bill' ? { settled: 'the goods ', waiting: 'the goods were received ' } : { settled: 'it ', waiting: 'this ' + noun + ' ' };
}

/**
 * a tax on the invoice these books cannot post yet → the queue, in words (else null). Shared by every bill branch below.
 *   · a non-GST tax (TaxAmt with no scheme) the rules do not carry
 *   ⚠️⚠️ WX-R2R (2026-10-13): a single-head tax (AU GST) posts only where the ledger's chart has that head. The api's adopted accounts-packs
 *   (v1.20.0) knows India alone, so an AU ledger opens on India's chart, whose rules post cgst/sgst/igst — a `gst` figure would be DROPPED and
 *   the entry still balance (Sales 72.73 · Customers 72.73 on an A$80 bill). It waits, in words, until the books open on a pack that posts it.
 */
function headsWait(invoice, byRate, setting, entry, ref, currency) {
  const unasked = registrationWait(entry, ref); /* ACC-198: nobody said whether the shop is registered — ask, never guess */
  if (unasked) return unasked;
  const undecided = saleUndecided(invoice, entry, ref); /* a SALE (entry given) whose supply is undecided waits, in words */
  if (undecided) return undecided;
  if (byRate.other) return { kind: 'queue', why: 'The bill carries a non-GST tax (' + byRate.other + ') the posting rules do not post yet.' };
  const singleHead = invoice._cb && invoice._cb.scheme ? String(invoice._cb.scheme).toLowerCase() : null;
  if (singleHead && byRate.rows.some((item) => item[singleHead]) && !postsHead(setting, singleHead)) {
    const headAmount = sumMajor(byRate.rows.map((item) => item[singleHead] || 0), currency);
    return {
      kind: 'queue',
      why:
        'The bill carries ' +
        String(invoice._cb.scheme).toUpperCase() +
        ' (' +
        headAmount +
        ') but these books were opened on a chart with no ' +
        String(invoice._cb.scheme).toUpperCase() +
        ' ledger — it waits, so the tax is never dropped.'
    };
  }
  return null;
}
/** F10: is this copy my counter receipt carrying their bill? (tax-copy.capturedBill — the folder rule's own test) */
function capturedOf(copy) {
  return String((copy && copy.purpose) || '') === 'receipt' && require('./folder-inventory').theirBill(copy && copy.business_json);
}
/**
 * a receipt whose supplier the books cannot name waits, in words: no name at all → reject or re-receive; a typed name the list does not
 * know → "Who is …?" with the near matches riding as DATA (FX-F10W; STD1: the sentence is for people, never parsed). null = the supplier is known.
 */
function receiptPartyWait(input, supplier, name, no) {
  if (supplier) return null;
  if (/^(the supplier|not named)$/i.test(name))
    return { kind: 'queue', wait: 'party', why: 'Bill ' + no + ' names no supplier — reject it and record their bill by hand, or receive it again naming them.' };
  return Object.assign(
    { kind: 'queue', wait: 'party', todo: 'add_supplier', name, why: 'Who is ' + name + '? Add them as a supplier — then bill ' + no + ' waits for you to accept it.' },
    Array.isArray(input.candidates) && input.candidates.length ? { candidates: input.candidates } : {}
  );
}
/**
 * ⭐⭐ OPS-60 (Athi 24 Oct; R106): their bill says MORE than was counted → the bill posts at the COUNT and the gap is NOTED against their
 * figure — never the full bill with a reversal (stock the shop does not hold; input tax on goods not received, GST s.16(2)(b)). Their bill
 * saying LESS is no shortfall (posting the count would overstate the creditor): that still waits. Figures in minor units, so no screen
 * parses the words (FIELDS waiting[].short). null = no shortfall (agrees, round-off, their figure below the count).
 */
function shortfallOf(compared, currency, moneyWords) {
  if (!compared || compared.code !== 'apart' || !(compared.gap > 0)) return null;
  const minor = (amount) => toMinor(amount, currency); /* ACC-179 fold: the one major → minor */
  return {
    theirs_minor: minor(compared.theirs),
    ours_minor: minor(compared.ours),
    short_minor: minor(compared.gap),
    words: moneyWords(compared.gap) + ' short against their ' + moneyWords(compared.theirs),
    offer: 'Accept it at ' + moneyWords(compared.ours) + ' (' + moneyWords(compared.gap) + ' short, noted), or reject it.'
  };
}
/** the wait a shortfall rides on: the accept wait, with the gap and the offer; any other gate (dispute, refused) stands as it is */
function shortfallGate(gate, compared, short) {
  if (!short || gate.wait !== 'acceptance') return gate;
  return Object.assign({}, gate, { wait: 'gap', gap: compared.gap, short, why: compared.sentence + ' ' + short.offer });
}
/** what a shortfall adds to the bill's event: the figures, the narration the Day book shows, the note the Payables row shows */
function shortfallFields(short, no, name) {
  return short ? { short, narration: 'Bill ' + no + ' from ' + name + ': ' + short.words + '.', note: short.words } : {};
}
/** a receipt that is not a bill to post: a refused one, or one whose own invoice is the bill (the goods record only) — else null */
function receiptNotABill(input, copy) {
  if (REFUSED.test(String(input.status || copy.current_status || ''))) return refusedNone(input, copy);
  if (input.theirInvoice)
    return { kind: 'none', done: true, why: 'Their invoice ' + (input.theirInvoice.no || '') + ' is the bill — this receipt is the goods record.' };
  return null;
}
/** their total against the lines: { wait } when the bill must wait (a gap, or the accept), else { comparison, short } for the post */
function receiptComparison(input, { byRate, theirBill, currency }, { no, name }) {
  const taxable = sumMajor(byRate.rows.map((item) => item.taxable), currency);
  const sayMoney = (amount) => require('./bill-privacy').money(toMinor(amount, currency), currency); /* ACC-179 fold: the one major → minor */
  const comparison = require('./their-bill').check({ total: theirBill.total, taxable, tax: diffMajor(byRate.total, taxable, currency), currency: currency, no, say: sayMoney });
  const short = shortfallOf(comparison, currency, sayMoney);
  if (comparison.code === 'apart' && !short)
    return { wait: { kind: 'queue', wait: 'gap', gap: comparison.gap, why: comparison.sentence + ' Ask ' + name + ' to correct it, or reject it and record their bill by hand.' } };
  const gate = buyerGate(input, { seller: { LglNm: name } }, no);
  /* a shortfall still waits for the accept (todo 'accept', so the Accept action stays open) and says what accepting does, with the figures as data */
  if (gate) return { wait: shortfallGate(gate, comparison, short) };
  return { comparison, short };
}
/**
 * ⭐⭐ F10 — MY RECEIPT OF THEIR BILL → purchase_bill, the same event a received invoice posts (Athi, 14 Oct: "yes to F10, build it").
 * The counter's Receive form captured their bill no. and total; the lines are what was COUNTED, at their rates, with the GST rate the
 * counter recorded — taxed by the one engine (tax-copy entryFor → tax-lines.invoiceFor: seller = the supplier, buyer = me), so an AU
 * shop gets one GST head and an Indian one CGST+SGST or IGST by the supplier's state. In order:
 *   rejected / cancelled                      → never posts
 *   their invoice for the same order is here  → none: THEIR INVOICE IS THE BILL (inp.theirInvoice — postChit reads it); this receipt is
 *                                               the goods record, and postChit closes it with that sentence
 *   no supplier the books know                → waits: "Who is <name>? Add them as a supplier" (inp.party: postChit resolves the typed
 *                                               name against the supplier list, so adding them is all it takes)
 *   an Indian supplier with no state          → waits: CGST/SGST vs IGST cannot be decided — never guessed
 *   their total vs the lines: a gap within one unit posts as the round-off (the counter-bill rule); their figure BELOW the count waits with
 *                                               BOTH figures and the gap; their figure ABOVE the count (a shortfall, OPS-60) waits for the
 *                                               accept with the offer "Accept it at <count> (<gap> short, noted)", then posts at the count
 *                                               with the gap in the narration and on the bill's note — no second entry, no reversal
 *   not accepted yet                          → waits for acceptance (buyerGate — the receipt is born 'pending', like any bill I receive)
 */
function receiptBill(input, copy, entry, setting, business, base, currency) {
  const theirBill = business.their_bill || {},
    no = String(theirBill.no).trim();
  const name = receiptSupplierName(entry, business);
  const supplier = receiptSupplierOf(input, entry);
  const invoice = entry.invoice;
  const early = receiptNotABill(input, copy) || receiptPartyWait(input, supplier, name, no) || receiptLinesWait(invoice, no, name);
  if (early) return early;
  const byRate = byRateOf(invoice, currency);
  const unposted = headsWait(invoice, byRate, setting, undefined, undefined, currency) || receiptUnreadableWait(invoice, theirBill, name, no);
  if (unposted) return unposted;
  /* ⭐⭐ FX-F10W2: THE ONE COMPARISON (lib/their-bill — the counter's Receive form and slip call the same file): their total against what
     they charge, taxable + tax, as the one engine taxed the lines (byRateOf). Within one unit it posts as the round-off; beyond it waits
     with the SAME sentence the counter printed, + what to do. */
  const compared = receiptComparison(input, { byRate, theirBill, currency }, { no, name });
  if (compared.wait) return compared.wait;
  const { comparison, short } = compared;
  const round_off = short ? 0 : roundMoney(comparison.gap, currency);
  return receiptPostEvent({ copy, base, invoice, byRate, supplier, no, name, short, round_off, currency });
}
/** the receipt's purchase_bill post, with the shortfall's figures when their total fell short */
function receiptPostEvent({ copy, base, invoice, byRate, supplier, no, name, short, round_off, currency }) {
  return {
    kind: 'post',
    supplier_check: true,
    event: Object.assign(
      {},
      base,
      { ref: no, type: 'purchase_bill', party: String(supplier), by_rate: byRate.rows, paid: {}, round_off, counter: null, source_ref: 'chit:' + copy.chit_id, against_ref: copy.chit_id, rcm: rcmOf(invoice, currency) },
      shortfallFields(short, no, name)
    )
  };
}

/**
 * ⭐ H2 (PAY-FIX): THE KEY IS THE PRESS. `payment.client_ref` (minted by the web when the Mark-paid sheet opens) makes the key
 * chitpay:<chit>:<ref>, so ₹500 now and ₹500 later are TWO payments and a retry of either is its own replay. A press with
 * no ref (an older web, the retry from Waiting) keeps chitpay:<chit> — one payment per chit, the second answered as the first.
 */
const chitPaymentKey = (chit_id, pressRef) => 'chitpay:' + chit_id + (pressRef ? ':' + String(pressRef) : '');
/** a major-unit figure in the currency's minor units (paise for INR): the api's ONE (books-cashflow.toMinor, lazy — it reads this module's neighbours); unreadable is 0, as classify always took it (ACC-179 fold) */
const toMinor = (major, currency) => require('./books-cashflow').toMinor(Number(major) || 0, currency);
const fromMinor = (minor, currency) => require('./books-cashflow').fromMinor(minor, currency); /* the api's ONE minor → major, beside toMinor */
/** minor figures added through the value type (books-money-ops); no ISO currency stated (T2-NATDEF: none → null, never INR; a code off the list is refused by the value type) means no value type to carry, so those chits keep the plain integer sum */
function addMinors(minors, currency) {
  if (MONEY.isIsoCurrency(currency)) return MoneyOps.sumMinor(minors, currency);
  return minors.reduce((total, minor) => total + minor, 0); // sum-ok: no ISO currency stated, so no money value exists; the integer minor sum of the 2-decimal default, as before
}
/** a − b in minor units through the value type (the same no-currency rule as addMinors) */
function diffMinors(first, second, currency) {
  if (MONEY.isIsoCurrency(currency)) return MoneyOps.diffMinor(first, second, currency);
  return first - second; // sum-ok: no ISO currency stated, so no money value exists; the integer minor difference, as before
}
/** major-unit figures (each already on the currency's grain) added: toMinor each, add as minor units, back to major — the same figure roundMoney(sum) gave, with no float sum */
const sumMajor = (values, currency) => fromMinor(addMinors(values.map((value) => toMinor(value, currency)), currency), currency);
/** first − second in major units, through minor units (see sumMajor) */
const diffMajor = (first, second, currency) => fromMinor(diffMinors(toMinor(first, currency), toMinor(second, currency), currency), currency);
/**
 * quotedOf(chit) → the amount a bare "Mark paid" settles: the bill's stored ENGINE total through the one pick (invoice → money → as placed). It was `total_value`, the
 * pre-tax net on every rail invoice (₹180 of ₹189), with a `grand_total` fallback that nothing in the system ever wrote. (ACC-206 B)
 */
function quotedOf(chit) {
  return Number(billPick.pickOf(chit).total) || 0;
}
/**
 * parkAndTell(entity, waiting, verdict, chit_id, copy) — a chit that cannot post waits in the outbox (park). When it waits because its stored copies DISAGREE, the fault also
 * reaches us, once (moneyCheck.raise: the ticket's client_ref is unique, so a repeat sighting is a no-op). Called for a first attempt only — a retry never raises again.
 */
async function parkAndTell(entity, waiting, verdict, chit_id, copy) {
  if (verdict.mismatch) await moneyCheck.raise(entity, Object.assign({ chit_id }, copy), verdict.mismatch, 'books-hooks classify');
  await park(entity, waiting, verdict.why, chit_id, 'chit:' + chit_id);
}

/**
 * ⭐⭐ ACC-206 B · THE EQUALITY CHECK BEFORE POSTING (R4). The stored copies of one engine figure must agree: if they do not, the posting WAITS in words and a
 * support ticket reaches us (postChit raises it — classify stays pure). Nothing here adds or subtracts; pickOf only asks "are they equal". A chit from before
 * stamps whose total_value is the route's old net is NOT a disagreement (pickOf legacy_net) and posts at the engine's figure. An overridden sale POSTS at its
 * issued figures, never silently: the entry's narration says so (written onto `base`), and the books to-do lists it until someone resolves it.
 * → a queue verdict { kind: 'queue', why, mismatch } or null.
 */
function moneyHold(chit, business, base) {
  const picked = billPick.pickOf(chit);
  if (picked.agree === false) {
    const seen = [picked.source].concat(picked.differs || []).map((name) => name + ' ' + picked.copies[name]).join(' ≠ ');
    return { kind: 'queue', why: 'The system did not get the right value for this bill: its stored figures disagree (' + seen + '). We have been told and are on it; it posts once Support has fixed it.', mismatch: picked };
  }
  const override = business.money_override;
  if (override && typeof override === 'object') base.narration = overrideNarration(chit, override);
  return null;
}
/** the narration of a bill whose owner allowed a money figure that did not add up: the bridge's words (else the step), and who allowed it */
function overrideNarration(chit, override) {
  const bridge = chit.summary_json && chit.summary_json.money && chit.summary_json.money.bridge;
  return 'money override · ' + ((bridge && bridge.words) || override.step || 'did not add up') + ' · allowed by ' + (override.by || 'the owner');
}

/**
 * what a Mark-paid press WAITS on (null when nothing): the facts classify named, in the order a person would ask them. A wait
 * carries `party` so the door asks the stranger rule BEFORE the ledger waits (FIN-55: a stranger's bill by "other" was marked
 * paid); a press for nothing carries `refuse` — a retry could never find an amount (the press and the quote are frozen on the
 * copy), so the door refuses it, never a mark (FIN-52).
 */
function markPaidWait(billNo, method, party, amount, mode, postingDay) {
  /* the amount FIRST: it depends on no party (critic on #504: a press with no amount, no quote and no known party must refuse, never wait) */
  if (!amount) return { kind: 'queue', refuse: true, party, why: 'Paid (' + billNo + ') for nothing: the amount is 0. Type the amount received.' };
  if (!party) return { kind: 'queue', why: 'Paid (' + billNo + ') by nobody the shop knows — choose the customer.' };
  if (!mode || mode === 'credit') return { kind: 'queue', party, why: 'Paid (' + billNo + ') by "' + method + '", which has no ledger yet.' };
  if (!postingDay) return { kind: 'queue', party, why: 'Paid (' + billNo + ') has no usable date.' };
  return null;
}
/** a credit bill's own terms (the counter wrote them on the chit): its due date, when it is a real date; else undefined */
function termsDueDate(business) {
  return business.terms && /^\d{4}-\d{2}-\d{2}$/.test(String(business.terms.due_date || '')) ? String(business.terms.due_date) : undefined;
}
/** the counter's day summary chit → the walk-in day of that counter (a week / month one posts nothing) */
function daySummaryVerdict(business, till) {
  const summary = business.summary;
  if (summary.period !== 'day') return { kind: 'none' };
  const key = /(\d{4}-\d{2}-\d{2})/.exec(String(summary.key || ''));
  const counter = (summary.till && summary.till.id) || till;
  if (!key || !counter) return { kind: 'queue', why: 'A day summary without its day or its counter.' };
  return { kind: 'day', counter: String(counter), day: key[1] };
}
/** money received that cannot post yet → the queue naming why, else null (nobody known · no amount · a tender with no ledger · no usable date) */
function paymentReceivedWait(received, party, amount, mode, receivedDay) {
  if (!party) return { kind: 'queue', why: 'Money received (' + (received.no || '') + ') from nobody the shop knows — choose the customer.' };
  if (!amount) return { kind: 'queue', why: 'Money received (' + (received.no || '') + ') with no amount.' };
  if (!mode || mode === 'credit') return { kind: 'queue', why: 'Money received (' + (received.no || '') + ') by "' + received.mode + '", which has no ledger yet.' };
  if (!receivedDay) return { kind: 'queue', why: 'Money received (' + (received.no || '') + ') has no usable date.' };
  return null;
}
/** the cheque a money-received chit names, as the payment's three cheque fields (null where it names none) */
function chequeFieldsOf(received) {
  const cheque = received.cheque && typeof received.cheque === 'object' ? received.cheque : {};
  return {
    cheque_no: cheque.no || null,
    cheque_bank: cheque.bank || null,
    cheque_date: /^\d{4}-\d{2}-\d{2}$/.test(String(cheque.dated || '')) ? cheque.dated : null
  };
}
/** ⭐ MONEY RECEIVED AT THE COUNTER — its own numbered series, never a bill (books-counter 3e1c88f) → a payment verdict, or the queue naming what is missing */
function paymentReceivedVerdict(ctx) {
  const { copy, setting, business, currency, at } = ctx;
  const received = business.payment_received,
    pcur = String(received.currency || currency).toUpperCase();
  const party = partyFromCustomer(received.party) || partyFromCustomer(business.customer);
  const receivedAmount = roundMoney(Math.abs(Number(received.amount) || 0), currency),
    mode = modeOf(received.mode),
    receivedDay = dayOf(received.at || at, setting);
  const wait = paymentReceivedWait(received, party, receivedAmount, mode, receivedDay);
  if (wait) return wait;
  return {
    kind: 'payment',
    payment: {
      party_id: party,
      direction: 'in',
      amount_minor: toMinor(receivedAmount, pcur),
      currency: pcur,
      mode,
      reference: received.no || null,
      ...chequeFieldsOf(received),
      received_at: receivedDay,
      client_ref: 'chit:' + copy.chit_id,
      source_chit_id: copy.chit_id
    }
  };
}
/** the party a Mark-paid press is about: a bill I bought → its seller (else the chit's sender); one I sold → the counter's customer (else the chit's buyer) */
function markPaidParty(bought, entry, copy, business) {
  return bought
    ? entry.seller && entry.seller.entity_id
      ? String(entry.seller.entity_id)
      : copy.sender_entity_id
        ? String(copy.sender_entity_id)
        : null
    : partyFromCustomer(business.customer) || (entry.buyer && entry.buyer.entity_id ? String(entry.buyer.entity_id) : null);
}
/** the amount a Mark-paid press carried, in major units: the whole minor figure, else the typed amount, else the quoted total */
function pressedAmountOf(press, quoted, currency) {
  /* reviews6 EL-01 M1: the whole minor figure the press carried is exact in THIS currency; the major `amount` is the old caller's */
  const pressMajor = press.amount_minor != null && Number.isInteger(Number(press.amount_minor)) ? fromMinor(Number(press.amount_minor), currency) : press.amount != null ? press.amount : quoted;
  return roundMoney(Math.abs(Number(pressMajor) || 0), currency);
}
/**
 * ⭐ "MARK PAID" ON A CHIT (POST /chits/:id/payment → business_json.payment { method, ref, amount, note, at, by }) — drift D1
 * (TILES 2026-10-08; Athi: "Q4 redirect in M26"). The copy carries what happened; the BOOKS record it through recordPayment,
 * the one path — never a second "paid" writer. A counter bill's tender ({ parts }) is NOT this: it posts with its bill.
 * Who paid: the seller's copy names the buyer (bj.customer at the counter, else the chit's buyer on the rail) — money IN;
 * a bill I RECEIVED marked paid is money OUT to its seller. The amount typed, else the quoted total (the same two slots the
 * route checks a typed amount against). `against_chit` names the bill it settles — recordChitPayment allocates it when the
 * books hold that bill open; an order not yet posted records as an advance.
 */
function markPaidVerdict(ctx) {
  const { copy, entry, setting, business, currency, at } = ctx;
  const press = business.payment,
    mode = modeOf(press.method),
    pressDay = dayOf(press.at || at, setting),
    bought = entry.sells === false;
  const party = markPaidParty(bought, entry, copy, business);
  const quoted = quotedOf(copy);
  /* reviews6 EL-01 M1: the whole minor figure the press carried is exact in THIS currency; the major `amount` is the old caller's */
  const pressAmount = pressedAmountOf(press, quoted, currency);
  const no = business.bill_no || business.printed_as || String(copy.chit_id).slice(0, 8);
  const wait = markPaidWait(no, press.method, party, pressAmount, mode, pressDay);
  if (wait) return wait;
  return {
    kind: 'payment',
    payment: {
      party_id: party,
      direction: bought ? 'out' : 'in',
      amount_minor: toMinor(pressAmount, currency),
      currency: currency,
      mode,
      reference: press.ref || null,
      received_at: pressDay,
      client_ref: chitPaymentKey(copy.chit_id, press.client_ref),
      source_chit_id: copy.chit_id,
      against_chit: copy.chit_id, quoted_minor: toMinor(quoted, currency) /* the ledger OFF asks against the quote (FIN-53) */
    }
  };
}
/**
 * ⭐ ACC-230 — AN EXPENSE CHIT'S GST. `business_json.expense.input_tax` is { <head>: amount } in the pack's own tax heads (AU `gst`;
 * India `cgst` + `sgst` or `igst`, `cess`) — the SAME shape the bill path hands the engine's expense event (the use lines above), so
 * the one posting engine writes Dr expense (net) + Dr input tax · Cr what paid it. `expense.amount` stays what was PAID (the drawer and
 * the day close read it), so net = amount − tax; no tax is computed here. A head the books do not post, or tax that is not less than
 * the amount, waits in words — never dropped, never guessed (India's split needs the supplier's state, which an expense does not carry).
 * → { net, tax? } | { why }
 */
function expenseTaxSplit(heads, amount, setting, currency) {
  if (heads == null) return { net: amount };
  if (typeof heads !== 'object' || Array.isArray(heads)) return { why: 'The expense GST must name its tax heads (for example gst, or cgst and sgst).' };
  const taxByHead = {};
  for (const headName of Object.keys(heads)) {
    const part = expenseTaxAmount(heads[headName], currency);
    if (part === null) return { why: 'The expense GST for "' + headName + '" is not a number of zero or more — it waits, never read as nothing.' };
    if (!part) continue;
    if (!postsHead(setting, headName)) return { why: 'The expense carries "' + headName + '" tax, which these books do not post — it waits, so the tax is never dropped.' };
    taxByHead[headName] = part;
  }
  return expenseNetOf(taxByHead, amount, currency);
}
/** the heads gathered → net + heads, or the wait: IGST with CGST/SGST is intra and inter-state at once; tax must stay below the amount paid */
function expenseNetOf(taxByHead, amount, currency) {
  if (taxByHead.igst && (taxByHead.cgst || taxByHead.sgst)) return { why: 'The expense carries IGST and CGST/SGST together — a purchase is inside the state or across it, not both.' };
  const total = sumMajor(Object.values(taxByHead), currency);
  if (!total) return { net: amount };
  if (total >= amount) return { why: 'The expense GST (' + total + ') is not less than the amount paid (' + amount + ').' };
  return { net: diffMajor(amount, total, currency), taxByHead };
}
/** one head's tax as typed → a major-unit amount of zero or more, or null when it is not one (blank, text, negative, true: never read as 0) */
function expenseTaxAmount(given, currency) {
  if (given === '' || given == null || typeof given === 'boolean') return null;
  const amount = Number(given);
  return Number.isFinite(amount) && amount >= 0 ? roundMoney(amount, currency) : null;
}
/** an expense chit → the expense event (cash or on credit to a supplier), or the queue naming what is missing */
function expenseVerdict(ctx) {
  const { copy, business, base, till, setting } = ctx;
  const x = business.expense || {};
  const expenseAmount = roundMoney(Math.abs(Number(x.amount) || 0), ctx.currency);
  if (!expenseAmount) return { kind: 'queue', why: 'An expense with no amount.' };
  const expenseMode = modeOf(x.mode);
  const split = require('./books-stray-tax').splitUnlessStray(x, expenseAmount, setting, expenseTaxSplit, ctx.currency); /* BNK-new-3: tax under a key the books do not read waits in words */
  if (split.why) return { kind: 'queue', why: split.why };
  const expenseEvent = Object.assign({}, base, { type: 'expense', class: x.class || 'sundry_expense', amount: split.net, source_ref: 'chit:' + copy.chit_id, counter: till });
  if (split.taxByHead) expenseEvent.input_tax = split.taxByHead;
  if (expenseMode === 'credit') {
    if (!x.supplier) return { kind: 'queue', why: 'An expense on credit names no supplier.' };
    expenseEvent.supplier = String(x.supplier);
  } else if (!expenseMode) return { kind: 'queue', why: 'The expense was paid by "' + x.mode + '", which has no ledger yet.' };
  else expenseEvent.paid_from = expenseMode;
  return { kind: 'post', event: expenseEvent };
}
/** an income chit → the other_income event, or the queue naming what is missing */
function incomeVerdict(ctx) {
  const { copy, business, base, till } = ctx;
  const x = business.income || {};
  const incomeAmount = roundMoney(Math.abs(Number(x.amount) || 0), ctx.currency);
  const incomeMode = modeOf(x.mode) || 'cash';
  if (!incomeAmount) return { kind: 'queue', why: 'An income entry with no amount.' };
  if (incomeMode === 'credit') return { kind: 'queue', why: 'Income on credit is not posted from the counter.' };
  return {
    kind: 'post',
    event: Object.assign({}, base, {
      type: 'other_income',
      class: x.class || 'sundry_income',
      into: incomeMode,
      amount: incomeAmount,
      source_ref: 'chit:' + copy.chit_id,
      counter: till
    })
  };
}
/**
 * ⭐ ACC-263: a refund "On credit" is no money out — it takes the amount off what the customer owes (Dr returns · Cr debtors), the engine's
 * party path, as a sale on credit is Dr debtors. So the credit tender leaves `modes` (the engine would look for a "?credit" ledger). Mixed
 * with a money tender there is no single-event rule (engines L13), and with no customer there is no receivable: both wait, in words.
 * → the queue verdict, or null (modes changed in place)
 */
function creditRefundWait(modes, party) {
  if (modes.credit == null) return null;
  if (Object.keys(modes).length > 1) return { kind: 'queue', why: 'A credit note refunded partly on credit and partly in money has no ledger rule yet — issue it as two credit notes.' };
  if (!party) return { kind: 'queue', why: 'A credit note refunded on credit needs the customer whose balance it reduces — choose the customer.' };
  delete modes.credit;
  return null;
}
/**
 * ⭐ ACC-283: the gap between what was refunded and the note's own total, in minor units (carried figures, never recomputed): the refund parts the counter sent against the note's
 * by_rate total. 0 for a credit-only refund (no money tender) and for an equal refund.
 */
function refundGapMinor(refundModes, noteTotal, currency) {
  if (!Object.keys(refundModes).length) return 0;
  const refunded = addMinors(Object.values(refundModes).map((amount) => toMinor(amount, currency)), currency);
  return diffMinors(refunded, toMinor(noteTotal, currency), currency);
}
/**
 * ⭐ ACC-283: a refund that is not the note's total, and more than the pack's cash step explains, WAITS in words with the gap as data (as paymentGapWait does for a bill). A gap
 * inside the pack's HALF step (cashStepMinor: AU 5c -> 2c; IN, AE 0) is the cash round-off and posts: the engine's return rule takes it as round_off (engines v1.83.0), the
 * same ledger a sale's cash rounding uses. → the queue verdict, or null
 */
function refundGapWait(gapMinor, refundModes, noteTotal, currency, ref, setting) {
  if (Math.abs(gapMinor) <= cashStepMinor(booksPack(setting), refundModes)) return null;
  const refunded = addMinors([toMinor(noteTotal, currency), gapMinor], currency);
  const moneyWords = (minor) => require('./cash-step').wordsOf(minor, currency); /* the currency's own decimals, trailing zeros kept: AUD 69.00 beside AUD 68.98 */
  const side = gapMinor < 0 ? 'less' : 'more';
  const sentence =
    'Credit note ' + refWords(ref) + ' refunds ' + moneyWords(refunded) + ' but the note is ' + moneyWords(toMinor(noteTotal, currency)) + ': ' + moneyWords(Math.abs(gapMinor)) + ' ' + side +
    ' than the note. A difference this size is more than the cash coin step explains, so it waits. Record the difference by hand, or issue the refund at the total of the note.';
  return { kind: 'queue', gap_minor: gapMinor, why: sentence };
}
/** a refund that does not match the note's total waits (the gap named), else null; no gap, no wait */
function returnGapWait(gapMinor, refunds, byRate, ctx) {
  if (!gapMinor) return null;
  return refundGapWait(gapMinor, refunds.modes, byRate.total, ctx.currency, ctx.base.ref, ctx.setting);
}
/** the credit note's return event before its party and round-off: its lines, the bill it is against, and the refund by mode */
function returnEventOf(ctx, byRate, refunds) {
  const { copy, business, base, till } = ctx;
  const returnEvent = Object.assign({}, base, {
    type: 'return',
    by_rate: byRate.rows,
    source_ref: 'chit:' + copy.chit_id,
    counter: till,
    against_bill: againstOf(business).bill_no,
    against_chit: againstOf(business).chit_id
  });
  if (Object.keys(refunds.modes).length) returnEvent.refund = refunds.modes;
  return returnEvent;
}
/** a credit note on my sale → return: the refund by tender, the customer, the bill it is against */
function saleReturnVerdict(ctx, byRate) {
  const { business } = ctx;
  const refunds = modesOf(business.refund && business.refund.parts, false, ctx.currency);
  if (refunds.unknown.length) return { kind: 'queue', why: 'Refunded by "' + refunds.unknown.join(', ') + '", which has no ledger yet.' };
  const party = returnPartyOf(ctx);
  const creditWait = creditRefundWait(refunds.modes, party);
  if (creditWait) return creditWait;
  const gapMinor = refundGapMinor(refunds.modes, byRate.total, ctx.currency);
  const gapWait = returnGapWait(gapMinor, refunds, byRate, ctx);
  if (gapWait) return gapWait;
  const returnEvent = returnEventOf(ctx, byRate, refunds);
  if (gapMinor) returnEvent.round_off = fromMinor(gapMinor, ctx.currency); /* refund minus note, the engine's round_off (a sale's is charged minus lines) */
  if (!returnEvent.refund && !party) return { kind: 'queue', why: 'A credit note with no refund and no known customer.' };
  if (party) returnEvent.party = party;
  return { kind: 'post', event: returnEvent };
}
/** the customer a credit note belongs to: the customer block, else (B-F-18: a rail credit note has none) its buyer entity; null when unknown */
function returnPartyOf(ctx) {
  const buyer = ctx.entry.buyer;
  return partyFromCustomer(ctx.business.customer) || (buyer && buyer.entity_id ? String(buyer.entity_id) : null);
}
/** a credit note → return (I sold) or purchase_return (I bought), or the queue naming what is missing */
function creditNoteVerdict(ctx, byRate) {
  return ctx.entry.sells ? saleReturnVerdict(ctx, byRate) : supplierNoteVerdict(ctx, byRate);
}
/** a SUPPLIER's credit note → my purchase_return once I accept it (TS-1: the one buyerGate, like an invoice), or the queue naming what is missing */
function supplierNoteVerdict(ctx, byRate) {
  const { copy, entry, base } = ctx;
  const supplier = entry.seller && entry.seller.entity_id;
  if (!supplier) return { kind: 'queue', why: 'A supplier credit note with no supplier.' };
  const gate = buyerGate(ctx.input, entry, base.ref, { noun: 'credit note' }); /* TS-1 (Athi 5 Dec): the buyer confirms a supplier credit note before it reduces what is owed, as for an invoice; ONE gate */
  if (gate) return gate;
  /* WALK-D D-F-11: the credit note waits for the supplier list exactly as the bill it reduces does (supplier_check), so a buyer who has not added the seller holds neither - never the note alone (Suppliers Dr 4.80 with no bill behind it) */
  /* AQ-F-03: a note on a reverse-charge bill carries the bill's RCM rows (per rate, frozen on the note's own invoice, read as the bill's are by rcmOf): the posting engine turns them round — Dr RCM payable, Cr Input (or purchase returns when the credit was not allowed) */
  const reverseCharge = rcmOf(entry.invoice, ctx.currency);
  return { kind: 'post', supplier_check: true, event: Object.assign({}, base, { type: 'purchase_return', party: String(supplier), by_rate: byRate.rows, source_ref: 'chit:' + copy.chit_id }, reverseCharge ? { rcm: reverseCharge } : {}, againstOf(ctx.business).chit_id ? { against_ref: againstOf(ctx.business).chit_id } : {}) }; /* ACC-413: a note that names a bill settles THAT bill at the buyer too, as the seller's does; unnamed: on account, oldest first */
}
/**
 * a debit note (ACC-192 slice 2: a price RAISED after issue) → an extra sale by another name. Seller: the engine's debit_note event (Dr the party · Cr sales · Cr output tax, insert-only,
 * source_ref chit:<id>, the original untouched). Buyer: a purchase_bill from the same carried invoice (Dr purchases · Dr input tax · Cr the supplier), against_ref the note's own chit. No recompute at either side.
 */
function debitNoteVerdict(ctx, byRate) {
  const { copy, entry, base, currency } = ctx;
  const invoice = entry.invoice;
  const carried = carriedRoundOff(invoice, byRate, currency, ctx.setting);
  if (carried.wait) return carried.wait;
  const round_off = carried.round_off; const noteDue = termsDueDate(copy.business_json || {}); /* the sender's terms on the note, the one reader the invoice uses (both sides) */
  if (entry.sells) {
    const buyer = entry.buyer && entry.buyer.entity_id;
    if (!buyer) return { kind: 'queue', why: 'A debit note with no buyer on the rail.' };
    return { kind: 'post', event: Object.assign({}, base, { type: 'debit_note', party: String(buyer), by_rate: byRate.rows, paid: {}, round_off, source_ref: 'chit:' + copy.chit_id, due_date: noteDue }) };
  }
  const supplier = entry.seller && entry.seller.entity_id;
  if (!supplier) return { kind: 'queue', why: 'A supplier debit note with no supplier.' };
  return { kind: 'post', event: Object.assign({}, base, { type: 'purchase_bill', party: String(supplier), by_rate: byRate.rows, paid: {}, round_off, source_ref: 'chit:' + copy.chit_id, against_ref: copy.chit_id, due_date: noteDue }) };
}
/** a money value that was actually given (null, undefined, '' and non-numbers are unknown; 0 is a figure) */
const hasFigure = (value) => value != null && value !== '' && Number.isFinite(Number(value));
/** the plain sentence a bill with an asset line waits on — the asset ledger, the kind of asset, or (ACC-207) a line's cost, which is UNKNOWN when it has no amount, never 0; null when nothing is missing */
function assetWaitOf(ctx, split, seller) {
  const { input, base } = ctx;
  const from = ' from ' + seller;
  const unpriced = split.asset.find((item) => !hasFigure(item.AssAmt));
  const reason = !input.assets
    ? 'An asset purchase needs the asset ledger — not posted yet (bill ' + refWords(base.ref) + from + ').'
    : !(input.uses && input.uses.asset_class)
      ? 'Which kind of asset is bill ' + refWords(base.ref) + from + '? Choose it (buildings, plant, furniture, vehicles, office or computers) on the bill, and it posts.'
      : unpriced
        ? 'What did "' + String(unpriced.PrdDesc || unpriced.PrdNm || 'the asset') + '" cost? Bill ' + refWords(base.ref) + from + " carries no amount for it — enter the owner's figure on the bill, and it posts."
        : null;
  return reason && { kind: 'queue', wait: 'asset', why: reason };
}
/** the register rows an asset line makes → { asset }, or { wait } when the asset ledger, the kind of asset or a cost is missing (the bill then waits, named) */
function assetPlanOf(ctx, split, sentByOther) {
  const { input, entry, base, date } = ctx;
  const seller = sellerNameOf(sentByOther && entry.sells ? { seller: {} } : entry);
  const wait = assetWaitOf(ctx, split, seller);
  if (wait) return { wait };
  const assetClass = input.uses.asset_class;
  const names = ((input.uses && input.uses.lines) || []).filter((item) => item.use === 'asset').map((item) => item.name);
  const items = split.asset.map((item, index) => ({
    name: String(names[index] || item.PrdDesc || item.PrdNm || 'Asset from bill ' + refWords(base.ref)).slice(0, 120),
    cost: roundMoney(Number(item.AssAmt), base.currency)
  }));
  const lookup = new Map();
  items.forEach((x) => lookup.set(x.name, sumMajor([lookup.get(x.name) || 0, x.cost], base.currency)));
  return {
    asset: {
      class: assetClass,
      put_to_use: (input.uses && input.uses.put_to_use) || date,
      register: Array.from(lookup.entries()).map(([name, cost]) => ({ name, cost }))
    }
  };
}
/** a bill part for the shop's own use or an asset → its events (resale · asset · expense · payments), or the queue when reverse charge has nothing to ride */
function useEventsVerdict(ctx, invoice, parts) {
  const { copy, setting, currency, base } = ctx;
  const useResult = useEvents(copy, base, parts.supplier, parts.split, parts.paid, parts.round_off, parts.due, setting, parts.asset, !!rcmOf(invoice, currency));
  if (!withRcm(useResult.events, invoice, currency))
    return {
      kind: 'queue',
      why: 'Bill ' + refWords(base.ref) + ' is under reverse charge but none of it is bought for resale or as an asset — record its tax by hand (a journal entry).'
    };
  return { kind: 'post', supplier_check: true, ...useResult };
}
/**
 * ⭐ WHAT THE GOODS ARE FOR (lib/bill-use, Athi 2026-10-01) — absent (a caller that did not ask) = all resale, as before. A bill with a part for my own use or an asset → its events (null: all resale, post as one purchase).
 * ⭐ AN ASSET WAITS UNTIL THE REGISTER EXISTS (b280, DRAFT) — then it posts to the class's PPE ledger and makes its register row.
 * `input.assets` is postChit's answer to "is the register there?"; without it the same plain reason queues, as before. ONE rule for a counter bill I bought and a rail invoice (J-F-06).
 */
function partsVerdict(ctx, invoice, parts, sentByOther) {
  const split = usesSplit(ctx.input.uses, invoice);
  let asset = null;
  if (split.asset.length) {
    const plan = assetPlanOf(ctx, split, sentByOther);
    if (plan.wait) return plan.wait;
    asset = plan.asset;
  }
  return split.use.length || split.asset.length ? useEventsVerdict(ctx, invoice, Object.assign({ split, asset }, parts)) : null;
}
/** the supplier of a counter bill I bought: the sender when another entity sent it, else the seller on the rail; null when the rail names none */
function counterSupplierOf(sentByOther, copy, entry) {
  if (sentByOther) return String(copy.sender_entity_id);
  return entry.seller && entry.seller.entity_id ? String(entry.seller.entity_id) : null;
}
/** a counter bill another shop billed ME → purchase_bill (or use / asset events), once I accepted it and the seller is on my list */
function boughtCounterBillVerdict(ctx, invoice, byRate, sentByOther) {
  const { input, copy, entry, setting, business, currency, base } = ctx;
  const gate = buyerGate(input, sentByOther && entry.sells ? { seller: {} } : entry, base.ref);
  if (gate) return gate;
  const supplier = counterSupplierOf(sentByOther, copy, entry);
  if (!supplier) return { kind: 'queue', why: 'A bill from a counter with no seller on the rail.' };
  const nestedPay = modesOf(business.payment && business.payment.parts, false, currency);
  if (nestedPay.unknown.length) return { kind: 'queue', why: 'Paid by "' + nestedPay.unknown.join(', ') + '", which has no ledger yet.' };
  const nestedCharged = sumMajor(Object.values(nestedPay.modes), currency);
  delete nestedPay.modes.credit; /* the credit part is what the buyer owes — Creditors */
  const nestedRound_off = diffMajor(nestedCharged, byRate.total, currency);
  const nestedGap = paymentGapWait(nestedCharged, byRate.total, invoice, nestedPay.modes, setting, currency, base.ref);
  if (nestedGap) return nestedGap;
  const nestedDue = termsDueDate(business);
  const parted = partsVerdict(ctx, invoice, { supplier, paid: nestedPay.modes, round_off: nestedRound_off, due: nestedDue }, sentByOther);
  if (parted) return parted;
  /* counter null: it is the SELLER's counter, not one of mine */
  return {
    kind: 'post',
    supplier_check: true,
    event: Object.assign({}, base, {
      type: 'purchase_bill',
      party: supplier,
      by_rate: byRate.rows,
      paid: nestedPay.modes,
      round_off: nestedRound_off,
      counter: null,
      source_ref: 'chit:' + copy.chit_id,
      against_ref: copy.chit_id,
      due_date: nestedDue,
      rcm: rcmOf(invoice, currency)
    })
  };
}
/** the walk-in grain (day · shift · bill): the posting engine's rule; if it cannot answer, bill for a known party / credit / GSTIN, else the setting's own */
function walkinGrain(setting, party, credit, gstin) {
  let grain = 'day';
  try {
    const posting = engines.posting();
    grain = posting.granularity ? posting.granularity({ setting: setting.walkin_grain, party, credit: credit > 0, gstin }) : grain;
  } catch (_) {
    grain = party || credit > 0 || gstin ? 'bill' : setting.walkin_grain || 'day';
  }
  return grain;
}
/** a walk-in bill: its own walkin_day entry at bill grain, else it waits for its counter's day close */
function walkinVerdict(ctx, byRate, figures) {
  const { copy, currency, base, date, till } = ctx;
  if (figures.grain === 'bill')
    return {
      kind: 'post',
      event: Object.assign({}, base, { type: 'walkin_day', modes: figures.modes, by_rate: byRate.rows, round_off: figures.round_off, counter: till, source_ref: 'bill:' + copy.chit_id })
    };
  return { kind: 'walkin', counter: till, day: date, bill: { currency: currency, pay: figures.modes, taxes: byRate.rows, round_off: figures.round_off } };
}
/**
 * ⭐ ACC-NOLINES-1: what stops a bill before its money is judged: no lines or a line with no figure (a missing list is NOT 0: my till bill, a counter bill I received, a supplier invoice,
 * the two notes: ONE check and one sentence, lib/books-no-lines), then the heads the ledger cannot post (headsWait). null = the lines are there to judge.
 */
function noLinesOrHeadsWait(ctx, invoice, byRate) {
  const { copy, business, till, setting, entry, base, currency } = ctx, purpose = String(copy.purpose || '');
  const isBill = NOTE_VERDICT[purpose] || purpose === 'invoice' || (till && business.bill_no && isCounterBillPurpose(purpose, business));
  return (isBill && require('./books-no-lines').verdict(ctx, invoice)) || headsWait(invoice, byRate, setting, entry, base.ref, currency);
}
/** a counter bill, either side: the buyer's copy is a purchase (boughtCounterBillVerdict); mine is a walk-in (day or bill grain) or a sale_bill */
function counterBillVerdict(ctx, invoice, byRate) {
  const { copy, entry } = ctx;
  /**
   * ⚠️⚠️ WHO SOLD IT DECIDES THE SIDE (2026-10-01). This branch posted sale_bill without asking — so the BUYER's copy of a
   * counter bill (the same business_json) would have posted as the buyer's own SALE, or summed into the buyer's walk-in
   * day when its counter shared the id. A counter bill is SENT by the shop whose counter billed it, so a copy sent by
   * anyone but me is the buyer's, even when tax-copy's counter rule (a self chit naming a customer) calls it "sells".
   */
  const sentByOther = require('./books-no-lines').sentByOther(copy, entry);
  if (!entry.sells || sentByOther) return boughtCounterBillVerdict(ctx, invoice, byRate, sentByOther);
  return ownCounterBillVerdict(ctx, invoice, byRate);
}
/** a counter bill nobody known owes: an on-credit one asks who owes it; a plain one folds into the walk-in day — null when a customer is named */
function unnamedBillVerdict(ctx, byRate, { party, credit, modes, round_off }) {
  const { setting, business } = ctx;
  const gstin = business.customer && business.customer.gstin ? String(business.customer.gstin) : null;
  const grain = walkinGrain(setting, party, credit, gstin);
  if (credit > 0 && !party) return { kind: 'queue', why: 'An on-credit bill with no known customer — who owes it?' };
  if (!party && !gstin && credit <= 0) return walkinVerdict(ctx, byRate, { modes, round_off, grain });
  return null;
}
/** a counter bill I billed: a walk-in (waits for the day close, or its own entry at bill grain) or a sale_bill to a known party / on credit / with a GSTIN */
function ownCounterBillVerdict(ctx, invoice, byRate) {
  const { copy, setting, business, currency, base, till } = ctx;
  const paidParts = modesOf(business.payment && business.payment.parts, true, currency);
  if (paidParts.unknown.length) return { kind: 'queue', why: 'Paid by "' + paidParts.unknown.join(', ') + '", which has no ledger yet.' };
  const waitingMajor = sumMajor(Object.values(paidParts.waiting), currency); /* major units, as modesOf keeps them (was named waitingMajor) */
  const charged = sumMajor(Object.values(paidParts.modes).concat(waitingMajor), currency);
  const credit = paidParts.modes.credit || 0;
  delete paidParts.modes.credit;
  const round_off = diffMajor(charged, byRate.total, currency);
  const gapWait = paymentGapWait(charged, byRate.total, invoice, paidParts.modes, setting, currency, base.ref);
  if (gapWait) return gapWait;
  /* FIN-58: a UPI part not yet seen to arrive is owed by whoever the bill names, else by the shop's system party "UPI waiting" — never the walk-in day, never the queue */
  const party = partyFromCustomer(business.customer) || waitingPartyOf(ctx, waitingMajor, credit);
  const unnamed = unnamedBillVerdict(ctx, byRate, { party, credit, modes: paidParts.modes, round_off });
  if (unnamed) return unnamed;
  const dueDate = termsDueDate(business);
  return {
    kind: 'post',
    event: Object.assign({}, base, {
      type: 'sale_bill',
      party: party || undefined,
      by_rate: byRate.rows,
      paid: paidParts.modes,
      round_off,
      counter: till,
      source_ref: 'chit:' + copy.chit_id,
      against_ref: copy.chit_id,
      due_date: dueDate
    })
  };
}
/** FIN-58: the shop's system party when a UPI part waits and nobody is named (not with a credit part: that still asks "who owes it?"); null otherwise or when the shop is unknown */
function waitingPartyOf(ctx, waitingMajor, credit) {
  const shop = ctx.entry && ctx.entry.me && ctx.entry.me.entity_id;
  return waitingMajor > 0 && !(credit > 0) && shop ? require('./upi-waiting').partyIdOf(shop) : null;
}
/**
 * what stops a received supplier invoice posting yet: ⭐ OPS-81 MY RECEIPT already booked THEIR bill for this order (receiptFacts) — one payable, so this
 * invoice is the paper, not a second bill (none, done); else ⭐ the buyer's acceptance, like a counter bill received (buyerGate). null = it posts.
 */
function invoiceHold(input, entry, business, base) {
  if (input.theirReceipt && input.theirReceipt.entry_no) return { kind: 'none', done: true, why: receiptBookedWords(input.theirReceipt) };
  return buyerGate(input, entry, business.invoice_no || business.doc_no || base.ref);
}
/** OPS-81: the doubt a booked receipt leaves on an unnumbered invoice that posts anyway — one sentence on the entry and on the Payables row */
function doubtFields(receipt) {
  return receipt && receipt.doubt ? { narration: receipt.doubt, note: receipt.doubt } : {};
}
/**
 * ⭐ GF-MONEY F1 (21 Nov): the round-off a CARRIED invoice total implies (TotInvVal − the lines), bounded. Each line is already rounded to the currency's minor unit, so what the lines
 * cannot explain is at most ONE minor unit per line; a bigger gap is a total the sender typed, not a round-off, and WAITS with both figures (the manual path's their-bill.check says
 * the same) — never posted as a Dr/Cr Round-off line that books the difference. → { round_off } (major units) | { wait } (a queue verdict)
 */
function carriedRoundOff(invoice, byRate, currency, setting) {
  const carried = invoice.ValDtls && invoice.ValDtls.TotInvVal;
  const total = roundMoney(carried || byRate.total, currency);
  const gapMinor = toMinor(total, currency) - toMinor(byRate.total, currency);
  const step = (booksPack(setting) || {}).cashRounding; /* a country that rounds cash (AU 5c) may carry up to half its step */
  const capMinor = Math.max(1, ((invoice && invoice.ItemList) || []).length, step && step.step_minor > 0 ? Math.ceil(step.step_minor / 2) : 0);
  if (Math.abs(gapMinor) > capMinor) {
    const words = (minor) => require('./cash-step').wordsOf(minor, currency);
    return { wait: { kind: 'queue', why: 'The invoice says ' + words(toMinor(total, currency)) + ' but its lines add to ' + words(toMinor(byRate.total, currency)) + ': ' + words(Math.abs(gapMinor)) + ' that no rounding explains (at most ' + words(capMinor) + '). It waits for the sender to correct it, and nothing is posted.', gap_minor: gapMinor } };
  }
  return { round_off: diffMajor(total, byRate.total, currency) };
}
/** a rail invoice: I sold it → sale_bill to the buyer; I bought it → purchase_bill once accepted (buyerGate) */
function invoiceVerdict(ctx, invoice, byRate) {
  const { input, copy, entry, business, currency, base } = ctx;
  const carried = carriedRoundOff(invoice, byRate, currency, ctx.setting);
  if (carried.wait) return carried.wait;
  const round_off = carried.round_off;
  const railDue = termsDueDate(business); /* ACC-new-4: the sender's terms, the one reader the counter bill uses (both sides of a rail invoice) */
  if (entry.sells) {
    const buyer = entry.buyer && entry.buyer.entity_id;
    if (!buyer) return { kind: 'queue', why: 'An invoice with no buyer on the rail — record it at the counter instead.' };
    return { kind: 'post', event: Object.assign({}, base, { type: 'sale_bill', party: String(buyer), by_rate: byRate.rows, paid: {}, round_off, source_ref: 'chit:' + copy.chit_id, against_ref: copy.chit_id, due_date: railDue }) };
  }
  const supplier = entry.seller && entry.seller.entity_id;
  if (!supplier) return { kind: 'queue', why: 'A supplier invoice with no supplier.' };
  const hold = invoiceHold(input, entry, business, base);
  if (hold) return hold;
  /* J-F-06: a service line (freight, legal fees) or a line the buyer marked for use is an expense, never Purchases of stock-in-trade */
  const parted = partsVerdict(ctx, invoice, { supplier: String(supplier), paid: {}, round_off, due: railDue }, false);
  if (parted) return parted;
  return {
    kind: 'post',
    supplier_check: true,
    event: Object.assign({}, base, {
      type: 'purchase_bill',
      party: String(supplier),
      by_rate: byRate.rows,
      paid: {},
      round_off,
      source_ref: 'chit:' + copy.chit_id,
      against_ref: copy.chit_id,
      due_date: railDue,
      rcm: rcmOf(invoice, currency)
    }, doubtFields(input.theirReceipt))
  };
}
/** the counter's day summary chit: a general chit whose business_json carries the summary object */
const isSummaryChit = (purpose, business) => purpose === 'general' && business.summary && typeof business.summary === 'object';
/** the counter's "money received" chit: its own R/… series, never a bill */
const isPaymentReceivedChit = (business) => business.kind === 'payment_received' && business.payment_received && typeof business.payment_received === 'object';
/** a "Mark paid" press: business_json.payment with a method and no tender parts (a counter bill's tender posts with its bill) */
const isMarkPaidChit = (business) => business.payment && typeof business.payment === 'object' && !Array.isArray(business.payment.parts) && business.payment.method;
/** the purposes whose event carries the chit's own day: without one nothing can be posted (and nothing is guessed) */
function needsDate(purpose, till, business, copy) {
  return purpose === 'expense' || purpose === 'income' || purpose === 'credit_note' || purpose === 'debit_note' || purpose === 'invoice' || (till && business.bill_no) || capturedOf(copy);
}
/** a counter bill's purpose: an order · offer · subscription, or the customer's copy ('invoice' + counter_bill) */
const isCounterBillPurpose = (purpose, business) => /^(order|offer|subscription)$/.test(purpose) || (purpose === 'invoice' && business.counter_bill === true);
/** the verdict of a note purpose: a credit note is a return · a debit note an extra sale (ACC-192) */
const NOTE_VERDICT = { credit_note: creditNoteVerdict, debit_note: debitNoteVerdict };
/** the entry's lock note: a day moved out of a locked month is said (lock_moved), else the engine may move it (note_if_moved) */
function markLockMove(base, movedDay, typedDay, setting) {
  if (movedDay) base.lock_moved = { from: typedDay, lock: setting.lock_date };
  else base.note_if_moved = true;
}
/** what classify reads of the input once: the copy, its entry and setting, the business block, the currency stated, the posting moment and its shop-zone day, and the event base */
function classifyFrame(input) {
  const copy = input.chit || {},
    entry = input.entry || {},
    setting = input.setting || {};
  const business = copy.business_json || {},
    purpose = String(copy.purpose || '');
  const currency = require('./country-setup').currencyStated(copy.currency_code, entry.invoice && entry.invoice.currency, setting.functional_currency); /* T2-NATDEF: none stated → null, never INR */
  const at = postingMoment(copy);
  const typedDay = dayOf(at, setting); /* the shop's zone (setting.timezone, else its country) — M210 */
  const movedDay = lockMoveDay(copy, typedDay, setting); /* L-F-05: a typed day in a locked period posts on the first open day */
  const date = movedDay || typedDay;
  const base = { source_chit_id: copy.chit_id, currency: currency, date, ref: business.bill_no || business.printed_as || copy.chit_id };
  markLockMove(base, movedDay, typedDay, setting); /* WALK W W-F-02: a day in a locked month the engine moves on (a rail bill's send day, no typed billed_at) is said on the entry — "<Month> locked", books-lock-note */
  return { copy, entry, setting, business, purpose, currency, at, date, base };
}
/** the chit kinds that are not a bill of lines: the counter's day summary, money received, a payer's advice, "Mark paid" — else undefined */
function specialChitVerdict(ctx, purpose) {
  const { business, till } = ctx;
  /* the counter's day summary chit → the walk-in day of that counter */
  if (isSummaryChit(purpose, business)) return daySummaryVerdict(business, till);
  /* ⭐ MONEY RECEIVED AT THE COUNTER — its own numbered series, never a bill */
  if (isPaymentReceivedChit(business)) return paymentReceivedVerdict(ctx);
  if (business.kind === 'payment_advice' && business.payment_advice) return require('./books-advice-in').verdict(ctx, { ACCEPTED, modeOf, dayOf, paymentReceivedWait }); /* B-F-17: the payer's advice of a payment to me */
  /* ⭐ "MARK PAID" ON A CHIT (POST /chits/:id/payment → business_json.payment) — the books record it through recordPayment, the one path */
  if (isMarkPaidChit(business)) return markPaidVerdict(ctx);
}
/** a bill of lines: the receipt/invoice family — note verdicts, the counter bill, the invoice; nothing when none fits */
function invoiceFamilyVerdict(ctx, purpose) {
  const { entry, currency, business, till } = ctx;
  const invoice = entry.invoice;
  if (!invoice) return { kind: 'none' };
  const byRate = byRateOf(invoice, currency);
  const unposted = noLinesOrHeadsWait(ctx, invoice, byRate);
  if (unposted) return unposted;
  const counterBill = !!(till && business.bill_no);

  if (NOTE_VERDICT[purpose]) return NOTE_VERDICT[purpose](ctx, byRate);

  /* ⭐ the CUSTOMER's copy of a counter bill reads 'invoice' + counter_bill (routes/chits.js billCopyFor) — still a counter
     bill: its payments at the counter are what was paid, so it takes this branch, never the invoice one (paid {}) */
  if (counterBill && isCounterBillPurpose(purpose, business)) return counterBillVerdict(ctx, invoice, byRate);

  if (purpose === 'invoice') return invoiceVerdict(ctx, invoice, byRate);
  return { kind: 'none' };
}
/**
 * classify({ chit, entry, setting, status?, disputed? }) → { kind: 'none' | 'walkin' | 'day' | 'post' | 'queue', event?, why?, counter?, day? }
 *   chit:     the copy (purpose, business_json, chit_id, created_at, currency_code, sender_entity_id, current_status)
 *   entry:    tax-copy entryFor(copy, me) — { sells, direction, invoice, seller, buyer, me }
 *   status:   my copy's chit status (default chit.current_status) — the buyer's acceptance (buyerGate)
 *   disputed: an open dispute on the chit (postChit reads it)
 * A purchase the buyer accepted comes back with `supplier_check: true`: postChit posts it only when the seller is on the
 * buyer's supplier list (never added automatically — Athi, 2026-10-01).
 */
function classify(input) {
  const { copy, entry, setting, business, purpose, currency, at, date, base } = classifyFrame(input);
  const held = stopBeforeRules(input, copy, business, base); /* ACC-223: a cancelled / rejected copy never posts, whatever the purpose; then the money hold */
  if (held) return held;
  const till = business.till && business.till.id ? String(business.till.id) : null;

  const ctx = { input, copy, entry, setting, business, currency, base, date, till, at };

  const special = specialChitVerdict(ctx, purpose);
  if (special) return special;
  return datedChitVerdict(ctx, purpose) || invoiceFamilyVerdict(ctx, purpose);
}
/** the chits that post on their own day: no usable day waits; an expense, an income, a counter receipt — else undefined (a bill of lines follows) */
function datedChitVerdict(ctx, purpose) {
  const { input, copy, entry, setting, business, currency, base, date, till } = ctx;
  /* every event below carries the chit's own day — without one nothing can be posted (and nothing is guessed) */
  if (!date && needsDate(purpose, till, business, copy)) return { kind: 'queue', why: 'The chit has no usable date.' };
  if (purpose === 'expense') return expenseVerdict(ctx);
  if (purpose === 'income') return incomeVerdict(ctx);
  /* ⭐ F10: my counter receipt with their bill no. and total IS their bill (receiptBill); a goods receipt without it posts nothing */
  if (purpose === 'receipt') return capturedOf(copy) ? receiptBill(input, copy, entry, setting, business, base, currency) : { kind: 'none' };
}

const { TODOS, todoFields, waitingRow } = require('./books-waiting-row'); /* the waiting row as the screens read it */

/* ═══ the hooks ═════════════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * park it, with the reason — or say loudly that even that failed.
 * ⭐ STD1: the row says WHAT IT ASKS as data — `todo` 'accept' · 'add_supplier' · 'record' (the job's own, else 'record'), and for
 * add_supplier the typed supplier `name` (+ candidates). Every count and every screen reads these; none reads the sentence.
 */
async function park(entity, waitingJob, reason, chit_id, source_ref) {
  const event = Object.assign({}, waitingJob, { todo: TODOS.indexOf(waitingJob && waitingJob.todo) >= 0 ? waitingJob.todo : 'record' });
  if (event.todo !== 'add_supplier') {
    delete event.name;
    delete event.candidates;
  }
  try {
    await withEntity(entity, (db) => booksStore.queue(db, entity, { source_chit_id: chit_id || null, source_ref: source_ref || null, event, why: reason }));
  } catch (e) {
    swallowed('outbox_lost');
    loggerOf().warn('books.outbox-failed', { entity_id: entity, chit_id, why: reason, error: String(e && e.message) });
    return;
  }
  loggerOf().warn('books.queued', { entity_id: entity, chit_id, why: reason });
}

/**
 * ⭐ recordChitPayment(db, entity, p, o) — the hook's ONE call into books.recordPayment for a payment a CHIT carries (the
 * counter's money chit; "Mark paid" on a chit), on the caller's handle — so a route's mark and the books' record are one
 * transaction. `p.against_chit` (the door's shape) names the bill it was paid against: when the books hold that bill open, the
 * allocation goes in the same call (never more than is left — the rest is an advance); a bill not posted yet (an order, a bill
 * still waiting) records on account, and propose/confirm settles it later. `o.warn` = the duplicate rule as the books route asks
 * it (W1 only when allocating; W3/W4 always) — the counter never asks (a walk-in's payment has nothing "owed").
 */
async function recordChitPayment(db, entity, payment, options) {
  const recorded = Object.assign({ by: options && options.by }, payment);
  delete recorded.against_chit;
  delete recorded.quoted_minor;
  if (payment.against_chit && payment.mode !== 'cheque') {
    const prop = await booksLib.proposeFor(db, entity, { party: payment.party_id, direction: payment.direction, amount_minor: payment.amount_minor, currency: payment.currency });
    const billRow = prop.outstanding && prop.outstanding.by_ref ? prop.outstanding.by_ref[String(payment.against_chit)] : null;
    /* the bill the books hold (open or already settled): the allocation names it, so W1/W2 measure against THIS bill — a settled bill is an
       allocation of 0: nothing to settle, and W1 asks "nothing is owed" before ₹500 becomes a silent advance (critic on FIN-53, points 1 and 2) */
    if (billRow && billRow.kind === 'bill')
      recorded.allocations = [{ against_ref: String(payment.against_chit), amount_minor: Math.min(payment.amount_minor, Math.max(0, billRow.outstanding_minor)) }];
    /* paid against THIS chit, which the books do not hold yet (an order): an advance on purpose — not an offer to settle the party's other bills (W2 stays silent) */
    else recorded.allocate = 'none';
  }
  if (options && options.warn) recorded.warn = options.warn;
  return booksLib.recordPayment(db, entity, recorded);
}
/** the door's refusals BEFORE a wait (FIN-52 a press for nothing, ledger on or off · FIN-55 a party on neither list, when the ledger is on): a wait is only for what a retry can post later */
async function refuseBeforeWait(db, entity, verdict, ledgerOn) {
  if (verdict.kind !== 'queue') return;
  if (verdict.refuse) throw booksLib.refuse(verdict.why);
  if (ledgerOn && verdict.party) await booksLib.partyOnList(db, entity, verdict.party);
}
/**
 * the ledger OFF: nothing is owed in any book, so "more than is owed" is read against the chit's QUOTE — through the same W2 helper and
 * the same acknowledgement rule as the ledger's gate (critic on FIN-53 re-review, point 1: one rule, no second calculation). THROWS
 * ALREADY_PAID (409) when the press is above the quote and the figure is not acknowledged; the route marks nothing.
 */
async function askAgainstQuote(verdict, options) {
  if (verdict.kind !== 'payment') return;
  const press = verdict.payment;
  if (!(press.quoted_minor > 0) || press.amount_minor <= press.quoted_minor) return;
  const warning = booksLib.excessWarning(press.amount_minor, press.quoted_minor, press.currency, press.direction, (options && options.name) || 'this party');
  if (booksLib.acknowledged(warning, booksLib.acknowledgements(options && options.acknowledge))) return;
  const words = booksLib.warningWords([warning], { direction: press.direction, amount_minor: press.amount_minor }, press.currency);
  throw Object.assign(new Error(words), { code: 'ALREADY_PAID', status: 409, warnings: [warning], title: booksLib.warningTitle([warning]), direction: press.direction });
}
/**
 * the facts of a Mark-paid press, refused before any wait — with the ledger OFF too: a mark for ₹0 is wrong on any copy (finance, critic on
 * #504 point 3); the stranger rule is the LEDGER's rule, so with the ledger off a rail party not on my list may still be marked paid (the mark
 * is a note then, nothing is recorded). → { ledger (the setting, null when off), verdict (classify's answer) }
 */
async function markPaidFacts(db, entity, copy) {
  const ledger = await isOn(entity, db);
  const entry = await require('./tax-copy').entryFor(copy, entity);
  const verdict = classify({ chit: copy, entry, setting: ledger || {} });
  await refuseBeforeWait(db, entity, verdict, !!ledger);
  return { ledger, verdict };
}
/**
 * ⭐⭐ chitPaid(db, entity, copy, options) — THE DOOR (POST /chits/:id/payment; drift D1). `copy` is MY copy of the chit, already
 * carrying business_json.payment; classify names the party, the amount and the day; recordChitPayment records it on the
 * CALLER's handle (the route's mark and the books' record commit together or not at all). Answers, for the ledger's own state:
 *   { off: true }        no ledger — the copy still says paid, as the counter's money chit does
 *   { queued, why }      nobody the shop knows, no amount, a tender with no ledger — the route parks it after its commit, named;
 *                        the retry posts it through postChit, the SAME classify
 *   recordPayment's answer, + `outcome` (the words) — the replay of a chit already recorded says duplicate: true
 * THROWS what a person must answer: ALREADY_PAID (the duplicate rule, 409) and the books' refuse words (422): a press for nothing
 * (FIN-52) and a party on neither list (FIN-55) are refused HERE, before any wait — a wait is for what a retry can post later, and
 * neither of those ever posts; the mark is never written for them.
 */
async function chitPaid(db, entity, copy, options) {
  const { ledger: setting, verdict: verdict } = await markPaidFacts(db, entity, copy);
  if (!setting) {
    await askAgainstQuote(verdict, options);
    return { off: true };
  }
  if (verdict.kind === 'queue') return { queued: true, why: verdict.why };
  if (verdict.kind !== 'payment') return { none: true };
  const name = (options && options.name) || undefined;
  const rec = await recordChitPayment(db, entity, verdict.payment, { by: options && options.by, warn: { acknowledge: (options && options.acknowledge) || [], country: setting.country, name } });
  if (!rec.payment.duplicate) rec.outcome = await booksLib.paymentOutcome(db, entity, verdict.payment, rec.payment.payment_id, rec.allocation, name);
  return rec;
}

/** a bill the supplier SENT me for the order this receipt is against (the receipt names their bill chit itself, or my order that it names as order.from) → { chit_id, no } | null */
async function theirInvoiceOf(db, entity, business) {
  const on = business.against && business.against.chit_id ? String(business.against.chit_id) : null;
  if (on) {
    const lookup = await db.query(
      `SELECT chit_id, COALESCE(business_json->>'bill_no', business_json->>'invoice_no', business_json->>'doc_no', manual_subject) AS no FROM chit_header
        WHERE entity_id = $1 AND purpose = 'invoice' AND sender_entity_id IS DISTINCT FROM $1
          AND (chit_id::text = $2 OR business_json->'order'->>'from' = $2) LIMIT 1`,
      [entity, on]
    );
    if (lookup.rows[0]) return { chit_id: String(lookup.rows[0].chit_id), no: lookup.rows[0].no || null };
  }
  return null;
}
/**
 * F10 · receiptFacts(db, entity, bj) → { party, theirInvoice } for my receipt of their bill, on the caller's handle:
 *   party         the supplier: the id the counter picked, else the ONE supplier on my list whose name is the name typed at the door
 *                 (case and spaces aside) — two of the same name is nobody, as at the counter (custKnown)
 *   theirInvoice  a bill the supplier SENT me for the same order — the receipt was against their bill chit itself, or against my order
 *                 that their counter bill names (business_json.order.from, lib/open-orders MARKS_SQL) — { chit_id, no }, else null
 */
async function receiptFacts(db, entity, business, copy) {
  /* OPS-81: the OTHER door of the same question — a received invoice asks whether my receipt already booked their bill */
  if (copy && !require('./tax-copy').capturedBill(copy, entity)) return { party: null, theirInvoice: null, candidates: [], theirReceipt: await bookedReceiptOf(db, entity, copy) };
  const out = { party: require('./tax-copy').capturedPartyId(business), theirInvoice: null, candidates: [] };
  const name = String((business.party && business.party.name) || '').trim();
  if (!out.party && name && name !== 'Not named') {
    /**
     * ⭐ STD1: ONE resolver (books-store supplierByName — bill-use.linkParty calls the same): exactly one by name or nickname is the party;
     * otherwise the shop's NEAR matches (FX-F10W), so "Sri Ganesh" is asked "Is this Sri Ganesh Provisions (P-00001)?" before a second
     * party is added beside it. ≤ 3, names + party_no only — the link is made by PUT /chits/:id/use { party }, which resolves it again.
     */
    const found = await booksStore.supplierByName(db, entity, { name });
    if (found.one) out.party = found.one.party_id;
    else out.candidates = found.near;
  }
  out.theirInvoice = await theirInvoiceOf(db, entity, business);
  return out;
}

/** the sentence a booked receipt answers a later invoice with — it names the receipt, their bill number and the first entry */
function receiptBookedWords(receipt) {
  return 'Receipt ' + (receipt.no || receipt.chit_id) + ' already booked their bill (entry ' + receipt.entry_no + ') — this invoice is the paper, not a second payable.';
}
/** a supplier invoice sent TO me (a copy I did not send) */
const isInvoiceReceived = (copy, entity) => String(copy.purpose || '') === 'invoice' && String(copy.sender_entity_id) !== String(entity);
const { billNoOf } = require('./bill-no'); /* the one reader of a bill's number (bill_no, printed_as, invoice_no, doc_no) */
/**
 * OPS-81 · is this invoice the bill a booked receipt already holds? → 'yes' | 'no' | 'doubt'. Both numbered: the numbers decide (two PARTIAL bills on one order are
 * two bills). A number missing on either side: the same bill only when the totals are known and equal (the engine total, counter-bill pickOf, against their_bill.total);
 * otherwise it posts, and 'doubt' says so in the posting's words — an unknown total is never equal, so a bill is never silently swallowed.
 */
function sameBillWords(invoiceNo, receiptNo, invoiceTotal, receiptTotal) {
  if (invoiceNo && receiptNo) return invoiceNo === receiptNo ? 'yes' : 'no';
  return invoiceTotal > 0 && receiptTotal > 0 && invoiceTotal === receiptTotal ? 'yes' : 'doubt';
}
/**
 * OPS-81 · bookedReceiptOf(db, entity, copy) → { chit_id, no, entry_id, entry_no } | null — MY receipt of their bill for the same order that the
 * books already hold (an entry under its own source_ref chit:<id> that nothing has reversed). Two PARTIAL bills naming one order are two bills: when both papers carry a number and the numbers differ, it is not the same bill. The mirror of receiptFacts' theirInvoice: that one
 * stops the receipt when their invoice came first, this one stops the invoice when the receipt came first. Only a received invoice asks.
 */
async function bookedReceiptOf(db, entity, copy) {
  const business = copy.business_json || {};
  const ids = [String(copy.chit_id), business.order && business.order.from ? String(business.order.from) : null].filter(Boolean);
  const receipts = await booksStore.receiptBillsAgainst(db, entity, ids);
  const theirs = quotedOf(copy);
  let doubt = null;
  for (const row of receipts) {
    const same = sameBillWords(billNoOf(business), billNoOf({ bill_no: row.no }), theirs, Number(row.total));
    if (same === 'yes') return { chit_id: String(row.chit_id), no: row.no || null, entry_id: row.entry_id, entry_no: row.entry_no };
    if (same === 'doubt') doubt = doubt || { doubt: 'Receipt ' + (row.no || row.chit_id) + ' booked a bill for this order; this invoice has no bill number to match it and a different total, so it posts as its own bill — check it is not a duplicate.' };
  }
  return doubt;
}
/** is this a counter bill I bought, accepted, and not mine to post yet — i.e. does its use (resale · asset · expense) need asking? */
function asksUse(copy, entity, businessJson, mine) {
  const taxCopy = require('./tax-copy');
  if (mine) return false;
  return (taxCopy.counterIssued(businessJson) || isInvoiceReceived(copy, entity)) && taxCopy.billReceived(copy, entity) && ACCEPTED.test(String(copy.current_status || ''));
}

/** the bill's use (resale · asset · expense) for a counter bill I bought — asked only once it is mine to post; a catalogue that cannot be read parks the bill, named. → { uses } | { parked } */
async function readUses(entity, chit_id, copy, businessJson, mine, options) {
  if (!asksUse(copy, entity, businessJson, mine)) return { uses: undefined };
  try {
    return { uses: await require('./bill-use').forCopy(entity, copy) };
  } catch (e) {
    const reason = e && e.message ? e.message : String(e);
    const waitingWords = 'Could not read your catalogue to tell what bill ' + (businessJson.bill_no || '') + ' is for (' + reason + ') — it posts on the next try';
    if (!options.retry)
      await park(
        entity,
        { job: 'chit', chit_id, kind: 'purchase', ref: businessJson.bill_no || null, counter: null, waiting: 'use' },
        waitingWords,
        chit_id,
        'chit:' + chit_id
      );
    return { parked: { queued: true, why: waitingWords } };
  }
}

/**
 * ORD-FIX O4 — the refused branch of postChit: a bill the buyer rejected / cancelled that had posted when it was accepted gets its posting reversed first
 * (k.why is reworded to say so). → null to carry on and close the Waiting row, or a queued answer when the reversal failed (the row stays open to retry).
 * ACC-238: the cancel door (takeBackCancelled) calls this SAME function for the entity's own cancelled copy — there is no other reversal path; `said` is passed on to reverseIfPosted.
 */
async function takeBackRefused(entity, chit_id, copy, verdict, by, said) {
  if (!(verdict.kind === 'none' && verdict.done && REFUSED.test(String(copy.current_status || '')))) return null;
  try {
    const undone = await reverseIfPosted(entity, chit_id, verdict.why + ' (it had been posted)', by, said);
    if (undone) verdict.why = verdict.why.replace(' — not posted', ' — its posting was reversed');
    return null;
  } catch (e) {
    cbLog.fellBack('books-hooks postChit: the reversal of a rejected bill failed — left open to try again', e);
    return { queued: true, why: 'This was cancelled or rejected after it posted, and its posting could not be reversed yet — it tries again.' };
  }
}

/**
 * ACC-238 · THE STATUS DOOR'S BOOKS CALL: I cancelled MY copy (sender, a recipient, a self-sale) → whatever the entity posted for it is taken back, through takeBackRefused → reverseIfPosted
 * (the one reversal; postChit reaches the same pair for a retry / the nightly / a post that raced the cancel). Keyed by the ENTITY, never by a copy. Own books only. Said on the 200 as `books`:
 * the reversal ({ ok, reverses, entry_no, posting_date, moved, words }) · { none } nothing was posted · { duplicate } already reversed · { off } books off · { refused } in words (the cancel stands, the row waits).
 */
async function takeBackCancelled(entity, chit_id, by) {
  if (!(await isOn(entity))) return { off: true };
  const said = { done: [] };
  const stuck = await takeBackRefused(entity, chit_id, { current_status: 'cancelled' }, refusedNone({ status: 'cancelled' }), by, said);
  if (stuck) return { refused: stuck.why };
  if (said.done.length) return Object.assign({}, said.done[0], { ok: true, reversed: said.done.length });
  if (said.duplicate && said.found) return alreadyReversed(entity, said.found);
  if (said.duplicate) return { duplicate: true };
  /* the hook finished first: nothing unreversed is left, yet the chit DID post — say its reversal, `none` only when it never posted */
  const posted = await withEntity(entity, (db) => booksStore.entryBySource(db, entity, 'chit:' + chit_id));
  const told = posted && (await alreadyReversed(entity, posted.entry_id));
  return told && told.already ? told : { none: true };
}

/** the tax entry of my copy ({} for the purposes that carry none: expense · income · a summary · money received); a sale by a shop that never stated its registration is marked unknown */
async function entryOf(entity, copy, business, taxCopy) {
  return copy.purpose === 'expense' || copy.purpose === 'income' || business.summary || business.kind === 'payment_received' || business.kind === 'payment_advice'
    ? {}
    : await withRegistration(entity, await taxCopy.entryFor(copy, entity));
}
/** is this copy mine to sell (a sale I issued), as against a bill another shop sent me? */
function isMine(entry, copy) {
  return !!entry.sells && !(entry.me && entry.me.entity_id && copy.sender_entity_id && String(copy.sender_entity_id) !== String(entry.me.entity_id));
}
/** the asset register exists? (b280 is a DRAFT) — asked only for a bill with an asset line; a failed read is "no", so it queues as before */
async function assetRegisterExists(entity, uses) {
  let assets = false;
  if (uses && uses.lines && uses.lines.some((item) => item.use === 'asset'))
    assets = await withEntity(entity, (db) => Assets.exists(db, entity)).catch(cbLog.orElse('books-hooks postChit: the read failed — answered no', false));
  return assets;
}
/** the receipt-of-their-bill facts classify reads (party · theirInvoice · candidates); all undefined when the chit is not such a receipt */
function receiptFields(receiptInfo) {
  return {
    party: receiptInfo ? receiptInfo.party : undefined,
    theirInvoice: receiptInfo ? receiptInfo.theirInvoice : undefined,
    theirReceipt: receiptInfo ? receiptInfo.theirReceipt : undefined,
    candidates: receiptInfo ? receiptInfo.candidates : undefined
  };
}
/** ⭐ F10: my receipt of their bill — which supplier it is, and whether their own invoice for the same order is already here (ONE transaction, two reads; only for a receipt that carries their bill) → the facts, or null */
async function receiptInfoOf(entity, copy, taxCopy) {
  const business = copy.business_json || {};
  if (!(taxCopy.capturedBill(copy, entity) || isInvoiceReceived(copy, entity))) return null;
  const info = await withEntity(entity, (db) => receiptFacts(db, entity, business, copy));
  if (info.party && !taxCopy.capturedPartyId(business)) copy.business_json = Object.assign({}, business, { party: Object.assign({}, business.party, { party_id: info.party }) });
  return info;
}
/** L-F-05: the books' lock date, asked only for a sender-typed day (no counter's till) — null otherwise */
const lockDateFor = (entity, business) => (business.billed_at && !(business.till && business.till.id) ? lockDateOf(entity) : null);
/**
 * MY copy of one chit, read and classified → { copy, business, entry, verdict }, or { early } when there is nothing to classify (no such copy) or the bill's use could not be
 * read (it parks, named). Reads only; the post is postChit's.
 */
async function readAndClassify(entity, chit_id, setting, options) {
  const taxCopy = require('./tax-copy');
  const copy = await taxCopy.copyOf(chit_id, entity);
  if (!copy) return { early: { none: true } };
  const receiptInfo = await receiptInfoOf(entity, copy, taxCopy);
  const business = copy.business_json || {};
  const entry = await entryOf(entity, copy, business, taxCopy);
  /* ⭐ a bill I RECEIVED waits for my acceptance and for any open dispute to settle (buyerGate) — the dispute is read only for a copy that is not mine to sell, so the seller's hot path costs nothing more */
  const mine = isMine(entry, copy);
  const disputed = entry.invoice && !mine ? (await withEntity(entity, (db) => booksStore.openDisputes(db, entity, chit_id))) > 0 : false;
  /* ⭐ WHAT A COUNTER BILL I BOUGHT IS FOR (lib/bill-use) — asked only once it is mine to post (accepted): the buyer's choice, else my own catalogue line by line. A catalogue that cannot be read parks the bill, named — never "all expense". */
  const usesRead = await readUses(entity, chit_id, copy, business, mine, options);
  if (usesRead.parked) return { early: usesRead.parked };
  const uses = usesRead.uses;
  const assets = await assetRegisterExists(entity, uses);
  const lockDate = await lockDateFor(entity, business); /* L-F-05: only a sender-typed day (no counter's till) asks the lock line — the till's hot path costs nothing more */
  const verdict = classify({
    chit: copy,
    entry,
    setting: lockDate ? Object.assign({}, setting, { lock_date: lockDate }) : setting,
    status: copy.current_status,
    disputed,
    uses,
    assets,
    ...receiptFields(receiptInfo)
  });
  const waited = (await originalWait(entity, copy, verdict)) || verdict;
  return { copy, business, entry, verdict: mine ? waited : await withBuyerCredit(entity, waited, entry.buyer && entry.buyer.Country) };
}
/** the events a buyer's own purchase takes input tax on (the engine reads event.input_credit === false: the tax is then part of the cost) */
const CREDIT_EVENTS = ['purchase_bill', 'expense', 'purchase_return'];
/** does a purchase event carry tax a buyer could claim: a by_rate row with any head above 0 (cgst · sgst · igst · cess, or the pack's single head), or reverse-charge tax */
const CLAIMABLE_HEADS = ['cgst', 'sgst', 'igst', 'cess', 'gst', 'vat'];
const carriesClaimableTax = (event) => !!(event && (event.rcm || (event.by_rate || []).some((row) => CLAIMABLE_HEADS.some((head) => Number(row && row[head]) > 0))));
/**
 * ⭐ ACC-355 + DEC-267: A BUYER WHO MAY NOT CLAIM TAX DOES NOT — and one nobody has asked does not yet. A bill I received posts its input tax only when MY shop said it is registered:
 *   · unregistered or composition (country-setup.registrationOfShop, the one answer): each purchase event carries input_credit:false and the engine puts the tax in the cost;
 *   · unknown (nobody said, DEC-267 of 14 Nov, ATO GST Act s 11-5: only a registered acquirer claims): "no input credit until confirmed" — a purchase that carries claimable tax WAITS with the
 *     registration question (the sale side's own words, country-setup.registrationAsk), and posts once the shop answers; a bill with no tax in it posts as before. Never an unasked fact read as yes.
 * ONE rule, here; the engine does the money.
 */
async function withBuyerCredit(entity, verdict, country) {
  if (!verdict || verdict.kind !== 'post') return verdict;
  const answer = await require('./country-setup').registrationOfShop(entity);
  const events = (verdict.events || [verdict.event]).filter((event) => event && CREDIT_EVENTS.includes(event.type));
  const claimable = events.find(carriesClaimableTax);
  if (answer === 'unknown') return claimable ? buyerRegistrationWait(country, claimable) : verdict;
  if (require('./country-setup').inputCreditOf(answer) === false) events.forEach(withoutCredit); /* regular claims; null (a shop before b299) adds nothing */
  return verdict;
}
/** the tax of this purchase event goes into its cost, in place: verdict.event and verdict.events[0] stay the one object */
function withoutCredit(event) {
  event.input_credit = false;
}
/** the purchase waits with the registration question (DEC-267): the shop's country names the tax word, the code is the one the Country setup screen branches on */
function buyerRegistrationWait(country, event) {
  const asked = require('./country-setup').registrationAsk(country);
  return { kind: 'queue', code: asked.code, why: asked.question + ' Until you answer, the tax on purchase ' + ((event && event.ref) || 'this bill') + ' is not claimed, so it waits. Answer it in Settings → Country setup (yes with the number, or no); it posts then.' };
}
/**
 * ⭐ ACC-192: A DEBIT NOTE POSTS AFTER THE INVOICE IT RAISES (PLAN §8.2 item 5) — a note that reaches the books before the original (a late sync, a buyer still to accept the invoice) is queued, named,
 * and the next retry posts it. → a queue verdict, or null (not a debit note · nothing to post · the original's entry exists, under chit:<id> or one of its parts chit:<id>:…).
 */
async function originalWait(entity, copy, verdict) {
  if (verdict.kind !== 'post') return null;
  if (copy.purpose === 'credit_note') return verdict.event && verdict.event.type === 'purchase_return' ? await require('./books-waits').billReturnWait(entity, copy) : await require('./books-waits').saleReturnWait(entity, verdict.event);
  return debitNoteWait(entity, copy);
}
/** a debit note whose original invoice has no entry yet waits for it (a queue verdict); null for any other chit or when the original is posted */
async function debitNoteWait(entity, copy) {
  const against = copy.purpose === 'debit_note' && copy.business_json && copy.business_json.against;
  if (!against || !against.chit_id) return null;
  if (await withEntity(entity, (db) => booksStore.chitPosted(db, entity, against.chit_id))) return null;
  return { kind: 'queue', wait: 'original', why: 'The invoice this debit note raises' + (against.invoice_no ? ' (' + against.invoice_no + ')' : '') + ' is not in the books yet, so the note waits for it and posts after it.' };
}
/** the Waiting row carries what the screen needs to open the chit (waitingRow → source) */
function waitingJobOf(chit_id, business, verdict) {
  return Object.assign(
    verdict.wait || verdict.supplier_check
      ? {
          job: 'chit',
          chit_id,
          kind: 'purchase',
          ref: business.bill_no || business.printed_as || business.invoice_no || (business.their_bill && business.their_bill.no) || null,
          counter: null,
          waiting: verdict.wait || 'supplier'
        }
      : { job: 'chit', chit_id },
    todoFields(verdict)
  );
}
/** several events (a bill partly for use): a duplicate only when EVERY one has posted — ONE read for the rest (postedSources), never one per event */
async function everyEventPosted(entity, verdict, firstDone) {
  if (!firstDone || !(verdict.events && verdict.events.length > 1)) return !!firstDone;
  const rest = verdict.events.slice(1).map((item) => item.source_ref);
  const postedList = await withEntity(entity, (db) => booksStore.postedSources(db, entity, rest));
  return rest.every((item) => (postedList || []).indexOf(item) >= 0);
}
/** a bill already posted: register the assets of any event whose register row failed the first time (idempotent on entry + name) */
async function registerAssetsOf(entity, chit_id, verdict, options) {
  for (const event of verdict.events || [verdict.event])
    if (event && event.asset_register)
      await registerAssets(entity, event, await withEntity(entity, (db) => booksStore.entryBySource(db, entity, event.source_ref)), chit_id, options);
}
/** the seller to offer as a supplier when the bill's party is the seller: { id, name }, else null */
function sellerToList(entry, party) {
  if (!(entry.seller && String(entry.seller.entity_id) === String(party))) return null;
  return { id: String(party), name: sellerNameOf(entry.sells ? null : entry) };
}
/** ⚠️⚠️ THE SELLER MUST BE ON MY SUPPLIER LIST (Athi, 2026-10-01: "it should not be automatic"): the purchase waits, named, and posts on the next retry / nightly sweep once the owner has added them. ACC-401 (27 Nov 2026) SUPERSEDES that for a seller CONNECTED on the rail: listed here at the buyer's accept, from the invoice (supplier-list addAtAccept), then it posts at once; a retry, a sender not on the rail and a removed supplier still wait. (A duplicate already posted is answered by postEntry first.) */
async function supplierCheck(entity, chit_id, facts, options) {
  const { verdict, entry, waitingJob, copy } = facts;
  const nestedDone = await withEntity(entity, (db) => booksStore.entryBySource(db, entity, verdict.event.source_ref));
  if (await everyEventPosted(entity, verdict, nestedDone)) {
    /* a register row that failed on the first try is made now — idempotent on (entry, name) */
    await registerAssetsOf(entity, chit_id, verdict, options);
    return { ok: true, duplicate: true, entry_id: nestedDone.entry_id, entry_no: nestedDone.entry_no };
  }
  if (!options.retry) await require('./supplier-list').addAtAccept(entity, chit_id, { entry, copy, party: verdict.event.party }, options.by);
  const on = await withEntity(entity, (db) => booksStore.partyOn(db, entity, verdict.event.party));
  if (!on || !on.supplier) {
    const named = require('./books-waits').supplierWords(entry);
    /* AE-F-19: the row carries WHO to list — the seller's own key and name, as data — so the bill sheet offers "Add <seller> as supplier and post" (POST /suppliers for_bill) */
    const seller = sellerToList(entry, verdict.event.party);
    if (!options.retry) await park(entity, seller ? Object.assign({}, waitingJob, { supplier: seller }) : waitingJob, named, chit_id, 'chit:' + chit_id);
    return { queued: true, why: named };
  }
  return null;
}
/** a day summary chit: post its counter's walk-in day, and close the chit once the day is in the books */
async function postDayChit(entity, chit_id, verdict, setting, options) {
  const dayResult = await postDay(entity, verdict.counter, verdict.day, { setting: setting, retry: options.retry, by: options.by });
  /* the day summary chit is done once its day is in the books (posted, already posted, or nothing to post) */
  if (posted(dayResult)) await closeDone(entity, [chit_id], 'The day is posted — done');
  /* M-F-04: a credit note waited for a sale this day just posted (wait "original") — it posts now, not at the nightly sweep; a failure here never fails the day */
  if (posted(dayResult) && !options.retry) await retryOutbox(entity, 100).catch((e) => loggerOf().warn('books.day-retry-failed', { entity_id: entity, error: String(e && e.message) }));
  return dayResult;
}
/** a payment verdict: recorded through the one path; a failure parks it (a retry throws it back) */
async function postPaymentChit(entity, chit_id, verdict, options) {
  try {
    return await withEntity(entity, (db) => recordChitPayment(db, entity, verdict.payment, { by: options.by }));
  } catch (e) {
    if (options.retry) throw e;
    await park(entity, { job: 'chit', chit_id }, String((e && e.message) || e), chit_id, 'chit:' + chit_id);
    return { queued: true, why: String((e && e.message) || e) };
  }
}
/**
 * a walk-in bill whose day is ALREADY posted and does not NAME it is a late bill: its own catch-up entry for that
 * day, never a rewrite of the day (SPEC-books v1, the late-bill rule).
 * ⚠️⚠️ "LATE" IS DECIDED BY THE DAY'S OWN LIST (critic M7), not by comparing times: a bill in flight when the day was
 *   read has an EARLIER created_at and was still not in the read — it answered "waiting: day close" for ever.
 *   (An entry with no list — none is written any more — falls back to the old comparison.)
 */
async function postWalkinChit(entity, chit_id, facts, options) {
  const { verdict, copy, setting } = facts;
  const dayEntry = await withEntity(entity, (db) => booksStore.entryBySource(db, entity, 'walkin:' + verdict.counter + ':' + verdict.day));
  if (!dayEntry) return waitsForDayClose(entity, chit_id, verdict);
  const covered = Array.isArray(dayEntry.source_chit_ids)
    ? dayEntry.source_chit_ids.map(String).indexOf(String(chit_id)) >= 0
    : new Date(dayEntry.created_at) >= new Date(copy.created_at);
  if (covered) {
    await closeDone(entity, [chit_id], 'Posted in the day summary — done');
    return { ok: true, covered: true, entry_no: dayEntry.entry_no };
  }
  const lateEvent = Object.assign(engines.posting().daySummary([verdict.bill], { ref: 'late ' + chit_id, date: verdict.day, counter: verdict.counter }, { pack: booksPack(setting) }), {
    source_ref: 'walkin-late:' + chit_id,
    source_chit_id: chit_id,
    counter: verdict.counter,
    by: options.by,
    narration: 'A walk-in bill that arrived after its day was posted'
  });
  const late = await postOrPark(entity, lateEvent, { job: 'chit', chit_id }, options);
  if (posted(late)) await closeDone(entity, [chit_id], 'Posted as a late walk-in — done');
  return late;
}
/** a return that names the bill it is against (and the party) finds that sale and carries its id as against_ref */
async function findSaleOfReturn(entity, event) {
  if (event.type === 'return' && (event.against_bill || event.against_chit) && event.party) {
    const saleId = await require('./books-waits').saleOfBill(entity, event);
    if (saleId) event.against_ref = saleId;
  }
}
/** several events of one bill, each through the one writer in turn */
async function postEventsInTurn(entity, chit_id, verdict, options) {
  /* ⭐ in turn, each through the one writer (idempotent on its own source); the first failure parks the bill and
     stops — a retry finds what posted as duplicates and posts the rest */
  const nestedPosted = [];
  for (const event of verdict.events) {
    const outcome = await postOrPark(entity, Object.assign(event, { by: options.by }), { job: 'chit', chit_id }, options);
    await registerAssets(entity, event, outcome, chit_id, options);
    nestedPosted.push(Object.assign({ type: event.type, source_ref: event.source_ref }, outcome));
    if (outcome && outcome.queued) return Object.assign({ queued: true, why: outcome.why }, { posted: nestedPosted });
  }
  if (verdict.supplier_check) await closeDone(entity, [chit_id], 'Accepted — posted to the books');
  return Object.assign({ ok: true }, nestedPosted[0], { posted: nestedPosted });
}
/** the bill's events, each through the one writer: a return finds the bill it is against; several events post in turn; the acceptance closes the Waiting row */
async function postEvents(entity, chit_id, verdict, options) {
  await findSaleOfReturn(entity, verdict.event);
  const returnedBill = verdict.event.type === 'return' ? verdict.event.against_bill : null;
  delete verdict.event.against_bill;
  delete verdict.event.against_chit;
  if (verdict.events && verdict.events.length > 1) return postEventsInTurn(entity, chit_id, verdict, options);
  const done = await postOrPark(entity, Object.assign(verdict.event, { by: options.by }), { job: 'chit', chit_id }, options);
  await registerAssets(entity, verdict.event, done, chit_id, options);
  /* AO-F-05: a return takes back the points its bill earned (lib/reward-store, pro rata); a failure here never fails the books - the note is already posted */
  if (returnedBill && posted(done)) await require('./reward-store').takeBackOnReturn(entity, chit_id, returnedBill, (e, work) => withEntity(e, work)).catch((e) => loggerOf().warn('books.reward-takeback-failed', { entity_id: entity, chit_id, error: String(e && e.message) }));
  if (verdict.event.type === 'walkin_day' && posted(done)) await closeDone(entity, [chit_id], 'Posted as a walk-in entry — done');
  /* FX-F10W2: the acceptance that posted a bill I received closes its own Waiting row (no retry needed) */
  else if (verdict.supplier_check && posted(done)) await closeDone(entity, [chit_id], 'Accepted — posted to the books');
  return done;
}
/** a verdict of "nothing to post": their invoice is the bill (closed with the sentence that says why), a summary chit (filed), or just none */
async function settleNone(entity, chit_id, verdict, copy) {
  if (verdict.done) {
    await closeDone(entity, [chit_id], verdict.why);
    return { none: true, why: verdict.why };
  }
  /* a week / month summary chit is the record itself — nothing to post, nothing left to wait for */
  if (purpose0(copy) === 'general' && copy.business_json && typeof copy.business_json.summary === 'object') await closeDone(entity, [chit_id], 'A summary — filed');
  return { none: true };
}
/** a verdict that posts: the day, the payment, the walk-in bill, or the entry's events */
async function postByKind(entity, chit_id, { verdict, copy, setting }, options) {
  if (verdict.kind === 'day') return await postDayChit(entity, chit_id, verdict, setting, options);
  if (verdict.kind === 'payment') return await postPaymentChit(entity, chit_id, verdict, options);
  if (verdict.kind === 'walkin') return await postWalkinChit(entity, chit_id, { verdict, copy, setting }, options);
  return await postEvents(entity, chit_id, verdict, options);
}
/** one chit, read as MY copy and classified; returns what happened (never throws) */
async function postChit(entity, chit_id, opt) {
  const options = opt || {};
  const setting = options.setting || (await isOn(entity));
  if (!setting) return { off: true };
  try {
    const read = await readAndClassify(entity, chit_id, setting, options);
    if (read.early) return read.early;
    return await postRead(entity, chit_id, { read, setting }, options);
  } catch (e) {
    return await parkFailedPost(entity, chit_id, e, options);
  }
}
/** a post that threw: parked as it failed (not on a retry), answered as queued with the words */
async function parkFailedPost(entity, chit_id, failure, options) {
  const words = String((failure && failure.message) || failure);
  if (!options.retry) await park(entity, { job: 'chit', chit_id }, words, chit_id, 'chit:' + chit_id);
  return { queued: true, why: words };
}
/** postChit's read chit, acted on by its verdict: taken back, nothing to post, waiting (parked), or posted */
async function postRead(entity, chit_id, { read, setting }, options) {
  const { copy, business, entry, verdict } = read;
  /* F10: their invoice is the bill — the receipt is the goods record, done, with the sentence that says why (the ONE status writer) */
  const stuck = await takeBackRefused(entity, chit_id, copy, verdict, options.by);
  if (stuck) return stuck;
  if (verdict.kind === 'none') return await settleNone(entity, chit_id, verdict, copy);
  const waitingJob = waitingJobOf(chit_id, business, verdict);
  /* a retry hands back what the wait asks (todo · name · candidates) too: the outbox row's event follows the bill (retryOutbox → outboxDone) */
  if (verdict.kind === 'queue') {
    if (!options.retry) await parkAndTell(entity, waitingJob, verdict, chit_id, copy);
    return Object.assign({ queued: true, why: verdict.why, wait: waitingJob.waiting || null }, todoFields(waitingJob));
  }
  if (verdict.supplier_check && verdict.event && verdict.event.party) {
    const refused = await supplierCheck(entity, chit_id, { verdict, entry, waitingJob, copy }, options);
    if (refused) return refused;
  }
  return await postByKind(entity, chit_id, { verdict, copy, setting }, options);
}
/**
 * ⭐ THE REGISTER ROW FOLLOWS THE POSTED PURCHASE (year-book §9 gap 4): once an asset purchase has an entry (or answers a duplicate of one),
 * each of its assets is added to the register — idempotent on (entry, name), so a retry makes no second row. A failure here never fails
 * the bill (the books are right; the entry exists): it is logged, and the next retry of the chit makes the row.
 */
async function registerAssets(entity, event, postedEntry, chit_id, options) {
  if (!event || !Array.isArray(event.asset_register) || !postedEntry || !postedEntry.entry_id) return;
  try {
    const currency = event.currency || null;
    await withEntity(entity, async (db) => {
      for (const assetRow of event.asset_register) {
        await Assets.add(db, entity, {
          name: assetRow.name,
          asset_class: event.asset_class,
          cost_minor: MONEY.toMinor(assetRow.cost, currency), /* the one rounder (GF-MONEY F5): no float multiply */
          currency: currency,
          put_to_use: event.put_to_use,
          source_entry_id: postedEntry.entry_id,
          source_chit_id: chit_id,
          by: options && options.by
        });
      }
    });
  } catch (e) {
    loggerOf().warn('books.asset-register-failed', { entity_id: entity, chit_id, error: String(e && e.message) });
  }
}
/** post one event through the one writer; a failure parks it, named (a retry throws it back instead) */
async function postOrPark(entity, event, waitingJob, options) {
  try {
    const result = await booksLib.postEntry(null, entity, event);
    return result;
  } catch (e) {
    if (!options.retry) await park(entity, waitingJob, String((e && e.message) || e), event.source_chit_id, event.source_ref);
    if (options.retry) throw e;
    return { queued: true, why: String((e && e.message) || e) };
  }
}

/* W2-RAIL R2: the status words are the ONE table (lib/rail-actions OPEN_STATES, read off the rail's transitions) — never spelled here */
const { OPEN_STATES } = require('./rail-actions');
const mover = { fn: null };
/**
 * ⭐ THE END OF A COUNTER'S OWN CHIT (Athi, 2026-10-09: "stuck ideally zero"). The till sends every counter sale — and every day / week /
 * month summary — as a chit to its OWN shop. Nobody can answer it, so it sat open until overdue_days and Home called it stuck. The sale
 * is DONE when the books hold it: covered by the walk-in day entry (or its own walk-in entry, or the late catch-up). A summary chit is
 * done when its day is posted (a week / month one has no entry: it is the record). Done = the shop's own received copy moves to
 * 'completed' through moveStatus — the ONE status writer PUT /chits/:id/status runs, never a second path.
 * Only a copy that is still OPEN and was SENT BY THIS SHOP moves: a cancelled or rejected one is never revived, and a chit from anyone
 * else is not ours to close. Never throws (a failed close leaves it open, logged — the next retry / nightly sweep tries again).
 * ids → how many moved. `H._mover` lets a test stand in for the route's moveStatus.
 */
async function closeDone(entity, ids, note) {
  const list = Array.from(new Set((ids || []).filter(Boolean).map(String)));
  if (!list.length) return 0;
  let moved = 0;
  /* ⭐ FX-F10W2: THE CHIT'S OWN WAITING ROW CLOSES IN THE SAME PATH — accepted and posted, rejected, their invoice is the bill — with the
     sentence that says why (books-store outboxClose, one statement). Before, only "Try again" or the nightly retry closed it. */
  try {
    await withEntity(entity, (db) => booksStore.outboxClose(db, entity, list, note || 'Posted to the books — done'));
  } catch (e) {
    loggerOf().warn('books.outbox-close-failed', { entity_id: entity, ids: list, error: String(e && e.message) });
  }
  try {
    const unfinished = await withEntity(entity, (db) =>
      db.query(
        `SELECT cs.chit_id FROM chit_status cs JOIN chit_header h ON h.chit_id = cs.chit_id AND h.entity_id = cs.entity_id
        WHERE cs.entity_id = $1 AND cs.direction = 'received' AND h.sender_entity_id = $1
          AND cs.chit_id = ANY($2::uuid[]) AND cs.current_status = ANY($3::text[])`,
        [entity, list, OPEN_STATES]
      )
    );
    for (const x of unfinished.rows) if (await completeChit(entity, x.chit_id, note)) moved++;
  } catch (e) {
    loggerOf().warn('books.close-read-failed', { entity_id: entity, error: String(e && e.message) });
  }
  return moved;
}
/** closeDone's one move: the books complete a chit they posted; true when it moved, a failure is logged and counts as not moved */
async function completeChit(entity, chitId, note) {
  const moveChit = mover.fn || require('./chit-move').moveStatus;
  try {
    const res = await moveChit(entity, chitId, 'completed', { id: entity, name: 'The books' }, note || 'Posted to the books — done', {
      level: 'editor',
      holder: null
    });
    return !!(res && res.moved !== false && (res.code === undefined || res.code === 200));
  } catch (e) {
    loggerOf().warn('books.close-failed', { entity_id: entity, chit_id: chitId, error: String(e && e.message) });
    return false;
  }
}
/** the walk-in post's outcome counts as posted when it was not parked */
const posted = (outcome) => !!outcome && !outcome.queued && !outcome.off && !outcome.waiting;

/** a walk-in bill whose day is not in the books yet: LOGGED (ACC-199 — it was silent), answered as waiting; the to-do row says it to the owner (waitingWalkIns) */
function waitsForDayClose(entity, chit_id, walkin) {
  loggerOf().info('books.walkin-waiting-day-close', { entity_id: entity, chit_id, counter: walkin.counter, day: walkin.day });
  return { waiting: 'day close' };
}
/**
 * dayFold(entity, counter, day, s) → { take: [{ id, bill }], skipped } — the ONE read of what a counter's walk-in day holds: the counter's bills of the shop's day,
 * each classified, those that already posted on their own left out. postDay posts exactly these; waitingWalkIns (the to-do) counts exactly these.
 */
async function dayFold(entity, counter, shopDay, setting) {
  const bounds = dayBounds(shopDay, setting); /* the shop's zone — M210 */
  const rows = await withEntity(entity, (db) => booksStore.counterBills(db, entity, counter, bounds.from, bounds.to));
  const taxCopy = require('./tax-copy');
  const found = [],
    skipped = [];
  for (const bill of rows) {
    const verdict = classify({ chit: bill, entry: await taxCopy.entryFor(bill, entity), setting: Object.assign({}, setting, { walkin_grain: 'day' }) });
    if (verdict.kind === 'walkin') found.push({ id: String(bill.chit_id), bill: verdict.bill });
    else if (verdict.kind === 'queue') skipped.push(verdict.why);
  }
  /* a bill that already posted on its own (the grain was "bill" when it was saved, or it came late) never rides the day too */
  const postedOwn = found.length
    ? await withEntity(entity, (db) =>
        booksStore.postedSources(
          db,
          entity,
          found.reduce((total, item) => total.concat(['bill:' + item.id, 'walkin-late:' + item.id]), [])
        )
      )
    : [];
  const take = found.filter((item) => postedOwn.indexOf('bill:' + item.id) < 0 && postedOwn.indexOf('walkin-late:' + item.id) < 0);
  return { take, skipped };
}

/**
 * waitingWalkIns(entity, setting, today) → { bills, amount, currency, days: [{ counter, day, bills }] } | null — the cash walk-in bills still waiting for a day close
 * (ACC-199): the shop's TODAY, each counter whose day is NOT yet in the books (an earlier day is the nightly sweep's, books-nightly step 2). Read through dayFold and
 * the engine's daySummary, so the sum is the one the day close would post (modes.cash), in the shop's own currency. null = nothing waits (or grain "bill").
 */
async function waitingWalkIns(entity, setting, today) {
  if (!setting || setting.walkin_grain === 'bill') return null;
  const waiting = [],
    days = [];
  const shopDay = today,
    bounds = dayBounds(shopDay, setting);
  const counters = await withEntity(entity, (db) => booksStore.countersBilling(db, entity, bounds.from, bounds.to));
  for (const counter of counters) {
    if (await withEntity(entity, (db) => booksStore.entryBySource(db, entity, 'walkin:' + counter + ':' + shopDay))) continue;
    const { take } = await dayFold(entity, counter, shopDay, setting);
    const cash = take.filter((item) => Number((item.bill.pay || {}).cash) > 0);
    if (!cash.length) continue;
    cash.forEach((item) => waiting.push(item.bill));
    days.push({ counter, day: shopDay, bills: cash.length });
  }
  if (!waiting.length) return null;
  /* ONE fold over all of them: the engine adds, this file never does */
  const sum = engines.posting().daySummary(waiting, { ref: 'waiting cash', date: today }, { pack: booksPack(setting) });
  return { bills: waiting.length, amount: sum.modes.cash, currency: sum.currency, days };
}

/** a day in a LOCKED month waits for the owner (AW-F-02) — not on a forwarded post; null when it may post */
async function dayHeld(entity, { setting, shopDay, event, waitingJob }, options) {
  if (options.forward) return null;
  return await lockedWait.holdDay(entity, setting, shopDay, event.source_ref, waitingJob, options, park);
}
/** the day's one event posted (or parked); the bills it covered are closed when it posted */
async function postDayEvent(entity, { event, waitingJob, take }, options) {
  const dayRes = await postOrPark(entity, event, waitingJob, options);
  if (posted(dayRes))
    await closeDone(
      entity,
      take.map((item) => item.id),
      'Posted in the day summary — done'
    );
  return dayRes;
}
/**
 * ⭐ postDay(entity, counter, day) — the walk-in day of one counter: every walk-in bill it billed that day, summed per
 * mode and per rate by the engine (CBPosting.daySummary), posted once (source_ref walkin:<counter>:<day>).
 */
async function postDay(entity, counter, shopDay, opt) {
  const options = opt || {};
  const setting = options.setting || (await isOn(entity));
  if (!setting) return { off: true };
  const waitingJob = { job: 'day', counter, day: shopDay };
  try {
    /* ⚠️⚠️ GRAIN "bill": every walk-in bill posts as its own entry (bill:<chit>) — the day must not post them again
       (critic M4: one ₹118 cash bill, two entries, Sales ₹200). The nightly job and the day summary both come through here. */
    if (setting.walkin_grain === 'bill') return { ok: true, empty: true, grain: 'bill' };
    const done = await withEntity(entity, (db) => booksStore.entryBySource(db, entity, 'walkin:' + counter + ':' + shopDay));
    if (done) {
      await closeDone(entity, done.source_chit_ids, 'Posted in the day summary — done');
      return { ok: true, duplicate: true, entry_no: done.entry_no };
    }
    const { take, skipped } = await dayFold(entity, counter, shopDay, setting);
    const bills = take.map((item) => item.bill);
    if (!bills.length) return { ok: true, empty: true, skipped };
    /* ⭐ the day NAMES the bills it covers (source_chit_ids) — that list, not a clock, decides what is late (postChit) */
    const event = Object.assign(engines.posting().daySummary(bills, { ref: 'walkin ' + counter + ' ' + shopDay, date: shopDay, counter }, { pack: booksPack(setting) }), {
      source_ref: 'walkin:' + counter + ':' + shopDay,
      source_chit_ids: take.map((item) => item.id),
      counter,
      by: options.by,
      narration: 'Walk-in sales, counter ' + counter + ', ' + shopDay + ' (' + bills.length + ' bills)'
    });
    const held = await dayHeld(entity, { setting, shopDay, event, waitingJob }, options); /* AW-F-02: a day in a LOCKED month waits for the owner's press */
    if (held) return held;
    return await postDayEvent(entity, { event, waitingJob, take }, options);
  } catch (e) {
    return dayFailed(entity, waitingJob, e, options, 'walkin:' + counter + ':' + shopDay);
  }
}
/** a walk-in day that failed: parked on the Waiting list (a retry raises instead, the sweep counts it) and answered as queued with the words */
async function dayFailed(entity, waitingJob, failure, options, sourceRef) {
  if (!options.retry) await park(entity, waitingJob, String((failure && failure.message) || failure), null, sourceRef);
  if (options.retry) throw failure;
  return { queued: true, why: String((failure && failure.message) || failure) };
}

/**
 * ⭐⭐⭐ afterChit(entity, chit_id, by) — called by routes/chits.js AFTER the commit, not awaited. Never rejects.
 */
function afterChit(entity, chit_id, by) {
  return (async () => {
    const setting = await isOn(entity);
    if (!setting) return { off: true };
    return postChit(entity, chit_id, { setting: setting, by });
  })().catch((e) => {
    swallowed('hook_failed');
    loggerOf().warn('books.hook-failed', { entity_id: entity, chit_id, error: String(e && e.message) });
    return { failed: true };
  });
}

/**
 * ⭐ WALK J J-F-07: a supplier ADDED after their bill arrived posts that bill at once. The purchase waits "add them, then this posts" (supplierCheck); before, it stayed parked until the owner
 * pressed Retry or the nightly sweep ran. Called by routes/relationships.js AFTER the list row is committed, not awaited, never rejects; nothing happens when the books are off.
 */
function afterSupplierAdded(entity) {
  return (async () => {
    if (!(await isOn(entity))) return { off: true };
    return retryOutbox(entity, 100);
  })().catch((e) => {
    swallowed('hook_failed');
    loggerOf().warn('books.supplier-added-retry-failed', { entity_id: entity, error: String(e && e.message) });
    return { failed: true };
  });
}

/** one parked job tried again, by its kind: a walk-in day, a bank statement, a chit, a posted event; null for a kind it does not know */
async function retryParkedJob(entity, parkedJob, forward) {
  if (parkedJob.job === 'day') return postDay(entity, parkedJob.counter, parkedJob.day, { retry: true, forward });
  if (parkedJob.job === lockedWait.BANK_JOB) return lockedWait.postStatement(entity, parkedJob, forward);
  if (parkedJob.job === 'chit') return postChit(entity, parkedJob.chit_id, { retry: true });
  if (parkedJob.job === 'event') return booksLib.postEntry(null, entity, parkedJob.event);
  return null;
}
/** the row's event while it still waits: what it asks now (todo), who and which candidates cleared, and the wait itself */
function stillWaitingRowEvent(res) {
  return Object.assign(res && res.wait !== undefined ? { waiting: res.wait } : {}, { name: null, candidates: [] }, todoFields(res));
}
/** one parked row tried again → { ok, failureWords, rowEvent }: what posted, why not, and what the row asks of its owner now */
async function retryOneRow(entity, parkedJob, forward) {
  try {
    const res = await retryParkedJob(entity, parkedJob, forward);
    const ok = !!res && !res.queued && !res.off;
    const failureWords = res && res.queued ? res.why : null;
    /* still waiting: what it asks NOW rides the row (a bill accepted but still unposted moves from accept to what stops it) */
    const rowEvent = ok ? null : stillWaitingRowEvent(res);
    return { ok, failureWords, rowEvent };
  } catch (e) {
    return { ok: false, failureWords: String((e && e.message) || e), rowEvent: { todo: 'record', name: null, candidates: [] } };
  }
}
/** the waiting list, tried again (the nightly job, and POST /api/books/outbox/retry) */
async function retryOutbox(entity, limit, opt) {
  /* STD1: a row parked before `todo` existed is classified ONCE, here, on the server (books-store TODO_SQL) — then every reader reads data */
  const rows = await withEntity(entity, async (db) => {
    await booksStore.backfillTodo(db, entity);
    return booksStore.waiting(db, entity, limit || 50);
  });
  const out = { tried: 0, posted: 0, still: 0 };
  for (const row of rows) {
    out.tried++;
    const { ok, failureWords, rowEvent } = await retryOneRow(entity, row.event || {}, !!(opt && opt.forward));
    await withEntity(entity, (db) => booksStore.outboxDone(db, entity, row.id, ok, failureWords || row.why, rowEvent));
    if (ok) out.posted++;
    else out.still++;
  }
  return out;
}

const purpose0 = (copy) => String((copy && copy.purpose) || '');
module.exports = {
  REFUSED,
  ACCEPTED,
  reverseIfPosted,
  takeBackCancelled,
  wasTakenBack,
  closeDone,
  _mover: mover,
  _saleOfBill: (entity, event) => require('./books-waits').saleOfBill(entity, event),
  loggerOf,
  receiptFacts,
  afterChit, isOn, readAndClassify, sellerNameOf, /* ACC-377: lib/books-waits reads these */
  postChit,
  postDay,
  withBuyerCredit,
  waitingWalkIns,
  retryOutbox,
  afterSupplierAdded,
  classify,
  postingMoment,
  lockMoveDay,
  lockDateOf,
  BILLED_AT_SHAPE,
  BILLED_AT_FUTURE_SLACK_HOURS,
  modeOf,
  modesOf,
  byRateOf,
  roundMoney,
  sumMajor,
  diffMajor,
  carriedRoundOff,
  todoFields,
  shortfallOf,
  dayOf,
  dayBounds,
  zoneOf,
  isOn,
  forget,
  park,
  waitingRow,
  TODOS,
  recordChitPayment,
  chitPaid,
  chitWithdrawn,
  chitWithdrawnSaid,
  isBooksRefusal,
  partyFromCustomer,
  chitPaymentKey,
  toMinor,
  _expire
}; /* partyFromCustomer: the ONE reading of whom a counter bill names (routes/chits.js send, FX-L2C) */
