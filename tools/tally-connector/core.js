/**
 * ChitBridge connector CORE — the half that talks to ChitBridge. Adapters (./adapters/*.js) talk to the outside system.
 *
 * OWNS      the connector's one HTTP door to ChitBridge (`call`, with the key and any extra headers such as Idempotency-Key), the stream of the mailbox bell and the read/write helpers.
 * CALLED BY the adapters' runners (./index.js, ./till.js) on the shop PC.
 * FLOW      adapter reads the outside system → core.call → ChitBridge → adapter writes back
 * CARD      23-connectors-and-integrations/tally-connector
 * Athi, 2026-09-05: "read the product data from the existing system, create offers in ours and pass back to their system; when the order is made we take care of network connectivity and others." — and: "does it mean we can use it
 * for any system which has a similar connector? GoFrugal or any other system in the world?" Yes: this core never knows what Tally is. An adapter is two functions — readProducts() and pushOrder(order) — and a name; readStock(), readProfile()
 * and pushReceipt(p) (the Receipt voucher when the seller marks a chit paid) are optional and skipped when absent.
 * ── WHAT RUNS WHERE ──────────────────────────────────────────────────────────────────────────────────────────
 *   The store PC runs this (node ≥ 18, no dependencies). It needs OUTBOUND internet only: it calls ChitBridge with an
 *   API key minted under Settings › Integrations (scope 'connector'), and it holds the push stream (the mailbox bell) so an order rings here within a second. No open port, no static IP, no VPN.
 * ── TRANSFER MODE: PROCESS-THEN-FORGET, KEEP A RECEIPT ───────────────────────────────────────────────────────
 *   Every transfer writes one line to receipts.jsonl — { at, kind, ref, hash, outcome }. A product whose hash is unchanged is not sent again; an order whose chit_id has a receipt is never pushed twice, however many times the
 *   stream reconnects or the catch-up runs. A failure is a receipt too (outcome 'failed'), retried on the next run.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* one unit, three names — the same table the API and the app hold (lib/units.js / app/units.js); a unit we cannot map is kept as spelt */
const missingBill = () => ({ total: null, source: 'missing' });
/**
 * the ONE pick of a bill's total (lib/counter-bill.js, a byte copy the kit ships beside this file), never read off the chit here. Loaded at the CALL, not at start:
 * an older till.js stages this core without fetching the new file, and a missing file must never stop the counter. Absent = no total = the voucher is refused with words.
 */
function billPick(header) {
  let reader = null;
  try { reader = require('./counter-bill'); } catch (_) { return missingBill(); }
  return reader.pickOf(header);
}
const UNITS = (() => { try { return require('../../lib/units'); } catch (_) { return null; } })();
function unitOf(u) { const k = UNITS && UNITS.unitOf(u); return k || String(u || 'unit').trim().toLowerCase(); }
/**
 * ⭐⭐ ONE OWNER PER STREAM (Athi, 2026-09-07: "quantity gets posted in ERP, sales record in Tally and possibly Zoho CRM — will it not confuse the purpose?"). `cb.owns` is what the heartbeat answered: the streams THIS connector owns. Absent (an older API, or a
 * connector that reported none) means the old behaviour — carry everything. A stream someone else owns is skipped once, out loud.
 */
function ownsStream(cb, stream, log) {
  if (!cb || !Array.isArray(cb.owns)) return true;
  if (cb.owns.indexOf(stream) >= 0) return true;
  cb._said = cb._said || {};
  if (!cb._said[stream]) { cb._said[stream] = true;
    const who = (cb.stream_owner && cb.stream_owner[stream]) || 'another connector';
    (log || (() => {}))(stream + ': not mine — ' + who + ' owns it (ChitBridge › Settings › Integrations › Who owns what)'); }
  return false;
}
function hashOf(orderReceipt) { return crypto.createHash('sha256').update(JSON.stringify(orderReceipt)).digest('hex').slice(0, 16); }

class Receipts {
  constructor(file) { this.file = file; this.rows = []; try { this.rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) {} }
  last(kind, ref) { for (let i = this.rows.length - 1; i >= 0; i--) { const result = this.rows[i]; if (result.kind === kind && result.ref === ref) return result; } return null; }
  add(result) { const row = Object.assign({ at: new Date().toISOString() }, result); this.rows.push(row); fs.appendFileSync(this.file, JSON.stringify(row) + '\n'); return row; }
}

