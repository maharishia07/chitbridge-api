/**
 * bank-source-ref.js — the bank line an entry was posted from, read off its source_ref (R7-07)
 * OWNER     cb-accounting
 * RISK      low (a read of a stored text; nothing is posted or worked out)
 * OWNS      bankLineOf(source_ref, pay_ref?) → { fingerprint, place } | { file_hash, line_no } | null · bankRefIn(source_ref, pay_ref?) → 'bank:<fingerprint>-<n>' | 'bank:<hash>:<n>' | null (the ONE reader of these forms) · postedFromBankLineSql(alias) (the SAME rule as SQL, for the counts)
 * CALLED BY lib/books-daybook.js (the Day book entry's `bank_line`) · lib/bank-rec-log.js (which entries count as posted from a bank line: the reconciliation exceptions, the posted feed) · lib/books-evidence.js (SRC-1: an entry posted from a bank line IS sourced: /attention no_source, no_file, the chip)
 * FLOW      journal_entry.source_ref (manual:bank:<fp>-<n> · manual:bank:<hash>:<n> · ev:<kind>:bank:<fp>-<n>) → the line's key, no more
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ SRC-1 ONE DEFINITION OF "SOURCED BY A BANK LINE": the statement line IS the source document of an entry posted from it (the auditor vouches the entry to the bank statement). Three doors keep the line in three places and all count:
 *   POST /entries source_ref manual:bank:… · POST /events source_ref ev:<kind>:bank:… (a bank fee, a contra/transfer, an expense, an income) · POST /payments books_payment.client_ref bank:… with source_ref pay:<id>.
 *   bankLineOf (JS, the Day book chip) and postedFromBankLineSql (SQL, the /attention counts) read the SAME FORMS text, so they cannot drift. A manual entry with no bank line stays "no source"; the tax-invoice flag never reads this.
 * ⭐ FOURTH DOOR (laneBankAnswers, B2): a customer sale raised from a bank line is a counter-style bill through POST /chits/send; its entry keeps source_ref chit:<id> (many readers need it exact), so the bank line rides on the chit: business_json.bank_line 'bank:<fp>-<n>' (the pay: door's shape). The SQL and the two readers that join the chit (books-store entryLines, bank-rec-log postedBankRefs) hand it in as pay_ref.
 * ⭐ ONE DEFINITION (R7 circle, p3): a typed expense or income from a bank line (ev:<kind>:bank:…, POST /events) IS posted from that line, so it counts as posted for the reconciliation exceptions
 *   exactly like manual:bank:… (POST /entries). lib/bank-rec-log.js reads both through here; it holds no second pattern. (A receipt or payment, pay:<id>, keeps the ref on books_payment and is matched there.)
 */
'use strict';

/** contra:bank:<fingerprint>-<place> (a transfer) · manual:bank:<file hash>:<line> (old) · manual:bank:<fingerprint, 24 hex>-<place> · ev:<kind>:bank:<fingerprint>-<place> (a typed expense or income from POST /events) */
/** ⭐ IN2-F1 ONE LIST OF DOORS: the prefix each door writes before the client ref. POST /entries 'manual:' · POST /events 'ev:<kind>:' · a transfer (POST /contra, or a contra from POST /events) 'contra:' (the stored prefix is kept: its replays and entries are found by it). FORMS is built FROM this list and every writer calls sourceRefOf, so a new door is one line here and the reader cannot miss it. */
const DOOR_PREFIXES = { manual: 'manual', contra: 'contra', ev: 'ev:[a-z_]+' };
const FORMS = new RegExp('^(?:' + Object.values(DOOR_PREFIXES).join('|') + '):bank:(?:([^:]+):(\\d+)|([0-9a-f]{24})-(\\d{1,4}))$');
/** the ONE builder of a source_ref from a client ref: door 'manual' · 'contra' · 'ev' (+ kind, the typed event) → 'manual:<ref>' · 'contra:<ref>' · 'ev:<kind>:<ref>'; null when there is no ref */
function sourceRefOf(door, ref, kind) {
  if (!ref) return null;
  if (door === 'ev') return 'ev:' + kind + ':' + ref;
  if (door !== 'manual' && door !== 'contra') throw new Error('sourceRefOf: unknown door ' + door);
  return door + ':' + ref;
}

