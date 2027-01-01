'use strict';
/**
 * lib/books-evidence.js — THE EVIDENCE BEHIND A BOOKS ROW: the source document and the files held on it, for the Day book and the ledger, and the door that serves one of those files.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      attach(handle, items, opt) · isEvidence(handle, entity, id) · unsupportedIn(handle, entity, ctx, from, to) (the BAS page's "claimed with no tax invoice" total) · the "No tax invoice" flag (a read of the pack's own answer, never a number here)
 * CALLED BY routes/books.js (GET /daybook · GET /ledger/:account · GET /evidence/:id) · tests/books-evidence.test.cjs
 * FLOW      a page of entries/lines ──▶ their source chit ids ──▶ ONE read of the document files of those chits in the list's own transaction (storage.listForChits) ──▶ each item gets `evidence`
 *           a file id ──▶ one query: the file sits on a chit that is the source (source_chit_id or source_chit_ids) of an entry of THIS entity ──▶ then storage.getBlob(documentsOnly) in the route
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ evidence = { doc: { chit_id, ref } | null, files: [{ id, name, mime, size }], count, flag: null | 'no_tax_invoice', own_record?: true (OWN_RECORD: never asked for a receipt), bank_line?: { fingerprint, place } | { file_hash, line_no } (SRC-1: posted from that statement line, which sources it), flag_why?, cite?, cite_status? }.  b887: files also come from `cb_attachment.entry_id` (a receipt attached to the entry itself, lib/books-evidence-attach), and `duplicate?: { entry_id, entry_no, note }` names another entry of this shop holding the very same file (sha-256). No bytes, no object key, no message's file (a note or a dispute file is never evidence). `reversal?: true` (booksfix2-1224, only when true): the entry is a reversal; it stands on the evidence of the entry it reverses (that entry's files are listed here) and is never a 'no receipt' or 'no file' gap of its own.
 * ⭐ THE FLAG: an expense or purchase bill, not reversed, that carries input tax on the pack's own tax ledger, in the pack's currency, whose gross (the Dr side of its own lines) needs a tax invoice by the pack (tax-credit-rule.taxInvoiceOn, on the
 *    entry's own day), with no file on its source. It says so and cites the pack's own row; the row's wording is the pack's (unconfirmed until cb-country reads the ATO page): this file asserts no law.
 * ⚠️ NO MONEY IS CHANGED: this reads; the rows, sums and counts of the list are not touched (one extra SELECT, never a JOIN into the page query).
 */
const moneyOps = require('./books-money-ops');
const storage = require('./storage');
const CreditRule = require('./tax-credit-rule'); /* R7-05: the one tax-credit decision */

const TAX_INVOICE_ADOPTER = 'acc.tax_invoice'; /* the owner's word that the supplier's tax invoice is held (lib/mark-adopters, review_mark) */
const CLAIMING = new Set(['expense', 'bank_expense_supplier', 'purchase_bill']);
/** "No receipt" is a question about what the shop BUYS (owner, 2027-01-01): its own sales invoice and the money a customer paid it are their own record and are never asked for one. The ONE list: the counts (kindsOf.nodoc) and each row (ownRecordMark) both read it */
const OWN_RECORD = ['sale_bill', 'payment_received'];
const SHOWN = 20; /* names a row carries; `count` is the whole number */
const dayText = (value) => (value == null ? null : require('./books-engines').ymd(value)); /* a `date` column reaches here as a Date at local midnight: the ONE date reader, never String(date).slice (that read 'Sat Oct 03' and no claim was ever flagged on the return or the Pay sheet) */

/** the pack's input-tax ledger roles (AU: gst_paid): the lines that mean "a credit is claimed" */
function inputRoles(pack) {
  const out = new Set();
  Object.values(require('./books-remit-heads').taxLedgersOf(pack)).forEach((head) => head && head.input && out.add(head.input));
  return out;
}

/** a purchase that can claim input tax: the events above, or a journal that clears a suspense item (flagOf still asks that it debits an input tax ledger) */
const claiming = (entry) => CLAIMING.has(entry.event_type) || require('./books-suspense').parkOf(entry.source_ref) !== null;
/** what a read of the claiming entries asks for in SQL: the events above, and the references of the clearing journals (claiming() then judges each row) */
const claimingRead = () => ({ events: [...CLAIMING], refLike: require('./books-suspense').CLEAR_LIKE });
/** may this entry be assessed for the flag: an expense or purchase bill, not reversed, with no file on its source, in the pack's own currency (the pack's threshold is in that currency: another is not assessed, never guessed) */
function assessable(entry, files, ctx) {
  if (files.length || !ctx.pack || !claiming(entry) || entry.reverses_entry_id || entry.reversed_by_id) return false;
  return ctx.cur === ctx.pack.currency;
}
/** does the entry claim input tax: a line on the pack's input-tax ledger with a debit */
function claimsInput(lines, pack) {
  const roles = inputRoles(pack);
  return lines.some((line) => roles.has(line.account_role) && Number(line.dr_minor) > 0);
}
/**
 * AD-F-04: a bill that CAME OVER THE RAIL is itself the tax invoice when its sealed chit carries what the pack's own rule says a tax invoice holds (the pack's `taxInvoice().must`, GST Act s.29-70(1) as the pack cites it:
 * the supplier's identity and tax id (ABN, GSTIN, TRN), the date, what was sold, the tax, the total): the frozen invoice names the seller with an ABN that passes THE one tax-id check (profile.taxIdRefusal), a date, at least one item and a tax figure above 0.
 * It READS the frozen invoice (business_json.invoice, sealed at send: sent_at set); it computes nothing. A held / unregistered-seller invoice (no ABN, no tax) stays flagged.
 */
