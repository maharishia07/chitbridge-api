'use strict';
/**
 * lib/payee-memo.js — the PAYEE of an entry booked straight to an account: a party kept BESIDE the entry, no money, so the party's page shows the payment (FIN-128, the owner 13 Dec 2026)
 * OWNER     cb-finance
 * RISK      money: a memo must never write a journal line or a party item (the party balance, dues, ageing, account balances and BAS stand)
 * OWNS      attach(shop, kind, body, built) · store(handle, entity, entryId, event) · storedOf(handle, entity, entryId) · isOther(handle, entity, event, entryId) · answer(out, entity, built, duplicateOf) · statementKeys(handle, entity, partyId, from, to) · MEMO_KINDS
 * CALLED BY lib/books-manual.js eventOf (attach) · post and preview (answer) · lib/books.js writeJournal (store, SAME transaction as the entry) · lib/books-event-guard.js (isOther) · routes/books.js GET /party/:id/statement (statementKeys)
 * FLOW      body.payee_id (expense, other_income) or body.supplier (bank_expense_supplier) ──▶ attach: the party is one of the shop's ──▶ event.payee ──▶ store: ONE books_change_log row (table journal_entry, field payee, new {"v":1,"party_id"}) ──▶ statementKeys ──▶ payee_entries[]
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ No new column, no migration: books_change_log is the append-only home (as lib/place-of-supply-tag.js, books-evidence-attach.js). The money of a row is READ from the entry head, never stored.
 * ⭐ ONE reader: the party statement's `payee_entries[]`, beside `lines[]`, never in it (closing_minor must equal the balance). Merged parties: the reader asks for the survivor AND everyone merged into it (lib/crm.foldPair).
 * ⭐ A replay keeps the FIRST memo (a reversal posts no memo: it is built from the journal, not the event). Another payee under the same client_ref is 409 EVENT_REF_REUSED (isOther).
 */
