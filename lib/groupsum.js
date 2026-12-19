'use strict';
// lib/groupsum.js — 🧮 GROUP SUM. "Sum all the tasks and find out the total requirement."
// OWNS      requirement (what a folder or a ticked set adds up to) · gather · attachValue · lineKey — the sum of the shop's own copies, a cost-blind reader's counting only its sales (RAIL-146g)
// FLOW      select.rows → live lines (amend) → gather (requests + price index) → consolidate → attachValue → measure → the answer
// CARD      01-rail-core-the-chit/folders
// CALLED BY routes/folders.js, scripts/prove-groupsum.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
//
// The owner, 2026-08-11: *"in the metrics, total value sum, also can we group sum as icon, in the sense sum all the
// tasks and find out the total requirement."*  Scope: the folder or track currently on screen.
//
// ── ⚠️ NO NEW ARITHMETIC. THAT IS THE WHOLE POINT ───────────────────────────────────────────────────────────────
// Every number here comes from code that already exists and is already proved:
//     the requirement  →  lib/consolidate.js   (wholesaler W-1…W-11, 27/0)
//     the matching     →  lib/itemmatch.js     (synonyms, variants, misspellings — ONE matcher)
//     the value        →  lib/measure.js       (medians not means, nulls not zeros, no cross-currency total)
// A second implementation of "add up the tomatoes" would not stay merely second; it would disagree, and the two
// answers would both look authoritative. This file only GATHERS and hands over.
//
// ── ⚠️ WHAT MAKES THIS DIFFERENT FROM THE WHOLESALER VIEW ───────────────────────────────────────────────────────
// capture.consolidationInput() gathers CHANNEL-BORN chits (WhatsApp/email/SMS) and buckets per FULFILMENT DATE,
// because a wholesaler sources per delivery morning and Friday's tomato must never join Monday's. This gathers
// whatever the list is showing — any chit, any origin — and produces ONE bucket, because "what does this folder
// add up to" is a single question about a single pile.
//
// It gets that single bucket by handing every request the SAME synthetic date, so consolidate() runs completely
// unmodified. ⚠️ Deliberate: the alternative was a mode flag inside the proven engine, and a flag that changes how
// totals bucket is exactly the kind of change that invalidates the proof that made the engine trustworthy.
const { withEntity } = require('../db');
const { round: roundMoney } = require('./money'); /* ⭐ money.round — the one rounder (SPEC-money-one-reader.md): half away from zero, on the decimal value */
const select = require('./select');
const measure = require('./measure');
const consolidate = require('./consolidate');
const itemmatch = require('./itemmatch');
const amend = require('./amend'); // ⭐ totals come from the LIVE SET, never from the original reading
const costView = require('./cost-view'); // RAIL-146g: a cost-blind co-assist's sum counts only the shop's own SALES (the same side verdict as the chit reads)

const ONE_BUCKET = 'all'; // never rendered; it exists so the date dimension collapses instead of being removed

/* The price index key. Four parts because two lines on one chit could share a phrase; a collision then needs two
   IDENTICAL lines, whose price is identical too, so it cannot pick the wrong one. */
const lineKey = (chit_id, l) => [chit_id, String(l.particulars || ''), Number(l.quantity) || 0, String(l.unit || '')].join('');

/**
 * attachValue(lines, priceOf) — cost beside each quantity, and WHO asked.
 *
 * Athi: *"say 10 parties ordered 1000Kg, on click the down below need to know who are all asked."*
 * consolidate() already returns that roster as `breakdown`; this walks it, prices each entry, totals PER CURRENCY.
 *
 * ⚠️ NEVER ONE TOTAL ACROSS CURRENCIES — same rule as measure(): a figure spanning INR and USD means nothing, and
 *    it means nothing most convincingly when it looks tidy.
 * ⚠️ A PARTIALLY-PRICED LINE SAYS SO. If 7 of 12 shops named a price, the sum of those 7 is real but it is NOT the
 *    cost of the line — presenting it bare understates the requirement by exactly the part nobody has quoted.
 * ⚠️ NO PRICE IS null, NOT 0. lib/money.js learned this the hard way: Number(null)===0 made every chit awaiting
 *    agreement count as valued-at-zero, so the same rows appeared as both "excluded" and "totalled".
 *
 * Pure and exported so the money path can be proved without a database.
 */