function railTaxInvoice(row, pack) {
  if (!row || !row.sent_at || !pack) return false;
  /* INESC1 (IN-R49A/R43A): a CARRIED invoice is stored with no DocDtls (the client engine writes none); the date of issue is read through the ONE normaliser tax-lines.withDocDtls, from the bill's own billed_at (the supply day the till stated). No billed_at and no stored Dt = no date = still flagged. Only the day's EXISTENCE is judged here, so the zone (the pack country's) cannot change the verdict. */
  const inv = require('./tax-lines').withDocDtls((row && row.invoice) || {}, { purpose: 'invoice', doc_no: null, at: row.billed_at || null, seller: { country: pack.country } });
  const seller = inv.SellerDtls || {};
  if (!sellerNamed(seller)) return false;
  if (require('./profile').taxIdRefusal(pack.country, seller.Gstin)) return false;
  return invoiceHoldsItemsAndTax(inv);
}
/** the sealed invoice's seller has a tax id and a name (legal, else trade) */
function sellerNamed(seller) {
  return !!String(seller.Gstin || '').trim() && !!String(seller.LglNm || seller.TrdNm || '').trim();
}
/** the sealed invoice has a date, at least one item and tax above 0: the tax is the sum of the heads the invoice carries (tax-lines.heads: CgstVal + SgstVal + IgstVal + CesVal for India's IRP shape, TaxVal for the one-head packs), never one head by name (IN-F1) */
function invoiceHoldsItemsAndTax(inv) {
  const when = inv.DocDtls && inv.DocDtls.Dt;
  return !!when && Array.isArray(inv.ItemList) && inv.ItemList.length > 0 && require('./tax-lines').heads(inv).tax > 0;
}
/** which of these source chits are a tax invoice by the rail (railTaxInvoice): Set of chit ids. ONE read, the handle's own RLS. */
async function railInvoiceChits(handle, chitIds, pack) {
  if (!chitIds.length || !pack) return new Set();
  const found = await handle.query("SELECT chit_id, sent_at, business_json->>'billed_at' AS billed_at, business_json->'invoice' AS invoice FROM chit_header WHERE chit_id = ANY($1::uuid[]) AND business_json->'invoice' IS NOT NULL", [chitIds]);
  return new Set(found.rows.filter((row) => railTaxInvoice(row, pack)).map((row) => String(row.chit_id)));
}
/** the flag of one entry, or null: see the header. `lines` are its raw rows (account_role, dr_minor); `railHeld` = its source chit is a tax invoice by the rail (AD-F-04) */
function flagOf(entry, lines, files, ctx, railHeld, ownerHeld) {
  if (railHeld || ownerHeld || !assessable(entry, files, ctx) || !claimsInput(lines, ctx.pack)) return null;
  const gross = require('./books-money-ops').sumMinor(lines, ctx.cur, (line) => line.dr_minor); /* the entry's Dr side, in the pack's currency (CUR-1) */
  const rule = CreditRule.taxInvoiceOn(ctx.pack, gross, dayText(entry.doc_date) || dayText(entry.posting_date));
  return rule && rule.required ? flagWords(ctx.pack, rule) : null;
}
/** the flag and the pack's own words for it: the tax named, the citation and its status (the row's wording is the pack's) */
function flagWords(pack, rule) {
  const row = ((pack.tax && pack.tax.taxInvoice && pack.tax.taxInvoice.rows) || []).slice(-1)[0] || {};
  return { flag: 'no_tax_invoice', flag_why: require('./pack-words').wordsFor(pack).taxName + ' is claimed on this purchase and no tax invoice is confirmed on it.', cite: rule.cite, cite_status: row.status || null };
}

/** the files found for a page, grouped by the chit they sit on: Map(chit → [{ id, name, mime, size }]) */
function filesByChit(found) {
  const byChit = new Map();
  found.forEach((row) => {
    const list = byChit.get(String(row.chit_id)) || [];
    list.push({ id: row.id, name: row.name, mime: row.mime, size: row.size });
    byChit.set(String(row.chit_id), list);
  });
  return byChit;
}
/** how many counter bills a walk-in day covers (it has no chit of its own but IS sourced); 0 for an item with a chit or no cover */
const walkInCover = (item) => (!item.chit_id && item.source && Number(item.source.count) > 0 ? Number(item.source.count) : 0);
/** the source document of an item: its chit, else the walk-in day's cover count, else none */
function docOf(item, walkin) {
  if (item.chit_id) return { chit_id: item.chit_id, ref: item.ref || null };
  return walkin ? { chit_id: null, ref: null, covers: walkin } : null;
}

/** b887: the files that sit on ENTRIES of the books, grouped by entry: Map(entry → [{ id, name, mime, size }]); and each entry's exact-copy note (the same sha-256 on ANOTHER entry of this shop): Map(entry → { entry_id, entry_no, note }) */
async function entryFilesFor(handle, entryIds) {
  const files = new Map(),
    sameFile = new Map();
  const found = entryIds.length ? await storage.listForEntries(entryIds, handle) : [];
  const addedBy = found.length ? await require('./books-evidence-attach').addedByOf(handle, entryIds) : new Map(); /* a firm's file says who added it */
  found.forEach((row) => (files.get(String(row.entry_id)) || files.set(String(row.entry_id), []).get(String(row.entry_id))).push(Object.assign({ id: row.id, name: row.name, mime: row.mime, size: row.size }, addedBy.has(String(row.id)) ? { added_by: addedBy.get(String(row.id)) } : {})));
  if (found.some((row) => row.sha256)) {
    /* ONE read for the page; the handle is the shop's own (RLS), and entity_id is matched again. A different receipt has a different hash and stays silent: the hash finds exact copies only. */
    const twins = await handle.query(
      `SELECT a.entry_id AS mine, je.entry_id AS other, je.entry_no FROM cb_attachment a
         JOIN cb_attachment o ON o.entity_id = a.entity_id AND o.sha256 = a.sha256 AND o.entry_id IS NOT NULL AND o.entry_id <> a.entry_id
         JOIN journal_entry je ON je.entity_id = o.entity_id AND je.entry_id = o.entry_id
        WHERE a.entry_id = ANY($1::uuid[]) AND a.sha256 IS NOT NULL ORDER BY je.entry_no`,
      [entryIds]
    );
    twins.rows.forEach((row) => sameFile.has(String(row.mine)) || sameFile.set(String(row.mine), { entry_id: row.other, entry_no: row.entry_no, note: 'Check: same file as entry ' + row.entry_no }));
  }
  return { files, dup: sameFile };
}