class CB {
  constructor({ api, key, log }) { this.api = api.replace(/\/$/, ''); this.key = key; this.log = log || (() => {}); }
  /**
   * ── ⚠️⚠️ EVERY CALL HAS A DEADLINE (2026-09-10) ────────────────────────────────────────────────────────────
   * This is the ONE http path for everything the connector and the desktop counter do — the catalogue refresh,
   * the heartbeat, Tally both directions, and the queue of unsent bills. It had no timeout, and Node's fetch has
   * no default one: a stalled socket leaves the await pending for ever.
   * ⭐⭐ THAT IS HOW FOUR REAL BILLS GOT STUCK ON A SHOP PC. till.js guards its drain with a `draining` flag that
   * is cleared after the loop. A hung call means the loop never finishes, so the flag is never cleared, so the
   * agent never sends anything again — until somebody restarts it. Nothing is logged, because nothing failed;
   * it is simply still waiting. Athi: *"offline and syncing back is not working. After I click the sync now
   * button also, it is not working."*
   * ⚠️ THE POINT IS FINITE, NOT FAST. Two minutes is long enough for a 10,000-item snapshot on a bad shop line
   * and short enough that a dead connection is discovered rather than waited on for ever. A caller that knows
   * better may pass its own.
   * ⚠️ AN ABORT THROWS, like any other failure — so every existing catch keeps its bill queued exactly as it
   * does for a refused connection. What changes is that the failure ARRIVES.
   */
  async call(method, urlPath, body, ms, extra) {
    const abort = new AbortController();
    const to = setTimeout(() => abort.abort(), ms || 120000);
    let result;
    try {
      result = await fetch(this.api + urlPath, { method, signal: abort.signal, headers: Object.assign({ 'X-Api-Key': this.key, 'Content-Type': 'application/json' }, extra || {}), body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      /* ⚠️ SAY IT WAS A DEADLINE, not "fetch failed" — the two need different actions from whoever reads the log */
      if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
        const err = new Error(method + ' ' + urlPath + ' → no answer in ' + Math.round((ms || 120000) / 1000) + 's');
        err.timeout = true; throw err;
      }
      throw e;
    } finally { clearTimeout(to); }
    const text = await result.text(); let j = null; try { j = JSON.parse(text); } catch (_) { j = { raw: text }; }
    if (!result.ok) { const e = new Error(method + ' ' + urlPath + ' → ' + result.status + ' ' + ((j && (j.message || j.error)) || text.slice(0, 120))); e.status = result.status; e.body = j; throw e; }
    return j;
  }
  products() { return this.call('GET', '/api/products?limit=500'); }
  addProducts(items) { return this.call('POST', '/api/products/bulk', { items }); }
  editProduct(id, item_data) { return this.call('PATCH', '/api/products/' + encodeURIComponent(id), { item_data }); }
  evaluate(lines, offers) { return this.call('POST', '/api/offers/explain', Object.assign({ lines }, offers ? { offers } : {})); }
  chit(id) { return this.call('GET', '/api/chits/' + encodeURIComponent(id)); }
  inbox() { return this.call('GET', '/api/chits/inbox?limit=100'); }
  ticket() { return this.call('POST', '/api/events/ticket'); }
  stock(items) { return this.call('POST', '/api/products/availability/bulk', { items }); }
  /** the frozen/built invoice for a chit — the buyer's GSTIN, the place of supply, the CGST/SGST/IGST split (B2B vouchers) */
  invoice(chit_id) { return this.call('GET', '/api/invoice/' + encodeURIComponent(chit_id)); }
  /** my SENT copies — the orders I placed as a buyer (the Purchase voucher side) */
  sent(limit) { return this.call('GET', '/api/chits/sent?limit=' + (limit || 100)); }
  profile(fields, source) { return this.call('POST', '/api/integrations/profile', { source, as_of: new Date().toISOString(), fields }); }
  /** the heartbeat: Settings › Integrations lists this connector with its last-seen time and counters (never fails a command) */
  async heartbeat(info) { try { return await this.call('POST', '/api/integrations/heartbeat', Object.assign({ host: require('os').hostname(), version: '1.0.0' }, info || {})); } catch (e) { this.log('heartbeat: ' + e.message); return null; } }
}

/** ── PRODUCTS UP: the outside system's items become (or update) ChitBridge products, matched by code ── */
async function syncProducts({ cb, adapter, receipts, log }) {
  if (!ownsStream(cb, 'products', log)) return { read: 0, added: 0, updated: 0, unchanged: 0, failed: 0, skipped: 'not the owner' };
  const theirs = await adapter.readProducts();
  const mine = await cb.products();
  const list = Array.isArray(mine) ? mine : (mine.items || mine.products || []);
  const byCode = new Map();
  for (const p of list) { const data = p.item_data || p; const code = String(data.code || data.sku || '').trim().toLowerCase(); if (code) byCode.set(code, p); }
  const toAdd = [], toEdit = [], unchanged = [];
  for (const t of theirs) {
    const code = String(t.code || '').trim().toLowerCase(); if (!code || !t.name) continue;
    const rec = { name: t.name, code: t.code, unit: unitOf(t.unit), ...(t.unit && unitOf(t.unit) !== String(t.unit).toLowerCase() ? { unit_source: t.unit } : {}), price: Number(t.price) || 0, ...(t.hsn ? { hsn: t.hsn } : {}), ...(t.gst_rate != null ? { gst_rate: Number(t.gst_rate) } : {}), ...(t.category ? { category_name: t.category } : {}), source_system: adapter.name, source_ref: t.ref || t.code };
    const hash = hashOf(rec);
    const last = receipts.last('product', code);
    if (last && last.hash === hash && last.outcome === 'ok') { unchanged.push(code); continue; }
    const have = byCode.get(code);
    if (have) toEdit.push({ id: have.item_id || have.id, item_data: Object.assign({}, have.item_data || {}, rec), code, h: hash }); else toAdd.push({ rec, code, h: hash });
  }
  let added = 0, edited = 0, failed = 0;
  if (toAdd.length) {
    for (let i = 0; i < toAdd.length; i += 100) {
      const slice = toAdd.slice(i, i + 100);
      try { await cb.addProducts(slice.map((x) => x.rec)); slice.forEach((x) => { receipts.add({ kind: 'product', ref: x.code, hash: x.h, outcome: 'ok', how: 'added' }); added++; }); }
      catch (e) { slice.forEach((x) => receipts.add({ kind: 'product', ref: x.code, hash: x.h, outcome: 'failed', why: e.message })); failed += slice.length; log('add failed: ' + e.message); }
    }
  }
  for (const x of toEdit) {
    try { await cb.editProduct(x.id, x.item_data); receipts.add({ kind: 'product', ref: x.code, hash: x.h, outcome: 'ok', how: 'updated' }); edited++; }
    catch (e) { receipts.add({ kind: 'product', ref: x.code, hash: x.h, outcome: 'failed', why: e.message }); failed++; log('update failed ' + x.code + ': ' + e.message); }
  }
  const out = { read: theirs.length, added, updated: edited, unchanged: unchanged.length, failed };
  log('products: ' + JSON.stringify(out));
  return out;
}

/** ── STOCK WITH A STAMP: the source's closing stock, written in one call with the moment it was read ── */
async function syncStock({ cb, adapter, receipts, log, codes }) {
  if (!ownsStream(cb, 'stock', log)) return { read: 0, written: 0, skipped: 'not the owner' };
  if (typeof adapter.readStock !== 'function') { log('stock: the ' + adapter.name + ' adapter has no readStock'); return { read: 0, written: 0 }; }
  const at = new Date().toISOString();
  let rows = await adapter.readStock();
  if (Array.isArray(codes) && codes.length) { const want = new Set(codes.map((chit) => String(chit).toLowerCase())); rows = rows.filter((result) => want.has(String(result.code || '').toLowerCase())); }
  const items = rows.filter((result) => result && result.code && Number.isFinite(Number(result.qty))).map((result) => ({ code: result.code, qty: Math.max(0, Number(result.qty)), source: 'erp', as_of: result.at || at }));
  if (!items.length) { log('stock: nothing to write'); return { read: rows.length, written: 0 }; }
  let written = 0, unknown = 0;
  for (let i = 0; i < items.length; i += 500) { const result = await cb.stock(items.slice(i, i + 500)); written += result.written || 0; unknown += result.unknown || 0; }
  receipts.add({ kind: 'stock', ref: 'all', hash: hashOf(items.map((x) => [x.code, x.qty])), outcome: 'ok', written, unknown });
  log('stock: ' + written + ' written' + (unknown ? ' · ' + unknown + ' unknown code(s)' : '') + ' · as of ' + at.slice(11, 19));
  return { read: rows.length, written, unknown, at };
}

/** ── THE PROFILE FROM THEIR SYSTEM: name · GSTIN · state · address … copied with source + as_of; the API checks and ranks ── */
async function syncProfile({ cb, adapter, receipts, log }) {
  if (!ownsStream(cb, 'profile', log)) return null;
  if (typeof adapter.readProfile !== 'function') { log('profile: the ' + adapter.name + ' adapter has no readProfile'); return null; }
  const p = await adapter.readProfile(); if (!p || !Object.keys(p).length) { log('profile: nothing read'); return null; }
  const result = await cb.profile(p, adapter.name);
  receipts.add({ kind: 'profile', ref: 'store', hash: hashOf(p), outcome: 'ok', written: result.written, kept: result.kept });
  log('profile: ' + (result.written || []).length + ' written (' + (result.written || []).join(', ') + ')' + ((result.kept || []).length ? ' · kept ' + result.kept.map((k) => k.key).join(', ') : '') + ' · ' + result.filled + '/' + result.total + ' filled' + (result.issues && result.issues.length ? ' · ⚠ ' + result.issues.map((i) => i.issue).join('; ') : ''));
  return result;
}
/** ── OFFERS BACK: the outside system's basket lines → what comes off and why (the same engine as the storefront) ── */
async function evaluate({ cb, lines, offers }) {
  const norm = lines.map((l, i) => ({ key: String(l.key != null ? l.key : i), item_id: l.item_id || null, sku: l.code || l.sku || null, name: l.name || '', qty: Number(l.qty) || 0, unitPrice: Number(l.unitPrice != null ? l.unitPrice : l.price) || 0 }));
  return cb.evaluate(norm, offers);
}
/** ── ORDERS DOWN: a chit that arrived becomes the outside system's document, once ── */
function orderOf(chit) {
  const header = chit.header || chit.chit || chit, detail = chit.detail || {};
  const lines = (detail.line_items || chit.lines || []).filter((l) => l && l.kind !== 'payload').map((l) => ({
    name: l.name || l.particulars || '', code: (l.ref && (l.ref.code || l.ref.sku)) || l.code || l.sku || null, item_id: l.item_id || (l.ref && l.ref.item_id) || null,
    qty: Number(l.quantity != null ? l.quantity : l.qty) || 0, unit: l.unit || '', price: Number(l.price) || 0, list_price: l.list_price != null ? Number(l.list_price) : null,
    offer: l.offer ? { label: l.offer.label, off: Number(l.offer.off) || 0 } : null, total: Number(l.total) || 0, gst_rate: l.gst_rate != null ? Number(l.gst_rate) : null, hsn: l.hsn || null }));
  /* a counter bill (Record a sale) names its customer on the chit — the voucher's party is that person, never the shop itself */
  const billTotal = billPick(header); const cust = (header.business_json && header.business_json.customer) || null;
  return { chit_id: header.chit_id, at: header.created_at || header.at || null, purpose: header.purpose || null, status: header.current_status || header.status || null,
           subject: header.manual_subject || header.auto_subject || '', buyer: (cust && cust.name) || header.sender_entity_display_name || (header.sender && header.sender.display_name) || 'Customer', customer: cust, currency: detail.currency_code || 'INR',
           total: billTotal.total, total_why: billTotal.total === null ? noTotalWhy(billTotal) : null, lines };
}
/** the words for a bill with no total: named, so the voucher is refused out loud and never booked at a guessed sum */
const noTotalWhy = (picked) => (picked.source === 'missing' ? 'connector update incomplete; restart to finish updating' : picked.source === 'withheld' ? 'the bill total is withheld from this reader (cost view)' : 'the chit carries no bill total (no invoice total, no money total)');
/** a voucher with no bill total is refused with its reason: one receipt, one line, one write-back; a repeat of the same refusal is quiet */
async function refuseNoTotal({ cb, adapter, receipts, log, chit_id, order, kind, last }) {
  const why = 'refused: ' + order.total_why;
  if (last && last.outcome === 'failed' && last.why === why) return { chit_id, outcome: 'failed', why, repeat: true };
  receipts.add({ kind, ref: chit_id, hash: hashOf(order), outcome: 'failed', why });
  await tellBooks(cb, kind, chit_id, { system: adapter.name, outcome: 'failed', why });
  log(kind + ' ' + chit_id.slice(0, 8) + ' ' + why);
  return { chit_id, outcome: 'failed', why };
}
/** the payment the seller recorded on their copy (business_json.payment) — level 1 by hand, level 2 by a gateway */
function paymentOf(chit) { const header = chit.header || chit.chit || chit; const business = (header && header.business_json) || chit.business_json || {}; return business.payment || null; }
/** what the receipt carries: the amount the seller recorded, else the bill total (null when neither exists) */
const receiptAmount = (payment, order) => (payment.amount != null ? Number(payment.amount) : order.total);
/* a payment recorded on the Task, written once against its voucher */
async function pushReceipt({ cb, adapter, receipts, log, chit_id }) {
  if (!ownsStream(cb, 'receipt', log)) return { chit_id, outcome: 'skipped', why: 'not the owner' };
  const last = receipts.last('receipt', chit_id);
  if (last && (last.outcome === 'ok' || last.outcome === 'skipped')) return { chit_id, outcome: 'duplicate' };
  const chit = await cb.chit(chit_id); const payment = paymentOf(chit); const order = orderOf(chit);
  if (!payment) return { chit_id, outcome: 'unpaid' }; if (receiptAmount(payment, order) === null) return refuseNoTotal({ cb, adapter, receipts, log, chit_id, order, kind: 'receipt', last });
  const orderReceipt = receipts.last('order', chit_id) || {};   /* what THEIR system called the order (invoice id, party) — a hosted system applies the payment to it */
  const receipt = { chit_id, at: payment.at, method: payment.method, ref: payment.ref, amount: receiptAmount(payment, order), buyer: order.buyer, order: { their_ref: orderReceipt.their_ref || null, their_id: orderReceipt.their_id || null, their_party: orderReceipt.their_party || null } };
  if (!adapter.pushReceipt) { receipts.add({ kind: 'receipt', ref: chit_id, hash: hashOf(receipt), outcome: 'skipped', why: adapter.name + ' has no pushReceipt' }); return { chit_id, outcome: 'skipped' }; }
  try { const result = await adapter.pushReceipt(receipt);
    if (result && result.ref === 'dry-run') { receipts.add({ kind: 'receipt', ref: chit_id, hash: hashOf(receipt), outcome: 'dry' }); return { chit_id, outcome: 'dry' }; }
    if (result && result.skipped) { receipts.add({ kind: 'receipt', ref: chit_id, hash: hashOf(receipt), outcome: 'skipped', why: result.skipped }); log('receipt ' + chit_id.slice(0, 8) + ' skipped: ' + result.skipped); return { chit_id, outcome: 'skipped', why: result.skipped }; }
    receipts.add({ kind: 'receipt', ref: chit_id, hash: hashOf(receipt), outcome: 'ok', their_ref: (result && result.ref) || null }); await tellBooks(cb, 'receipt', chit_id, { system: adapter.name, ref: (result && result.ref) || null, outcome: 'ok', why: 'payment recorded' }); log('receipt ' + chit_id.slice(0, 8) + ' → ' + adapter.name + ' ' + ((result && result.ref) || '')); return { chit_id, outcome: 'ok', their_ref: result && result.ref }; }
  catch (e) { receipts.add({ kind: 'receipt', ref: chit_id, hash: hashOf(receipt), outcome: 'failed', why: e.message }); log('receipt ' + chit_id.slice(0, 8) + ' failed: ' + e.message); return { chit_id, outcome: 'failed', why: e.message }; }
}
/** the write-back: the Task says "written to Tally · voucher · when" (or why not) — best effort, never fails a push */
async function tellBooks(cb, kind, chit_id, rec) { try { await cb.call('POST', '/api/integrations/books', Object.assign({ chit_id, kind, host: require('os').hostname() }, rec)); } catch (e) { (cb.log || (() => {}))('books write-back: ' + e.message); } }
/**
 * ⭐ THE TRIGGER (Athi, 2026-09-06: "each task cannot be done on its own, there must be some trigger to be allowed to go to Tally"). cb.policy.books_at (the heartbeat brings it from Settings › Governance): received · accepted · completed · manual. An order whose
 * state has not reached the trigger WAITS — no receipt, so the next bell or the five-minute catch-up asks again. "Send to books" on the
 * Task (business_json.books_request) sends it now whatever the setting. Cancelled / rejected never go.
 */
function booksGate(chit, policy) {
  const header = chit.header || chit.chit || chit; const status = String(header.current_status || header.status || chit.state || '');
  const business = header.business_json || chit.business_json || {}; const asked = !!(business && business.books_request);
  /* ⭐ "Not for the books" — the owner set this order aside; the connector stops asking (2026-09-07) */
  if (business && business.books_skip) return { go: false, why: 'set aside — not for the books' };
  if (/^(cancelled|rejected)$/.test(status)) return { go: false, why: 'cancelled' };
  if (asked) return { go: true, why: 'sent to books by hand' };
  const at = String((policy && policy.books_at) || 'accepted');
  if (at === 'received') return { go: true, why: 'on arrival' };
  if (at === 'accepted') return /^(accepted|in_progress|partial|completed)$/.test(status) ? { go: true, why: 'accepted' } : { go: false, why: 'waits for acceptance (state ' + (status || 'pending') + ')' };
  if (at === 'completed') return status === 'completed' ? { go: true, why: 'completed' } : { go: false, why: 'waits for completion (state ' + (status || 'pending') + ')' };
  return { go: false, why: 'waits for "Send to books" on the Task' };
}
/**
 * ⭐ THE B2B BLOCK OF AN ORDER (2026-09-05; one function since 2026-09-29 so the ledger pack builds the SAME Tally voucher the
 * connector posts — lib/books-tally.js): the registered buyer, the place of supply and the tax split, all from the invoice. null for a buyer without a GSTIN (a walk-in books as before).
 */
function b2bOf(invoice, order) {
  const b = (invoice && invoice.invoice && invoice.invoice.BuyerDtls) || {};
  if (!b.Gstin) return null;
  const header = (invoice.heads) || {}; const cbx = (invoice.invoice && invoice.invoice._cb) || {};
  return { buyer: { name: b.LglNm || b.TrdNm || order.buyer, gstin: b.Gstin, state_code: b.State || String(b.Gstin).slice(0, 2), addr: [b.Addr1, b.Addr2].filter(Boolean).join(', '), loc: b.Loc || '', pin: b.Pin || '', reg_type: 'Regular' },
           place_of_supply: b.Pos || cbx.place_of_supply || b.State || String(b.Gstin).slice(0, 2), supply: cbx.supply || null,
           taxes: { cgst: Number(header.cgst) || 0, sgst: Number(header.sgst) || 0, igst: Number(header.igst) || 0, cess: Number(header.cess) || 0 }, taxable: Number(header.taxable) || 0, total: Number(header.total) > 0 ? Number(header.total) : null, currency: order.currency,   /* CON-98: no invoice total = unknown (null), never the order's net */
           items: ((invoice.invoice && invoice.invoice.ItemList) || []).map((itemsResult) => ({ name: itemsResult.PrdDesc, hsn: itemsResult.HsnCd, rate: Number(itemsResult.GstRt) || 0, ass: Number(itemsResult.AssAmt) || 0, cgst: Number(itemsResult.CgstAmt) || 0, sgst: Number(itemsResult.SgstAmt) || 0, igst: Number(itemsResult.IgstAmt) || 0 })) };
}
/** CON-98: an invoice with no total makes no voucher — say so once (log + write-back), keep no receipt so the next catch-up asks again */
async function refuseVoucher({ cb, adapter, log, chit_id, order }) {
  const reason = 'the invoice carries no total (' + order.currency + ') — not exportable until it does';
  if (!cb._waited || !cb._waited[chit_id + ':total']) { cb._waited = cb._waited || {}; cb._waited[chit_id + ':total'] = true; log('order ' + chit_id.slice(0, 8) + ' ' + reason); await tellBooks(cb, 'order', chit_id, { system: adapter.name, outcome: 'failed', why: reason }); }
  return { chit_id, outcome: 'waiting', why: reason };
}
/** the buyer's party ledger in their books, created when missing; a failure is logged and the voucher goes on */
async function ensureBuyerParty(adapter, buyer, log) {
  if (!adapter.ensureParty) return;
  try { const partyResult = await adapter.ensureParty(buyer); if (partyResult && partyResult.created) log('party ledger created: ' + partyResult.created); } catch (e) { log('party ledger: ' + e.message); }
}
/** a repeat of an order already pushed (logged once) or decided once as not an order (the 5-minute catch-up must not re-record it): the duplicate answer, else null */
function priorOrder(last, chit_id, log) {
  if (last && last.outcome === 'ok') log('order ' + chit_id.slice(0, 8) + ' already pushed');
  return last && (last.outcome === 'ok' || last.outcome === 'skipped') ? { chit_id, outcome: 'duplicate' } : null;
}
/* an order I received, booked once as a sale once its books trigger is reached */
async function pushOrder({ cb, adapter, receipts, log, chit_id }) {
  if (!ownsStream(cb, 'order', log)) return { chit_id, outcome: 'skipped', why: 'not the owner' };
  const last = receipts.last('order', chit_id);
  const prior = priorOrder(last, chit_id, log); if (prior) return prior;
  const chit = await cb.chit(chit_id);
  const order = orderOf(chit);
  if (order.purpose && !/^(order|offer)$/.test(order.purpose)) { receipts.add({ kind: 'order', ref: chit_id, hash: hashOf(order), outcome: 'skipped', why: 'purpose ' + order.purpose }); return { chit_id, outcome: 'skipped' }; }
  const gate = booksGate(chit, cb.policy);
  if (!gate.go) {
    if (gate.why === 'cancelled') { receipts.add({ kind: 'order', ref: chit_id, hash: hashOf(order), outcome: 'skipped', why: 'cancelled' }); await tellBooks(cb, 'order', chit_id, { system: adapter.name, outcome: 'skipped', why: 'cancelled' }); return { chit_id, outcome: 'skipped' }; }
    if (!cb._waited || !cb._waited[chit_id]) { cb._waited = cb._waited || {}; cb._waited[chit_id] = true; log('order ' + chit_id.slice(0, 8) + ' ' + gate.why); }
    return { chit_id, outcome: 'waiting', why: gate.why };
  }
  if (order.total === null) return refuseNoTotal({ cb, adapter, receipts, log, chit_id, order, kind: 'order', last });
  /**
   * ⭐ B2B (Athi, 2026-09-05: "if we try ordering from another shop instead of the storefront? their GSTIN and so on").
   * When the buyer is a registered business the seller's books want a party ledger with the buyer's GSTIN, the place of
   * supply, and the tax split — all of it already on the chit's invoice (the same engine that prints the invoice tab).
   * The invoice is read once here and handed to the adapter as `order.b2b`; a walk-in order has none and books as before.
   */
  try {
    const invoice = await cb.invoice(chit_id);
    const b2bInfo = b2bOf(invoice, order);
    if (b2bInfo && b2bInfo.total == null) return refuseVoucher({ cb, adapter, log, chit_id, order });
    if (b2bInfo) {
      order.b2b = b2bInfo; await ensureBuyerParty(adapter, b2bInfo.buyer, log);
    }
  } catch (e) {
    /* ⚠️ A FAILED READ IS NOT "NO GSTIN". Booking a registered buyer as a walk-in because the API blinked (a redeploy, 11:32 on
       the first live day) would be a wrong voucher that nothing revisits. Leave the order unpushed; the next catch-up retries. */
    receipts.add({ kind: 'order', ref: chit_id, hash: hashOf(order), outcome: 'failed', why: 'invoice read: ' + e.message });
    log('order ' + chit_id.slice(0, 8) + ' deferred — invoice read failed (' + e.message + '); retried at the next catch-up');
    return { chit_id, outcome: 'failed', why: 'invoice read: ' + e.message };
  }
  try { const result = await adapter.pushOrder(order);
    /* ⚠️ A DRY RUN IS NOT A PUSH (first live day, 2026-09-05): it used to write outcome 'ok' with their_ref 'dry-run', and the
       real `once` then said "already pushed". A dry run leaves a 'dry' receipt — visible in the file, never a duplicate. */
    if (result && result.ref === 'dry-run') { receipts.add({ kind: 'order', ref: chit_id, hash: hashOf(order), outcome: 'dry' }); await tellBooks(cb, 'order', chit_id, { system: adapter.name, outcome: 'dry', why: 'dry run — nothing posted' }); return { chit_id, outcome: 'dry' }; }
    receipts.add({ kind: 'order', ref: chit_id, hash: hashOf(order), outcome: 'ok', their_ref: (result && result.ref) || null, ...(result && result.their_id ? { their_id: result.their_id } : {}), ...(result && result.their_party ? { their_party: result.their_party } : {}) }); await tellBooks(cb, 'order', chit_id, { system: adapter.name, ref: (result && result.ref) || null, outcome: 'ok', why: booksGate(chit, cb.policy).why }); log('order ' + chit_id.slice(0, 8) + ' → ' + adapter.name + ' ' + ((result && result.ref) || 'ok')); return { chit_id, outcome: 'ok', their_ref: result && result.ref }; }
  catch (e) {
    /* the same failure again (a stock item still missing, Tally still closed) is neither logged nor written twice — the
       receipts file keeps the first, the retry keeps trying quietly */
    if (last && last.outcome === 'failed' && last.why === e.message) return { chit_id, outcome: 'failed', why: e.message, repeat: true };
    receipts.add({ kind: 'order', ref: chit_id, hash: hashOf(order), outcome: 'failed', why: e.message }); await tellBooks(cb, 'order', chit_id, { system: adapter.name, outcome: 'failed', why: e.message }); log('order ' + chit_id.slice(0, 8) + ' failed: ' + e.message); return { chit_id, outcome: 'failed', why: e.message };
  }
}
/**
 * ⭐ THE BUYER'S SIDE — ONE CHIT, TWO BOOKS (Athi, 2026-09-05: "when the buyer has a system, the sales record from the seller
 * needs to be added into the buyer system — materials, qty and so on; attach the receipt, the GST claim, the arithmetic").
 * An order I PLACED that I have marked completed (goods received, the invoice frozen on my copy) becomes a PURCHASE in my
 * books: the seller as a supplier (Sundry Creditors, their GSTIN), the materials as stock items (created if I never stocked
 * them — unit, HSN, rate from the seller's line), a Purchase voucher with the input tax as my ITC claim, referenced by the
 * same CB-<8> the seller's Sales voucher carries. The arithmetic is checked here: the voucher's input tax must equal what
 * our own ledger calls my ITC for that chit; a difference is logged and the voucher still posts (the books decide).
 */
function purchaseOf(chit, invoice) {
  const header = chit.header || chit.chit || chit; const I = (invoice && invoice.invoice) || {}; const S = I.SellerDtls || {}; const heads = (invoice && invoice.heads) || {};
  const seller = { name: S.LglNm || S.TrdNm || (invoice && invoice.seller && invoice.seller.LglNm) || header.receiver_display_name || 'Supplier', gstin: S.Gstin || (invoice && invoice.seller && invoice.seller.Gstin) || null,
                   state_code: S.State || (S.Gstin ? String(S.Gstin).slice(0, 2) : null), addr: [S.Addr1, S.Addr2].filter(Boolean).join(', '), loc: S.Loc || '', pin: S.Pin || '', reg_type: 'Regular' };
  const items = (I.ItemList || []).map((itemsResult) => ({ name: itemsResult.PrdDesc, hsn: itemsResult.HsnCd || null, qty: Number(itemsResult.Qty) || 0, unit: itemsResult.Unit || 'nos', rate: Number(itemsResult.UnitPrice) || 0, discount: Number(itemsResult.Discount) || 0, ass: Number(itemsResult.AssAmt) || 0, gst_rate: Number(itemsResult.GstRt) || 0, cgst: Number(itemsResult.CgstAmt) || 0, sgst: Number(itemsResult.SgstAmt) || 0, igst: Number(itemsResult.IgstAmt) || 0 }));
  const taxes = { cgst: Number(heads.cgst) || 0, sgst: Number(heads.sgst) || 0, igst: Number(heads.igst) || 0, cess: Number(heads.cess) || 0 };
  return { chit_id: header.chit_id, at: (I.frozen_at || header.updated_at || header.created_at || null), ref: 'CB-' + String(header.chit_id).slice(0, 8), seller, items, taxes, taxable: Number(heads.taxable) || 0, total: Number(heads.total) || 0,
           itc_claim: Math.round(((taxes.cgst + taxes.sgst + taxes.igst + taxes.cess)) * 100) / 100, place_of_supply: (I._cb && I._cb.place_of_supply) || null, buyer_state: (I.BuyerDtls && I.BuyerDtls.State) || null, frozen: !!(invoice && invoice.frozen) };
}
/* CON-210: their input tax against ours; no figure back = not checked, said in words */
function itcCheck(system, result, claim) {
  const booked = result && result.input_tax != null ? Math.round(Number(result.input_tax) * 100) / 100 : null;
  if (booked == null) return { booked, note: 'input tax not checked: ' + system + ' gave no figure back' };
  return { booked, note: Math.abs(booked - claim) > 0.01 ? 'input tax differs: ' + system + ' says ' + booked + ', our books say ' + claim : null };
}
/* a completed order I placed, booked once as a purchase in my books */
async function pushPurchase({ cb, adapter, receipts, log, chit_id }) {
  if (!ownsStream(cb, 'purchase', log)) return { chit_id, outcome: 'skipped', why: 'not the owner' };
  const last = receipts.last('purchase', chit_id);
  if (last && (last.outcome === 'ok' || last.outcome === 'skipped')) return { chit_id, outcome: 'duplicate' };
  if (!adapter.pushPurchase) { receipts.add({ kind: 'purchase', ref: chit_id, hash: '-', outcome: 'skipped', why: adapter.name + ' has no pushPurchase' }); return { chit_id, outcome: 'skipped' }; }
  let chit; try { chit = await cb.chit(chit_id); } catch (e) { return { chit_id, outcome: 'failed', why: 'read: ' + e.message }; }
  /* ⚠️ COMPLETION IS THE SELLER'S ACT, LOGGED ON MY COPY. A status change updates only the RECEIVED copy (the seller's) and
     writes a state_log row on EVERY party's copy — so the buyer's copy stays "pending" while its log says "completed by
     the seller". That row is the trigger; the buyer's own status (a chit the seller sent to me) counts too. */
  const header = chit.header || chit.chit || chit; const logRows = chit.state_log || chit.log || (chit.detail && chit.detail.state_log) || [];
  const done = /^(completed|delivered|closed)$/.test(String(header.current_status || header.status || '')) || logRows.some((result) => /^(completed|delivered|closed)$/.test(String(result.new_status || result.to_status || result.status || '')));
  const dead = /^(cancelled|rejected)$/.test(String(header.current_status || '')) || logRows.some((result) => /^(cancelled|rejected)$/.test(String(result.new_status || result.to_status || '')));
  if (dead) { receipts.add({ kind: 'purchase', ref: chit_id, hash: '-', outcome: 'skipped', why: 'cancelled' }); return { chit_id, outcome: 'skipped' }; }
  if (!done) return { chit_id, outcome: 'waiting' };
  let invoice; try { invoice = await cb.invoice(chit_id); } catch (e) { receipts.add({ kind: 'purchase', ref: chit_id, hash: '-', outcome: 'failed', why: 'invoice read: ' + e.message }); return { chit_id, outcome: 'failed', why: e.message }; }
  const purchase = purchaseOf(chit, invoice);
  if (!purchase.items.length) { receipts.add({ kind: 'purchase', ref: chit_id, hash: hashOf(purchase), outcome: 'skipped', why: 'no lines on the invoice' }); return { chit_id, outcome: 'skipped' }; }
  try {
    if (adapter.ensureSupplier) { const supplierResult = await adapter.ensureSupplier(purchase.seller); if (supplierResult && supplierResult.created) log('supplier ledger created: ' + supplierResult.created); }
    if (adapter.ensureItems) { const itemsResult = await adapter.ensureItems(purchase.items); if (itemsResult && itemsResult.created && itemsResult.created.length) log('stock items created: ' + itemsResult.created.join(' · ')); }
    const result = await adapter.pushPurchase(purchase);
    if (result && result.ref === 'dry-run') { receipts.add({ kind: 'purchase', ref: chit_id, hash: hashOf(purchase), outcome: 'dry' }); return { chit_id, outcome: 'dry' }; }
    const itcTax = itcCheck(adapter.name, result, purchase.itc_claim);
    if (itcTax.note) log('purchase ' + chit_id.slice(0, 8) + ' · ' + itcTax.note);
    receipts.add({ kind: 'purchase', ref: chit_id, hash: hashOf(purchase), outcome: 'ok', their_ref: (result && result.ref) || null, itc: purchase.itc_claim, itc_theirs: itcTax.booked, total: purchase.total });
    await tellBooks(cb, 'purchase', chit_id, { system: adapter.name, ref: (result && result.ref) || null, outcome: 'ok', why: ['completed by the seller', itcTax.note].filter(Boolean).join(' · ') });
    log('purchase ' + chit_id.slice(0, 8) + ' → ' + adapter.name + ' ' + ((result && result.ref) || '') + ' · ' + purchase.total + ' incl. ITC ' + purchase.itc_claim);
    return { chit_id, outcome: 'ok', their_ref: result && result.ref, itc: purchase.itc_claim };
  } catch (e) { receipts.add({ kind: 'purchase', ref: chit_id, hash: hashOf(purchase), outcome: 'failed', why: e.message }); log('purchase ' + chit_id.slice(0, 8) + ' failed: ' + e.message); return { chit_id, outcome: 'failed', why: e.message }; }
}
/** every order I placed that the seller has completed (their act, on my copy's log) and I have not yet booked as a purchase */
async function syncPurchases({ cb, adapter, receipts, log }) {
  const sent = await cb.sent(100);
  const rows = (sent.chits || sent.rows || sent.items || (Array.isArray(sent) ? sent : [])).filter((result) => /^(order|offer)$/.test(String(result.purpose || '')) && !/^(cancelled|rejected)$/.test(String(result.current_status || result.status || '')));
  const out = [];
  for (const r of rows) {
    const id = r.chit_id || r.id; if (!id) continue;
    const last = receipts.last('purchase', id); if (last && (last.outcome === 'ok' || last.outcome === 'skipped')) { out.push({ chit_id: id, outcome: 'duplicate' }); continue; }
    out.push(await pushPurchase({ cb, adapter, receipts, log, chit_id: id }));
  }
  return out;
}
/** catch-up: every received order in the inbox without an ok receipt */
async function catchUp({ cb, adapter, receipts, log }) {
  const inbox = await cb.inbox();
  const rows = (inbox.chits || inbox.rows || inbox.items || (Array.isArray(inbox) ? inbox : [])).filter((result) => /^(order|offer)$/.test(String(result.purpose || '')));
  const out = [];
  for (const r of rows) { const id = r.chit_id || r.id; if (!id) continue; out.push(await pushOrder({ cb, adapter, receipts, log, chit_id: id })); }
  /* payments recorded while we were away: every pushed order without a receipt receipt */
  for (const r of rows) { const id = r.chit_id || r.id; if (!id) continue; const orderReceipt = receipts.last('order', id); if (orderReceipt && orderReceipt.outcome === 'ok' && !receipts.last('receipt', id)) { try { await pushReceipt({ cb, adapter, receipts, log, chit_id: id }); } catch (e) { log('receipt catch-up: ' + e.message); } } }
  return out;
}
/** live: hold the push stream; on an arrival push that order; reconnect with backoff; the catch-up runs first */
async function watchOrders({ cb, adapter, receipts, log, onEvent, signal, role }) {
  /* ⚠️ A BUYER-ONLY CONNECTOR NEVER BOOKS SALES (found live 2026-09-05: Chola's buyer window tried to post Chola's own
     service jobs as Sales vouchers into a company that has no such stock items). The seller side runs for seller/both. */
  const sells = !/^buyer$/.test(String(role || 'seller'));
  if (sells) await catchUp({ cb, adapter, receipts, log });
  /* ⭐ EVERY beat carries what the first one did (2026-09-07): whether the other system answered, and which streams this kit can carry —
     so a source that dies at 8pm shows on the screen, and a stream handed over in Settings is picked up here with nobody at the PC. */
  const beat = async () => {
    const beatReply = await cb.heartbeat({ name: (cb.name || adapter.name + ' connector'), adapter: adapter.name, counters: counts(receipts), note: 'watching',
                                    tally: cb.tally || {}, streams: cb.streams || undefined, source: cb.source || undefined });
    if (beatReply && beatReply.policy) { if (cb.policy && cb.policy.books_at !== beatReply.policy.books_at) log('policy: orders go to the books at "' + beatReply.policy.books_at + '"'); cb.policy = beatReply.policy; }
    if (beatReply && Array.isArray(beatReply.owns)) {
      const before = (cb.owns || []).join(',');
      cb.owns = beatReply.owns; cb.stream_owner = beatReply.stream_owner || {};
      if (before !== cb.owns.join(',')) { cb._said = {}; log('carrying: ' + (cb.owns.join(' · ') || 'nothing — every stream belongs to another connector')); }
    }
    return beatReply;
  };
  await beat(); const timer = setInterval(beat, 5 * 60 * 1000); if (signal) signal.addEventListener('abort', () => clearInterval(timer));
  let backoff = 3000;
  while (!(signal && signal.aborted)) {
    try {
      const ticket = await cb.ticket();
      const res = await fetch(cb.api + '/api/events/stream?t=' + encodeURIComponent(ticket.ticket), { signal });
      if (!res.ok || !res.body) throw new Error('stream ' + res.status);
      log('stream up'); backoff = 3000;
      const reader = res.body.getReader(); const decoder = new TextDecoder(); let buf = '';
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        buf += decoder.decode(value, { stream: true });
        let i; while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const eventMatch = /^event: (\S+)/m.exec(chunk), data = /^data: (.*)$/m.exec(chunk);
          if (eventMatch && eventMatch[1] === 'cb' && data) { let payload = {}; try { payload = JSON.parse(data[1]); } catch (_) {} if (onEvent) onEvent(payload);
            if (sells && (payload.kind === 'chit' || payload.kind === 'books' || payload.kind === 'task') && payload.id) await pushOrder({ cb, adapter, receipts, log, chit_id: payload.id });
            /* a bell without the chit id (an order composed by another shop rings `{kind:'chit', who}` only) → the inbox says which */
            else if (sells && payload.kind === 'chit') { try { await catchUp({ cb, adapter, receipts, log }); } catch (e) { log('catch-up on bell: ' + e.message); } }
            /* the seller marked it paid (or a gateway did): the Receipt voucher */
            if (payload.kind === 'paid' && payload.id) { try { await pushReceipt({ cb, adapter, receipts, log, chit_id: payload.id }); } catch (e) { log('receipt: ' + e.message); } }
            /* the storefront asked for fresh stock: read the source now, write the stamped figures */
            if (payload.kind === 'ask' && payload.what === 'stock') { try { await syncStock({ cb, adapter, receipts, log, codes: payload.codes }); } catch (e) { log('stock on demand: ' + e.message); } } }
        }
      }
      log('stream closed');
    } catch (e) { if (signal && signal.aborted) break; log('stream error: ' + e.message + ' — retry in ' + backoff / 1000 + 's'); }
    await new Promise((ok) => setTimeout(ok, backoff)); backoff = Math.min(backoff * 2, 60000);
  }
}
function counts(receipts) { const chit = { products_ok: 0, orders_ok: 0, stock_ok: 0, receipts_ok: 0, purchases_ok: 0, failed: 0 }; for (const r of receipts.rows) { if (r.outcome === 'ok') { if (r.kind === 'product') chit.products_ok++; else if (r.kind === 'receipt') chit.receipts_ok++; else if (r.kind === 'purchase') chit.purchases_ok++; else if (r.kind === 'order') chit.orders_ok++; else if (r.kind === 'stock') chit.stock_ok++; } else if (r.outcome === 'failed') chit.failed++; } return chit; }
/**
 * ⭐⭐ A KIT KEEPS ITSELF CURRENT (2026-09-08). Athi: *"build the kit update path."*
 * Until now a kit was frozen at the day it was downloaded — every fix meant somebody re-downloading a zip over the old folder, and
 * the counter made it obvious: a new screen shipped and the shop PC went on serving the old one.
 * It asks the server what the kit SHOULD be, compares the hashes with what is on this PC, and fetches only what differs.
 *   live   — files nothing is running (the counter's page): written straight away.
 *   staged — the running program itself: written as <name>.new for the next start, because replacing code under a shop that is
 *            billing is exactly the kind of cleverness rule 4 forbids.
 * ⚠️ NOTHING IS WRITTEN THAT DOES NOT MATCH THE HASH IT WAS PROMISED. A truncated download is a broken till on a shop counter.
 * ⚠️ IT NEVER THROWS. The line being down, or a key that lost its approval, must look like "no update today", not like a crash.
 */