function attachValue(lines, priceOf) {
  for (const line of lines || []) {
    const totalByCurrency = {};
    const counts = { priced: 0, unpriced: 0 };
    for (const entry of line.breakdown || []) priceBreakdownEntry(entry, priceOf, totalByCurrency, counts);
    const currencies = Object.keys(totalByCurrency);
    line.value = currencies.map((currency) => ({ currency, total: totalByCurrency[currency] }));
    if (currencies.length > 1) line.value_mixed = true;
    if (counts.unpriced) line.value_partial = { priced: counts.priced, unpriced: counts.unpriced };
  }
  return lines;
}

/** price ONE roster entry (who asked, how much): sets its value and currency, adds it into the line's per-currency total, counts priced / unpriced */
function priceBreakdownEntry(entry, priceOf, totalByCurrency, counts) {
  const found = priceOf.get(lineKey(entry.chit_id, { particulars: entry.phrase, quantity: entry.qty, unit: entry.unit }));
  if (!found || found.price === null || found.price === undefined) {
    counts.unpriced++;
    entry.value = null;
    return;
  }
  counts.priced++;
  const entryValue = roundMoney(entry.qty * found.price, found.currency || undefined);
  entry.value = entryValue;
  entry.currency = found.currency || null;
  const currency = found.currency || '—';
  totalByCurrency[currency] = roundMoney((totalByCurrency[currency] || 0) + entryValue, found.currency || undefined);
}

/**
 * gather(rows, byChit, isSale) → { requests, priceOf, withLines, withheld }: the consolidation input and the price index, one pass. A line's price is kept only when its chit
 * is a sale for the reader (isSale); `withheld` says a figure was left out (RAIL-146g).
 */
function gather(rows, byChit, isSale, withheldSoFar) {
  const requests = [];
  let withLines = 0, withheld = withheldSoFar;
  /* ⚠️ THE PRICE INDEX is keyed on chit + phrase + qty + unit (four parts: two lines on one chit could share a phrase; a collision then needs two IDENTICAL lines, whose price is identical too). Keyed, not ordered: consolidate's iteration order must not matter. */
  const priceOf = new Map();
  for (const r of rows) {
    const lines = byChit.get(r.chit_id) || [];
    if (!lines.length) continue;
    withLines++;
    lines.forEach((item) => {
      const p = item.price === 0 || item.price ? Number(item.price) : null;
      /* ⚠️ null, NOT 0. A line awaiting a price is not a line that is free — money.js already learned this the
         hard way, where Number(null)===0 made unpriced chits count as valued-at-zero. */
      withheld = withheld || (!isSale(r) && Number.isFinite(p));
      priceOf.set(lineKey(r.chit_id, item), { price: Number.isFinite(p) && isSale(r) ? p : null, currency: r.currency || null });
    });
    requests.push({
      store_id: r.counterparty_id || r.chit_id,
      store_name: r.counterparty_name || '(unnamed party)',
      chit_id: r.chit_id,
      fulfil_date: ONE_BUCKET,
      lines: lines.map((item) => ({
        particulars: item.particulars,
        comment: item.comment,
        qty: Number(item.quantity) || 0,
        unit: item.unit || ''
      }))
    });
  }

  return { requests, priceOf, withLines, withheld };
}

/** every chit's LIVE lines in ONE pass: Map chit_id → lines, from chit_detail with the amendments applied */
async function liveLinesByChit(entity_id, ids) {
  const byChit = new Map();
  if (!ids.length) return byChit;
  /* ⚠️ ONE QUERY FOR EVERY LINE, not one per chit. A folder of 500 chits would otherwise be 500 round trips on a
     click — and the pooler would make that feel like a hang rather than a slow answer. */
  const detail = await withEntity(entity_id, (db) =>
    db.query('SELECT chit_id, line_items FROM chit_detail WHERE entity_id = $1 AND chit_id = ANY($2::uuid[])', [entity_id, ids])
  );
  /* ⭐ THE LIVE SET, NOT THE ORIGINAL READING (b138). This totalled `line_items` straight from the table when it
     shipped this morning, which meant a trader could correct 5 crates down to 2 and the forecast would still
     tell him to source 5 — and removing a line for stock-unavailable would change nothing at all. A forecast
     computed from what the machine misheard is worse than no forecast, because he would act on it.
     ⚠️ ONE query for every chit's amendments, not one per chit — a folder of 500 would otherwise be 500 round
     trips on a tap, and the pooler would make that feel like a hang rather than a slow answer. */
  const amendsByChit = await amend.listFor(entity_id, ids);
  detail.rows.forEach((row) => byChit.set(row.chit_id, amend.liveLines(row.line_items || [], amendsByChit.get(row.chit_id) || [])));
  return byChit;
}