/** FW-07: { doc_held: true } for an entry posted from a bill the product holds, else nothing (the key is absent, never false) */
const heldMark = (documents, entryId) => (documents.has(entryId) ? { doc_held: true } : {});
/** the item's own entry id as text, or null (an item with no entry) */
const entryIdOf = (x) => (x.item && x.item.entry_id ? String(x.item.entry_id) : null);
/** booksfix2-1224: the entry THIS item reverses (journal_entry.reverses_entry_id, the one link the reverse writes), as text, or null. A reversal needs no receipt of its own: it stands on the evidence of the entry it reverses. */
/** the entry as claiming() judges it: a list's row (the Day book's) carries no reference of its own, its lines do */
const judged = (x) => Object.assign({ source_ref: ((x.lines || [])[0] || {}).source_ref }, x.entry);
const reversesOf = (x) => { const id = (x.entry && x.entry.reverses_entry_id) || (x.item && x.item.reverses_entry_id); return id ? String(id) : null; };
/** booksfix2-1224: { reversal: true } for a reversal (the chip says "Reversal", held by the entry it reverses, never "No receipt" or "No file"), else nothing: the key is absent on every other entry, as doc_held is */
const reversalMark = (x) => (reversesOf(x) ? { reversal: true } : {});
/** the files that count for an item: its source chit's, then the ones on its own entry, then (a reversal) the ones on the entry it reverses */
const filesOf = (x, mine, byChit, onEntry) => (x.chit_id ? byChit.get(String(x.chit_id)) || [] : []).concat((mine && onEntry.files.get(mine)) || [], (reversesOf(x) && onEntry.files.get(reversesOf(x))) || []);
/** { own_record: true } for the shop's own sales invoice or a customer's money with no document behind it (OWN_RECORD), else nothing: the key is absent, never false */
function ownRecordMark(x, evidence) {
  const row = x.entry || (x.lines || [])[0] || {};
  return !evidence.doc && OWN_RECORD.includes(row.event_type) ? { own_record: true } : {};
}
/** one item's evidence: the files of its source chit and of its own entry, the document, the missing-invoice flag, and the exact-copy note */
function evidenceOf(x, byChit, onEntry, opt, rail, held, documents) {
  const mine = entryIdOf(x);
  const files = filesOf(x, mine, byChit, onEntry);
  /* a walk-in day has no chit of its own but IS sourced: the counter bills it covers (source.count) — the source is carried, never "no source" */
  const walkin = walkInCover(x);
  const evidence = { doc: docOf(x, walkin), files: files.slice(0, SHOWN), count: files.length, flag: null };
  if (opt.flag && x.entry) Object.assign(evidence, flagOf(judged(x), x.lines || [], files, opt, !!x.chit_id && rail.has(String(x.chit_id)), !!mine && held.has(mine)) || {});
  Object.assign(evidence, ownRecordMark(x, evidence), reversalMark(x), heldMark(documents, mine)); /* FW-07: the chit is itself the entry's document (a sale bill the shop made, a bill from the rail): the chip says it is held, never "No file" */
  if (x.bank_line) evidence.bank_line = x.bank_line; /* SRC-1: the statement line that sources an entry with no document and no file (the chip names it); the same read the Day book's bank_line is */
  if (mine && onEntry.dup.has(mine)) evidence.duplicate = onEntry.dup.get(mine); /* the same note for the owner, the firm and the auditor: it is read here, never per seat */
  return evidence;
}
/** FW-07: the chit rows of these chit ids, grouped by chit id: Map(chit -> [row]) (one read; the handle's own RLS) */
async function chitRowsOf(handle, chitIds) {
  const found = await handle.query('SELECT chit_id, entity_id, purpose, sender_entity_id, business_json FROM chit_header WHERE chit_id = ANY($1::uuid[])', [chitIds]);
  const rows = new Map();
  found.rows.forEach((row) => (rows.get(String(row.chit_id)) || rows.set(String(row.chit_id), []).get(String(row.chit_id))).push(row));
  return rows;
}
/** FW-07: which of these items' entries are posted from a bill the product holds (lib/chit-document.isDocumentEntry): Set of entry ids. One read of the chits that have no file, and only for a sale or purchase bill entry. */
async function heldDocumentChits(handle, items, byChit, onEntry) {
  const Document = require('./chit-document');
  const mayBeHeld = (x) => !!x.chit_id && !!x.entry && Document.HELD_EVENTS.includes(x.entry.event_type);
  const asked = items.filter(mayBeHeld).filter((x) => !filesOf(x, entryIdOf(x), byChit, onEntry).length);
  const out = new Set();
  if (!asked.length) return out;
  const rows = await chitRowsOf(handle, [...new Set(asked.map((x) => String(x.chit_id)))]);
  const isHeld = (x) => (rows.get(String(x.chit_id)) || []).some((row) => Document.isDocumentEntry(x.entry, row, row.entity_id));
  asked.filter(isHeld).forEach((x) => out.add(entryIdOf(x)));
  return out;
}
/**
 * attach(handle, items, opt) → sets `evidence` on each item. items: [{ item, chit_id, ref, entry? , lines? }] built by the caller (the Day book groups raw lines per entry; the ledger has one line per item).
 * opt = { pack, cur, flag: boolean } · `handle` is the list's open handle. ONE read for the whole page.
 */
