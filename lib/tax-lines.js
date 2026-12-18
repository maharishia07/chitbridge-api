// OWNS      tax on the chit: rate / HSN / slab on every minted line (decorate), the invoice for a chit (invoiceFor), the month's ledger and the GSTR-1 / GSTR-3B shapes
// FLOW      send ──▶ decorate(lines, shelf) stamps each line ──▶ invoiceFor(input) ──▶ ledger(entries, me) ──▶ gstr1 / gstr3b(ledgerRows, me, period)
// @stage tested
// CALLED BY lib/books-manual.js, lib/books-pack.js, lib/services.js, lib/tax-copy.js, routes/books.js (+3 more)   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// CARD 15-tax-and-country-packs/tax-compute-rate-invoice-tax
// @stage-note Tax on the CHIT: rate/HSN/slab on every minted line, the INV-01 invoice for a chit, the month's ledger, GSTR shapes.
'use strict';
/**
 * tax-lines.js — the engine reaches the chit (STUDY-gst-structure-2026-09-04 §6: G1 · G3 · G4).
 *
 * Athi, 2026-09-04: *"as a network entity, we should be able to say, if you use our networking capability your tax
 * liability can be computed or organised — is it possible?"* — and that night: *"complete all on your own."*
 *
 * ── THE THREE THINGS THIS FILE DOES ──────────────────────────────────────────────────────────────────────────
 *   decorate()   G1 — at SEND, every line that names a catalogue item (item_id, else an exact name) gets the rate
 *                     the seller's catalogue resolves for it: gst_rate · hsn · tax_slab · tax_slab_name. The line
 *                     carries its rate for life; a later slab change never re-rates a chit already sent.
 *   invoiceFor() G3 — the INV-01 block for ONE copy of a chit: seller and buyer from identities (GSTIN → state,
 *                     registration type from policy_flags), lines with their rates, lib/tax.js determines. Frozen
 *                     into business_json.invoice when the copy reaches `completed` (the stamp); computed live and
 *                     marked provisional until then.
 *   ledger()     G4 — one GSTIN, one calendar month: output tax by head over my SENT copies, input tax credit by
 *                     head over my RECEIVED copies, net. A self-chit (both parties me) is not a supply and is
 *                     excluded. A copy whose counterparty is a composition dealer or unregistered yields no ITC.
 *   gstr1() / gstr3b() — the offline-tool shapes a return preparer or Tally imports. gstr1 is the ADOPTED engine's
 *                     (gst-returns.gstr1, B2CL by its B2CL_LIMITS) fed the ledger's rows as documents (ACC-225); gstr3b is
 *                     built here. ⚠️ Validate with the portal's offline tool before filing. WE DO NOT FILE.
 *
 * ── DECISIONS TAKEN WITHOUT ASKING (Athi asleep, "do not ask permission") ──────────────────────────────────────
 *   G3 · freeze at COMPLETED, not at send: completed is the moment both sides have finished, which is what a
 *        stamp means here. Until then the invoice is a live computation labelled `provisional`.
 *   G4 · period = calendar month (the law's); the month is the copy's completed_at when frozen, else sent_at.
 *   G5 · one entity per GSTIN — the network already models it; nothing to build for cross charge until then.
 *
 * ── ZERO DEPENDENCIES beyond siblings (DB access is injected) · TIER A ───────────────────────────────────────
 */
const slab = require('./tax-slab');
const money = require('./money');
const { round: roundMoney } = money; /* ⭐ money.round — the one rounder (SPEC-money-one-reader.md): half away from zero, on the decimal value */
const taxRules = require('./tax');
/** a number, or null when the value is not a finite number */
const num = (values) => {
  const n = Number(values);
  return Number.isFinite(n) ? n : null;
};
/** an amount rounded by the one money rounder, 0 when it is not a number */
const round2 = (n) => roundMoney(Number(n) || 0);

/** GSTIN → state code (its first two digits), or null: buyer-state's ONE reader, kept on this export for the callers that still say tax-lines.stateOfGstin */
const { stateOfGstin } = require('./buyer-state');
/**
 * ⭐ STD2: does a country's tax turn on the STATE? The pack's supply rule (tax-packs: `supply 'state'` = India's CGST/SGST · IGST; a border pack —
 * Australia, the UAE — has one head and no state). No pack known → true, as till /snapshot's stateSplit always read it. ONE reading: the till's
 * shop block and its supplier list both ask here.
 */
function splitsByState(country) {
  const p = require('./tax-packs').packFor(country);
  return !p || !p.supply || p.supply === 'state';
}
/** stateUnder(gstn, country) → the state a tax number names, only under a state-split pack (an ABN's or a TRN's first digits are not a state) */
function stateUnder(gstn, country) {
  return splitsByState(country) ? stateOfGstin(gstn) : null;
}

/** A party for tax.determine from an identities row (gstn · display_name · policy_flags · country). */
/**
 * otherPartyId(hdr, me) → the counterparty of MY copy. all_recipients holds the SENDER too ({role:'sender'}) and the
 * receivers as {role:'receiver'|'cc'|'for'} — the first entry is the sender, so "recips[0]" made every sent chit a
 * self-supply and the seller's ledger came back EMPTY ([TAX-03], 2026-09-04). Sent → the 'receiver'; received → the sender.
 */
function otherPartyId(hdr, me) {
  const headTotals = hdr || {};
  const sent = String(headTotals.sender_entity_id) === String(me);
  if (!sent) return headTotals.sender_entity_id ? String(headTotals.sender_entity_id) : null;
  const recips = (Array.isArray(headTotals.all_recipients) ? headTotals.all_recipients : []).filter(
    (item) => item && item.entity_id && String(item.entity_id) !== String(me) && String(item.role || '').toLowerCase() !== 'sender'
  );
  const to = recips.find((item) => ['receiver', 'to', 'act'].includes(String(item.role || '').toLowerCase())) || recips[0];
  return to ? String(to.entity_id) : null;
}

/** a ledger row or identity as the tax party the engine reads: name, GSTIN/registration, state, country, registration type */
function partyOf(row, extra) {
  const rowData = row || {};
  return Object.assign(
    {
      Gstin: rowData.gstn || null,
      LglNm: rowData.display_name || null,
      State: stateOfRow(rowData),
      /* The border a VAT-type scheme turns on (b202). India's GST turns on the state above. */
      Country: rowData.country ? String(rowData.country).toUpperCase() : null,
      RegType: regTypeOf(rowData, flagsOf(rowData))
    },
    addressOf(rowData),
    extra || {}
  );
}
/** the party's policy flags, an empty set when it carries none */
const flagsOf = (row) => (row.policy_flags && typeof row.policy_flags === 'object' ? row.policy_flags : {});
/** CX0 · T2-NATDEF: the state read off the tax number only under a state-split GST (the party's own pack, tax-packs supply 'state', never the literal India) — an ABN's or a TRN's first digits are not a state */
function stateOfRow(row) {
  const pack = row.country ? require('./tax-packs').packFor(String(row.country).toUpperCase()) : null;
  return !row.country || (pack && pack.supply === 'state') ? stateOfGstin(row.gstn) : null;
}
/** AR-F-03: the party's own address (identities.address, ONE field) rides on the party so the engine's SellerDtls / BuyerDtls carry it (Addr1) — a pack's document rule asks for it (reg-ae taxInvoice (b)(c)); absent stays absent */
const addressOf = (row) => (typeof row.address === 'string' && row.address.trim() ? { Addr1: row.address.trim() } : null);
/**
 * the party's RegType. A row read WITHOUT the governance row (no `tax_registration` key) carries the scheme as stated, regular when none (a
 * flag nobody set is a scheme, not a registration). A row that carries it answers country-setup.registrationOf — 'unknown' when nobody said (ACC-198).
 */