/** the bank ref a POST /payments entry keeps on books_payment.client_ref ('bank:<fp>-<n>' · 'bank:<hash>:<n>'), as the source_ref form the one pattern reads; '' when the payment did not come from a bank line */
const payFormOf = (payRef) => (String(payRef || '').startsWith('bank:') ? 'manual:' + payRef : '');

/** FIN-259: a loan instalment made from a bank line is stored 'emi:<loan>:bank~<fingerprint>-<n>' (no colon after the loan: the loan is read back as everything before the last one) */
const INSTALMENT_FORM = /^emi:.+:bank~([0-9a-f]{24})-(\d{1,4})$/;
const instalmentRef = (cref) => String(cref).replace(/^bank:(?=[0-9a-f]{24}-\d{1,4}$)/, 'bank~');

/** the key of the statement line a source_ref names (payRef: the client_ref of the books_payment a pay:<id> entry points at), or null when the entry did not come from a bank line */
function bankLineOf(sourceRef, payRef) {
  const text = payFormOf(payRef) || String(sourceRef || '');
  const instalment = INSTALMENT_FORM.exec(text);
  if (instalment) return { fingerprint: instalment[1], place: Number(instalment[2]) };
  const found = FORMS.exec(text);
  if (!found) return null;
  return found[3] ? { fingerprint: found[3], place: Number(found[4]) } : { file_hash: found[1], line_no: Number(found[2]) };
}

/** the bank ref the entry was posted under ('bank:<fingerprint>-<n>' · 'bank:<hash>:<n>'), the same text for either door, or null */
function bankRefIn(sourceRef, payRef) {
  const line = bankLineOf(sourceRef, payRef);
  if (!line) return null;
  return line.fingerprint ? 'bank:' + line.fingerprint + '-' + line.place : 'bank:' + line.file_hash + ':' + line.line_no;
}

/**
 * the same rule as SQL: true for a journal_entry row (alias) posted from a bank line by any of the three doors. The pattern is FORMS' own text (a Postgres regex reads it as it stands), the payment join is the pay: door.
 * An entry's sourcing is decided here and nowhere else; /attention (books-evidence) embeds it.
 */
/** a bank ref as the pay: door and the chit door carry it (bank:<24 hex>-<place> · bank:<file hash>:<line>): FORMS' own text without the door prefix, so SQL and JS read ONE shape */
const PAY_FORM_SOURCE = '^bank:' + FORMS.source.split(':bank:')[1];
/** B2: the bank line a chit carries (SQL text for the chit alias): only a bill the Bank sheet raised (till BANK, a customer party) counts, the same test as bankSaleOf; null otherwise */
const chitBankRefSql = (alias) => `CASE WHEN ${alias}.business_json -> 'till' ->> 'id' = 'BANK' AND COALESCE(${alias}.business_json -> 'customer' ->> 'party_id', '') <> '' THEN ${alias}.business_json ->> 'bank_line' END`;
/** bankRefIn as SQL text, for a row carrying source_ref and pay_ref: the line the entry was posted from, or NULL. For a filter that must run inside the query (before a LIMIT). */
const bankRefSql = (sourceRef, payRef) =>
  `CASE WHEN ${payRef} LIKE 'bank:%' THEN CASE WHEN ${payRef} ~ '${PAY_FORM_SOURCE}' THEN ${payRef} END WHEN ${sourceRef} ~ '${INSTALMENT_FORM.source}' THEN 'bank:' || substring(${sourceRef} from '[^~]*$') WHEN ${sourceRef} ~ '${FORMS.source}' THEN substring(${sourceRef} from 'bank:.*$') END`;
const postedFromBankLineSql = (alias) =>
  `(${alias}.source_ref ~ '${FORMS.source}' OR ${alias}.source_ref ~ '${INSTALMENT_FORM.source}' OR EXISTS (SELECT 1 FROM books_payment bpay WHERE bpay.entity_id = ${alias}.entity_id AND ${alias}.source_ref = 'pay:' || bpay.payment_id::text AND bpay.client_ref LIKE 'bank:%') OR (${alias}.source_ref LIKE 'chit:%' AND EXISTS (SELECT 1 FROM chit_header bch WHERE bch.entity_id = ${alias}.entity_id AND ${alias}.source_ref = 'chit:' || bch.chit_id::text AND ${chitBankRefSql('bch')} ~ '${PAY_FORM_SOURCE}')))`;