async function kitUpdate({ cb, dir, log, live, staged }) {
  const logLine = log || (() => {});
  const want = { live: live || [], staged: staged || [] };
  const out = { version: null, updated: [], staged: [], checked: 0 };
  let manifest = null;
  try { manifest = await cb.call('GET', '/api/integrations/kit'); } catch (_) { return null; }
  if (!manifest || !Array.isArray(manifest.files)) return null;
  out.version = manifest.version || null;
  const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  for (const f of manifest.files) {
    const wanted = want.live.indexOf(f.name) >= 0 ? 'live' : (want.staged.indexOf(f.name) >= 0 ? 'staged' : null);
    if (!wanted) continue;
    out.checked++;
    const here = path.join(dir, f.name);
    const target = wanted === 'live' ? here : here + '.new';
    try {
      if (fs.existsSync(here) && sha256(fs.readFileSync(here)) === f.sha256) {
        if (fs.existsSync(target) && target !== here) fs.unlinkSync(target);   /* it caught up another way; nothing is pending */
        continue;
      }
      if (fs.existsSync(target) && target !== here && sha256(fs.readFileSync(target)) === f.sha256) { out.staged.push(f.name); continue; }
      const fetched = await cb.call('GET', '/api/integrations/kit/' + f.name);
      const body = (fetched && typeof fetched.raw === 'string') ? fetched.raw : null;      /* a .js file is not JSON; CB.call hands it back as raw */
      if (body === null) { logLine('update: ' + f.name + ' came back in a shape I do not understand — kept what is here'); continue; }
      const buf = Buffer.from(body, 'utf8');
      if (sha256(buf) !== f.sha256) { logLine('update: ' + f.name + ' did not arrive whole — kept what is here'); continue; }
      const tmp = target + '.tmp';
      fs.writeFileSync(tmp, buf); fs.renameSync(tmp, target);                  /* through a temp file: never half a file on disk */
      (wanted === 'live' ? out.updated : out.staged).push(f.name);
    } catch (e) { logLine('update: ' + f.name + ' — ' + e.message); }
  }
  return out;
}
/**
 * ⚠️⚠️ `opts.keyless` EXISTS FOR THE COUNTER ALONE ([TILL-121]). Without it this threw on a PC that had never
 * been paired — so till.js died before its HTTP server existed, and the sign-in screen that server is supposed to offer could never be reached. The only way to get a key was to already have one.
 * ⚠️ THE CONNECTOR STILL REFUSES. index.js syncs in the background with nobody watching: it has no way to ask
 * for a key and nothing to show, so for it a keyless config remains a hard stop. A counter has a screen.
 */