function regTypeOf(row, flags) {
  if (Object.prototype.hasOwnProperty.call(row, 'registration')) return require('./country-setup').registrationWord(row.registration, flags.gst_registration); /* ACC-273: withRegistration read the shop's own answer */
  if (!Object.prototype.hasOwnProperty.call(row, 'tax_registration')) return String(flags.gst_registration || 'regular'); /* no reader asked: the flag as stated */
  const countrySetup = require('./country-setup');
  const answer = countrySetup.registrationOf({ country: row.country, number: row.gstn, scheme: flags.gst_registration, tax_registration: row.tax_registration });
  return countrySetup.registrationWord(answer, flags.gst_registration);
}

/**
 * ⭐ ACC-273 / ACC-277 · withRegistration(row) → the identities row plus `registration`, the ONE reader's answer (country-setup.registrationOfShop: 'unknown' · 'unregistered' ·
 * 'composition' · 'regular') for a shop that carries no tax number of its own — read once here so partyOf (sync, pure) carries the owner's word as RegType, the way the till
 * snapshot does (routes/till.js shop.reg_type). A row with a tax number, no country or no id is returned as it is: a number is a registration. EVERY door that builds a
 * party from an identities row for a SALE reads the row through this (services.shopOf, send-money.partiesOf, tax-copy.partiesFor / ledgerFor); never a second reader.
 */
async function withRegistration(row) {
  if (!row) return row;
  const id = row.identity_id || row.entity_id;
  if (!id || !row.country || (String(row.gstn || '').trim() && require('./tax-facts').numberRegisters(row.country)) || Object.prototype.hasOwnProperty.call(row, 'registration')) return row;
  return Object.assign({}, row, { registration: await require('./country-setup').registrationOfShop(id) });
}
/** a seller whose registration nobody said (RegType 'unknown', no tax number): it may not charge tax, and the engine reads an unknown word as REGULAR, so invoiceFor hands it 'unregistered' and the answer says why */
const unknownSeller = (seller) => !!seller && seller.RegType === 'unknown' && !!seller.Country && !String(seller.Gstin || '').trim();

/** the product's bill of materials as the line carries it (the line's own wins): [{ item, qty }], or nothing */
function bomOf(line, itemData) {
  return line.bom || (Array.isArray(itemData.bom) && itemData.bom.length ? itemData.bom.filter((buyerData) => buyerData && buyerData.item).map((buyerData) => ({ item: String(buyerData.item), qty: Number(buyerData.qty) || 1 })) : undefined);
}

/** the line's HSN: its own, else the item's (hsn, hs_code, hsn_code), else the slab's first */
const hsnOf = (line, itemData, resolved) => line.hsn || itemData.hsn || itemData.hs_code || itemData.hsn_code || (resolved.hsn && resolved.hsn[0]) || null;
/** the fields a catalogue slab adds to one bill line: rate, cess, slab, supply kind, the product's bill of materials, HSN (decorate's answer for a line that has none) */
function slabFieldsOf(line, itemData, resolved, shopScheme) {
  return Object.assign({}, line, {
    gst_rate: resolved.rate,
    cess_rate: resolved.cess || 0 /* a cess the slab declares but could not be read rides as cess_unreadable below (TAX-EXPLICIT); an absent cess is no cess */,
    ...(resolved.cess_unreadable ? { cess_unreadable: true } : {}), tax_slab: resolved.slab_id || null, tax_slab_name: resolved.name || null,
    /* SUPPLY KIND (AE-F-11): the slab's answer rides on the line so a SENT invoice or an order files as the counter bill does (a 0% line with a kind is answered); only when the slab says one */
    ...(resolved.tax_kind ? { tax_kind: resolved.tax_kind } : {}), ...(resolved.nil_kind ? { nil_kind: resolved.nil_kind } : {}),
    /* The product's bill of materials rides on the line AS DETAIL (BACKLOG "BOM": one line, components attached — the line count and the totals do not change; what the line is MADE OF travels with it, frozen at send). */
    bom: bomOf(line, itemData), tax_source: resolved.source,
    tax_scheme: shopScheme || resolved.scheme, /* the shop's pack, else the slab's own word: no literal default (AE2-F-01) */
    hsn: hsnOf(line, itemData, resolved)
  });
}

/**
 * decorate(lines, shelf) → lines with gst_rate · hsn · tax_slab · tax_slab_name where the seller's catalogue answers.
 * `shelf` = { items:[catalogue rows with item_id + item_data], slabs, categories, face } — read once per send by the
 * route. Pure: a line that already carries a rate keeps it; a line that matches nothing is returned untouched.
 */
/** resolveItem(item_data, shelf) → tax-slab.resolve's answer for one product on this shelf. ONE place the shelf meets the slab rule: decorate (every
 *  line) and Home's Tax Lab count (lib/home-facts taxLab: source 'none' = no slab on the product, its categories or the catalogue) both read it. */
function resolveItem(itemData, shelf) {
  const shelfData = shelf || {};
  return slab.resolve({ item_data: itemData || {}, face: shelfData.face || {}, slabs: shelfData.slabs || [], categories: shelfData.categories || [], asOf: require('./shop-clock').today(shelfData.zone) }); /* M3: the shop's day */
}
/** itemOf(shelf) → (line) → the catalogue item_data the line names (item_id, else an exact name), or undefined. The ONE line-to-product match: decorate and lib/counter-kinds read it. */
function itemOf(shelf) {
  const items = Array.isArray((shelf || {}).items) ? shelf.items : [];
  const byId = new Map(), byName = new Map();
  for (const it of items) {
    const itemData = it.item_data || it;
    if (it.item_id) byId.set(String(it.item_id), itemData);
    const name = String(itemData.name || '').trim().toLowerCase();
    if (name && !byName.has(name)) byName.set(name, itemData);
  }
  return (l) => (l.item_id && byId.get(String(l.item_id))) || byName.get(String(l.name || l.particulars || '').trim().toLowerCase());
}
/** AE2-F-01: the scheme word a shop's lines carry is its COUNTRY PACK's (tax-packs.packFor(country).scheme), never a literal: the slab resolver's own default is the home (India) pack's, and a UAE catalogue line stamped 'GST' was billed as India's (build: VAT 0; send: 409 "INR and AED"). Null when the shelf names no country (the slab's own word then stands). */
function shopSchemeOf(shelf) {
  const country = shelf && shelf.zone && shelf.zone.country;
  return ((country ? require('./tax-packs').packFor(country) : null) || {}).scheme || null;
}
/** stamps each cart line with its shelf data (tax category, rate, unit) before the invoice is built */
function decorate(lines, shelf) {
  const shelfData = shelf || {};
  const shopScheme = shopSchemeOf(shelfData);
  const find = itemOf(shelfData);
  return (Array.isArray(lines) ? lines : []).map((l) => {
    if (!l || typeof l !== 'object') return l;
    if (l.gst_rate !== undefined && l.gst_rate !== null) return l; // the line already knows
    const itemData = find(l);
    if (!itemData) return l;
    const resolved = resolveItem(itemData, shelfData);
    if (resolved.rate === null || resolved.rate === undefined) return l;
    return slabFieldsOf(l, itemData, resolved, shopScheme);
  });
}

/**
 * ⭐⭐ walkIn(seller, buyer) → { buyer, note } — A WALK-IN IS TAXED AS A SALE INSIDE THE SHOP (BUY1, 2026-10-12; found by AE1).
 * The engine is right to refuse a guess: a buyer with no country under a BORDER pack (Australia, the UAE) is 'unknown' — no GST,
 * no VAT — and under India's STATE pack a buyer with no place of supply and no state is 'unknown' too. But the CALLER knows the
 * shop, and a walk-in at the counter is handed the goods inside it: the sale is domestic (the full rate) and, in India, intra-state
 * (CGST + SGST — IGST Act s.10(1)(a), the rule lib/tax placeOfSupply already applies to a counter bill). So the buyer takes the
 * SELLER's country when they have none, and the seller's state as place of supply when they have neither a place of supply nor a
 * state; the invoice SAYS so in its notes. A buyer with a country of their own keeps it — a real foreign buyer stays cross-border
 * (zero-rated / export), and a registered buyer's own state keeps deciding. Pure; the input is not mutated. ONE place: invoiceFor
 * (every chit's invoice) and services.computeTax (the quote routes) both go through here — never a second copy of the rule.
 */