/**
 * ⭐ R8-04 ACCEPTED LINKS: the statement line an entry was ACCEPTED against on the Bank page (bank_rec_log act 'accept': line_key, entry_ids '<entry_no>#<line>', how, file_hash) is its source too,
 * for an entry typed by hand that the person matched to the line (no bank ref in its source_ref). The pair is stored by the accept; these are the readers of it, and the ONLY ones.
 * The live rule: per line key the NEWEST accept-or-undo wins, so an accept is live until a later undo (and a later accept makes it live again). A reversed entry drops its link (the reversal nets it).
 * line_key forms: the engine's key 'YYYY-MM-DD|side|amount|ref[#n]' (the Bank page) · '<file hash, 12>:L<n>' (the statement-file page and the walks' scripts); neither is relied on: they are only READ for a date and a line number, never matched on (an entry is found by entry_ids).
 */
const LIVE_ACTS = ['accept', 'undo'];
/** marks oldest first → Map(line_key → the live accept mark): the newest accept-or-undo of a line key, kept only when it is an accept */
function liveAcceptsOf(marks) {
  const last = new Map();
  for (const mark of marks || []) if (LIVE_ACTS.includes(mark.act)) last.set(mark.line_key, mark);
  for (const [key, mark] of last) if (mark.act !== 'accept') last.delete(key);
  return last;
}
/** the entries a mark names, as entry numbers or ids ('MJ/2026-27/000006#2' → 'MJ/2026-27/000006') */
const entryKeysOf = (mark) => (mark.entry_ids || []).map((id) => String(id).split('#')[0]);
/** the live accept that names this entry ({ entry_no, entry_id }), the newest if several lines name it; null for none */
function acceptedLineOf(entry, live) {
  let found = null;
  for (const mark of live.values()) {
    const keys = entryKeysOf(mark);
    if ((keys.includes(String(entry.entry_no)) || keys.includes(String(entry.entry_id))) && (!found || Number(mark.seq) > Number(found.seq))) found = mark;
  }
  return found;
}
/** a line key read for a date and a line number only: 'YYYY-MM-DD|…' · '…:L<n>' (null for what it does not carry) */
function keyPartsOf(lineKey) {
  const key = String(lineKey || '');
  const day = /^(\d{4}-\d{2}-\d{2})\|/.exec(key),
    place = /:L(\d{1,5})$/.exec(key);
  return { date: day ? day[1] : null, line_no: place ? Number(place[1]) : null };
}
/** THE ONE SHAPE of daybook.entries[].bank_line (and evidence.bank_line): { via: 'posted' | 'accepted', file_name, line_no, date, how, account_code } or null */
const linkShape = (via, parts) => Object.assign({ via, file_name: null, line_no: null, date: null, how: null, account_code: null }, parts);
/** the link of an entry posted from a bank line (its source_ref names it); null otherwise */
function postedLinkOf(sourceRef, payRef) {
  const line = bankLineOf(sourceRef, payRef);
  return line ? linkShape('posted', { line_no: line.fingerprint ? line.place : line.line_no }) : null;
}
/** the link of an entry the person accepted against a statement line (mark = the live accept, fileName = the kept file's name or null) */
function acceptedLinkOf(mark, fileName) {
  const parts = keyPartsOf(mark.line_key);
  return linkShape('accepted', { file_name: fileName || null, line_no: parts.line_no, date: parts.date, how: mark.how || null, account_code: mark.account_code || null });
}

/** B2: a bill raised from a bank line (business_json.bank_line is a bank ref): the figure on it IS what the bank shows, so its price includes the tax whatever the shop's price_includes_tax setting says. The ONE test, read by the number step, the invoice stamp and the live tax copy */
const bankSaleOf = (business) => !!business && typeof business === 'object' && !!business.till && business.till.id === 'BANK' && !!business.customer && typeof business.customer.party_id === 'string' && business.customer.party_id !== '' && !!bankLineOf(null, business.bank_line); /* the Bank sheet's bill only: till BANK, a customer party, a bank ref (chitBankRefSql is the same test) */

