// FLOW      registry (listForms · getForm) ──▶ resolveForm fills from the shop's own rows (readOrder · deriveValue · resolveField) ──▶ issueForm freezes it ──▶ listInstances / getInstance read it back
// lib/forms.js — the AUTHORITY-FORMS engine. Turns data CB already holds into a submission-ready form:
// OWNS      the authority-forms engine: the registry of forms, the fill (resolve), the freeze (issue), the signature and the filing onto a chit, over the shop's own rows.
// CALLED BY routes/forms.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// CARD      21-compliance-attestation-and-trade/functions/authority-forms
//   define (a form = an ordered set of fields) → resolve (fill each field by SOURCE PRECEDENCE, stamping provenance +
//   a trust rung) → issue (freeze-by-value into a form_instance, per-copy WITH RLS) → sign → transfer (rides the
//   existing chit rail — the issued form attaches to /chits/send; we do NOT duplicate send here).
//
// The field × source-precedence model is the point: each field auto-fills from the BEST available source (an order-bound
// chit, then the trade vault, then a derived value), and a human can override any field. ERP / IoT / AI are PLUGGABLE
// sources — INERT until configured (no fabrication, same discipline as the KYB field provider). Every filled value
// carries WHERE it came from and HOW MUCH TO TRUST IT (rung), and the PLATFORM writes the rung — never a client field
// (the T1 rule): a self-supplied value is `declared` no matter which channel carried it; only a real owned record
// (an order) is `documented`; a computed value is `derived`. Nothing here mints `verified`/`attested` from a self-write.
const crypto = require('crypto');
const log = require('./logger');
const counterBill = require('./counter-bill'); /* ACC-206 C4: the ONE pick of a bill's total, as SQL */
const { waiting } = require('./not-migrated');
const { withEntity } = require('../db');
const profile = require('./profile');
const storage = require('./storage');

// ── SOURCE → RUNG (platform-written; the T1 rule). A channel never buys trust; only the nature of the datum does. ──
const SOURCE_RUNG = {
  order: 'documented', // pulled from a real, owned, order-bound chit record (freeze-by-value already happened there)
  vault: 'declared', // your gathered profile — reused, but still self-asserted until a registry verifies it
  manual: 'declared', // typed for this form (an override/correction)
  derive: 'derived', // computed by the platform (a date, a concatenation)
  erp: 'declared', // machine-asserted, unverified — inert until an adapter is configured
  iot: 'declared', // measured by a device — inert until configured
  ai: 'declared' // AI-proposed — inert until configured; would also carry needs_confirm
};

