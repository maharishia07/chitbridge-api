'use strict';
/**
 * lib/books-paper.js — THE PAPER OF A KEYED SALE INVOICE: the engine's finished invoice, kept at the first save so it can be printed later unchanged (ACC-598, 25 Dec 2026)
 * OWNER     cb-accounting
 * RISK      a tax document: what is printed must be what was saved; no figure is computed or re-computed here
 * OWNS      judge (what the paper may call itself, and what the law wants and is missing) · attachNote (a credit note's one line) · answer (preview and save say it) · store (one insert, the entry's own transaction) · read (the kept paper, or what an older entry honestly holds)
 * CALLED BY lib/books-manual-invoice.js saleInvoice (puts `paper` on the event) · lib/books-manual.js preview and post (answer) · lib/books.js writeJournal (store) · routes/books-paper.js GET /entries/:id/paper (read)
 * FLOW      the engine's invoice ──▶ judge: lib/bill-paper.paperOf (the pack decides) + the pack's own titles ──▶ answer before the save ──▶ store: ONE books_document row, the number given at posting on it ──▶ read
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ A replay keeps the first paper: a replay is answered before anything is written, so it is never refused for its length either.
 * ⭐ Before migration b967 has run nothing is kept and the answer says so (paper.kept false); the books are unchanged.
 * ⭐ The title and what is missing are frozen with the paper: a later pack, address or rate never alters an old one.
 */
const periodLib = require('./books-period');
const { ymd: isoDay } = require('./books-engines');
const { PURCHASE_LINES_MAX: MAX_LINES } = require('./supplies-contract'); /* the one limit of a typed document's lines */
const TABLE = 'books_document';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLAIN_TITLE = 'Invoice';
const TOO_LONG = 'An invoice holds up to ' + MAX_LINES + ' lines. Make two invoices.';

/** is the table there (migration b967)? */
const ready = () => require('./schema').hasTable(TABLE);

/** the pack's slip title of one kind, in English; undefined when the pack has none */
function packTitle(pack, key) {
  const titles = (pack && pack.slip && pack.slip.titles) || {};
  return titles[key] && titles[key].en;
}
/** the title of a paper with no tax on it: a bill of supply where the pack says so */
const untaxedTitle = (pack, rule) => (rule.kind === 'supply' && packTitle(pack, 'supply')) || PLAIN_TITLE;
/** the pack's own title for this paper: held, else the kind the pack's rule names; a paper with no tax or no rule is a plain invoice (a bill of supply where the pack says so) */
function titleOf(pack, verdict, taxed) {
  const rule = verdict.rule || {};
  const own = (key) => packTitle(pack, key);
  if (verdict.held) return own('held') || PLAIN_TITLE;
  if (!taxed) return untaxedTitle(pack, rule);
  if (typeof pack.taxInvoice !== 'function') return PLAIN_TITLE;
  return own(rule.kind) || rule.title || own('tax') || PLAIN_TITLE;
}

const WHAT = Object.freeze({ name: 'name', address: 'address', state: 'State', contact: 'address, phone or e-mail' });
/** one missing particular as a sentence, in the pack's word for the tax number */
function wordsOf({ who, what }, country) {
  if (what === 'number') return 'The invoice number is missing: type one.';
  const word = what === 'tax_id' ? require('./tax-shelf').taxIdWordOf(country) : WHAT[what] || what;
  return (who === 'seller' ? 'Your ' : "The customer's ") + word + ' is missing.';
}

/** the judge's answer on this invoice, for the buyer it names */
function verdictOf(invoice, country, currency) {
  const buyer = invoice.BuyerDtls || {};
  return require('./bill-paper').paperOf({ country, currency, business_json: { invoice, purpose: 'invoice', customer: { name: buyer.LglNm, gstin: buyer.Gstin } } });
}