function walkIn(seller, buyer) {
  const sellerData = seller || {};
  const buyerData = Object.assign({}, buyer || {});
  const sellerCountry = firstText(sellerData.Country, sellerData.country).toUpperCase();
  const sellerState = firstText(sellerData.State, sellerData.state);
  const buyerCountry = firstText(buyerData.Country, buyerData.country);
  const buyerPlace = firstText(buyerData.Pos, buyerData.place_of_supply, buyerData.State, buyerData.state);
  const tookCountry = !buyerCountry && !!sellerCountry;
  const tookState = !buyerPlace && !!sellerState;
  if (tookCountry) buyerData.Country = sellerCountry;
  if (tookState) buyerData.Pos = sellerState;
  if (!tookCountry && !tookState) return { buyer: buyerData, note: null };
  return { buyer: buyerData, note: walkInNoteOf(insideOf(tookCountry, sellerCountry, buyerCountry), tookState && sellerState) };
}
/** the country a walk-in sale is taxed inside: the seller's when the buyer named none, else the buyer's own, else the seller's, else words */
const insideOf = (tookCountry, sellerCountry, buyerCountry) => (tookCountry ? sellerCountry : buyerCountry.toUpperCase() || sellerCountry || "the seller's country");
/** the walk-in sentence the invoice carries; `state` is the seller's state when it was taken as the place of supply, else false */
const walkInNoteOf = (inside, state) => 'Walk-in: taxed as a sale inside ' + inside + (state ? ' (place of supply ' + state + ", the seller's state)" : '') + '.';
/** the first value that is not empty, as trimmed text ('' when none is) */
const firstText = (...values) => String(values.find(Boolean) || '').trim();

const { engineLineOf, rcmCategoryOf } = require('./tax-engine-line'); /* one bill line as the engine reads it, and the reverse-charge category a line names */

/**
 * ⭐ CTRY-139: the DAY the engine reads a law-set price band by — the shop's calendar day of the document, never a UTC slice of an instant.
 * A bill / invoice: its own billed_at (else the moment `at` the caller holds). A credit or debit NOTE is never banded (null = no band): its lines are the original invoice's lines at their stated
 * rate, or DELTA lines (old price minus new price, price-note.replacementDeltas), and a band read on a delta's own value would re-rate the original supply (a 500 price difference on a 3,000
 * garment at 18% would read 5%). The note keeps the rate its line carries, stamped when the invoice was issued (critic, 11 Nov).
 * `shop` is the seller party (its timezone, else its Country / country); null when the moment is no moment.
 */
/**
 * ⭐ R6-01 (Fable country review): did the sale STATE that it is an export? `business_json.is_export`, a boolean the shop answers when the buyer is foreign (docs/FIELDS.md); anything else is
 * no answer (undefined), never defaulted, so a buyer's country alone never removes the tax. The engine (tax.determine `isExport`) reads it; one reader for every caller of invoiceFor.
 */
const exportStatedOf = (business) => (business && typeof business.is_export === 'boolean' ? business.is_export : undefined);

/** the moment the original bill a note names was billed (business_json.against.billed_at), or null */
const againstNamedOf = (business) => (business && business.against && typeof business.against === 'object' ? business.against.billed_at : null);
/** EGM-T1: the shop's day of the ORIGINAL bill a counter credit/debit note names (the till stamps business_json.against.billed_at), or null. A return reads a note's 0%-kind rule by this day (engine against_date) so a December note of a November nil line takes back November's nil row. Null: not a note, or it names no readable moment: the note is read by its own day. */
function againstDayOf(business, purpose, shop) {
  const named = againstNamedOf(business);
  if (!(purpose === 'credit_note' || purpose === 'debit_note') || !named) return null;
  const day = require('./books-hooks').dayOf(named, shop && (shop.timezone || shop.Country || shop.country));
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(day || '')) ? day : null;
}
/**
 * AY-F-01: the original bill's total a note stamped on itself at send (business_json.against.total, credit-original.inherit), for GSTR-1's B2CL / CDNUR test; null when it did not say (the test then reads the note's own value, as before).
 * Major units of the note's own currency (the invoice's ValDtls way).
 */
function againstValueOf(business, purpose) {
  const named = business && business.against && typeof business.against === 'object' ? business.against.total : null;
  return (purpose === 'credit_note' || purpose === 'debit_note') && named !== null && named !== undefined && named !== '' && Number.isFinite(Number(named)) ? Number(named) : null;
}
/** is this document a credit or debit note: it carries the rate of the ORIGINAL bill (the ONE note rule: billDayOf and invoiceFor both read it) */
const isNoteOf = (purpose) => purpose === 'credit_note' || purpose === 'debit_note';
/** AR-F-02: the e-invoice's own document type (INV-01 DocDtls.Typ, the codes lib/price-note DOCUMENTS uses): a credit note is CRN and a debit note DBN, never INV */
const docTypeOf = (purpose) => (purpose === 'credit_note' ? 'CRN' : purpose === 'debit_note' ? 'DBN' : 'INV');
/** AR-F-04: the day a document carries on its face (DocDtls.Dt) — the SHOP's calendar day of the moment (books-hooks.dayOf, the one day reader), never the UTC instant */
const docDayOf = (at, shop) => require('./books-hooks').dayOf(at, shop && (shop.timezone || shop.country));
/**
 * AY-F-06 (walk AY): the e-invoice block names its schema Version and its DocDtls (Typ · No · Dt), each only where the stored invoice does not already say it (a server-priced invoice has DocDtls since AR-F-02; a counter's carried one had none).
 * Version is the GSTN INV-01 schema version the engine's own builder writes (engines src/einvoice.js `Version: '1.1'`, its header names INV-01 version 1.1): not a second schema, the same word. A read; the stored invoice is never changed.
 */
const EINVOICE_SCHEMA_VERSION = '1.1';
/** the invoice with its Version and DocDtls (Typ · No · Dt) filled where the stored one does not say them; the stored invoice is never changed */
function withDocDtls(invoice, doc) {
  if (!invoice || typeof invoice !== 'object') return invoice;
  const had = invoice.DocDtls && typeof invoice.DocDtls === 'object' ? invoice.DocDtls : {};
  const made = { Typ: docTypeOf(doc.purpose), No: doc.doc_no || null, Dt: docDayOf(doc.at, doc.seller) };
  const filled = {};
  Object.keys(made).forEach((key) => { filled[key] = had[key] !== undefined && had[key] !== null && had[key] !== '' ? had[key] : made[key]; });
  return Object.assign({}, invoice, { Version: invoice.Version || EINVOICE_SCHEMA_VERSION, DocDtls: Object.assign({}, had, filled) });
}
/** the shop's day a bill is read by (its own billed_at, else the moment given); null for a credit or debit note, which keeps the original bill's rate */
function billDayOf(business, purpose, at, shop) {
  if (isNoteOf(purpose)) return null;
  const moment = (business && business.billed_at) || at;
  return moment ? require('./books-hooks').dayOf(moment, shop && (shop.timezone || shop.Country || shop.country)) : null;
}