// ── FORM REGISTRY (config-driven — a registry is DATA, not code; override the whole set via FORMS_REGISTRY json, or
// move to the governance cascade later). Each field: { id, label, required?, auto:[ ordered source specs ] }.
// A source spec is { from:'order'|'vault'|'derive'|'erp'|'iot'|'ai', path?:'group.key', fn?:'today' }.
// `manual` is not listed in auto — it is an override the human may supply for ANY field, and it always wins when given.
function registry() {
  const env = (() => {
    try {
      return JSON.parse(process.env.FORMS_REGISTRY || 'null');
    } catch (e) {
      log.fellBack('forms registry: did not parse — answered with nothing', e, 'debug');
      return null;
    }
  })();
  return (
    env || {
      'certificate-of-origin': {
        title: 'Certificate of Origin',
        authority: 'Chamber of Commerce / issuing authority',
        fields: [
          {
            id: 'exporter',
            label: 'Exporter (legal name & address)',
            required: true,
            auto: [
              { from: 'order', path: 'seller.legal_name' },
              { from: 'vault', path: 'identity.legal_name' }
            ]
          },
          { id: 'exporter_address', label: 'Exporter address', required: true, auto: [{ from: 'vault', path: 'identity.address' }] },
          {
            id: 'consignee',
            label: 'Consignee',
            required: true,
            auto: [
              { from: 'order', path: 'buyer.legal_name' },
              { from: 'order', path: 'consignee' }
            ]
          },
          {
            id: 'origin_country',
            label: 'Country of origin',
            required: true,
            auto: [
              { from: 'vault', path: 'identity.country' },
              { from: 'derive', fn: 'shop_country' }
            ]
          },
          { id: 'invoice_no', label: 'Invoice number', required: true, auto: [{ from: 'order', path: 'invoice_no' }] },
          { id: 'invoice_date', label: 'Invoice date', required: true, auto: [{ from: 'order', path: 'invoice_date' }] },
          { id: 'goods', label: 'Description of goods', required: true, auto: [{ from: 'order', path: 'goods_description' }] },
          { id: 'hs_code', label: 'HS / tariff code', required: false, auto: [{ from: 'order', path: 'hs_code' }] },
          {
            id: 'gross_weight',
            label: 'Gross weight',
            required: false,
            auto: [
              { from: 'order', path: 'gross_weight' },
              { from: 'iot', path: 'weigh.gross' }
            ]
          },
          { id: 'signatory', label: 'Authorised signatory', required: true, auto: [{ from: 'vault', path: 'signatory.name' }] },
          { id: 'place', label: 'Place of issue', required: true, auto: [{ from: 'vault', path: 'identity.city' }] },
          { id: 'issue_date', label: 'Date of issue', required: true, auto: [{ from: 'derive', fn: 'today' }] }
        ]
      },
      'commercial-invoice': {
        title: 'Commercial Invoice',
        authority: 'Customs / buyer',
        fields: [
          { id: 'seller', label: 'Seller', required: true, auto: [{ from: 'vault', path: 'identity.legal_name' }] },
          { id: 'seller_gstin', label: 'Seller {tax_id}', required: false, auto: [{ from: 'vault', path: 'registrations.gstin' }] },
          { id: 'seller_iec', label: 'IEC', required: false, auto: [{ from: 'vault', path: 'registrations.iec' }] },
          { id: 'buyer', label: 'Buyer', required: true, auto: [{ from: 'order', path: 'buyer.legal_name' }] },
          { id: 'invoice_no', label: 'Invoice number', required: true, auto: [{ from: 'order', path: 'invoice_no' }] },
          {
            id: 'invoice_date',
            label: 'Invoice date',
            required: true,
            auto: [
              { from: 'order', path: 'invoice_date' },
              { from: 'derive', fn: 'today' }
            ]
          },
          {
            id: 'incoterm',
            label: 'Incoterm',
            required: false,
            auto: [
              { from: 'order', path: 'incoterm' },
              { from: 'vault', path: 'logistics.incoterm' }
            ]
          },
          { id: 'port_loading', label: 'Port of loading', required: false, auto: [{ from: 'vault', path: 'logistics.port_loading' }] },
          { id: 'total_value', label: 'Invoice value', required: true, auto: [{ from: 'order', path: 'total_value' }] },
          {
            id: 'currency',
            label: 'Currency',
            required: true,
            auto: [
              { from: 'order', path: 'currency_code' },
              { from: 'derive', fn: 'shop_currency' }
            ]
          },
          { id: 'fx_rate', label: "Exchange rate (the day's rate)", required: false, auto: [{ from: 'derive', fn: 'day_rate' }] },
          { id: 'bank', label: 'Beneficiary bank', required: false, auto: [{ from: 'vault', path: 'banking.bank_name' }] },
          { id: 'account_no', label: 'Account number', required: false, auto: [{ from: 'vault', path: 'banking.account_no' }] },
          { id: 'swift', label: 'SWIFT', required: false, auto: [{ from: 'vault', path: 'banking.swift' }] }
        ]
      },
      /* TRADE-SRV1 G4: the packing list — what is in each package, drawn from the same order the invoice is (context_ref) */
      'packing-list': {
        title: 'Packing List',
        authority: 'Customs / freight forwarder / buyer',
        fields: [
          {
            id: 'exporter',
            label: 'Exporter',
            required: true,
            auto: [
              { from: 'order', path: 'seller.legal_name' },
              { from: 'vault', path: 'identity.legal_name' }
            ]
          },
          {
            id: 'consignee',
            label: 'Consignee',
            required: true,
            auto: [
              { from: 'order', path: 'buyer.legal_name' },
              { from: 'order', path: 'consignee' }
            ]
          },
          { id: 'invoice_no', label: 'Invoice number', required: true, auto: [{ from: 'order', path: 'invoice_no' }] },
          {
            id: 'invoice_date',
            label: 'Invoice date',
            required: false,
            auto: [
              { from: 'order', path: 'invoice_date' },
              { from: 'derive', fn: 'today' }
            ]
          },
          { id: 'goods', label: 'Description of goods', required: true, auto: [{ from: 'order', path: 'goods_description' }] },
          { id: 'packages', label: 'Number and kind of packages', required: true, auto: [{ from: 'order', path: 'packages' }] },
          { id: 'marks', label: 'Marks and numbers', required: false, auto: [{ from: 'order', path: 'marks' }] },
          {
            id: 'net_weight',
            label: 'Net weight',
            required: false,
            auto: [
              { from: 'order', path: 'net_weight' },
              { from: 'iot', path: 'weigh.net' }
            ]
          },
          {
            id: 'gross_weight',
            label: 'Gross weight',
            required: false,
            auto: [
              { from: 'order', path: 'gross_weight' },
              { from: 'iot', path: 'weigh.gross' }
            ]
          },
          { id: 'port_loading', label: 'Port of loading', required: false, auto: [{ from: 'vault', path: 'logistics.port_loading' }] },
          { id: 'destination', label: 'Final destination', required: false, auto: [{ from: 'order', path: 'destination' }] },
          { id: 'date', label: 'Date', required: true, auto: [{ from: 'derive', fn: 'today' }] }
        ]
      },
      'authority-application': {
        title: 'Authority application (licence or permit)',
        authority: 'Issuing authority (council or department)',
        fields: [
          { id: 'applicant', label: 'Applicant (legal name)', required: true, auto: [{ from: 'vault', path: 'identity.legal_name' }] },
          { id: 'address', label: 'Registered address', required: true, auto: [{ from: 'vault', path: 'identity.address' }] },
          { id: 'gstin', label: '{tax_id}', required: false, auto: [{ from: 'vault', path: 'registrations.gstin' }] },
          { id: 'pan', label: 'Income tax ID', required: false, auto: [{ from: 'vault', path: 'registrations.pan' }] },
          { id: 'signatory', label: 'Authorised signatory', required: true, auto: [{ from: 'vault', path: 'signatory.name' }] },
          { id: 'designation', label: 'Designation', required: false, auto: [{ from: 'vault', path: 'signatory.designation' }] },
          { id: 'purpose', label: 'Purpose of application', required: true, auto: [] }, // no auto source → must be supplied manually
          { id: 'date', label: 'Date', required: true, auto: [{ from: 'derive', fn: 'today' }] }
        ]
      }
    }
  );
}