/** what this finished invoice may call itself → { title, missing[] }: the one judge of a bill's paper (lib/bill-paper) on the buyer the invoice names; missing is in the pack's words */
function judge(invoice, country, currency) {
  const verdict = verdictOf(invoice, country, currency);
  const taxed = require('./tax-lines').heads(invoice).tax > 0;
  const lacking = (verdict.missing || []).map((item) => wordsOf(item, country));
  const missing = [verdict.held && verdict.held.why, verdict.refusal && verdict.refusal.why].filter(Boolean).concat(lacking);
  const pack = require('./country').packFor(country);
  const plain = verdict.refusal || (lacking.length && !verdict.held);
  return { title: plain ? PLAIN_TITLE : titleOf(pack, verdict, taxed), missing };
}

/** put the finished invoice on the event of a sale invoice, judged */
function attach(event, invoice, x) {
  event.paper = Object.assign({ invoice }, judge(invoice, x.s && x.s.country, x.cur));
  if ((invoice.ItemList || []).length > MAX_LINES) event.paper.missing = event.paper.missing.concat(TOO_LONG); /* said before the save; store refuses it */
  return event;
}

/**
 * how a credit note's paper names the invoice it credits: 'invoice <number>', or for one that never had a number 'the invoice of <date> for <currency> <amount>'. The journal's number is never offered as the invoice's.
 */
async function againstWords(handle, entity, ref, currency) {
  const held = String(ref);
  const number = /^ev:/.test(held) ? null : UUID.test(held) ? (await require('./books-store').billNos(handle, entity, [held]))[held] : held;
  if (number) return 'invoice ' + number;
  const found = await handle.query(`SELECT i.amount_minor, coalesce(e.doc_date, e.posting_date) AS day FROM party_item i JOIN journal_entry e ON e.entity_id = i.entity_id AND e.entry_id = i.entry_id
      WHERE i.entity_id = $1 AND i.ref = $2 AND i.side = 'receivable' AND i.amount_minor > 0 ORDER BY i.item_id LIMIT 1`, [entity, held]);
  const bill = found.rows[0];
  return bill ? 'the invoice of ' + isoDay(bill.day) + ' for ' + currency + ' ' + periodLib.toRupees(Number(bill.amount_minor), currency).toFixed(2) : 'an invoice with no number';
}

/**
 * the paper of a keyed credit note: ONE line naming the invoice, the figures the event already carries (the sale's rate row and the typed gross), never an item made up.
 * note = { seller, buyer, row, gross, against, date, country, currency }
 */
function noteInvoice(note) {
  const { row, gross, currency } = note;
  const heads = Object.keys(row).filter((key) => key !== 'rate' && key !== 'taxable');
  const taxAmount = heads.length ? row[heads[0]] : 0; /* one head only: a pack with several is refused by the credit note door */
  return {
    DocDtls: { Typ: 'CRN', No: null, Dt: note.date }, currency, SellerDtls: note.seller, BuyerDtls: note.buyer,
    ItemList: [{ SlNo: '1', PrdDesc: 'Credit on ' + note.against, GstRt: row.rate || 0, AssAmt: row.taxable, TaxAmt: taxAmount, TotItemVal: gross }],
    ValDtls: { AssVal: row.taxable, TaxVal: taxAmount, TotInvVal: gross }
  };
}

/** put the credit note's paper on its event, titled by the pack where tax is credited */
function attachNote(event, note) {
  const invoice = noteInvoice(note);
  const taxTitle = invoice.ValDtls.TaxVal > 0 && packTitle(require('./country').packFor(note.country), 'credit_note');
  event.paper = { invoice, title: taxTitle || 'Credit note', missing: [] };
  return event;
}

/** what a preview and a save say about the paper: its title, what is missing, and whether it is kept */
async function answer(out, built) {
  const paper = built.ev && built.ev.paper;
  if (!paper || !out.ok) return;
  out.paper = { title: paper.title, missing: paper.missing, kept: await ready() };
}