async function attach(handle, items, opt) {
  const ids = [...new Set(items.map((x) => x.chit_id).filter(Boolean).map(String))];
  const byChit = filesByChit(ids.length ? await storage.listForChits(ids, handle) : []);
  const entryIds = [...new Set(items.map((x) => x.item && x.item.entry_id).filter(Boolean).map(String))];
  const onEntry = await entryFilesFor(handle, [...new Set(entryIds.concat(items.map(reversesOf).filter(Boolean)))]); /* b887: a file on the entry itself counts beside the source chit's files; a reversal reads the files of the entry it reverses in the SAME read */
  const rail = opt.flag ? await railInvoiceChits(handle, ids, opt.pack) : new Set(); /* AD-F-04: only a list that asks for the flag reads the chits' invoices */
  const held = opt.flag ? await heldTaxInvoiceAmong(handle, entryIds) : new Set(); /* W-42: the owner's word that the tax invoice is held, ONE person-free read per page: it leaves the flag, so every reader of the flag agrees */
  const documents = await heldDocumentChits(handle, items, byChit, onEntry); /* FW-07: the rule of kindsOf.none, per row */
  const namedBy = await require('./review-mark').heldBy(handle, TAX_INVOICE_ADOPTER, held); /* who said it and when, asked only for the held ones */
  for (const x of items) {
    x.item.evidence = evidenceOf(x, byChit, onEntry, opt, rail, held, documents);
    const said = namedBy.get(String(x.item.entry_id));
    if (said) x.item.evidence.held = said;
  }
}

/**
 * isEvidence(handle, entity, id) → true when the file is a DOCUMENT file (no message's) on a chit that is the source of an entry of this entity. The caller then reads the bytes with storage.getBlob(id, entity, { documentsOnly: true }) (its own handle,
 * after this one closed: no nested transaction). The same answer for a file that is not there and one that is not evidence: no oracle. cb_attachment is per-entity RLS, and `entity_id = $2` is asked again.
 */
/** the ONE entry-to-chit link, as SQL: an entry of entity `$e` has chit `$c` as its source (source_chit_id, or one of a walk-in day's source_chit_ids); isEvidence and isSourceOf both read it, nothing else says it */
const sourceOfSql = (entityParam, chitParam) => `EXISTS (SELECT 1 FROM journal_entry j WHERE j.entity_id = ${entityParam} AND (j.source_chit_id = ${chitParam} OR ${chitParam} = ANY(j.source_chit_ids)))`;
async function isEvidence(handle, entity, id) {
  const onEntry = (await storage.hasEntryColumns()) ? ' OR (a.entry_id IS NOT NULL AND EXISTS (SELECT 1 FROM journal_entry j WHERE j.entity_id = $2 AND j.entry_id = a.entry_id))' : ''; /* b887: a file on an entry of THIS shop */
  const ok = await handle.query(
    `SELECT 1 FROM cb_attachment a
      WHERE a.id = $1 AND a.entity_id = $2 AND a.message_id IS NULL
        AND ((a.chit_id IS NOT NULL AND ${sourceOfSql('$2', 'a.chit_id')})${onEntry}) LIMIT 1`,
    [id, entity]
  );
  return ok.rows.length > 0;
}

/**
 * SEC-117 · isSourceOf(handle, entity, chitId) → true when the chit is the SOURCE DOCUMENT of an entry posted in THIS entity's books (journal_entry.source_chit_id, or one of a walk-in day's source_chit_ids). THE ONE ENFORCER of the auditor's
 * read of a source chit (GET /api/chits/:id under X-Books-For): the entity is the grant's member (never the header, a query or a body), the chit id is the URL's and is only ever a bound parameter, and the id is checked as a uuid first.
 * entity_id = $1 is asked in the SQL itself, not left to row security alone. Not linked, not there and another shop's all answer false: no oracle.
 */
/** isSalesEvidence(handle, entity, id) → true only where the file is on entries of this entity and EVERY one of them is a sale's (ACC-292: an unknown kind fails closed) */
async function isSalesEvidence(handle, entity, id) {
  const onEntry = (await storage.hasEntryColumns()) ? ' OR j.entry_id = a.entry_id' : '';
  const found = await handle.query(
    `SELECT bool_and(j.event_type = ANY($3::text[])) AS sales FROM cb_attachment a JOIN journal_entry j ON j.entity_id = a.entity_id AND (j.source_chit_id = a.chit_id OR a.chit_id = ANY(j.source_chit_ids)${onEntry}) WHERE a.id = $1 AND a.entity_id = $2 AND a.message_id IS NULL`,
    [id, entity, require('./dues-view').SALES_EVENTS]
  );
  return !!found.rows.length && found.rows[0].sales === true;
}

async function isSourceOf(handle, entity, chitId) {
  if (!entity || !SOURCE_ID.test(String(chitId || ''))) return false;
  const found = await handle.query(
    `SELECT ${sourceOfSql('$1', '$2::uuid')} AS linked`,
    [entity, String(chitId)]
  );
  return !!(found.rows[0] && found.rows[0].linked);
}
const SOURCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** the top-level keys of GET /api/chits/:id a grant (X-Books-For) may read: the document, its lines and files; never who else holds it, its internal history, who it is assigned to or what the books wait on (OWASP API3: an allow-list, a new key is born closed) */
const SOURCE_KEEP = new Set(['header', 'detail', 'bill_total', 'attachments', 'amendments', 'amendments_migrated', 'live_set', 'lines_from', 'line_delivery', 'delivery_summary', 'doc', 'credit', 'order_billed', 'cost_hidden']);
/** the chit header columns a grant reads: the document's own facts (who sent it, its subject, dates, currency, the frozen summary and business body); never the recipients list, internal ids or the creating actor (an allow-list: a column added later is born closed) */
const SOURCE_HEADER_KEEP = new Set(['chit_id', 'direction', 'role', 'purpose', 'sender_entity_display_name', 'sender_entity_bridge_id', 'auto_subject', 'manual_subject', 'created_at', 'sent_at', 'schema_version', 'currency_code', 'line_item_count', 'summary_json', 'business_json']);
/**
 * P1-4 (walk AU-R5): who the document is between, as ISSUED: each side's role, name and bridge id (the party of the bill). A side's internal id is named ONLY when it is the member whose books these are (the sheet needs "this is the client's own"
 * to tell a counter bill from a bill received); another entity's id, and who read or accepted it (the participants panel), stay out.
 */