const nonEmpty = (v) => v != null && String(v).trim() !== '';
const digPath = (obj, path) =>
  String(path || '')
    .split('.')
    .reduce((total, item) => (total == null ? undefined : total[item]), obj);

// pluggable, INERT sources — return null until a real adapter is configured. NO fabrication: CB will not invent an
// ERP reading or an IoT weight. (Same wall as the KYB field provider.)
function externalSource(from /*, path, ctx */) {
  const on = {
    erp: process.env.FORMS_ERP_PROVIDER && process.env.FORMS_ERP_KEY,
    iot: process.env.FORMS_IOT_PROVIDER && process.env.FORMS_IOT_KEY,
    ai: process.env.FORMS_AI_PROVIDER || process.env.OPENAI_API_KEY // AI would still need a human confirm before it counts
  }[from];
  return on ? null /* TODO(UAT): plug the adapter → returns a value */ : null;
}

/* TRADE-SRV1 G2/G7: the shop's STATED country and money, and the day's rate, come in on ctx.shop (read once in resolveForm) — the old
   fn 'india' filled every shop's Country of origin with India. Unstated → null, and the field shows as still to fill. */
function deriveValue(fn, ctx) {
  const shop = (ctx && ctx.shop) || {};
  if (fn === 'today') return require('./shop-clock').today(shop.zone); /* the shop's own day, never the server's UTC day (a Kolkata shop at 00:30 is already tomorrow) */
  if (fn === 'shop_country') return shop.country_name || null;
  if (fn === 'shop_currency') return shop.currency || null;
  if (fn === 'day_rate') return shop.rate ? String(shop.rate.rate) : null;
  if (fn === 'blank') return '';
  return null;
}
/** a label's {tax_id} is the shop's pack's own word (profile.taxIdWordOf) — never 'GSTIN' for a shop elsewhere — pure, tested */
function labelOf(label, ctx) {
  return String(label).replace('{tax_id}', (ctx && ctx.shop && ctx.shop.tax_id_word) || 'tax number');
}