/** the notes the engine's answer carries: the reverse-charge notes, the walk-in note, and the unknown-seller registration question (only when the engine left a _cb to hold them) */
function noteOnInvoice(determined, rcmNotes, walkInNote, asked, sellerCountry) {
  if (!determined._cb) return;
  const noted = (more) => (Array.isArray(determined._cb.notes) ? determined._cb.notes : []).concat(more);
  if (rcmNotes.length) determined._cb.notes = noted(rcmNotes);
  if (walkInNote) determined._cb.notes = noted(walkInNote);
  if (asked) determined._cb.registration = unknownNote(sellerCountry);
}

/*
 * invoiceFor, rcm option: ⭐ RCM-POST (2026-10-14): ASSESS AS THE RECIPIENT when a line SAYS it is under reverse charge. tax.determine's `rcm` is opt-in
 * (engines v1.20.0); until this round nothing passed it, so no invoice ever carried an RCM line and the books' reverse-charge
 * path (books-hooks rcmOf → posting rcmLines_ → 2204–2206 → GSTR-3B 3.1(d)) was reached only by tests. The pack still decides:
 * the category's rate options and credit, the registered-recipient and unregistered-supplier tests; a pack with no RCM table
 * (AU `rcm: null`) or no state split (AE) marks nothing — no national default. ⚠️ NOT switched on for every invoice:
 * tax-packs.rcmCategoryFor falls back to a 4-digit SAC/HSN PREFIX (reg-in `legal` = 9982, `security` = 9985, `insurance_agent`
 * = 9971), so an accountant's 998222 or an insurer's 9971 bill would be marked reverse charge wrongly. Until the engine matches
 * at the notified precision (an engines round), only a bill whose line NAMES its category is assessed.
 */
/** does a bill line carry a rate: its own, or the reverse-charge category's */
const hasRate = (item) => num(item.gst_rate) !== null || num(item.rate) !== null || !!rcmCategoryOf(item);
/** the day the engine reads rates as of: the shop's bill day when it is a YYYY-MM-DD, else none */
const asOfDayOf = (input) => (/^\d{4}-\d{2}-\d{2}$/.test(String(input.bill_day || '')) ? input.bill_day : undefined);
/** what tax.determine is asked for one invoice: the seller (unregistered when nobody said), the walk-in-completed buyer, the engine's lines and the document's flags */
function engineInputOf(input, lines, buyer, asked) {
  return {
    seller: asked ? Object.assign({}, input.seller, { RegType: 'unregistered' }) : input.seller || {},
    buyer,
    lines: lines.map(engineLineOf),
    priceIncludesTax: !!input.priceIncludesTax,
    reverseCharge: !!input.reverseCharge,
    isExport: exportStatedOf(input), /* R6-01: the sale STATES an export (true) or says it is not (false); absent = not answered, so a border pack taxes it as domestic */
    asOf: asOfDayOf(input),
    rateFromOriginal: isNoteOf(input.purpose), /* CTRY-139: a note keeps the original bill rate: no band, no mark (engine 1.86.0) */
    /* RCM-POST: assess as the recipient only when a line NAMES its reverse-charge category (see the note above invoiceFor) */
    rcm: lines.some((item) => !!rcmCategoryOf(item))
  };
}
/**
 * invoiceFor({ lines, seller, buyer, currency, chit_id, at, bill_day }) → { invoice (INV-01 shape), rated, unrated, provisional }
 * `bill_day` (YYYY-MM-DD, the shop's day, see billDayOf) is handed to the engine as `asOf`: the dated rate rows (price bands) are read as of it. Absent = no band.
 * `rated` / `unrated` say how many lines carried a rate — an invoice with unrated lines is honest about being partial.
 */
function invoiceFor(input) {
  const i = input || {};
  const billed = (Array.isArray(i.lines) ? i.lines : []).filter((item) => item && !item.removed);
  /* AQ-F-01: ONE resolver says which lines are reverse charge (the line's category, or the shop's word + the pack's HSN list); a word it cannot read comes back as rcm_refusals, the door refuses */
  const rcmResolved = require('./rcm-lines').resolve({ lines: billed, flag: i.rcmFlag, country: i.seller && (i.seller.Country || i.seller.country) });
  const lines = rcmResolved.lines;
  /* RCM-POST: a line that names its reverse-charge category is rated by the pack's notification when it carries no rate of its own */
  const rated = lines.filter(hasRate).length;
  const walkInResult = walkIn(i.seller, i.buyer); /* ⭐ BUY1: a buyer with no country / no place of supply is taxed inside the shop */
  const asked = unknownSeller(i.seller);
  const determined = taxRules.determine(engineInputOf(i, lines, walkInResult.buyer, asked));
  noteOnInvoice(determined, rcmResolved.notes, walkInResult.note, asked, asked && i.seller.Country);
  const invoice = Object.assign({ DocDtls: { Typ: docTypeOf(i.purpose), No: i.chit_id || null, Dt: i.doc_day || i.at || null }, currency: i.currency || currencyOf(i.seller) }, determined);
  return {
    invoice,
    tax_status: lineTaxStatusOf(invoice, lines) /* TAX-EXPLICIT: one status per line; the caller that makes a bill refuses an UNAVAILABLE one (refuseUnavailable) */,
    rated,
    unrated: lines.length - rated,
    rcm_refusals: rcmResolved.refusals,
    provisional: !i.frozen
  };
}

const { lineTaxStatusOf, refuseUnavailable } = require('./tax-line-status'); /* TAX-EXPLICIT: the status of each line moved to its own small module */

/** ACC-273: what an invoice from a seller nobody asked says: no tax charged, not a tax invoice, and the question (the till's own code and sentence, country-setup.registrationAsk) */
function unknownNote(country) {
  const question = require('./country-setup').registrationAsk(country);
  return { state: 'unknown', code: question.code, tax_invoice: false, warning: 'No tax is charged and this is not a tax invoice: nobody said whether this business is registered. ' + question.question };
}

/**
 * ⭐ CX1 (T5): the money an invoice with no currency of its own is in — the SELLER's pack's (regulation.packFor(Country).currency: AUD · AED · INR),
 * never INR by name. T2-NATDEF: a seller with no country (or one with no pack) has no stated money — null, never the default pack's INR.
 */
function currencyOf(seller) {
  const p = require('./regulation').lookup(seller && (seller.Country || seller.country)); /* no country / no pack → the DEFAULT pack, said by lookup */
  return (p && !p.fallback && p.currency) || null; /* T2-NATDEF: no country → no pack's money; the invoice says none rather than INR */
}

/** The heads, summed. */
function heads(invoice) {
  const values = (invoice && invoice.ValDtls) || {};
  return {
    taxable: round2(values.AssVal),
    cgst: round2(values.CgstVal),
    sgst: round2(values.SgstVal),
    igst: round2(values.IgstVal),
    cess: round2(values.CesVal),
    vat: round2(values.TaxVal) /* the one head of a non-GST scheme; 0 under GST */,
    total: round2(values.TotInvVal),
    tax: round2((values.CgstVal || 0) + (values.SgstVal || 0) + (values.IgstVal || 0) + (values.CesVal || 0) + (values.TaxVal || 0))
  };
}
/** an all-zero set of heads */
const zero = () => ({ taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0, vat: 0, total: 0, tax: 0 });
/** adds a document's heads onto a running total (in place), rounded by the money rounder */
const addHeads = (a, buyerData) => {
  for (const k of Object.keys(a)) a[k] = round2(a[k] + (buyerData[k] || 0));
  return a;
};
/** takes a document's heads off a running total (in place), rounded by the money rounder */
const subHeads = (a, buyerData) => {
  for (const k of Object.keys(a)) a[k] = round2(a[k] - (buyerData[k] || 0));
  return a;
};
/**
 * ⚠️⚠️ A CREDIT NOTE REDUCES TAX — IT IS NOT ANOTHER SALE (2026-09-28). A counter return is a self chit with a customer,
 * exactly like a counter bill, so partiesFor() made the shop its seller and every return was ADDED to output tax: the
 * ledger, GSTR-1 and GSTR-3B all overstated what the shop owed by every refund it gave. Known by the chit's purpose (the
 * counter writes 'credit_note') or by an invoice that says CRN.
 */