function recipientsView(list, member) {
  if (!Array.isArray(list)) return undefined;
  return list.map((side) => {
    const one = { role: side.role, display_name: side.display_name, bridge_id: side.bridge_id };
    if (member && side.entity_id && String(side.entity_id) === String(member)) one.entity_id = side.entity_id;
    return one;
  });
}
/** sourceView(answer, member) → the chit answer cut to SOURCE_KEEP, with the read-only words the sheet reads (actions: none); member = the granted entity (the grant row's, never the header's) */
function sourceView(answer, member) {
  const out = { read_only: true, actions: {} };
  for (const key of Object.keys(answer || {})) if (SOURCE_KEEP.has(key)) out[key] = answer[key];
  if (out.header && typeof out.header === 'object') {
    out.header = Object.fromEntries(Object.entries(out.header).filter(([key]) => SOURCE_HEADER_KEEP.has(key)));
    const sides = recipientsView(answer.header && answer.header.all_recipients, member);
    if (sides) out.header.all_recipients = sides;
  }
  return out;
}

/**
 * unsupportedIn(handle, entity, ctx, from, to) → { count, tax_minor (the box's part: gross_minor less returned_minor), gross_minor (the claimed tax on those entries: what "See them" adds up to), returned_minor (the purchase returns' credit on the input-tax ledger in the range, the other lines of the same box), from, to, currency }: the entries of [from, to] that carry THE SAME flag as the Day book (flagOf, one rule) and the input tax they claim (the Dr side of the pack's input-tax ledger on them).
 * It carries, never recomputes: the tax is the posted line, the flag is the pack's answer. Read-only; the return's own figures are not touched. ctx = { pack, cur }.
 */
async function unsupportedIn(handle, entity, ctx, from, to) {
  const Store = require('./books-store');
  const everyLine = await Store.entryLines(handle, entity, from, to, null, null),
    rows = everyLine.filter(claiming);
  const byEntry = new Map();
  rows.forEach((line) => (byEntry.get(line.entry_id) || byEntry.set(line.entry_id, []).get(line.entry_id)).push(line));
  const items = [...byEntry.values()].map((lines) => ({ item: { entry_id: lines[0].entry_id }, chit_id: lines[0].source_chit_id, ref: lines[0].source_ref, entry: lines[0], lines }));
  await attach(handle, items, { pack: ctx.pack, cur: ctx.cur, flag: true });
  const roles = inputRoles(ctx.pack);
  const engines = require('./books-money-ops');
  const out = { count: 0, tax_minor: 0, gross_minor: 0, returned_minor: 0, returned_items: [], from, to, currency: ctx.cur };
  const flagged = items.filter((x) => x.item.evidence && x.item.evidence.flag === 'no_tax_invoice');
  const handedBack = await returnedAgainst(handle, entity, flagged, everyLine, roles, ctx.cur), noOf = new Map(everyLine.map((line) => [String(line.entry_id), line.entry_no]));
  /* BAS finding 3 (AU R5): a return takes credit off the at-risk figure only when it is AGAINST that flagged purchase (never the whole box: a return on an invoiced purchase leaves the 75.00 at risk).
     gross = what "See them" adds up to · returned = the linked returns, each capped at its purchase's own claim · tax = gross - returned = the credit at risk. This replaces the clamp to the box (books-period-taxed unsupportedInput). */
  flagged.forEach((x) => {
    const claimed = engines.sumMinor(x.lines.filter((line) => roles.has(line.account_role)), ctx.cur, (line) => line.dr_minor);
    const back = Math.min(claimed, handedBack.get(String(x.item.entry_id)) || 0);
    out.count += 1;
    out.gross_minor = engines.addMinor(out.gross_minor, claimed, ctx.cur);
    out.returned_minor = engines.addMinor(out.returned_minor, back, ctx.cur);
    /* R8 (R5 #3): the returns netted are LISTED beside the purchases, so "See them" adds up to the banner: gross - these = tax_minor */
    /* two returns on one purchase: each row takes what is still unallocated (left), never the whole figure, so the list adds to returned_minor; the order is the books' (created_at, item_id), only the label on a short row depends on it */
    let left = back;
    (handedBack.items.get(String(x.item.entry_id)) || []).forEach((it) => { const take = Math.min(it.minor, left); left = engines.diffMinor(left, take, ctx.cur); out.returned_items.push({ entry_id: it.entry_id, entry_no: noOf.get(String(it.entry_id)) || null, against_entry_id: String(x.item.entry_id), against_no: noOf.get(String(x.item.entry_id)) || null, tax_minor: take }); });
  });
  out.tax_minor = engines.diffMinor(out.gross_minor, out.returned_minor, ctx.cur);
  return out;
}

