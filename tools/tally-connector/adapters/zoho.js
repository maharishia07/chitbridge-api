/*
 * OWNS      the Zoho Books adapter over its REST api with fetch
 * CALLED BY tools/tally-connector/index.js and setup.js (adapter by name), tests/connector-kit.test.js, tests/con-55-zoho-refresh.test.cjs
 * FLOW      index.js or setup.js builds it from the config, readProducts() reads items, pushOrder() creates an invoice, pushReceipt() records the payment, tokens are renewed through _configFile
 * CARD      23-connectors-and-integrations/tally-connector
 */
/**
 * ADAPTER: Zoho Books (REST) — the shape a hosted system attaches through: fetch() instead of a local port.
 *   readProducts(): GET /books/v3/items?organization_id=…            → { items:[{ item_id, name, sku, unit, rate, hsn_or_sac, status }] }
 *   pushOrder():    POST /books/v3/invoices?organization_id=…       { customer_name?, reference_number, line_items:[{ name, quantity, rate, discount }] }
 *   pushReceipt():  POST /books/v3/customerpayments               { customer_id, payment_mode, amount, reference_number, invoices:[{ invoice_id, amount_applied }] } (2026-09-05)
 *   ensure():       the one Walk-in contact (every invoice needs a customer_id) · ensureParty(buyer): a customer with gst_no + place_of_contact, once
 *   B2B invoices carry customer_id · gst_treatment business_gst · gst_no · place_of_supply (two-letter state) · the org GST tax group per line
 * Auth: an OAuth2 access token ("Zoho-oauthtoken …"); refresh is the person's Zoho app setting (docs/zoho.md). Region-aware
 * base URL (com · in · eu · …).
 *
 * ⚠️ WRITTEN FROM ZOHO'S PUBLISHED API, PROVEN AGAINST fake-zoho.js — not yet against a live Zoho organisation. The first
 * live run may need a field name (customer_id vs customer_name, item_id on lines) corrected in this one file.
 */
'use strict';
/* one row of the organisation's tax list, a single tax or a tax group, in one shape */
const taxRow = (t) => ({
  id: t.tax_id || t.tax_group_id, name: String(t.tax_name || t.tax_group_name || ''),
  pct: Number(t.tax_percentage != null ? t.tax_percentage : t.tax_group_percentage),
  group: String(t.tax_type || '') === 'tax_group' || !!t.tax_group_id,
  igst: String(t.tax_specific_type || '').toLowerCase() === 'igst' || /^igst/i.test(String(t.tax_name || '')) });

/* the tax for a rate: IGST across states, the CGST+SGST group inside one. CON-210: never the other kind as a fall-back, a wrong one is a wrong return, so the order waits */
function pickTax(taxes, rate, interstate) {
  const same = taxes.filter((t) => t.pct === Number(rate));
  const hit = interstate ? same.find((t) => t.igst) : (same.find((t) => t.group && !t.igst) || same.find((t) => !t.igst));
  /* a list with taxes but none for this rate is a gap too; only an entirely empty list is an organisation without GST */
  if (!hit && Number(rate) > 0 && (interstate || taxes.length)) {
    const missing = new Error('Zoho has no ' + (interstate ? 'IGST ' : 'CGST + SGST group for ') + rate + '% in its tax list — add it in Zoho (Settings, Taxes); this one waits and is tried again at the next catch-up');
    missing.code = 'ZOHO_TAX_MISSING'; throw missing;
  }
  return hit ? hit.id : null;
}

/* one answer for both sides (sales and purchases, CON-210): the bill's own tax wins (a hotel or repair bill is CGST + SGST whatever the buyer's state); only a bill with neither asks the two states */
function acrossStates(taxes, from, to) {
  if (Number(taxes.igst) > 0) return true;
  if (Number(taxes.cgst) > 0 || Number(taxes.sgst) > 0) return false;
  return !!(from && to && from !== to);
}