const periodLib = require('./books-period');
const TABLE = 'journal_entry', FIELD = 'payee', LIST_LIMIT = 200, HOPS = 5;
const SUPPLIER_KIND = 'bank_expense_supplier';
/** the kinds booked straight to an account that take a memo through `payee_id`; bank_expense_supplier takes it from its own `supplier` */
const MEMO_KINDS = ['expense', 'other_income'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** the exact text stored for a party: the same string on write and on read, so the read is an equality */
const markOf = (partyId) => JSON.stringify({ v: 1, party_id: String(partyId).toLowerCase() });

/** is this id a customer or a supplier of the shop (live rows), by the books' one stranger rule */
async function isPartyOf(entity, partyId) {
  const roles = await require('../db').withEntity(entity, (handle) => require('./books-store').partyOn(handle, entity, partyId));
  return !!roles && !!(roles.customer || roles.supplier);
}
/** the event key a refusal names: a memo is refused beside a party that already makes a ledger line */
function refuseBeside(body) {
  if (body.supplier || body.party_id || body.party) throw periodLib.refuse('payee_id names who was paid; it cannot be sent with a supplier or party_id (that is a purchase on credit). Nothing was posted.');
}
/** payee_id on a kind that takes none (any but expense and other_income), or on the supplier kind (its supplier IS the payee): refused in words */
function refuseKind(kind, body) {
  if (body.payee_id === undefined || MEMO_KINDS.indexOf(kind) >= 0) return;
  if (kind === SUPPLIER_KIND) throw periodLib.refuse('A bank line paid to a named supplier already names the payee: send the supplier, not payee_id. Nothing was posted.');
  throw periodLib.refuse('payee_id is for an expense or other income recorded from a bank line; this entry takes none. Nothing was posted.');
}
/** the supplier of a bank_expense_supplier line as the memo: only a party of the shop is kept (a stranger supplier posts as before, with no memo: the stranger rule was never asked of that door) */
async function supplierMemo(shop, body, built) {
  const supplier = String(body.supplier || body.party_id || '');
  if (UUID.test(supplier) && (await isPartyOf(shop.entity, supplier))) Object.assign(built.ev, { payee: supplier.toLowerCase(), payee_key: 'supplier' });
  return built;
}
/** the payee_id of an expense or other income, checked: beside no supplier or party, an id, one of the shop's parties */
async function payeeIdMemo(shop, body, built) {
  refuseBeside(body);
  const payee = String(body.payee_id);
  if (!UUID.test(payee)) throw periodLib.ask('Who was paid? Pick one from your customers or suppliers.');
  if (!(await isPartyOf(shop.entity, payee))) throw periodLib.refuse('That payee is not one of your customers or suppliers. Nothing was posted.');
  Object.assign(built.ev, { payee: payee.toLowerCase(), payee_key: 'payee_id' });
  return built;
}
/**
 * the memo of a typed event, checked and put on the built event: expense / other_income with `payee_id`, or bank_expense_supplier with its supplier. Anything else with a payee_id is refused.
 */
async function attach(shop, kind, body, built) {
  refuseKind(kind, body);
  if (kind === SUPPLIER_KIND) return supplierMemo(shop, body, built);
  return MEMO_KINDS.indexOf(kind) >= 0 && body.payee_id !== undefined ? payeeIdMemo(shop, body, built) : built;
}
/** the memo row of an event that carries one, in the entry's own transaction (a rolled-back post leaves none); nothing when the event has no payee */
async function store(handle, entity, entryId, event) {
  if (!event || !event.payee) return;
  await require('./books-store').logChange(handle, entity, { by: event.by || null, table_name: TABLE, row_id: entryId, field: FIELD, old: null, new: markOf(event.payee) });
}
/** the party an entry was booked to, or null when it has no memo (the first row wins: the log is append-only) */
async function storedOf(handle, entity, entryId) {
  const found = await handle.query(`SELECT row_id, new FROM books_change_log WHERE entity_id = $1 AND table_name = $2 AND field = $3 AND row_id = ANY($4::text[]) ORDER BY id`, [entity, TABLE, FIELD, [String(entryId)]]); /* the same read as place-of-supply-tag.tagsOf */
  return found.rows[0] ? JSON.parse(found.rows[0].new).party_id : null;
}
/**
 * a replay meets the first entry: true when its memo is ANOTHER one (the caller throws EVENT_REF_REUSED). Another payee, any kind: yes. `payee_id` sent where none is stored: yes.
 * The legacy supplier of a bank_expense_supplier line posted BEFORE this release, none stored: no, it stays a plain replay (nothing is added to the old entry). Stored and none sent: no (the replay keeps the first).
 */
async function isOther(handle, entity, event, entryId) {
  if (!event || !event.payee) return false;
  const stored = await storedOf(handle, entity, entryId);
  if (stored) return stored !== String(event.payee).toLowerCase();
  return event.payee_key === 'payee_id';
}
/** the answer's `payee_id`: the memo this entry was booked with (a duplicate: the STORED one, null for an entry posted before this release); only for the kinds that take one */
async function answer(out, entity, built, duplicateOf) {
  if (built.kind !== SUPPLIER_KIND && MEMO_KINDS.indexOf(built.kind) < 0) return;
  out.payee_id = duplicateOf ? await require('../db').withEntity(entity, (handle) => storedOf(handle, entity, duplicateOf)) : (built.ev && built.ev.payee) || null;
}

/** the party's own id and everyone merged into its survivor (a merged-away id reads as its survivor, both directions) → ids, lower case */
async function familyOf(handle, entity, partyId) {
  const merged = await handle.query(
    `SELECT customer_identity_id AS party_id, to_jsonb(cl)->>'merged_into' AS merged_into FROM customer_list cl WHERE owner_entity_id = $1 AND to_jsonb(cl)->>'merged_into' IS NOT NULL
     UNION ALL SELECT supplier_entity_id, to_jsonb(sl)->>'merged_into' FROM supplier_list sl WHERE owner_entity_id = $1 AND to_jsonb(sl)->>'merged_into' IS NOT NULL`, [entity]);
  const into = new Map(merged.rows.map((row) => require('./crm').foldPair(row)));
  const survivorOf = (id) => { let at = String(id); for (let hop = 0; hop < HOPS && into.has(at); hop++) at = into.get(at); return at; };
  const survivor = survivorOf(partyId);
  return Array.from(new Set([String(partyId), survivor].concat(Array.from(into.keys()).filter((id) => survivorOf(id) === survivor)))).map((id) => id.toLowerCase());
}
/** one row of the party's page: the entry, its day and words, the gross it moved (read from the entry head) and whether it was reversed */
const rowOf = (row) => ({ entry_id: String(row.entry_id), entry_no: row.entry_no, date: require('./books-engines').ymd(row.posting_date), what: require('./books-narration').inWords(row.narration) || null, total_minor: Number(row.total_minor), reversed: row.reversed === true });
/** the statement's extra keys: { payee_entries (newest first, at most LIST_LIMIT), payee_count (the FULL count) } — memo entries only, no money moved by them */
async function statementKeys(handle, entity, partyId, from, to) {
  const marks = (await familyOf(handle, entity, partyId)).map(markOf);
  const found = await handle.query(
    `SELECT l.row_id AS entry_id, j.entry_no, j.posting_date, j.narration, j.total_minor, count(*) OVER () AS n,
            EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id) AS reversed
       FROM books_change_log l JOIN journal_entry j ON j.entity_id = l.entity_id AND j.entry_id::text = l.row_id
      WHERE l.entity_id = $1 AND l.table_name = $2 AND l.field = $3 AND l.new = ANY($4::text[]) AND j.posting_date >= $5 AND j.posting_date <= $6
      ORDER BY j.posting_date DESC, j.entry_no DESC LIMIT ${LIST_LIMIT}`, [entity, TABLE, FIELD, marks, from, to]);
  return { payee_entries: found.rows.map(rowOf), payee_count: found.rows.length ? Number(found.rows[0].n) : 0 };
}

module.exports = { attach, store, storedOf, isOther, answer, statementKeys, markOf, MEMO_KINDS, SUPPLIER_KIND };