/**
 * orderRowOf(entity_id, context_ref) → the entity's OWN chit copy for the order (per-copy, withEntity) or undefined when it holds none.
 * Why: the subject is the chit's own two columns (a typed one wins over the made one) and the money sits on chit_detail, never on the header (CMP-54).
 * A failed read is NOT an empty order: said loudly and passed up, so the form answers a fault instead of filling nothing.
 */
async function orderRowOf(entity_id, context_ref) {
  try {
    const result = await withEntity(entity_id, (c) =>
      c.query(
        `SELECT COALESCE(h.manual_subject, h.auto_subject) AS subject, h.sender_entity_display_name, h.all_recipients, ${counterBill.billTotalSql('h', 'd.total_value')} AS total_value, h.summary_json
         FROM chit_header h
         LEFT JOIN chit_detail d ON d.chit_id = h.chit_id AND d.entity_id = h.entity_id AND d.direction = h.direction
         WHERE h.entity_id = $1 AND h.chit_id = $2
         ORDER BY h.created_at DESC LIMIT 1`,
        [entity_id, context_ref]
      )
    );
    return result.rows[0];
  } catch (e) {
    log.error('forms orderRowOf: the order read failed — the form is not filled', { err: e && e.message, context_ref });
    throw e;
  }
}

/** the order's value: the statement's pick (header copies, then the detail column); the summary's own figure only as the last arm; a withheld (TR-6) copy has none (ACC-206 review) */
function orderTotalOf(row, summary) {
  if (summary.oversight === true) return null;
  return row.total_value != null ? row.total_value : summary.total_value || null;
}

// read the order/context — the entity's OWN chit copy. Shapes vary, so every path is tolerant.
async function readOrder(entity_id, context_ref) {
  // a deal that is no chit id names no order: an empty answer, true — not a failed read (the freeze refuses it in words, refuseUnlessChitId)
  if (!context_ref || !UUID.test(String(context_ref))) return {};
  const row = await orderRowOf(entity_id, context_ref);
  if (!row) return {};
  const summary = row.summary_json || {};
  const firstTo = (Array.isArray(row.all_recipients) ? row.all_recipients : []).find((x) => x.role === 'receiver' || x.role === 'to');
  // present a flat, forgiving view the field paths dig into
  return {
    ...summary,
    invoice_no: summary.invoice_no || row.subject || null,
    invoice_date: summary.invoice_date || (summary.commercial && summary.commercial.invoice_date) || null,
    total_value: orderTotalOf(row, summary),
    goods_description:
      summary.goods_description ||
      (Array.isArray(summary.line_items)
        ? summary.line_items
            .map((li) => li.description)
            .filter(Boolean)
            .join('; ')
        : null),
    seller: summary.seller || { legal_name: row.sender_entity_display_name || null },
    buyer: summary.buyer || { legal_name: (firstTo && firstTo.display_name) || null },
    consignee: summary.consignee || (firstTo && firstTo.display_name) || null,
    incoterm: (summary.commercial && summary.commercial.incoterm) || summary.incoterm || null
  };
}

// resolve ONE field: manual override wins; else walk `auto` in order; first non-empty source wins. Stamp provenance.
function resolveField(field, ctx) {
  const { vault, order, manual } = ctx;
  const label = labelOf(field.label, ctx);
  /* G7: the rate field says which rate it is (or why there is none) — the server's words (fx-rates), with a code the screen branches on */
  const rateSay = field.id === 'fx_rate' && ctx.shop ? ctx.shop.rate_say : null;
  const out = (o) => (rateSay ? Object.assign(o, rateSay) : o);
  if (manual && nonEmpty(manual[field.id])) {
    return { id: field.id, label, required: !!field.required, value: String(manual[field.id]).trim(), source: 'manual', rung: SOURCE_RUNG.manual };
  }
  for (const src of field.auto || []) {
    let value = null;
    if (src.from === 'vault') value = digPath(vault, src.path);
    else if (src.from === 'order') value = digPath(order, src.path);
    else if (src.from === 'derive') value = deriveValue(src.fn, ctx);
    else value = externalSource(src.from, src.path, ctx); // erp/iot/ai → inert
    if (nonEmpty(value)) {
      return out({ id: field.id, label, required: !!field.required, value: String(value).trim(), source: src.from, rung: SOURCE_RUNG[src.from] || 'declared' });
    }
  }
  return out({ id: field.id, label, required: !!field.required, value: null, source: null, rung: null });
}