/**
 * ⭐ FIN-207 ONE BANK LINE, ONE LIVE ENTRY: whichever door or kind wrote it. Live = not itself a reversal and not reversed. liveEntryOfBankLine is the ONE reader of that; lib/books-event-guard
 * refuseTakenLine (the writer and recordPayment) and lib/bank-line-once (the sale door) refuse from it. Every form is asked by its exact value (journal_entry's index), never by the end of a text.
 * ⚠️ An emi: entry names a loan first and cannot be asked exactly by its text: it claims its line (b971, books_bank_line), which is what answers for it (FIN-259).
 */
const LINE_DOORS = /^(?:manual|contra|loan|accrual|ev:[a-z_]+):(bank:.+)$/;
/** the bank line a journal event is for: event.bank_ref when its door says (a payment, a proposal, a sale), else read off the source_ref; null for none (a reversal, a suspense clear, any other entry) */
function bankRefOfEvent(event) {
  if (!event) return null;
  if (/^bank:/.test(String(event.bank_ref || ''))) return String(event.bank_ref); /* FIN-236: a reversal names a line only when the person's own press does (a returned cheque) */
  if (event.type === 'reversal') return null;
  const found = LINE_DOORS.exec(String(event.source_ref || ''));
  return found ? found[1] : null;
}
/** the source_ref of every door that writes the line's own reference (the kinds are lib/books-manual's BUILD, the one list) */
const exactFormsOf = (ref) => ['manual', 'contra', 'loan', 'accrual'].concat(Object.keys(require('./books-manual').BUILD).map((kind) => 'ev:' + kind)).map((door) => door + ':' + ref);
/**
 * ⭐ THE SHOP'S BILLS THAT CARRY A BANK LINE, READ ONCE A REQUEST. They are words inside business_json: under row security no index on them can be searched (->> is not leakproof), so that read passes every
 * bill of the shop (measured 25 Dec: 38 ms at 50,000 bills). The first line of a request reads them all; each later line reads only the bills made since (by created_at, which an index answers), so a bill
 * sent while a run is going is still seen. Outside a request (a job, a test) nothing is kept and the whole read is made.
 */
const BILL_ROWS = `business_json ->> 'bank_line' IS NOT NULL AND entity_id = $1 AND sender_entity_id = $1 AND COALESCE(role, '') <> 'Draft'`;
const billsSql = (since) => `SELECT now() AS at, (SELECT json_agg(json_build_object('id', chit_id, 'ref', business_json ->> 'bank_line', 'own', COALESCE(business_json ->> 'client_ref', ''))) FROM chit_header
  WHERE ${BILL_ROWS}${since ? " AND created_at > $2::timestamptz - interval '5 minutes'" : ''}) AS bills /* bank-bills */`;
const keptBills = new WeakMap(); /* the request's res.locals → Map(shop → { at, rows }) */
/** the chit ids of the bills raised from this line, the asker's own reference aside */
async function billsOfLine(handle, entity, ref, ownRef) {
  const request = require('./reqctx').currentRequest(), key = request && request.locals;
  const shops = (key && keptBills.get(key)) || new Map(), held = shops.get(entity);
  const found = (await handle.query(billsSql(!!held), held ? [entity, held.at] : [entity])).rows[0] || {};
  const rows = held ? held.rows : new Map();
  (found.bills || []).forEach((bill) => rows.set(String(bill.id), bill));
  if (key) keptBills.set(key, shops.set(entity, { at: found.at, rows }));
  return Array.from(rows.values()).filter((bill) => bill.ref === ref && bill.own !== ownRef).map((bill) => String(bill.id));
}
/**
 * The one statement that answers the rest. Every look is by an index: a payment and a proposal by the line's reference, the entry by its source_ref, ONE PROBE A FORM. The LATERAL with OFFSET 0 is what holds that:
 * a plain join was planned as a read of every entry of the shop, each compared with the list (measured 26 Dec: 20 ms a line at 2,121 entries, a few ms by the index). $1 shop · $2 line · $3 the doors' exact forms · $4 the asker's own source_ref, preferred · $5 the chit ids of the line's bills
 */