const isCreditNote = (e) => String((e && e.purpose) || '') === 'credit_note' || !!(e && e.invoice && e.invoice.DocDtls && e.invoice.DocDtls.Typ === 'CRN');

/** ACC-192 slice 2: a DEBIT note raises tax (s.34(3)); it is an outward supply that GSTR-1 files in table 9B as 'D', not as an invoice in table 4. Known by the chit's purpose or an invoice that says DBN. */
const isDebitNote = (e) => String((e && e.purpose) || '') === 'debit_note' || !!(e && e.invoice && e.invoice.DocDtls && e.invoice.DocDtls.Typ === 'DBN');

/** the ledger side of an outward row that is not a credit note: a debit note is output_dn, anything else output */
const outwardSideOf = (e) => (isDebitNote(e) ? 'output_dn' : 'output');

/** ⭐ ONE-FIGURE (batch 1141, RC3): the ONE place the rail's chit side calls the engine's set-off (posting.gstSetOff, the order the code comments cite). netOf (the ledger's net, cess and negatives kept) and setOffPreview (the 6.1 preview) each shape their own heads and refusal handling and call THIS; the journal side has its own wrapper (books-period.setOffOf, minor units). Guard: docs/one-figure/gstr3b-set-off.json. */
function setOffRun(parts) {
  return require('./books-engines').posting().gstSetOff(Object.assign({ country: 'IN' }, parts));
}
/** output tax less input credit, by head, with the total — F-F-08 (WALK F, batch 1128): the credit is SET OFF in the statutory order (CGST Act s.49(5), Rule 88A), by the pack's ONE set-off (posting.gstSetOff, the engine the month close and the GSTR-3B 6.1 call): IGST credit → IGST, CGST, SGST; CGST credit → CGST, IGST; SGST credit → SGST, IGST. A head is what is still PAYABLE after it (a credit left over shows as a negative head, the carry), so `total` is unchanged. A head already negative (credit notes beyond the sales) stays as it is, outside the set-off. Hand: IGST credit 600.00 against IGST 160.16, CGST 247.50, SGST 247.50 → IGST 0, CGST 0, SGST 55.16. */
function netOf(output, credit) {
  const pos = (n) => Math.max(0, Number(n) || 0),
    negPart = (n) => Math.min(0, Number(n) || 0),
    heads4 = ['cgst', 'sgst', 'igst', 'cess'];
  const side = (o) => ({ cgst: pos(o.cgst), sgst: pos(o.sgst), igst: pos(o.igst), cess: pos(o.cess) });
  const answer = setOffRun({ ref: 'LEDGER-NET', date: null, output: side(output), input: side(credit) });
  const netTax = {};
  for (const head of heads4) {
    netTax[head] = answer && answer.ok ? round2(answer.payable[head] - answer.carried[head] + negPart(output[head]) - negPart(credit[head])) : round2(output[head] - credit[head]); /* refused: the plain difference, never a guessed order */
  }
  netTax.vat = round2((output.vat || 0) - (credit.vat || 0));
  netTax.total = round2(netTax.cgst + netTax.sgst + netTax.igst + netTax.cess + netTax.vat); /* G-F-08: the one head of a non-GST scheme (VAT, GST) is part of what is payable, not left at 0 */
  return netTax;
}
/** output tax follows WHO SELLS (e.sells, from tax-copy) — a received storefront order is the shop's own sale */
const sellsIn = (entry) => (entry.sells !== undefined ? entry.sells : entry.direction === 'sent');
/** why the ledger does not count an entry at all: no invoice to read · the shop on both sides (not a supply) · a copy I sent and do not sell (neither my sale nor my purchase) · else null (it is counted) */
function leftOutKind(entry) {
  if (!entry || !entry.invoice) return 'no_invoice';
  if (entry.expense_no_itc) return 'expense'; /* ACC-478: a till expense with no ITC is money paid out, not a supply: no outward row; tax-copy names it as expense_no_tax */
  const bothSides = entry.seller && entry.buyer && entry.seller.entity_id && entry.seller.entity_id === entry.buyer.entity_id;
  if (bothSides) return 'self_supply';
  return !sellsIn(entry) && entry.direction !== 'received' ? 'no_side' : null;
}
/** an entry the shop sells: a credit note takes its heads off the output, anything else adds them; the row says which side it is */
function outwardRowOf(e, headTotals, output) {
  const creditNote = isCreditNote(e);
  if (creditNote) subHeads(output, headTotals);
  else addHeads(output, headTotals);
  return Object.assign({ side: creditNote ? 'output_cn' : outwardSideOf(e) }, e, { heads: headTotals });
}
/** the ledger side of a purchase row: itc (or itc_cn for a supplier's credit note) when the credit is eligible, else no-itc */
const inwardSideOf = (creditNote, eligible) => (eligible ? (creditNote ? 'itc_cn' : 'itc') : 'no-itc');
/** an entry the shop buys: credit counts only when both sides are regular and tax was charged; a supplier's credit note gives back input credit I took — it reduces ITC, it never adds to it */
function inwardRowOf(e, headTotals, inputCredit, myReg) {
  const sellerReg = String((e.seller && e.seller.RegType) || 'regular');
  const eligible = myReg === 'regular' && sellerReg === 'regular' && headTotals.tax > 0;
  const creditNote = isCreditNote(e);
  if (eligible) {
    if (creditNote) subHeads(inputCredit, headTotals);
    else addHeads(inputCredit, headTotals);
  }
  return Object.assign({ side: inwardSideOf(creditNote, eligible) }, e, { heads: headTotals });
}
/**
 * ledger(entries, me) → { output, itc, net, count, rows, skipped }
 * skipped (ACC-268): [{ at, kind }] — an entry the ledger left out, by its INDEX in `entries` (kind: no_invoice · expense · self_supply · no_side); the caller names it, this file never sums it
 * entries: [{ chit_id, direction:'sent'|'received', invoice, provisional, seller, buyer, at, subject }]
 * ⚠️ ITC only when I am a regular taxpayer AND the seller charged tax (regular seller, not zero-rated to me).
 */
function ledger(entries, myParty) {
  const myReg = String((myParty && myParty.RegType) || 'regular');
  const output = zero(),
    inputCredit = zero(),
    rows = [],
    list = Array.isArray(entries) ? entries : [],
    skipped = list.map((entry, at) => ({ at, kind: leftOutKind(entry) })).filter((item) => item.kind);
  for (const e of list) {
    if (leftOutKind(e)) continue;
    const headTotals = heads(e.invoice);
    /* output tax follows WHO SELLS (e.sells, from tax-copy) — a received storefront order is the shop's own sale */
    rows.push(sellsIn(e) ? outwardRowOf(e, headTotals, output) : inwardRowOf(e, headTotals, inputCredit, myReg));
  }
  return { output, itc: inputCredit, net: netOf(output, inputCredit), count: rows.length, provisional: rows.some((item) => item.provisional), rows, skipped };
}

const { unissuedCount, withoutUnissuedWords, emptyIssuedTableWords } = require('./tax-unissued');
const { numOf, lastDayOf, monthOfPeriod, docDay, gstr1Documents, gstrIndiaOnly, gstinRefusal, invoicesOf, gstReturns } = require('./tax-return-docs'); /* the ledger-row to engine-document layer both GSTR builders share (lifted out 30 Nov 2026) */
const GSTR1_SCHEMA_VERSION = 'GST3.1.4'; /* the file's version label, written untouched (what this file always wrote) */
/**
 * gstr1(led, me, period) → the GSTR-1 offline-tool JSON for the month (gstin · fp · version · b2b · b2cl · b2cs · cdnr · cdnur · nil · hsn ·
 * doc_issue) plus `_cb` { b2cl_limit, warnings, summary } — what the engine said beside the file; or the engine's refusal { ok: false, why }
 * (no 15-character GSTIN on me). `period` is tax-copy's 'MMYYYY'. ⚠️ Validate with the portal's offline tool before filing. WE DO NOT FILE.
 */