/** the kept paper of an entry `written` ({ entry_id }), written in the entry's own transaction (a failed insert posts nothing); nothing for any other event */
async function store(handle, entity, written, event) {
  if (!event || !event.paper) return;
  const lines = event.paper.invoice.ItemList || [];
  if (lines.length > MAX_LINES) throw periodLib.refuse(TOO_LONG);
  if (!(await ready())) return;
  const number = event.doc_ref || null; /* the invoice's own number, given at posting or typed; the journal number is never printed as it */
  const invoice = Object.assign({}, event.paper.invoice, { DocDtls: Object.assign({}, event.paper.invoice.DocDtls, { No: number }) });
  const doc = { invoice, title: event.paper.title, missing: event.paper.missing };
  if (event.paper.number_assigned) doc.number_assigned = event.paper.number_assigned;
  await handle.query(`INSERT INTO books_document (entity_id, entry_id, number, doc) VALUES ($1,$2,$3,$4::jsonb)`, [entity, written.entry_id, number, JSON.stringify(doc)]);
}

/** the entry's head and the day it was reversed, if it was */
async function headOf(handle, entity, entryId) {
  const found = await handle.query(
    `SELECT e.entry_id, e.entry_no, e.doc_date, e.posting_date, e.source_ref, e.event_type, e.currency, e.total_minor,
            (SELECT coalesce(r.doc_date, r.posting_date) FROM journal_entry r WHERE r.entity_id = e.entity_id AND r.reverses_entry_id = e.entry_id ORDER BY r.created_at LIMIT 1) AS reversed_on
       FROM journal_entry e WHERE e.entity_id = $1 AND e.entry_id = $2`,
    [entity, entryId]
  );
  return found.rows[0] || null;
}

/** the number and the customer a keyed invoice is held under on the customer's account: a client key is no number */
async function heldAs(handle, entity, entryId) {
  const found = await handle.query(`SELECT ref, party_id FROM party_item WHERE entity_id = $1 AND entry_id = $2 AND side = 'receivable' AND ref_kind = 'bill' ORDER BY item_id LIMIT 1`, [entity, entryId]);
  const row = found.rows[0];
  if (!row) return { number: null, customer: null };
  const names = await require('./books-store').partyNames(handle, entity, [row.party_id]);
  return { number: /^ev:/.test(row.ref) ? null : row.ref, customer: names[row.party_id] || null };
}

/**
 * the paper of one keyed sale invoice → { kept: true, title, missing, invoice, reversed_on } · { kept: false, entry_no, date, total_minor, currency, reversed_on } for one saved before papers were kept
 * (the number and customer it is held under, the books' own date and total, nothing made up) · null when the entry is not a keyed sale invoice of this shop.
 */
async function read(handle, entity, entryId) {
  const head = await headOf(handle, entity, entryId);
  if (!head || !/^ev:sale_(invoice|credit_note):/.test(String(head.source_ref || ''))) return null;
  const reversed_on = head.reversed_on ? isoDay(head.reversed_on) : null;
  const kept = (await ready()) ? await handle.query(`SELECT doc FROM books_document WHERE entity_id = $1 AND entry_id = $2`, [entity, entryId]) : { rows: [] };
  if (kept.rows.length) return Object.assign({ kept: true, reversed_on }, kept.rows[0].doc);
  return { kept: false, reversed_on, ...(await heldAs(handle, entity, entryId)), entry_no: head.entry_no, date: isoDay(head.doc_date || head.posting_date), total_minor: Number(head.total_minor), currency: head.currency };
}

/** the paper as a firm's seat under a books grant reads it: the invoice as issued (the buyer's name and address are the evidence), without the customer's phone or e-mail */
function forGrantSeat(paper) {
  const buyer = paper && paper.invoice && paper.invoice.BuyerDtls;
  if (!buyer) return paper;
  const { Ph, Em, ...rest } = buyer;
  return Object.assign({}, paper, { invoice: Object.assign({}, paper.invoice, { BuyerDtls: rest }) });
}

module.exports = { MAX_LINES, judge, attach, againstWords, attachNote, answer, store, read, forGrantSeat };