/**
 * shopOf(entity, p, order) → { country_name, currency, tax_id_word, rate, rate_say } — what a form reads about the SHOP itself, once:
 * the stated country (readiness.originOf — never the column's 'IN' default), the books' money and the pack's tax-id word (the invoice
 * party already read by getProfile), and, when the deal is in another currency, ITS day's rate from the owner's rates (FX1 fx-rates.rateOn —
 * the one rate reader; nothing fetched, nothing assumed). No rate → rate_say { code: 'FX_RATE_MISSING', note: fx-rates' own sentence }.
 */
async function shopOf(entity_id, profileRow, order) {
  const party = (profileRow && profileRow.invoice_party) || {};
  const country = await require('./readiness').originOf(entity_id);
  const shop = {
    country_name: country ? require('./country-setup').nameOf(country) : null,
    currency: party.currency || null,
    tax_id_word: profile.taxIdWordOf(country || ''),
    zone: country || undefined, /* the shop's day is read in this zone (shop-clock.today) */
    rate: null,
    rate_say: null
  };
  const currency = String((order && order.currency_code) || '')
      .trim()
      .toUpperCase(),
    fn = String(shop.currency || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || !fn || currency === fn) return shop;
  const fxRates = require('./fx-rates');
  /* the deal's day: its invoice date, else today in the SHOP's zone — books-hooks dayOf, the one date reader (T2-NATDEF: never the server's UTC day) */
  const orderDay = require('./books-hooks').dayOf(
    /^\d{4}-\d{2}-\d{2}/.test(String(order.invoice_date || '')) ? String(order.invoice_date).slice(0, 10) : Date.now(),
    country
  );
  try {
    shop.rate = await withEntity(entity_id, (h) => fxRates.rateOn(h, entity_id, currency, fn, orderDay));
  } catch (e) {
    require('./logger').warn('forms.day_rate', { entity_id, error: String(e && e.message).slice(0, 200) });
  } /* said below as missing */
  shop.rate_say = shop.rate
    ? { code: 'FX_RATE_OF_DAY', note: '1 ' + currency + ' = ' + shop.rate.rate + ' ' + fn + ' · ' + fxRates.dayWord(shop.rate.date) + ' · ' + shop.rate.source }
    : { code: 'FX_RATE_MISSING', note: fxRates.missingWords(currency, orderDay) };
  return shop;
}

function listForms() {
  const reg = registry();
  return Object.keys(reg).map((item) => ({ key: item, title: reg[item].title, authority: reg[item].authority, field_count: reg[item].fields.length }));
}
function getForm(form_key) {
  const def = registry()[form_key];
  if (!def) {
    const e = new Error('Unknown form: ' + form_key);
    e.status = 404;
    throw e;
  }
  return def;
}

// ── RESOLVE — fill the whole form (free; a read + compute over owned data). Does NOT persist. ──
async function resolveForm(entity_id, form_key, { context_ref, manual } = {}) {
  const formDef = getForm(form_key);
  const profileRow = await profile.getProfile(entity_id).catch(log.orElse('forms: failed — answered with an empty set', {}));
  const order = await readOrder(entity_id, context_ref);
  const ctx = { vault: profileRow.vault || {}, order, manual: manual || {}, shop: await shopOf(entity_id, profileRow, order) };
  const fields = formDef.fields.map((item) => resolveField(item, ctx));
  const filled = fields.filter((item) => nonEmpty(item.value));
  const unresolved_required = fields.filter((item) => item.required && !nonEmpty(item.value)).map((item) => ({ id: item.id, label: item.label }));
  // provenance roll-up — how much of the form stands on what
  const by_source = {};
  filled.forEach((item) => {
    by_source[item.source] = (by_source[item.source] || 0) + 1;
  });
  return {
    form_key,
    title: formDef.title,
    authority: formDef.authority,
    context_ref: context_ref || null,
    fields,
    completeness: { filled: filled.length, total: fields.length, pct: fields.length ? Math.round((filled.length / fields.length) * 100) : 0 },
    provenance: by_source,
    ready: unresolved_required.length === 0,
    unresolved_required,
    note: 'Each field shows its source and trust rung. `documented` = pulled from a real order; `declared` = from your vault or typed here; `derived` = computed. Nothing here is `verified` — verify at the issuing authority. Not a governance claim.'
  };
}