function gstr1(ledgerRows, me, period) {
  const away = gstrIndiaOnly(me);
  if (away) return away;
  const built = gstReturns.gstr1({ gstin: (me && me.Gstin) || '', month: monthOfPeriod(period), documents: gstr1Documents(ledgerRows), schema_version: GSTR1_SCHEMA_VERSION });
  if (!built.ok) return built;
  const einvoice = require('./einvoice-note').einvoiceNoteFor({ country: me && (me.Country || me.country), day: lastDayOf(period), b2b: invoicesOf(built.json.b2b) }); /* F13 (1128): the IRN warning, null when no registered buyer */
  return Object.assign(built.json, { _cb: { b2cl_limit: built.b2cl_limit, warnings: warningsOf(built, ledgerRows, me), summary: summaryOf(built.summary, ledgerRows), prior_period: priorPeriodOf(ledgerRows), reversed: reversedOf(ledgerRows), not_in_books: notInBooksOf(ledgerRows), ...typedKeysOf(ledgerRows),
      tax_differs: taxDiffersOf(ledgerRows), expense_no_tax: expenseNoTaxOf(ledgerRows), unanswered: built.unanswered || 0, einvoice, ...(built.table13 ? { table13: built.table13 } : {}) } }); /* F6: Table 13 names the refs the portal cannot take (over 16), whole, instead of merging them */
}
/** the file's warnings: the engine's own (less its sentence about a bank receipt in no series), then the pack's words for an empty documents-issued table when the month holds bank-receipt rows */
function warningsOf(built, monthLedger, me) {
  const rules = require('./pack-words').returnRulesFor(me && (me.Country || me.country));
  const empty = emptyIssuedTableWords(monthLedger, built.json, rules && rules.emptyIssuedTableWords);
  return withoutUnissuedWords(built.warnings).concat(empty ? [empty] : []);
}
/** the engine's summary with the bank receipts (no issued invoice) taken off its invoice count: a count of documents never issued is not shown */
const summaryOf = (summary, monthLedger) => Object.assign({}, summary, { invoices: summary.invoices - unissuedCount(monthLedger) });
/** ACC-224: the late bills of an earlier month this month's rows carry (tax-copy monthOfRecord), as the return names them */
/** ACC-270: bills reversed this month after an earlier month held them / counter bills the books hold no entry for — named beside the return (tax-copy ledgerFor sets them on the month's ledger) */
const reversedOf = (monthLedger) => (monthLedger && monthLedger.reversed) || [];
/** ACC-270: counter bills the books hold no entry for, named beside the return */
const notInBooksOf = (monthLedger) => (monthLedger && monthLedger.not_in_books) || [];
/** IN-NEW-5: the typed sales the books hold and this return leaves out, named (tax-copy ledgerFor sets it); {} when none, so the key is omitted */
const typedInReturnOf = (monthLedger) => (monthLedger && monthLedger.typed_in_return ? { typed_in_return: monthLedger.typed_in_return } : {}); /* IN-NEW-5 PR 1: what the return counts of the typed sale invoices */
const typedNotInReturnOf = (monthLedger) => (monthLedger && monthLedger.typed_not_in_return ? { typed_not_in_return: monthLedger.typed_not_in_return } : {});
/** IN-NEW-5: both typed-sale notes of a month's ledger, each only when present (the answer omits an absent key) */
const filingPeriodOf = (monthLedger) => (monthLedger && monthLedger.filing_period ? { filing_period: monthLedger.filing_period } : {}); /* IN-NEW-5: typed rows count and the shop has not said how often it files: { needs, code, why }, omitted otherwise */
const typedKeysOf = (monthLedger) => Object.assign({}, typedNotInReturnOf(monthLedger), typedInReturnOf(monthLedger), filingPeriodOf(monthLedger));
/** F5b: issued invoices the server's check disagrees with (tax-copy taxDiffersItem) — named in the return's _cb */
const taxDiffersOf = (monthLedger) => (monthLedger && monthLedger.tax_differs) || [];
/** ACC-269: till expenses the month holds with no ITC claimed (no GST stated, or stated and not in the books) — named, never a silent 0 */
const expenseNoTaxOf = (monthLedger) => (monthLedger && monthLedger.expense_no_tax) || [];
/** ACC-224: the late bills of an earlier month this month's rows carry, as each row names them */
const priorPeriodOf = (monthLedger) => ((monthLedger && monthLedger.rows) || []).filter((row) => row.prior_period).map((row) => row.prior_period);

/** ⭐ GSTR-3B: ONE BUILDER (F1, batch 1128). The adopted engine gst-returns.gstr3b builds the figures — 3.1(a)(b)(c)(d)(e), 4(A)(3) and (5), 4(B), 4(D) — from the month's ledger rows turned into its documents (an output row an invoice / credit / debit note, an itc row a purchase, an itc_cn row a purchase return); this file only shapes the engine's answer as the GSTN offline tool's JSON. The builder that lived here read no reverse-charge head (RcmIgstVal), so GTA freight of ₹1,00,000 at 5% RCM showed 3.1(d) 0 while the books owed ₹5,000. A purchase whose seller charged no tax (an unregistered GTA) is an itc-less 'no-itc' row, but under reverse charge its tax is OURS: those rows go to the engine too, for 3.1(d) and 4(A)(3). A shop that is not a regular taxpayer takes no input credit and owes no 3.1(d) here (composition files CMP-08, not 3B), as the ledger already decides. */
const GSTR3B_INWARD_KIND = { itc: 'purchase', itc_cn: 'purchase_return' };
/** does this frozen invoice carry reverse-charge tax (the RCM heads, written when a line names its category: tax.determine)? */
const carriesRcm = (invoice) => ['RcmIgstVal', 'RcmCgstVal', 'RcmSgstVal'].some((key) => Number(invoice && invoice.ValDtls && invoice.ValDtls[key]) > 0);
/**
 * the invoice the engine reads: a line the PACK names non-GST (the invoice's _cb.kinds, tax.js supplyKinds) carries the engine's own per-line word (_nil_kind, 3.1(e)), so the engine files it there instead of 3.1(c).
 * A line whose slab already said its word keeps it. The record itself is untouched (a copy).
 */
function withNamedKinds(invoice) {
  const kinds = invoice._cb && Array.isArray(invoice._cb.kinds) ? invoice._cb.kinds.filter((entry) => entry && /^non[-_ ]?gst/i.test(String(entry.kind || ''))) : [];
  if (!kinds.length) return invoice;
  const lines = (invoice.ItemList || []).map((item, index) => (!item._nil_kind && kinds.some((entry) => entry.line === index) ? Object.assign({}, item, { _nil_kind: 'non_gst' }) : item));
  return Object.assign({}, invoice, { ItemList: lines });
}
/** the month's ledger rows as the engine's documents (outward as GSTR-1's, inward by the row's side); every document is placed in the month asked, the ledger having chosen it already.
 *  An expense chit's input tax (expense_itc) has posted tax heads and NO lines for the engine to read: it is not a document, it is added by gstr3b from its own heads (expenseItcOf). */