/** the YYYY-MM-DD of a moment in an IANA zone (none named = this PC's), the twin of the page's dayInZone (till.html); '' for no moment or a zone Intl refuses */
function dayInZone(moment, zone) {
  const at = new Date(moment);
  if (isNaN(at)) return '';
  const parts = {}, format = dayFormat(zone);
  if (!format) return '';
  format.formatToParts(at).forEach((part) => { parts[part.type] = part.value; });
  return parts.year + '-' + parts.month + '-' + parts.day;
}
/** one formatter a zone: the roll-up asks this for every bill on disk */
const DAY_FORMATS = new Map();
function dayFormat(zone) {
  if (!DAY_FORMATS.has(zone)) DAY_FORMATS.set(zone, newDayFormat(zone));
  return DAY_FORMATS.get(zone);
}
/** null for a zone Intl refuses, said once */
function newDayFormat(zone) {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' };
  if (zone) options.timeZone = zone;
  try { return new Intl.DateTimeFormat('en-US', options); }
  catch (e) { console.warn('the time zone ' + zone + ' is not known here, so this PC\'s own day is used: ' + e.message); return null; }
}

function loadConfig(file, opts) {
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!cfg.api) throw new Error('config needs api');
  if (!cfg.key && !(opts && opts.keyless)) throw new Error('config needs api and key (mint one under Settings › Integrations, scope connector)');
  cfg.receipts = cfg.receipts || path.join(path.dirname(file), 'receipts.jsonl');
  return cfg;
}
module.exports = { dayInZone, kitUpdate, booksGate, ownsStream, pushPurchase, syncPurchases, purchaseOf, pushReceipt, paymentOf, counts, syncStock, syncProfile, CB, Receipts, syncProducts, evaluate, pushOrder, catchUp, watchOrders, orderOf, b2bOf, loadConfig, hashOf };