/** the input tax each flagged purchase holds (its entry → minor): its returns never take more than that */
const billTaxes = (flagged, roles, cur) => new Map(flagged.map((x) => [String(x.item.entry_id), require('./books-money-ops').sumMinor(x.lines.filter((line) => roles.has(line.account_role)), cur, (line) => line.dr_minor)]));
/** what one return may take from its bill: its own tax, but never more than the bill holds less what earlier returns took (a return after the bill is used up takes nothing and stays on account) */
function takeFrom(billTax, taken, minor, cur) {
  return Math.min(Math.max(0, minor), Math.max(0, require('./books-money-ops').diffMinor(billTax, taken, cur)));
}
/** the refunds on account that name no bill and were counted against none: [{ entry_id, party_id, minor }] (the BAS says so in a line; it does not guess a bill) */
const unlinkedReturns = (held, returns, counted) => {
  const seen = new Set();
  return held.filter((item) => item.ref_kind === 'on_account' && item.ref === item.against_ref && returns.get(String(item.entry_id)) > 0 && !counted.has(String(item.entry_id)) && !seen.has(String(item.entry_id)) && seen.add(String(item.entry_id)))
    .map((item) => ({ entry_id: String(item.entry_id), party_id: String(item.party_id), minor: returns.get(String(item.entry_id)) }));
};
/** the bill (the flagged purchase's entry) a held party row names: a bill's own on-account row by the stored link, any other row by its against_ref */
const namedBill = (item, links, billOf) => { const named = item.ref === item.against_ref ? links.get(String(item.ref)) : item.against_ref; return named ? billOf.get(String(named)) : null; };
/**
 * returnedAgainst(handle, entity, flagged, everyLine, roles, currency) → Map(entry_id of a flagged purchase → input tax handed back by purchase returns AGAINST THAT PURCHASE, minor).
 * The link is the books' own: the return's party item names the bill by against_ref, the bill's item has ref = against_ref. A return against another purchase, or none, takes nothing off.
 * A reversed return and its reversal are not counted; only the pack's input-tax lines count; only returns inside the window count (the box reads the same window). An expense has no bill item, so nothing links to it.
 */
async function returnedAgainst(handle, entity, flagged, everyLine, roles, currency) {
  const out = new Map(), returns = new Map(), items = new Map();
  out.items = items; /* bill entry → [{ entry_id, minor, whole }] the returns that took credit off it (minor = what the bill let it take, whole = its own tax) */
  out.unlinked = [];
  everyLine.forEach((line) => {
    if (line.event_type !== 'purchase_return' || line.reverses_entry_id || line.reversed_by_id || !roles.has(line.account_role)) return;
    returns.set(String(line.entry_id), moneyOps.addMinor(returns.get(String(line.entry_id)) || 0, moneyOps.diffMinor(line.cr_minor, line.dr_minor, currency), currency));
  });
  const parties = [...new Set(flagged.map((x) => (x.lines.find((line) => line.party_id) || {}).party_id).filter(Boolean).map(String))];
  if (!returns.size || !parties.length) return out;
  const held = await require('./books-store').items(handle, entity, parties, null);
  const billOf = new Map(); /* the bill's ref → the flagged purchase's entry */
  flagged.forEach((x) => held.filter((it) => String(it.entry_id) === String(x.item.entry_id) && it.ref === it.against_ref).forEach((it) => billOf.set(String(it.ref), String(x.item.entry_id))));
  const counted = new Set();
  const taxOf = billTaxes(flagged, roles, currency);
  const links = await require('./books-refund-link').read(require('./books-store'), handle, entity, held.filter((it) => it.ref === it.against_ref && it.ref_kind === 'on_account').map((it) => String(it.ref)), 'purchase_return'); /* a return that landed on account still names its bill (books.keepReturnLink) */
  const postedOn = new Map(everyLine.map((line) => [String(line.entry_id), dayText(line.posting_date) || '']));
  const inOrder = (a, b) => (postedOn.get(String(a.entry_id)) || '').localeCompare(postedOn.get(String(b.entry_id)) || '') || String(a.entry_id).localeCompare(String(b.entry_id)); /* the cap walks the returns by posting date, then id: a refund entered late but dated early takes its place in the month it belongs to */
  held.slice().sort(inOrder).forEach((it) => {
    const bill = namedBill(it, links, billOf);
    if (!bill || !returns.has(String(it.entry_id)) || counted.has(String(it.entry_id))) return;
    counted.add(String(it.entry_id));
    const take = takeFrom(taxOf.get(bill) || 0, out.get(bill) || 0, returns.get(String(it.entry_id)), currency);
    if (!take) return;
    out.set(bill, require('./books-money-ops').addMinor(out.get(bill) || 0, take, currency));
    (items.get(bill) || items.set(bill, []).get(bill)).push({ entry_id: String(it.entry_id), minor: take, whole: returns.get(String(it.entry_id)) });
  });
  out.unlinked = unlinkedReturns(held, returns, counted);
  return out;
}

/**
 * ⭐ NEEDS ATTENTION (W15-102) — the Day book's evidence states COUNTED ON THE SERVER over a range, and the entries behind each count, newest first, a page at a time.
 * The states are CBEvidence.stateOf's, in its order: flag (no tax invoice — flagOf, the pack's own answer) · nodoc (no source document) · none (a source, no file held) · open queries (the reviewer's open marks).
 * attentionIn(handle, entity, ctx, from, to, kind?, pg?) → { from, to, total, no_tax_invoice, no_file, no_source, open_queries (null while marking is off) }
 *   with kind ('flag' | 'none' | 'nodoc' | 'query') the same envelope plus { kind, entries: [{ entry_id, entry_no, posting_date, event_type, narration, total_minor }], count, page, limit }.
 * ctx = { pack, cur, queryIds } — queryIds(handle, from, to) → the entry ids of the open queries (the marks module's own read), or null.
 * NEVER LOAD ALL: the other states are SQL counts; only entries that could carry the flag (an expense or a purchase bill, no file, in the range) are read with their lines; a list is a page.
 * Opening entries are not evidence work and are left out of every count.
 */