function contentHash(form_key, fields, context_ref) {
  const canon = JSON.stringify({
    form_key,
    context_ref: context_ref || null,
    fields: fields.map((item) => ({ id: item.id, value: item.value, source: item.source }))
  });
  return crypto.createHash('sha256').update(canon).digest('hex');
}

// ── ISSUE — freeze-by-value into a form_instance (per-copy, WITH RLS). Refuses if a required field is unresolved. ──
async function issueForm(entity_id, form_key, { context_ref, manual } = {}) {
  const resolved = await resolveForm(entity_id, form_key, { context_ref, manual });
  if (!resolved.ready) {
    const e = new Error('Form is not ready — required fields unresolved: ' + resolved.unresolved_required.map((item) => item.label).join(', '));
    e.status = 400;
    e.code = 'FORM_NOT_READY';
    e.unresolved = resolved.unresolved_required;
    throw e;
  }
  refuseUnlessChitId(context_ref); /* K-1: context_ref is a uuid column — a deal that is no chit id is said here, not by the database in a 500 */
  const hash = contentHash(form_key, resolved.fields, context_ref);
  const provenance = { by_source: resolved.provenance, fields: resolved.fields.map((item) => ({ id: item.id, source: item.source, rung: item.rung })) };
  try {
    const result = await withEntity(entity_id, (db) =>
      db.query(
        `INSERT INTO form_instance (entity_id, form_key, context_ref, title, fields, provenance, content_hash, ready)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,true) RETURNING form_id, created_at`,
        [entity_id, form_key, context_ref || null, resolved.title, JSON.stringify(resolved.fields), JSON.stringify(provenance), hash]
      )
    );
    return {
      form_id: result.rows[0].form_id,
      form_key,
      title: resolved.title,
      content_hash: hash,
      created_at: result.rows[0].created_at,
      ready: true,
      note: 'Issued and frozen by value. Attach to a chit to transfer it on the rail (/chits/send), or print → sign → hand to the authority.'
    };
  } catch (e) {
    if (e && (e.code === '42P01' || e.code === '42703')) {
      const err = new Error(waiting('Forms', true, 'No form can be issued or read yet.'));
      err.status = 503;
      err.code = 'FORMS_STORE_MISSING';
      throw err;
    }
    throw e;
  }
}

/* TRADE-SRV1 G5: the papers OF ONE DEAL — ?context_ref=<the order's chit_id> narrows to the forms drawn from it (b108 index
   form_instance_ctx); each row says which deal it belongs to */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** the one refusal for a deal that is no chit id (the list of papers, and the freeze of one): 400 in the file's own words */
function refuseUnlessChitId(ctxRef) {
  if (!ctxRef || UUID.test(String(ctxRef))) return;
  const e = new Error("Which deal? context_ref is the order's chit id.");
  e.status = 400;
  e.code = 'FORMS_BAD_CONTEXT';
  throw e;
}
async function listInstances(entity_id, opt) {
  const ctxRef = opt && opt.context_ref != null && opt.context_ref !== '' ? String(opt.context_ref).trim() : null;
  refuseUnlessChitId(ctxRef);
  try {
    const result = await withEntity(entity_id, (db) =>
      db.query(
        `SELECT form_id, form_key, context_ref, title, content_hash, ready, signed_at, created_at FROM form_instance
        WHERE entity_id = $1 AND ($2::uuid IS NULL OR context_ref = $2::uuid) ORDER BY created_at DESC LIMIT 100`,
        [entity_id, ctxRef]
      )
    );
    return { instances: result.rows, context_ref: ctxRef };
  } catch (e) {
    if (e && e.code === '42P01') return { instances: [], note: waiting('Forms', true, 'No form can be issued or read yet.') };
    throw e;
  }
}

async function getInstance(entity_id, form_id) {
  const r = await withEntity(entity_id, (db) => db.query(`SELECT * FROM form_instance WHERE entity_id = $1 AND form_id = $2`, [entity_id, form_id]));
  if (!r.rows[0]) {
    const e = new Error('Form instance not found');
    e.status = 404;
    throw e;
  }
  return r.rows[0];
}

