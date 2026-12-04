'use strict';
/**
 * lib/books-credit-waits.js — AU GST CREDIT WAITS FOR THE TAX INVOICE (DECISIONS 4 Dec 2026; plan docs/critique/GST-CREDIT-WAITS-PLAN-v2.md, critic pass 3).
 * OWNER     cb-accounting
 * RISK      money, tax
 * OWNS      standing(…) (which purchase entries wait, which period claims each) · adjust(rows, standing, period) (the return's re-tag, by account code, as settledOf subtracts) · holdBackAt(standing) (the close's set-off holds back what still waits)
 *           · claimsOfClose(standing, period) (the ids a close claims) · record(…) (the ONE writer: a books_change_log row per close) · summary(standing)
 * CALLED BY lib/books-period.js (taxReturn · movementsBetween's caller · gstClose · closeFigures)
 * FLOW      the pack's returns.creditWaits (engines AU 1.0.5; no member = this file does nothing) ──▶ claiming entries over the tax-invoice threshold (books-evidence.flagOf, the ONE rule) ──▶ held date (review-mark.heldAmong since, files, rail)
 *           ──▶ the claims stored by each close (books-store.creditClaims) ──▶ claimIn (the engine's rule) ──▶ adjust the return's rows / hold back the close
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ NO LAW HERE: the threshold, the claim period and the four-year limit are the pack's (creditWaits.claimIn / lostBy, tax.taxInvoice); this file reads, carries and re-tags. A period read under a pack WITHOUT creditWaits is never touched.
 * ⚠️ ONE HOME for the claimed ids: a change-log row written by EVERY close (record). A closed period with NO such row is a legacy close: every entry posted in it counts as claimed there, as booked (never re-evaluated, never added back).
 */
const Evidence = require('./books-evidence');
const Store = require('./books-store');
const REVIEW = require('./review-mark');
const storage = require('./storage');
const CLAIM_LOG = { table: 'tax_close', field: 'credit_claimed' };
const MAX_CLAIMED = 5000; /* a close claims at most this many ids in one row; more is refused in words, never cut */
const TAX_INVOICE_ADOPTER = 'acc.tax_invoice';
const dayOf = (value) => (value == null ? null : require('./books-engines').ymd(value));
const isoDay = (stamp, zone) => (stamp ? require('./shop-clock').bizDay(stamp, zone) : null);

/** the pack's rule, or null: a pack (or a period's pinned version) without creditWaits is never touched */
const ruleOf = (pack) => (pack && pack.returns && pack.returns.creditWaits) || null;

/** the entries that CLAIM input tax and need a tax invoice by the pack's own rule (flagOf with nothing held: the one threshold), grouped from raw lines */
function needInvoice(lines, ctx) {
  const byEntry = new Map();
  lines.forEach((line) => (byEntry.get(String(line.entry_id)) || byEntry.set(String(line.entry_id), []).get(String(line.entry_id))).push(line));
  const roles = Evidence.inputRoles(ctx.pack);
  const out = [];
  for (const [id, own] of byEntry) {
    const head = own[0];
    if (!['expense', 'bank_expense_supplier', 'purchase_bill'].includes(head.event_type)) continue;
    if (!Evidence.flagOf(head, own, [], ctx, false, false)) continue;
    const tax = own.filter((line) => roles.has(line.account_role)).reduce((sum, line) => sum + Number(line.dr_minor || 0), 0);
    out.push({ id, entry: head, lines: own, posting: dayOf(head.posting_date), tax_minor: tax, chit: head.source_chit_id ? String(head.source_chit_id) : null });
  }
  return out;
}

/** the day each entry's tax invoice has been held since → Map(entry id → 'YYYY-MM-DD'): the earliest of its rail invoice (its posting day), a file on its chit or entry (upload day), the owner's clear-mark run start. An entry not in the Map is not held. */
async function heldDays(handle, items, ctx, zone) {
  const out = new Map();
  const put = (id, day) => day && (!out.has(id) || day < out.get(id)) && out.set(id, day);
  const chits = [...new Set(items.map((item) => item.chit).filter(Boolean))];
  const ids = items.map((item) => item.id);
  const rail = await Evidence.railInvoiceChits(handle, chits, ctx.pack);
  items.forEach((item) => item.chit && rail.has(item.chit) && put(item.id, item.posting));
  const files = await storage.firstFileDays(handle, chits, ids);
  items.forEach((item) => {
    put(item.id, isoDay(files.byEntry.get(item.id), zone));
    put(item.id, item.chit ? isoDay(files.byChit.get(item.chit), zone) : null);
  });
  const since = new Map();
  await REVIEW.heldAmong(handle, TAX_INVOICE_ADOPTER, ids, { sinceInto: since });
  since.forEach((at, id) => put(id, isoDay(at, zone)));
  return out;
}