const ATTENTION_FROM = `FROM journal_entry je
   LEFT JOIN LATERAL (SELECT x.chit_id, x.entity_id, x.purpose, x.sender_entity_id, x.business_json FROM chit_header x WHERE x.entity_id = je.entity_id AND x.chit_id = je.source_chit_id LIMIT 1) ch ON true
  WHERE je.entity_id = $1 AND je.posting_date >= $2::date AND je.posting_date <= $3::date AND (je.is_opening IS NOT TRUE OR je.entry_id = ANY($5::uuid[]))`; /* an OPENING entry is no evidence work (every state below leaves it out: NOT_OPENING) but an open query on it is still an ask: the Day book lists it and the auditor's "0 of n done" counts it, so `needs` must (ONE unit: an entry with an open query) */
const NOT_OPENING = 'je.is_opening IS NOT TRUE';
/** booksfix2-1224 (BAS "1 no receipt" on a reversal): a reversal is never a "no receipt" or "no file" gap of its own; the entry it reverses carries that state, counted ONCE there (the per-row twin is evidence.reversal in evidenceOf) */
const NOT_REVERSAL = 'je.reverses_entry_id IS NULL';
/** FW-07: the entry is posted from a bill the product holds (the chit IS its document): lib/chit-document, the ONE rule; kindsOf.none leaves it out and attach() says it per row (doc_held) */
const DOC_HELD = require('./chit-document').documentSql('je', 'ch');
/** is a file held on this entry: on its source chit, or (b887, once the columns are there) on the entry itself */
const heldSql = (entryCol) => 'EXISTS (SELECT 1 FROM cb_attachment a WHERE a.chit_id = je.source_chit_id AND a.message_id IS NULL)' + (entryCol ? ' OR EXISTS (SELECT 1 FROM cb_attachment e WHERE e.entry_id = je.entry_id AND e.entity_id = je.entity_id)' : '');
/** SRC-1: an entry posted from a bank statement line is sourced by that line (bank-source-ref: the ONE rule, as SQL); never no_source (no_file needs a chit and a bank line has none) */
const BANK_LINE = require('./bank-source-ref').postedFromBankLineSql('je');
/** R8-04: an entry ACCEPTED against a statement line is sourced by it too (bank-source-ref's live-accept rule as SQL); 'false' while bank_rec_log is not there */
const acceptedSql = async () => ((await require('./schema').hasTable('bank_rec_log')) ? require('./bank-rec-log').acceptedFromBankLineSql('je') : 'false');
const kindsOf = (HELD, ACCEPTED) => ({
  flag: 'je.entry_id = ANY($4::uuid[])',
  nodoc: `${NOT_OPENING} AND ${NOT_REVERSAL} AND ch.chit_id IS NULL AND COALESCE(cardinality(je.source_chit_ids), 0) = 0 AND NOT (${HELD}) AND NOT (je.entry_id = ANY($4::uuid[])) AND NOT ${BANK_LINE} AND NOT ${ACCEPTED} AND NOT (je.event_type = ANY(ARRAY[${OWN_RECORD.map((type) => "'" + type + "'").join()}]))`, /* a walk-in day (it covers counter bills) is sourced; a file on the entry itself sources it too; SRC-1: so does the bank line it was posted from */
  none: `${NOT_OPENING} AND ${NOT_REVERSAL} AND (ch.chit_id IS NOT NULL OR COALESCE(cardinality(je.source_chit_ids), 0) > 0) AND NOT (${HELD}) AND NOT (je.entry_id = ANY($4::uuid[])) AND NOT ${DOC_HELD}`, /* a chit is a source: a bank line never reaches here; FW-07: a sale bill the shop made or a bill that came over the rail is its own document, never 'no file' */
  query: 'je.entry_id = ANY($5::uuid[])',
  unlinked: 'je.entry_id = ANY($8::uuid[])', /* REQ-CASH-UNLINKED-RECEIPTS: the entries of receipts no invoice claims (books-unmatched-receipts, the one reader) */
  needs: '(je.entry_id = ANY($4::uuid[]) OR je.entry_id = ANY($5::uuid[]))' /* W15-116: what wants the owner — no tax invoice, or an open query (the quiet states, no file / no source, are not asks) */
});

/** the ONE read of the owner's word "I hold the tax invoice" (review_mark 'acc.tax_invoice'): the entry ids whose latest word is held; person-free, an empty Set when marks are off or unreadable (the line stays flagged). `attach` and `flaggedBy` both ask it. */
const heldTaxInvoiceAmong = (handle, entryIds) => require('./review-mark').heldAmong(handle, TAX_INVOICE_ADOPTER, entryIds);
/** the entries that carry the flag: the Day book's own rule (flagOf), asked of the few entries that could. `scope` = the SQL for which entries (a date range, or the given ids) */
async function flaggedBy(handle, entity, ctx, scope, params) {
  if (!ctx.pack) return [];
  const HELD = heldSql(await storage.hasEntryColumns());
  const found = await handle.query(
    `SELECT je.entry_id, je.event_type, je.doc_date, je.posting_date, je.reverses_entry_id, je.source_ref,
            je.source_chit_id,
            (SELECT x.entry_id FROM journal_entry x WHERE x.entity_id = je.entity_id AND x.reverses_entry_id = je.entry_id LIMIT 1) AS reversed_by_id,
            a.role AS account_role, l.dr_minor
       FROM journal_entry je JOIN journal_line l ON l.entity_id = je.entity_id AND l.entry_id = je.entry_id JOIN ledger_account a ON a.account_id = l.account_id
      WHERE je.entity_id = $1 AND ${scope} AND (je.event_type = ANY($2::text[]) OR je.source_ref LIKE '${require('./books-suspense').CLEAR_LIKE}') AND NOT (${HELD})`,
    [entity, [...CLAIMING]].concat(params)
  );
  const byEntry = new Map();
  found.rows.forEach((row) => (byEntry.get(String(row.entry_id)) || byEntry.set(String(row.entry_id), []).get(String(row.entry_id))).push(row));
  const rail = await railInvoiceChits(handle, [...new Set([...byEntry.values()].map((lines) => lines[0].source_chit_id).filter(Boolean).map(String))], ctx.pack); /* AD-F-04: the same rail read as attach */
  const held = await heldTaxInvoiceAmong(handle, [...byEntry.keys()]); /* W-18: the owner's word that the tax invoice is held leaves the flag HERE too (To do, BAS attention): the same read `attach` makes */
  return [...byEntry.entries()].filter(([id, lines]) => flagOf(lines[0], lines, [], ctx, !!lines[0].source_chit_id && rail.has(String(lines[0].source_chit_id)), held.has(String(id)))).map(([id]) => id);
}
const flaggedIds = (handle, entity, ctx, from, to) => flaggedBy(handle, entity, ctx, 'je.posting_date >= $3::date AND je.posting_date <= $4::date', [from, to]);
/** W15-114: which of THESE entries carry the flag (the open bills of a supplier) — the same rule, asked of the ids a list already holds, never of a range */
const flaggedAmong = (handle, entity, ctx, ids) => (ids.length ? flaggedBy(handle, entity, ctx, 'je.entry_id = ANY($3::uuid[])', [ids]) : Promise.resolve([]));