const lineSql = (actions) => `WITH forms(ref) AS (
    SELECT unnest($3::text[]) UNION ALL SELECT 'chit:' || unnest($5::text[]) UNION ALL SELECT 'pay:' || payment_id::text FROM books_payment WHERE entity_id = $1 AND client_ref = $2${actions ? `
    UNION ALL SELECT DISTINCT 'action:' || action_id::text FROM books_action_step WHERE store = $1 AND action_ref = $2` : ''})
  SELECT found.* FROM (
    (SELECT j.entry_id, j.entry_no, j.posting_date::text AS posting_date, j.source_ref FROM forms f CROSS JOIN LATERAL (SELECT * FROM journal_entry e WHERE e.entity_id = $1 AND e.source_ref = f.ref OFFSET 0) j /* bank-line */
      WHERE j.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)
      ORDER BY (j.source_ref IS NOT DISTINCT FROM $4::text) DESC, j.created_at, j.entry_id LIMIT 1)
    UNION ALL
    (SELECT NULL, NULL, NULL, 'chit:' || s.id FROM unnest($5::text[]) AS s(id)
      WHERE 'chit:' || s.id IS DISTINCT FROM $4::text AND NOT EXISTS (SELECT 1 FROM journal_entry j WHERE j.entity_id = $1 AND j.source_ref = 'chit:' || s.id)
        AND NOT EXISTS (SELECT 1 FROM chit_status cs WHERE cs.entity_id = $1 AND cs.chit_id = s.id::uuid AND cs.current_status IN ('cancelled', 'rejected')) LIMIT 1)
  ) found ORDER BY found.entry_id IS NULL LIMIT 1`;
/** what a screen needs to say WHICH entry and link to it; nothing for a sale not yet in the books */
const entryFields = (held) => (held && held.entry_id ? { entry_id: held.entry_id, entry_no: held.entry_no, posting_date: held.posting_date } : {});
/**
 * liveEntryOfBankLine(handle, entity, ref, self?) → the live entry this bank line already has ({ entry_id, entry_no, posting_date, source_ref }), or null. With self.sale also a sale of it not yet in the books (entry_no null).
 * self = { source_ref, client_ref, sale }: the asker's own entry is preferred (the writer then answers it as before), its own sale is not counted. The caller holds the line's lock.
 * ⭐ ONLY THE SALE DOOR (sale: true) READS THE SHOP'S BILLS: that read passes every bill and made a money-in entry 6 to 14 times slower at 20,000 bills (measured 26 Dec). So a books door does not see a bank sale,
 * posted (its entry is chit:<id>) or waiting: a sale followed by a money-in entry on the same line is open until the line is a column of its own (FIN-207 slice 2). A waiting sale then refused is parked with the words.
 */
async function liveEntryOfBankLine(handle, entity, ref, self) {
  const own = self || {};
  const bills = own.sale ? await billsOfLine(handle, entity, ref, own.client_ref || '') : [];
  const actions = await require('./schema').hasColumn('books_action_step', 'action_ref'); /* asked only where the table exists; the answer is cached */
  const found = await handle.query(lineSql(actions), [entity, ref, exactFormsOf(ref), own.source_ref || null, bills]);
  return found.rows[0] || null;
}

/** puts the bank line on the event of a sale raised from it (no event, or not such a sale: nothing) */
function stampSale(event, business) {
  if (event && bankSaleOf(business)) event.bank_ref = business.bank_line;
}
/** a posted row (source_ref, pay_ref) → manual:<its bank ref>, the one form the cross-check and the feed read; null when no line */
const bankRefOf = (row) => {
  const found = bankRefIn(row.source_ref, row.pay_ref);
  return found ? sourceRefOf('manual', found) : null;
};
module.exports = { instalmentRef, bankRefSql, bankRefOf, exactFormsOf, entryFields, stampSale, bankRefOfEvent, liveEntryOfBankLine, chitBankRefSql, bankSaleOf, sourceRefOf, DOOR_PREFIXES, bankLineOf, bankRefIn, postedFromBankLineSql, liveAcceptsOf, entryKeysOf, acceptedLineOf, keyPartsOf, postedLinkOf, acceptedLinkOf, LIVE_ACTS, FORMS_SOURCE: FORMS.source };