function gstr3bDocuments(monthLedger, seller, month) {
  const regular = String((seller && seller.RegType) || 'regular') === 'regular',
    rows = (monthLedger && monthLedger.rows) || [];
  const outward = gstr1Documents(monthLedger).map((doc) => Object.assign(doc, { inv: withNamedKinds(doc.inv) }));
  const inward = regular
    ? rows
        .filter((row) => row.invoice && !row.expense_itc && (Object.prototype.hasOwnProperty.call(GSTR3B_INWARD_KIND, row.side) || (row.side === 'no-itc' && carriesRcm(row.invoice))))
        .map((row) => ({ kind: GSTR3B_INWARD_KIND[row.side] || (isCreditNote(row) ? 'purchase_return' : 'purchase'), ref: numOf(row), date: docDay(row), inv: row.invoice }))
    : [];
  return outward.concat(inward).map((doc) => Object.assign(doc, { period: month }));
}
/** the input tax of the month's expense chits, by head in rupees (their posted tax, ACC-269) — the credit the engine cannot read from lines; none for a shop that is not a regular taxpayer */
function expenseItcOf(monthLedger, me) {
  const sum = { igst: 0, cgst: 0, sgst: 0, cess: 0 };
  if (String((me && me.RegType) || 'regular') !== 'regular') return sum;
  const expenseRows = ((monthLedger && monthLedger.rows) || []).filter((row) => row.expense_itc && row.side === 'itc');
  for (const row of expenseRows) for (const head of Object.keys(sum)) sum[head] = round2(sum[head] + (row.heads[head] || 0));
  return sum;
}
/**
 * L1-HC4 · THE ONE PLACE THAT DECIDES THE BOX: a purchase typed into the books (or an expense chit) that a reversal of THIS month took back from an earlier month is reported in GSTR-3B table 4(B)(2) "Others" — Circular No. 170/02/2022-GST of 6 July 2022
 * para 4.3(C): 4(B)(2) "may also be used by registered person for reversal of any ITC availed in Table 4(A) in previous tax periods because of some inadvertent mistake" (4(B)(1) is for rules 38, 42, 43 and s.17(5), para 4.3(B)). The circular says
 * nothing of a purchase really returned with a supplier's credit note (the portal nets that in 4(A) since the GSTN advisory of 17 Feb 2023, read second-hand only); our books cannot tell the two apart, so BOTH use 4(B)(2), the same net in 4(C).
 * The credit-note row lib/offrail-itc makes (expense_itc, side itc_cn) is handed to the engine as the engine's own itc_reversals data (rule 'other' = 4(B)(2)); nothing is summed here but the row's heads. → [] or one reversal; none for a shop that is not a regular taxpayer.
 */