/** the entries behind one evidence state, newest first, a page at a time: { kind, entries, count, page, limit } */
async function attentionPage(handle, entity, asked) {
  const { from, to, kind, pg, flagged, queries, unlinkedIds } = asked;
  const limit = (pg && pg.limit) || 25,
    page = (pg && pg.page) || 1;
  const ATTENTION_KINDS = kindsOf(heldSql(await storage.hasEntryColumns()), await acceptedSql());
  const listed = await handle.query(
    `SELECT je.entry_id, je.entry_no, je.posting_date, je.event_type, je.narration, je.total_minor, count(*) OVER () AS total_rows
       ${ATTENTION_FROM} AND ${ATTENTION_KINDS[kind]} AND cardinality($4::uuid[]) >= 0 AND cardinality($5::uuid[]) >= 0 AND cardinality($8::uuid[]) >= 0 ORDER BY je.posting_date DESC, je.entry_no DESC LIMIT $6 OFFSET $7`,
    [entity, from, to, flagged, queries || [], limit, (page - 1) * limit, unlinkedIds || []]
  );
  return {
    kind,
    entries: listed.rows.map((row) => ({ entry_id: row.entry_id, entry_no: row.entry_no, posting_date: dayText(row.posting_date), event_type: row.event_type, narration: require('./books-narration').inWords(row.narration), total_minor: Number(row.total_minor) })),
    count: listed.rows.length ? Number(listed.rows[0].total_rows) : 0,
    page,
    limit
  };
}
/** attentionIn(handle, entity, ctx, from, to, kind?, pg?) — the evidence states counted over a range, and the entries behind one of them (see the block above) */
async function attentionIn(handle, entity, ctx, from, to, kind, pg) {
  const ATTENTION_KINDS = kindsOf(heldSql(await storage.hasEntryColumns()), await acceptedSql());
  const flagged = await flaggedIds(handle, entity, ctx, from, to),
    queries = ctx.queryIds ? await ctx.queryIds(handle, from, to) : null;
  const queryList = queries || [];
  const counted = (
    await handle.query(
      `SELECT je.posting_date::text AS day, count(*) FILTER (WHERE ${NOT_OPENING})::int AS total,
              count(*) FILTER (WHERE ${ATTENTION_KINDS.nodoc})::int AS nodoc,
              count(*) FILTER (WHERE ${ATTENTION_KINDS.none})::int AS none,
              count(*) FILTER (WHERE ${ATTENTION_KINDS.needs})::int AS needs
         ${ATTENTION_FROM}
        GROUP BY je.posting_date`,
      [entity, from, to, flagged, queryList]
    )
  ).rows;
  /* P-04: ONE count. `needs` (an ASK: no tax invoice or an open query), `quiet` (no file / no source: shown, never counted as an ask, W15-116) and their per-day split come from the SAME grouped statement; the totals are the days added once here, nothing else counts them */
  const needsByDay = {}, quietByDay = {};
  const sum = { total: 0, nodoc: 0, none: 0, needs: 0 };
  for (const row of counted) {
    for (const key of Object.keys(sum)) sum[key] += row[key];
    if (row.needs) needsByDay[row.day] = row.needs;
    if (row.nodoc + row.none) quietByDay[row.day] = row.nodoc + row.none;
  }
  const out = { from, to, total: sum.total, no_tax_invoice: flagged.length, no_file: sum.none, no_source: sum.nodoc, open_queries: queries ? queries.length : null, queries_are: ctx.queriesAre, needs: sum.needs, needs_by_day: needsByDay, quiet: sum.nodoc + sum.none, quiet_by_day: quietByDay };
  const unlinked = await require('./books-unmatched-receipts').listFor(handle, entity, ctx.cur, from, to, kind);
  Object.assign(out, unlinked.keys);
  if (!kind || !ATTENTION_KINDS[kind]) return out;
  return Object.assign(out, await attentionPage(handle, entity, { from, to, kind, pg, flagged, queries, unlinkedIds: unlinked.ids }));
}

module.exports = { claiming, claimingRead, attach, entryFilesFor, isEvidence, isSalesEvidence, isSourceOf, sourceView, sourceOfSql, SOURCE_KEEP, SOURCE_HEADER_KEEP, flagOf, railTaxInvoice, railInvoiceChits, unsupportedIn, returnedAgainst, inputRoles, attentionIn, flaggedAmong, flaggedIds };