/**
 * standing(handle, entity, o) → null (no creditWaits) or { entries: [{ id, posting, own, tax_minor, lines, held, claimed_in, state }], claimed: Map, waiting: { count, tax_minor, items }, lost }
 *   o = { pack, cur, zone, today, periods: [{ key, start, end, closed, due? }], packAt(start) → pack, upTo }
 * state: 'claimed' (claimed_in = the period key) · 'waiting' · 'lost' (past the pack's four-year limit). The first non-reversed close holding an id claims it (Store.creditClaims is oldest first).
 */
async function standing(handle, entity, o) {
  const rule = ruleOf(o.pack);
  if (!rule) return null;
  const active = o.periods.filter((period) => ruleOf(o.packAt(period.start)));
  if (!active.length) return null;
  const from = active.map((period) => period.start).sort()[0];
  const lines = await Store.entryLines(handle, entity, from, o.upTo, null, null);
  const items = needInvoice(lines, { pack: o.pack, cur: o.cur });
  const stored = await Store.creditClaims(handle, entity); /* Map(period key → Set(ids)) of the closes that wrote a row, oldest first */
  const claimedBy = new Map();
  for (const [key, ids] of stored) ids.forEach((id) => claimedBy.has(id) || claimedBy.set(id, key));
  const roles = Evidence.inputRoles(o.pack);
  const handedBack = await Evidence.returnedAgainst(handle, entity, items.map((item) => ({ item: { entry_id: item.id }, lines: item.lines })), lines, roles); /* the returns AGAINST each purchase (the books' own link, party_item.against_ref) */
  const linesOf = new Map();
  lines.forEach((line) => (linesOf.get(String(line.entry_id)) || linesOf.set(String(line.entry_id), []).get(String(line.entry_id))).push(line));
  const held = await heldDays(handle, items.filter((item) => !claimedBy.has(item.id)), { pack: o.pack }, o.zone);
  const open = o.periods.filter((period) => !period.closed);
  const out = { entries: [], waiting: { count: 0, tax_minor: 0, items: [] }, lost: { count: 0, tax_minor: 0 } };
  for (const item of items) {
    const own = o.periods.find((period) => period.start <= item.posting && item.posting <= period.end) || null;
    item.own = own ? own.key : null;
    item.held = held.get(item.id) || null;
    const asBooked = !own || !active.some((period) => period.key === own.key) || (own.closed && !stored.has(own.key));
    const back = Math.min(item.tax_minor, handedBack.get(item.id) || 0);
    item.net_minor = item.tax_minor - back; /* what the purchase really holds at risk: its GST less the returns against it */
    item.pair = (handedBack.items.get(item.id) || []).map((ret) => ({ id: ret.entry_id, posting: dayOf((linesOf.get(ret.entry_id) || [{}])[0].posting_date), lines: linesOf.get(ret.entry_id) || [] }));
    item.as_booked = asBooked;
    item.claimed_in = asBooked ? (own ? own.key : null) : claimedBy.get(item.id) || (item.held ? rule.claimIn({ posting: item.posting, held: item.held, periods: open }) : null);
    const claimer = o.periods.find((period) => period.key === item.claimed_in);
    item.claimed_end = claimer ? claimer.end : null;
    item.state = item.claimed_in || asBooked ? 'claimed' : own && o.today && own.due && rule.lostBy({ due: own.due, on: o.today }) ? 'lost' : 'waiting';
    out.entries.push(item);
    if (item.state === 'waiting') { out.waiting.count += 1; out.waiting.tax_minor += item.net_minor; out.waiting.items.push({ entry_id: item.id, tax_minor: item.net_minor, original_period: item.own }); }
    if (item.state === 'lost') { out.lost.count += 1; out.lost.tax_minor += item.net_minor; }
  }
  return out;
}

/** the account-code row of a return's rows for a line (the capital split keeps two rows on one code: by `for`) */
function rowFor(rows, line, capitalRoles) {
  const same = rows.filter((row) => String(row.code) === String(line.code));
  if (same.length < 2) return same[0] || null;
  const want = capitalRoles.has(line.account_role) ? 'capital' : 'non_capital';
  return same.find((row) => row.for === want) || same[0];
}

/**
 * adjust(rows, position, period, ctx) — re-tags the return's ledger rows IN PLACE: entries posted in `period` that are not claimed in it leave (their taxable base and GST lines; the GST moves to the waiting role),
 * entries posted earlier and claimed in it come in. Only Dr lines on a tax code move (a 0% line stays). A row that does not exist yet is made. → the rows.
 */