/** a consolidated line as the answer shows it: the engine's single synthetic date bucket removed */
function withoutDate(line) {
  const shown = Object.assign({}, line);
  delete shown.date;
  return shown;
}

/**
 * ⭐ A TICKED SET, not just a whole track or folder (Athi: *"is the group sum happens for multiselect chit?"*).
 * "Across these five orders I need 40kg onion" is arguably the most natural place to want this pane.
 *
 * ⚠️ FILTER THE ALREADY-SCOPED SET; NEVER WIDEN THE QUERY. select.rows() has returned only this entity's own
 * copies (WITH RLS). Intersecting that with the requested ids can therefore only ever NARROW it, which makes
 * "you cannot total a chit you cannot see" a property of the shape rather than of a check someone has to
 * remember. Passing ids into the SQL instead would turn this endpoint into a way to ask about other people's
 * chits and get a yes/no from the answer's size.
 * ⚠️ Unknown or unreadable ids are silently absent rather than an error — an id you may not see must look
 * exactly like an id that does not exist, or the difference is itself the leak.
 * ⚠️ The limit:2000 above still applies, so a selection is drawn from the first 2000 rows of the scope.
 */
function onlyTicked(rows, chit_ids) {
  const want = new Set(chit_ids.map((x) => String(x)));
  return rows.filter((row) => want.has(String(row.chit_id)));
}

/**
 * requirement(entity_id, opts) — what this folder/track adds up to.
 *
 * opts: { scope:'task'|'order', folder_id?, archived?, overdue_days? }
 */
async function requirement(entity_id, opts = {}) {
  const scope = opts.scope === 'order' ? 'order' : 'task';
  let rows = await select.rows(entity_id, {
    direction: scope === 'order' ? 'sent' : 'received',
    folder_id: opts.folder_id || undefined,
    archived: !!opts.archived,
    limit: 2000
  });
  if (Array.isArray(opts.chit_ids) && opts.chit_ids.length) rows = onlyTicked(rows, opts.chit_ids);

  /* RAIL-146g: for a cost-blind reader (opts.blind) a purchase chit's price and value are withheld — a chit counts as money only when it is POSITIVELY the reader's sale; unknown hides */
  const sides = opts.blind ? await withEntity(entity_id, (db) => costView.workSides(db, entity_id, rows)) : null;
  const isSale = (item) => !sides || sides.get(String(item.chit_id)) === 'sell';
  const byChit = await liveLinesByChit(entity_id, rows.map((item) => item.chit_id));

  /* ⚠️ ATTRIBUTION IS THE COUNTERPARTY, resolved by select.rows — never the sender field. On a received copy the
     other side is the sender; on a sent copy it is the first recipient. Reading one column for both would make a
     folder of orders attribute every line to yourself. */
  const { requests, priceOf, withLines, withheld } = gather(rows, byChit, isSale, !!sides && rows.some((item) => !isSale(item) && item.value != null));
  const catalogue = await itemmatch.loadCatalogue(entity_id);
  const out = consolidate.consolidate(requests, catalogue);

  attachValue(out.lines, priceOf);

  /* The value side, from measure() — so a folder's money here and its money in the Metrics pane are the same
     function, and cannot drift into two different truths about the same chits. */
  const measured = measure.measure(sides ? rows.filter(isSale) : rows, { overdue_days: opts.overdue_days });

  return {
    scope,
    folder_id: opts.folder_id || null,
    /* ⚠️ SAY WHEN THIS WAS A SELECTION, and say how many of the ticked chits were actually found. A pane headed
       "5 chits" when the user ticked 7 is the same class of quiet lie as counting chits that carry no lines —
       two of them were outside the scope or beyond the row limit, and only this number reveals it. */
    ...(opts.chit_ids ? { selected: true, selection_requested: opts.chit_ids.length } : {}),
    chits: rows.length,
    /* ⚠️ SAID OUT LOUD. A pile of 47 chits where only 9 carry line items produces a requirement built from 9, and
       without this number that total reads as if it covered all 47. */
    chits_with_lines: withLines,
    chits_without_lines: rows.length - withLines,
    has_catalogue: catalogue.items.length > 0,
    requirement: out.lines.map(withoutDate),
    flags: out.flags,
    money: measured.money,
    ...(withheld ? { cost_hidden: true } : {})
  };
}

module.exports = { requirement, attachValue, lineKey, gather };