// ── SIGN — stamp WHO signed + when onto the frozen instance. Phase 1 = an attestation record (name/designation/ts);
// cryptographic e-sign is a later rung. The platform stamps signed_at; the signatory identity comes from the vault by
// default (an authorised signatory), or an explicit one is passed. Signing an already-signed or unready form is refused.
/* R3 (VERIFY-SEC-01): `signer` = { identity_id, display_name, owner } is the SIGNED-IN person (the route reads it from req.identity, never the body). Only the owner may put a
   typed name on the paper; anyone else signs as themselves. signed_by is always the real identity, beside whatever name is shown. */
async function signForm(entity_id, form_id, { name, designation } = {}, signer = {}) {
  const inst = await getInstance(entity_id, form_id);
  if (inst.signed_at) throw statusError(409, 'Form is already signed');
  if (!inst.ready) throw statusError(400, 'Cannot sign an unready form');
  const signatory = await signatoryFor(entity_id, { name, designation }, signer);
  if (!nonEmpty(signatory.name)) throw statusError(400, 'No signatory — set an authorised signatory in the vault, or pass one');
  const result = await withEntity(entity_id, (db) =>
    db.query(
      `UPDATE form_instance SET signatory = $3::jsonb, signed_at = now() WHERE entity_id = $1 AND form_id = $2 AND signed_at IS NULL RETURNING form_id, signed_at, signatory`,
      [entity_id, form_id, JSON.stringify(signatory)]
    )
  );
  /* review GF-platform-03 M11: two signs raced past the read above; the second finds the row already signed and is refused, never overwrites the first signatory */
  if (!result.rows[0]) throw statusError(409, 'Form is already signed');
  return {
    form_id: result.rows[0].form_id,
    signed_at: result.rows[0].signed_at,
    signatory: result.rows[0].signatory,
    note: 'Signed (attestation record). Cryptographic e-sign is a later rung.'
  };
}

/** an Error that carries the HTTP status the route answers with */
function statusError(status, message) {
  return Object.assign(new Error(message), { status });
}

/** who signs: the owner's typed name (else the vault's authorised signatory); anyone else signs as their own display name; signed_by is always the real identity */
async function signatoryFor(entity_id, { name, designation }, signer) {
  const ownName = nonEmpty(signer.display_name) ? signer.display_name : null;
  let signatory = { name: signer.owner === false ? ownName : name, designation };
  if (!nonEmpty(signatory.name) && signer.owner !== false) signatory = await vaultSignatory(entity_id, designation);
  if (signer.identity_id) signatory = Object.assign({}, signatory, { signed_by: String(signer.identity_id) });
  return signatory;
}

/** the shop's authorised signatory from the vault (a typed designation wins), the empty set when the profile cannot be read */
async function vaultSignatory(entity_id, designation) {
  const profileRow = await profile.getProfile(entity_id).catch(log.orElse('forms: failed — answered with an empty set', {}));
  const fromVault = (profileRow.vault && profileRow.vault.signatory) || {};
  return { name: fromVault.name || null, designation: designation || fromVault.designation || null };
}

// ── TRANSFER — file the issued form onto a chit as a PER-COPY attachment (rides the existing rail; cb-core-principle).
// The frozen instance renders to a self-contained document (portable, print→PDF on the receiver's side). We attach it
// with storage.putForParticipants → one row PER participant entity (each owns its copy; verify/dispute on their side).
// mime text/html is force-DOWNLOADED by the attachment route (S2), never rendered inline on our origin.
const escapeHtml = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
function renderFormHtml(inst) {
  const formDef = registry()[inst.form_key] || {};
  const rows = (inst.fields || [])
    .filter((item) => item.value != null && item.value !== '')
    .map((item) => `<tr><td class="k">${escapeHtml(item.label)}</td><td class="v">${escapeHtml(item.value)}</td></tr>`)
    .join('');
  const signatory = inst.signatory
    ? `${escapeHtml(inst.signatory.name)}${inst.signatory.designation ? '<br><small>' + escapeHtml(inst.signatory.designation) + '</small>' : ''}`
    : 'Signature';
  const signed = inst.signed_at ? `<div class="signed">Signed ${escapeHtml(String(inst.signed_at).slice(0, 10))}</div>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(inst.title)}</title><style>
body{font-family:Georgia,'Times New Roman',serif;color:#111;max-width:720px;margin:32px auto;padding:0 24px}
h1{text-align:center;font-size:20px;margin:0 0 3px}.auth{text-align:center;font-size:11px;color:#555;text-transform:uppercase;letter-spacing:.08em;margin-bottom:22px}
table{width:100%;border-collapse:collapse}td{padding:8px 4px;border-bottom:1px dotted #ccc;font-size:14px;vertical-align:top}
td.k{width:42%;color:#444;font-weight:bold}.sigblock{margin-top:40px;text-align:right}.signed{color:#2f7a45;font-weight:bold;font-size:12px;margin-bottom:6px}
.sigline{display:inline-block;border-top:1px solid #333;padding-top:5px;min-width:200px;font-size:13px;text-align:left}
.meta{margin-top:26px;font-size:10px;color:#999;border-top:1px solid #eee;padding-top:8px}@media print{body{margin:0}}
</style></head><body><h1>${escapeHtml(inst.title)}</h1><div class="auth">${escapeHtml(formDef.authority || '')}</div>
<table>${rows}</table><div class="sigblock">${signed}<div class="sigline">${signatory}</div></div>
<div class="meta">Issued via Chit &amp; Bridge &middot; content hash ${escapeHtml(String(inst.content_hash || '').slice(0, 24))}… &middot; self-prepared submission — verify at the issuing authority.</div>
</body></html>`;
}