function adjust(rows, position, period, ctx) {
  if (!position) return rows;
  const rule = ruleOf(ctx.pack), roles = Evidence.inputRoles(ctx.pack), capital = new Set((ctx.pack.asset_classes || []).map((item) => item.cost_role));
  const move = (item, sign) => item.lines.forEach((line) => {
    const minor = Number(line.dr_minor || 0);
    if (!(minor > 0) || (!roles.has(line.account_role) && line.tax_rate != null && Number(line.tax_rate) === 0)) return;
    let row = rowFor(rows, line, capital);
    if (!row) rows.push((row = { code: String(line.code), role: line.account_role, name: line.account_name || null, dr_minor: 0, cr_minor: 0 }));
    row.dr_minor = Number(row.dr_minor) + sign * minor;
  });
  /* a return against a WAITING purchase leaves with it (both net to zero): its credit lines inside this period come back out of the rows; against a claimed purchase it stays and reduces 1B in its own period */
  const neutralise = (item) => (item.pair || []).forEach((ret) => ret.lines.forEach((line) => {
    const minor = Number(line.cr_minor || 0);
    if (!(minor > 0) || !ret.posting || ret.posting < period.start || ret.posting > period.end || (line.tax_rate != null && Number(line.tax_rate) === 0 && !roles.has(line.account_role))) return;
    const row = rowFor(rows, line, capital);
    if (row) row.cr_minor = Number(row.cr_minor) - minor;
  }));
  const waitingRow = (item) => {
    const gst = item.lines.find((line) => roles.has(line.account_role) && Number(line.dr_minor) > 0);
    const held = item.net_minor == null ? item.tax_minor : item.net_minor;
    if (gst && held > 0) rows.push({ code: String(gst.code), role: rule.waiting_role, name: 'GST credit waiting for a tax invoice', dr_minor: held, cr_minor: 0 });
  };
  position.entries.forEach((item) => {
    if (item.state === 'waiting') neutralise(item);
    if (item.own === period.key && item.claimed_in !== period.key) { move(item, -1, item.state === 'waiting'); if (item.state === 'waiting') waitingRow(item); }
    else if (item.own !== period.key && item.claimed_in === period.key) move(item, +1, false);
  });
  return rows;
}

/** what the close's set-off must hold back at `end`: the GST of entries posted by then that still wait or are claimed in a LATER period (the ledger keeps it; the BAS 1B leaves it out) → minor */
const holdBackAt = (position, end) => (position ? position.entries.filter((item) => item.posting <= end && (item.state === 'waiting' || (!item.as_booked && item.claimed_end && item.claimed_end > end))).reduce((sum, item) => sum + (item.state === 'waiting' && item.net_minor != null ? item.net_minor : item.tax_minor), 0) : 0);

/** the ids this close claims: entries claimed in `period` that no earlier close holds (a legacy as-booked entry is not listed: it needs no record) */
const claimsOfClose = (position, period) => (position ? position.entries.filter((item) => item.claimed_in === period.key && item.state === 'claimed' && !item.as_booked).map((item) => item.id) : []);

/** the ONE writer: a books_change_log row per close, even with no ids (so a close under creditWaits is never read as legacy). One row per close source_ref; a repeat writes nothing. */
async function record(handle, entity, by, sourceRef, periodKey, ids) {
  if (ids.length > MAX_CLAIMED) throw Object.assign(new Error('This close claims more than ' + MAX_CLAIMED + ' purchases at once; close an earlier period first.'), { code: 'CREDIT_CLAIMS_TOO_MANY' });
  if ((await Store.markedRows(handle, entity, CLAIM_LOG.table, CLAIM_LOG.field, [sourceRef])).length) return;
  await Store.logChange(handle, entity, { by, table_name: CLAIM_LOG.table, row_id: sourceRef, field: CLAIM_LOG.field, old: 'open', new: JSON.stringify({ v: 1, period: periodKey, n: ids.length, ids }) });
}

/** the answer's `credit_waiting`: what waits NOW, cumulative (never summed per period), with the original period of each entry and what the four-year limit lost; null when the pack has no rule */
function summary(position, currency) {
  if (!position) return null;
  return { count: position.waiting.count, tax_minor: position.waiting.tax_minor, currency, items: position.waiting.items.slice(0, 50), lost: Object.assign({ currency }, position.lost) };
}

module.exports = { ruleOf, standing, adjust, holdBackAt, claimsOfClose, record, summary, needInvoice, CLAIM_LOG, MAX_CLAIMED };