function expenseBackOf(monthLedger, me) {
  if (String((me && me.RegType) || 'regular') !== 'regular') return [];
  const back = { igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const rows = ((monthLedger && monthLedger.rows) || []).filter((row) => row.expense_itc && row.side === 'itc_cn');
  for (const row of rows) for (const head of Object.keys(back)) back[head] = round2(back[head] + (row.heads[head] || 0));
  return hasTax(back) ? [Object.assign({ reason: 'Purchases entered in the books in an earlier month, reversed this month', rule: 'other' }, back)] : [];
}
/** a credit never below nil, head by head: the engine's own floor (availableItc_) — the ONE helper paymentOf and setOffPreview both use, so no second floor */
const notBelowNil = (line) => ({ igst: Math.max(0, line.igst), cgst: Math.max(0, line.cgst), sgst: Math.max(0, line.sgst), cess: Math.max(0, line.cess) });
/**
 * IN-F-08: the month's set-off, READ and never posted — the engine's own CBPosting.gstSetOff (CGST Act s.49(5): IGST credit against IGST, then CGST, then SGST), fed this return's output tax and net input
 * credit per head. → { utilised[], payable{}, carried{}, pay_total } in rupees, or null when the engine is not there or refuses (the return itself is unaffected). One calculation: the GST close posts the same one.
 */
function setOffPreview(output, rawInput) {
  try {
    const input = notBelowNil(rawInput); /* L1-HC4: a month whose reversals exceed its credit is floored at nil, as the engine floors table 6.1 (the portal reads a negative 4(C) as liability: an engines change, not here) */
    const answer = setOffRun({
      ref: 'PREVIEW',
      output: { cgst: output.cgst, sgst: output.sgst, igst: output.igst },
      input: { cgst: input.cgst, sgst: input.sgst, igst: input.igst }
    });
    if (!answer || !answer.ok) return null;
    const payTotal = require('./money').sum(['cgst', 'sgst', 'igst'].map((head) => ({ amount: answer.payable[head] || 0, currency: currencyOf({ country: 'IN' }) }))).amount; /* the money module's own total (red1128: no reduce here) */
    return { utilised: answer.utilised, payable: answer.payable, carried: answer.carried, pay_total: payTotal };
  } catch (failure) {
    require('./logger').fellBack('tax-lines set-off preview: the helper failed — answered no preview (never a payable of 0)', failure);
    return null;
  }
}
/** one engine five-column line (rupees) → the offline tool's names */
const gstnLine = (line, withTax) => Object.assign({ txval: line.txval }, withTax === false ? {} : { iamt: line.igst, camt: line.cgst, samt: line.sgst, csamt: line.cess });
/** whether a five-column line holds any tax */
const hasTax = (line) => [line.igst, line.cgst, line.sgst, line.cess].some((figure) => figure !== 0); /* a row the form needs only when it holds tax */
const gstnItc = (kind, line) => ({ ty: kind, iamt: line.igst, camt: line.cgst, samt: line.sgst, csamt: line.cess });
/** the credit the books carry in (so a shortfall is paid or carried, never dropped), or undefined */
const openingItcOf = (ledgerRows) => (ledgerRows && ledgerRows.opening_itc) || undefined;
/** a credit line with the credit carried in added, head by head (rupees) */
const creditHead = (opening, head) => (opening && head in opening ? opening[head] : 0); /* a head the books carry no credit for is none (itcCarriedInto names the heads it holds) */
const withOpening = (line, opening) => ({ igst: round2(line.igst + creditHead(opening, 'igst')), cgst: round2(line.cgst + creditHead(opening, 'cgst')), sgst: round2(line.sgst + creditHead(opening, 'sgst')), cess: round2(line.cess + creditHead(opening, 'cess')) });
/** the taxable value of the 0% lines that name no kind (the engine's 3.1 `unanswered`), 0 when none */
const unansweredTxvalOf = (s31) => (s31.unanswered && s31.unanswered.txval) || 0;
/** figures added by the money module's own sum, in the currency the shop's pack states, never by hand */
const figuresAdded = (amounts, currency) => require('./money').sum(amounts.map((amount) => ({ amount, currency })), { empty: currency }).amount;
/**
 * circle4c F3: table 6.1 as the form and the set-off preview read it. The engine's 6.1 never saw the expense chits' input tax (it has posted heads and no lines), so its cash and credit disagreed with table 4 and `setoff`.
 * The credit, cash, used and carried figures are re-read from the ONE set-off (setOffPreview, over plus(net credit)); a refused preview leaves the engine's own block. Cess is kept as the engine has it, less the expense cess.
 */
function paymentOf(engineBlock, expense, currency, rawCredit) {
  const creditWithExpense = notBelowNil(rawCredit); /* L1-HC4: opening + the month's net + the typed purchases, floored AFTER they are added (the engine's own floor ran before them) */
  const setOff = setOffPreview(engineBlock.tax_payable, creditWithExpense);
  if (!setOff || !currency) return engineBlock;
  const against = (head) => figuresAdded(setOff.utilised.filter((row) => row.against === head).map((row) => row.amount), currency);
  const cess = Math.max(0, figuresAdded([engineBlock.cash.cess, -expense.cess], currency));
  const cash = { igst: setOff.payable.igst, cgst: setOff.payable.cgst, sgst: setOff.payable.sgst, cess };
  return Object.assign({}, engineBlock, {
    itc_available: creditWithExpense,
    itc_used_by_head: { igst: against('igst'), cgst: against('cgst'), sgst: against('sgst'), cess: engineBlock.itc_used_by_head.cess },
    cash,
    cash_total: figuresAdded([setOff.pay_total, cess], currency),
    itc_carried: Object.assign({}, engineBlock.itc_carried, { igst: setOff.carried.igst, cgst: setOff.carried.cgst, sgst: setOff.carried.sgst })
  });
}
/** GSTR-3B table 4: the eligible, reversed, net and ineligible credit as the offline tool names them; plus() adds the expense chits' posted input tax to a line */
function itcElgOf(credit, plus) {
  return {
    itc_avl: [gstnItc('OTH', plus(credit.available.other))].concat(hasTax(credit.available.reverse_charge) ? [gstnItc('ISRC', credit.available.reverse_charge)] : []), /* 4(A)(5) all other (the engine's, plus the expense chits' posted input tax) · 4(A)(3) reverse charge */
    itc_rev: [['RUL', credit.reversed.rules_and_17_5], ['OTH', credit.reversed.others]].filter(([, line]) => hasTax(line)).map(([kind, line]) => gstnItc(kind, line)), /* 4(B)(1) · 4(B)(2): a purchase return the supplier's credit note gave back */
    itc_net: (({ iamt, camt, samt, csamt }) => ({ iamt, camt, samt, csamt }))(gstnItc('', plus(credit.net))),
    itc_inelg: hasTax(credit.ineligible.other) ? [gstnItc('OTH', credit.ineligible.other)] : [] /* 4(D)(2): blocked credit the engine lists with its reason (s.17(5)) */
  };
}
/** what GSTR-3B carries beside the form (`_cb`): the net, table 6.1, the set-off preview and the words the return names its bills by — split out of gstr3b, nothing changed */
function returnNotesOf(ledgerRows, built, seller, plus, expense) {
  const outwardLine = built.s3_1.a, itc4 = built.s4;
  return {
    net: ledgerRows.net,
    payment: paymentOf(built.s6_1, expense, currencyOf(seller), plus(withOpening(itc4.net, openingItcOf(ledgerRows)))), /* F-F-08: table 6.1; circle4c F3: the credit the form and the set-off carry (expense input tax included), one source */
    provisional: !!ledgerRows.provisional,
    setoff: setOffPreview(outwardLine, plus(itc4.net)), /* IN-F-08: the month's set-off read from the ONE builder's figures (3.1(a) tax, the net credit), never posted */
    unanswered: unansweredTxvalOf(built.s3_1), /* the 0% lines that name no kind, in no 3.1 row (engine, from the pack's effective day) */
    prior_period: priorPeriodOf(ledgerRows),
    reversed: reversedOf(ledgerRows),
    not_in_books: notInBooksOf(ledgerRows),
    ...typedKeysOf(ledgerRows), /* IN-NEW-5 */
    tax_differs: taxDiffersOf(ledgerRows),
    expense_no_tax: expenseNoTaxOf(ledgerRows),
    warnings: built.warnings,
    note: 'Built by the same engine as GSTR-1, from the chits the books count (not cancelled; a bill bought only once accepted), by the month of the shop day; input tax on purchases typed into the books is added from the books, and any of it reversed in a later month comes off in table 4(B)(2). 3.1(c) holds every rate-0 line that is not an export or SEZ supply until the country pack names non-GST kinds (3.1(e)). Validate with the offline tool before filing.'
  };
}
/** the GSTR-3B offline-tool JSON for one month, built from the engine's one builder (or the refusal that says why not) */
function gstr3b(ledgerRows, seller, period) {
  const refusal = gstrIndiaOnly(seller) || require('./gstr-refusal').composition(seller) || gstinRefusal(seller, period);
  if (refusal) return refusal;
  const month = monthOfPeriod(period);
  const gstin = (seller && seller.Gstin) || '';
  const built = gstReturns.gstr3b({ gstin, month, documents: gstr3bDocuments(ledgerRows, seller, month), opening_itc: openingItcOf(ledgerRows), itc_reversals: expenseBackOf(ledgerRows, seller) }); /* F2: the credit the books carry in, so a shortfall is paid or carried, never dropped */
  if (!built.ok) return built;
  const outwardLine = built.s3_1.a, itc4 = built.s4, expense = expenseItcOf(ledgerRows, seller);
  const plus = (line) => ({ igst: round2(line.igst + expense.igst), cgst: round2(line.cgst + expense.cgst), sgst: round2(line.sgst + expense.sgst), cess: round2(line.cess + expense.cess) });
  return {
    gstin: gstin || null,
    ret_period: period,
    sup_details: {
      osup_det: gstnLine(outwardLine),
      osup_zero: { txval: built.s3_1.b.txval, iamt: built.s3_1.b.igst, csamt: built.s3_1.b.cess },
      osup_nil_exmp: { txval: built.s3_1.c.txval },
      isup_rev: gstnLine(built.s3_1.d), /* 3.1(d) inward supplies liable to reverse charge */
      osup_nongst: { txval: built.s3_1.e.txval }
    },
    itc_elg: itcElgOf(itc4, plus),
    _cb: returnNotesOf(ledgerRows, built, seller, plus, expense)
  };
}

/**
 * AP-F-08: the first line whose rate is not one of the country pack's own (Australia: 0 and 10), or null. The SAME rate list the manual bill door reads (books-manual-bill-tax.packRatesOf), so a 15% line on
 * an Australian bill is refused where it is made, never claimed as input tax on the other side. A line with no rate, or a pack that names no rates (fallback, a country not built), is not judged here.
 * THE DOCUMENT'S OWN DAY (critic 1129): where the pack dates its menu (India) the list is the one in force on `opts.day` (billDayOf for a bill, againstDayOf for a note, which carries the ORIGINAL bill's rate), so a
 * back-dated bill or a note on a bill of 12% / 28% before 22 Sep 2025 passes. A note that names no original day is not judged (its rate is the bill's, which this door cannot date); a document that STATES an
 * export (opts.exported: the zero-rated / merchant-export (0.1%) rule, not the domestic menu) is not judged on the domestic list. No day on a bill = the menu in force now.
 * → { index (1-based), rate, rates: [the pack's non-zero rates] } | null
 */
function unlistedRateOf(country, lines, opts) {
  const o = opts || {};
  if (o.exported || (o.note && !o.day)) return null;
  const rates = require('./books-manual-bill-tax').packRatesOf({ s: { country } }, o.day || undefined);
  if (!rates.length) return null;
  const at = (lines || []).findIndex((line) => line && (typeof line.gst_rate === 'number' || (typeof line.gst_rate === 'string' && line.gst_rate.trim() !== '')) && Number.isFinite(Number(line.gst_rate)) /* true / [] / {} are not a rate: the line-shape step says BAD_RATE (ACC-271) */ && rates.indexOf(Number(line.gst_rate)) < 0);
  return at < 0 ? null : { index: at + 1, rate: Number(lines[at].gst_rate), rates: rates.filter((rate) => rate > 0) };
}
module.exports = {
  lineTaxStatusOf,
  refuseUnavailable,
  shopSchemeOf,
  otherPartyId,
  stateOfGstin,
  splitsByState,
  stateUnder,
  partyOf,
  withRegistration,
  walkIn,
  currencyOf,
  resolveItem,
  itemOf,
  decorate,
  invoiceFor,
  exportStatedOf,
  billDayOf,
  docDayOf,
  withDocDtls,
  againstDayOf,
  isNoteOf,
  againstValueOf,
  ledger,
  netOf,
  setOffPreview,
  gstr1,
  gstr3b,
  priorPeriodOf,
  reversedOf,
  notInBooksOf,
  typedNotInReturnOf,
  typedInReturnOf,
  typedKeysOf,
  expenseNoTaxOf,
  isCreditNote,
  isDebitNote,
  unlistedRateOf
};
/* the owners of the one-figure guards (tests/one-figure.test.cjs reads these lines): the head reader and the set-off wrapper */
module.exports.heads = heads;
module.exports.setOffRun = setOffRun;