/** the chit is not one the shop is on (another shop's chit, an unknown one, and an id that is none answer the same) */
function notParticipant() {
  const e = new Error('Not a participant on this chit');
  e.status = 403;
  return e;
}
async function attachToChit(entity_id, form_id, chit_id, uploaded_by) {
  if (!chit_id) {
    const e = new Error('chit_id is required');
    e.status = 400;
    throw e;
  }
  try {
    const inst = await getInstance(entity_id, form_id); // 404 if not the caller's / not found
    if (!UUID.test(String(chit_id))) throw notParticipant(); /* K-1: a chit id that is no uuid is a chit no shop is on — the answer an unknown one gets, not the database's 500 */
    // caller must be a participant on the chit — its own copy carries the full roster
    const roster = await withEntity(entity_id, (db) =>
      db.query(`SELECT all_recipients FROM chit_header WHERE chit_id = $1 AND entity_id = $2 LIMIT 1`, [chit_id, entity_id])
    );
    if (!roster.rows.length) throw notParticipant();
    const participants = [...new Set((roster.rows[0].all_recipients || []).map((item) => item.entity_id).filter(Boolean))];
    if (!participants.includes(entity_id)) participants.push(entity_id);

    const buffer = Buffer.from(renderFormHtml(inst), 'utf8');
    const name = (inst.title || 'form').replace(/[^\w .-]+/g, '_').slice(0, 80) + '.html';
    const attachment_id = await storage.putForParticipants({
      chit_id,
      message_id: null,
      line_index: null,
      name,
      mime: 'text/html',
      size: buffer.length,
      buffer,
      uploaded_by: uploaded_by || null,
      participants,
      forEntity: entity_id
    });
    // stamp the transfer on the instance (idempotency/audit) — best-effort
    const rec = { chit_id, attachment_id, at: new Date().toISOString() };
    try {
      await withEntity(entity_id, (db) =>
        db.query(`UPDATE form_instance SET transfers = COALESCE(transfers, '[]'::jsonb) || $3::jsonb WHERE entity_id = $1 AND form_id = $2`, [
          entity_id,
          form_id,
          JSON.stringify([rec])
        ])
      );
    } catch (e) {
      log.fellBack('forms attachToChit: the write failed — carried on without it', e); /* transfers column pre-b108 → skip the stamp, attachment still filed */
    }
    return {
      attachment_id,
      chit_id,
      name,
      participants: participants.length,
      note: 'Filed on the rail — every participant now has their OWN copy (per-copy; they verify / dispute on their side).'
    };
  } catch (e) {
    if (e && (e.code === '42P01' || e.code === '42703')) {
      const err = new Error(waiting('Forms', true, 'No form can be issued or read yet.'));
      err.status = 503;
      err.code = 'FORMS_STORE_MISSING';
      throw err;
    }
    throw e;
  }
}

module.exports = {
  shopOf,
  readOrder,
  orderTotalOf,
  labelOf,
  deriveValue,
  resolveField,
  listForms,
  getForm,
  resolveForm,
  issueForm,
  listInstances,
  getInstance,
  signForm,
  attachToChit,
  renderFormHtml,
  contentHash,
  registry,
  SOURCE_RUNG
};