/* input tax as ZOHO worked it out on the bill it returns; null = it gave no figure, so nothing is checked (never our own sum against itself) */
function theirInputTax(bill) {
  if (bill.tax_total != null) return Number(bill.tax_total);
  return Array.isArray(bill.taxes) && bill.taxes.length ? bill.taxes.reduce((sum, t) => sum + Number(t.tax_amount || 0), 0) : null;
}

/* one line of a purchase as Zoho's bill takes it; a lower assessable value than quantity x rate is sent as a discount */
function billLine(it, tax_id) {
  return { name: it.name, quantity: it.qty, rate: it.rate, unit: it.unit || undefined, ...(it.hsn ? { hsn_or_sac: it.hsn } : {}), ...(it.rate > 0 && it.ass < Math.round(it.rate * it.qty * 100) / 100 ? { discount: (Math.round((1 - it.ass / (it.rate * it.qty)) * 10000) / 100) + '%' } : {}), ...(tax_id ? { tax_id } : {}) };
}

/* the Zoho Books adapter: the same functions as every adapter (core.js), speaking Zoho's REST api */
module.exports = function zohoAdapter(cfg) {
  const z = Object.assign({ base: 'https://www.zohoapis.in', org: '', token: '', customer_name: 'Walk-in', client_id: '', client_secret: '', refresh_token: '', token_at: 0 }, cfg.zoho || {});
  const dry = !!cfg.dry, log = cfg.log || (() => {});
  const H = () => ({ Authorization: 'Zoho-oauthtoken ' + z.token, 'Content-Type': 'application/json' });
  /* ⭐ THE TOKEN RENEWS ITSELF (2026-09-06). Zoho's access token lives an hour; the refresh token lives until revoked. With client_id,
     client_secret and refresh_token in connector.json the adapter renews before the first call of a run when the token is older than
     50 minutes, and once more on a 401 — then writes the new token back to connector.json so the next run starts warm. Without a
     refresh token it behaves as before (a pasted access token, replaced by hand when it dies). Accounts host follows the API region. */
  const accounts = () => 'https://accounts.zoho.' + ((z.base.match(/zohoapis\.([a-z.]+)/) || [])[1] || 'com');
  async function tokenCall(params) {
    const r = await fetch(accounts() + '/oauth/v2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
    const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error('Zoho OAuth: ' + (j.error || r.status)); return j;
  }
  function persist() { try { if (cfg._configFile) { const all = JSON.parse(require('fs').readFileSync(cfg._configFile, 'utf8')); all.zoho = Object.assign({}, all.zoho || {}, { token: z.token, token_at: z.token_at, refresh_token: z.refresh_token }); require('fs').writeFileSync(cfg._configFile, JSON.stringify(all, null, 2) + '\n'); } } catch (_) {} }
  async function refresh() {
    if (!z.refresh_token || !z.client_id || !z.client_secret) return false;
    const j = await tokenCall({ grant_type: 'refresh_token', client_id: z.client_id, client_secret: z.client_secret, refresh_token: z.refresh_token });
    z.token = j.access_token; z.token_at = Date.now(); persist(); log('zoho: access token renewed'); return true;
  }
  /** exchangeCode(code): a Self Client grant code (10-minute life) → refresh token + access token, kept in connector.json */
  async function exchangeCode(code) {
    const j = await tokenCall({ grant_type: 'authorization_code', client_id: z.client_id, client_secret: z.client_secret, code: String(code || '').trim() });
    if (!j.refresh_token) throw new Error('Zoho gave no refresh token — generate the code again with scope ZohoBooks.fullaccess.all (a code can be used once, within 10 minutes)');
    z.refresh_token = j.refresh_token; z.token = j.access_token; z.token_at = Date.now(); persist(); return { refresh_token: z.refresh_token, access_token: z.token };
  }
  let _fresh = null;
  async function call(method, p, body, _retried) {
    if (!_fresh) { _fresh = (async () => { try { if (z.refresh_token && (!z.token || Date.now() - Number(z.token_at || 0) > 50 * 60 * 1000)) await refresh(); } catch (e) { log('zoho: ' + e.message); } })(); }
    await _fresh;
    const url = z.base.replace(/\/$/, '') + p + (p.includes('?') ? '&' : '?') + 'organization_id=' + encodeURIComponent(z.org);
    const r = await fetch(url, { method, headers: H(), body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (_) { j = { raw: t }; }
    if (r.status === 401 && !_retried && await refresh().catch(() => false)) return call(method, p, body, true);
    if (!r.ok || (j && j.code && j.code !== 0)) throw new Error('Zoho ' + r.status + ' ' + ((j && j.message) || t.slice(0, 120)));
    return j;
  }
  /** organisations this token may see — setup lists them so nobody hunts for an id (organization_id is not needed for this call) */
  async function organisations() {
    await (_fresh || Promise.resolve()); if (!_fresh) { _fresh = Promise.resolve(); if (z.refresh_token && !z.token) await refresh(); }
    const r = await fetch(z.base.replace(/\/$/, '') + '/books/v3/organizations', { headers: H() }); const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Zoho ' + r.status + ' ' + (j.message || '')); return (j.organizations || []).map((o) => ({ id: String(o.organization_id), name: o.name, country: o.country_code, currency: o.currency_code }));
  }
  /* GST state code (first two digits of a GSTIN) → the two-letter code Zoho's place_of_supply / place_of_contact take */
  const STATE_ABBR = { '01': 'JK', '02': 'HP', '03': 'PB', '04': 'CH', '05': 'UK', '06': 'HR', '07': 'DL', '08': 'RJ', '09': 'UP', '10': 'BR', '11': 'SK', '12': 'AR', '13': 'NL', '14': 'MN', '15': 'MZ', '16': 'TR', '17': 'ML', '18': 'AS', '19': 'WB', '20': 'JH', '21': 'OD', '22': 'CG', '23': 'MP', '24': 'GJ', '26': 'DN', '27': 'MH', '29': 'KA', '30': 'GA', '31': 'LD', '32': 'KL', '33': 'TN', '34': 'PY', '35': 'AN', '36': 'TS', '37': 'AP', '38': 'LA' };
  const abbr = (code) => STATE_ABBR[String(code || '').padStart(2, '0')] || null;
  /** where the supply is made, as Zoho's two-letter code: the bill's place of supply, else the buyer's state (purchases and sales) */
  const supplyState = (place, buyer) => { const code = place || buyer; return code ? abbr(code) || String(code).toUpperCase() : null; };
  let _taxes = null, _walkin = null, _home;
  /** the organisation's own state, read off its GSTIN — a supply that leaves it is IGST, one that stays is CGST + SGST */
  async function homeState() {
    if (_home !== undefined) return _home;
    try { const o = (await call('GET', '/books/v3/organizations/' + encodeURIComponent(z.org))).organization || {};
      const g = (o.tax_settings && (o.tax_settings.tax_reg_no || o.tax_settings.gst_no)) || o.tax_reg_no || o.gst_no || '';
      _home = abbr(String(g).slice(0, 2)) || null; } catch (_) { _home = null; }
    return _home;
  }
  /** ⭐ the org's tax list, read once: GST5 · GST12 … are tax GROUPS (CGST + SGST, same state); IGST5 · IGST12 … are single taxes for
      an interstate supply. A line names ONE of them by id — asking by rate alone picks the wrong one half the time (2026-09-07). */
  async function taxIdFor(rate, interstate) {
    if (rate == null || !(Number(rate) >= 0)) return null;
    if (!_taxes) {
      try { const j = await call('GET', '/books/v3/settings/taxes');
        _taxes = (j.taxes || []).concat(j.tax_groups || []).map(taxRow);
      } catch (e) {
        /* ⚠️ SEC3: a tax list that did not load is NOT "no taxes" — it booked every order untaxed without a word (and cached the
           empty list for the run). Stop: the order waits (core.pushOrder keeps a 'failed' receipt and retries at the next catch-up). */
        _taxes = null;
        const x = new Error('Zoho tax list could not be read (' + e.message + ') — the order waits, untaxed booking refused; retried at the next catch-up');
        x.code = 'ZOHO_TAX_LIST'; throw x;
      }
    }
    try { return pickTax(_taxes, rate, interstate); } catch (e) { _taxes = null; throw e; }   /* a tax added in Zoho is read again at the next try */
  }
  async function findContact(name) {
    try { const j = await call('GET', '/books/v3/contacts?search_text=' + encodeURIComponent(name)); return (j.contacts || []).find((c) => String(c.contact_name).toLowerCase() === String(name).toLowerCase()) || null; } catch (_) { return null; }
  }
  return {
    name: 'zoho', exchangeCode, organisations,
    /** the one contact every walk-in order books under (Zoho needs a customer_id on every invoice) */
    async ensure() {
      const name = z.customer_name || 'Walk-in';
      let c = await findContact(name);
      if (!c) { if (dry) { log('[dry] would create contact ' + name); return { existing: [], created: [], would_create: [name] }; } const j = await call('POST', '/books/v3/contacts', { contact_name: name, contact_type: 'customer', gst_treatment: 'consumer' }); c = j.contact || {}; _walkin = c.contact_id || null; return { existing: [], created: [name] }; }
      _walkin = c.contact_id || null; return { existing: [name], created: [] };
    },
    /** a registered buyer → a customer contact with their GSTIN and place of contact, once (B2B, 2026-09-05) */
    async ensureParty(buyer) {
      const name = String(buyer.name || buyer.gstin || 'Customer').trim().slice(0, 200);
      const have = await findContact(name);
      if (have) return { name, created: null, customer_id: have.contact_id };
      const body = { contact_name: name, company_name: name, contact_type: 'customer', gst_treatment: 'business_gst', gst_no: buyer.gstin, place_of_contact: abbr(buyer.state_code) || undefined,
        billing_address: (buyer.addr || buyer.loc || buyer.pin) ? { address: buyer.addr || '', city: buyer.loc || '', zip: buyer.pin || '', state: abbr(buyer.state_code) || '', country: 'India' } : undefined };
      if (dry) { log('[dry] Zoho contact:\n' + JSON.stringify(body, null, 2)); return { name, created: null, would_create: name }; }
      const j = await call('POST', '/books/v3/contacts', body); const c = j.contact || {};
      return { name, created: name, customer_id: c.contact_id || null };
    },
    async readProducts() {
      const out = []; let page = 1;
      while (page < 50) {
        const j = await call('GET', '/books/v3/items?page=' + page + '&per_page=200');
        for (const it of (j.items || [])) if (!it.status || it.status === 'active') out.push({ name: it.name, code: it.sku || it.item_id, unit: it.unit || 'nos', price: Number(it.rate) || 0, hsn: it.hsn_or_sac || null, category: it.category_name || null, ref: it.item_id });
        if (!(j.page_context && j.page_context.has_more_page)) break; page++;
      }
      return out;
    },
    /** Zoho items carry stock_on_hand / available_stock on the same list */
    async readStock() {
      const at = new Date().toISOString(); const out = []; let page = 1;
      while (page < 50) { const j = await call('GET', '/books/v3/items?page=' + page + '&per_page=200'); for (const it of (j.items || [])) { const q = Number(it.available_stock != null ? it.available_stock : it.stock_on_hand); if (Number.isFinite(q)) out.push({ code: it.sku || it.item_id, qty: q, at }); } if (!(j.page_context && j.page_context.has_more_page)) break; page++; }
      return out;
    },
    /** the organisation: name · address · GSTIN · PAN · phone · email · currency */
    async readProfile() {
      const j = await call('GET', '/books/v3/organizations/' + encodeURIComponent(z.org)); const o = j.organization || {}; const a = o.address || {};
      const out = { legal_name: o.name, trade_name: o.name, address: [a.street_address1, a.street_address2].filter(Boolean).join(', '), city: a.city, state: a.state, pincode: a.zip, country: a.country === 'India' ? 'IN' : a.country, phone: o.phone, email: o.email, currency: o.currency_code, gstin: (o.tax_settings && (o.tax_settings.tax_reg_no || o.tax_settings.gst_no)) || o.tax_reg_no || o.gst_no   /* ⭐ Zoho India: tax_settings.tax_reg_no (2026-09-07, read off a live organisation) */, pan: o.pan_no };
      for (const k of Object.keys(out)) if (!out[k]) delete out[k];
      return out;
    },
    /** POST /books/v3/invoices — my sale in their books, each line with the tax that fits the two states */
    async pushOrder(order) {
      /* B2B: the buyer's own contact (GSTIN, place of contact) and the place of supply from the chit's invoice; a walk-in
         books under the one Walk-in contact. The tax per line is the org's GST group for that rate — Zoho splits it. */
      const b2b = order.b2b || null;
      /* interstate is not guessed: the chit's own invoice already split the tax, and the two GSTINs say the rest */
      const pos = b2b ? supplyState(b2b.place_of_supply, (b2b.buyer || {}).state_code) : null;
      const home = b2b ? await homeState() : null;
      const interstate = !!b2b && acrossStates(b2b.taxes || {}, home, pos);
      let customer_id = null;
      if (b2b) { const p = await this.ensureParty(b2b.buyer); customer_id = p.customer_id || null; }
      if (!customer_id) { if (!_walkin) await this.ensure(); customer_id = _walkin; }
      const lines = [];
      for (const l of order.lines) {
        const listed = l.list_price != null ? l.list_price : l.price, gross = Math.round(listed * l.qty * 100) / 100;
        const amount = l.total != null ? Math.round(Number(l.total) * 100) / 100 : gross;
        const disc = gross > 0 && amount < gross ? (Math.round((1 - amount / gross) * 10000) / 100) + '%' : undefined;   /* an offer = a discount on the line, the amount stays the chit's */
        const rate = l.gst_rate != null ? l.gst_rate : (b2b && (b2b.items.find((x) => x.name === l.name) || {}).rate);
        const tax_id = b2b ? await taxIdFor(rate, interstate) : null;
        lines.push({ name: l.name, description: l.code ? 'code ' + l.code : undefined, quantity: l.qty, rate: listed, unit: l.unit || undefined, discount: disc, ...(l.hsn ? { hsn_or_sac: l.hsn } : {}), ...(tax_id ? { tax_id } : {}) });
      }
      const body = { customer_id: customer_id || undefined, ...(customer_id ? {} : { customer_name: z.customer_name || order.buyer }), reference_number: 'CB-' + String(order.chit_id).slice(0, 8), date: (order.at || new Date().toISOString()).slice(0, 10),
        notes: 'ChitBridge order ' + order.chit_id + ' from ' + order.buyer + ((order.lines || []).some((l) => l.offer && l.offer.label) ? ' · offers: ' + [...new Set(order.lines.filter((l) => l.offer && l.offer.label).map((l) => l.offer.label))].join(', ') : ''),
        ...(b2b ? { gst_treatment: 'business_gst', gst_no: b2b.buyer.gstin, place_of_supply: pos || undefined } : { gst_treatment: 'consumer' }),
        line_items: lines };
      if (dry) { log('[dry] Zoho invoice for ' + order.chit_id + ':\n' + JSON.stringify(body, null, 2)); return { ref: 'dry-run' }; }
      const j = await call('POST', '/books/v3/invoices', body);
      const inv = j.invoice || {}; return { ref: inv.invoice_number || inv.invoice_id || 'created', their_id: inv.invoice_id || null, their_party: inv.customer_id || null };
    },
    /* ══ THE BUYER'S SIDE: the seller as a vendor, the purchase as a Bill (Zoho's purchase invoice) with the ITC on the lines ══ */
    async ensureSupplier(seller) {
      const name = String(seller.name || seller.gstin || 'Supplier').trim().slice(0, 200);
      const have = await findContact(name);
      if (have) return { name, created: null, vendor_id: have.contact_id };
      const body = { contact_name: name, company_name: name, contact_type: 'vendor', gst_treatment: seller.gstin ? 'business_gst' : 'business_none', gst_no: seller.gstin || undefined, place_of_contact: abbr(seller.state_code) || undefined,
        billing_address: (seller.addr || seller.loc || seller.pin) ? { address: seller.addr || '', city: seller.loc || '', zip: seller.pin || '', state: abbr(seller.state_code) || '', country: 'India' } : undefined };
      if (dry) { log('[dry] Zoho vendor:\n' + JSON.stringify(body, null, 2)); return { name, created: null, would_create: name }; }
      const j = await call('POST', '/books/v3/contacts', body); const c = j.contact || {};
      return { name, created: name, vendor_id: c.contact_id || null };
    },
    /** POST /books/v3/bills — the seller's invoice in my books; the line tax group is my ITC, Zoho splits it from source/destination of supply */
    async pushPurchase(p) {
      const s = await this.ensureSupplier(p.seller); const vendor_id = s.vendor_id || null;
      if (!vendor_id && !dry) throw new Error('no vendor contact for ' + p.seller.name);
      const destination = supplyState(p.place_of_supply, p.buyer_state), interstate = acrossStates(p.taxes, abbr(p.seller.state_code), destination), lines = [];
      for (const it of p.items) lines.push(billLine(it, await taxIdFor(it.gst_rate, interstate)));
      const inputTax = Math.round(((p.taxes.cgst || 0) + (p.taxes.sgst || 0) + (p.taxes.igst || 0) + (p.taxes.cess || 0)) * 100) / 100;
      const body = { vendor_id: vendor_id || undefined, bill_number: p.ref, date: (p.at || new Date().toISOString()).slice(0, 10), reference_number: p.ref,
        gst_treatment: p.seller.gstin ? 'business_gst' : 'business_none', gst_no: p.seller.gstin || undefined, source_of_supply: abbr(p.seller.state_code) || undefined, destination_of_supply: destination || undefined,
        notes: 'ChitBridge purchase ' + p.chit_id + ' from ' + p.seller.name + ' · seller invoice ' + p.ref + ' · ITC ' + inputTax, line_items: lines };
      if (dry) { log('[dry] Zoho bill for ' + p.chit_id + ':\n' + JSON.stringify(body, null, 2)); return { ref: 'dry-run', input_tax: inputTax }; }
      const j = await call('POST', '/books/v3/bills', body); const b = j.bill || {};
      return { ref: b.bill_number || b.bill_id || 'created', their_id: b.bill_id || null, input_tax: theirInputTax(b) };
    },
    /** a payment recorded in ChitBridge → a Customer Payment applied to that order's invoice (needs the invoice the order push created) */
    async pushReceipt(p) {
      const o = p.order || {};
      if (!o.their_id) return { ref: null, skipped: 'no Zoho invoice on record for this order (the order push did not create one)' };
      if (!(Number(p.amount) > 0)) return { ref: null, skipped: 'no amount on the payment' };
      const MODE = { cash: 'cash', card: 'creditcard', bank: 'banktransfer', upi: 'others', other: 'others' };
      const body = { customer_id: o.their_party || undefined, payment_mode: MODE[p.method] || 'others', amount: Math.round(Number(p.amount) * 100) / 100, date: (p.at || new Date().toISOString()).slice(0, 10),
        reference_number: p.ref || ('CB-' + String(p.chit_id).slice(0, 8)), description: 'ChitBridge payment ' + String(p.method || '').toUpperCase() + ' for order ' + p.chit_id,
        invoices: [{ invoice_id: o.their_id, amount_applied: Math.round(Number(p.amount) * 100) / 100 }] };
      if (dry) { log('[dry] Zoho customer payment for ' + p.chit_id + ':\n' + JSON.stringify(body, null, 2)); return { ref: 'dry-run' }; }
      const j = await call('POST', '/books/v3/customerpayments', body);
      const pay = j.payment || {}; return { ref: pay.payment_number || pay.payment_id || 'created' };
    },
  };
};
