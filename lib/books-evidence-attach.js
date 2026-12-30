'use strict';
/**
 * lib/books-evidence-attach.js — A RECEIPT ON A POSTED ENTRY OF THE BOOKS (S1 of REQ-2026-11-20-evidence-and-classification-checks): who may attach, what a file must be, the one write, and the refusal of a delete or replace.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      put(req, entity, body) (the function putOnEntry) · paperOf(req, entity) · guardChange(entity, id) · typeOf(buffer) · mayAttach(req) · the rule that a file on an entry is ADD-ONLY (a second file adds, the first stays)
 * CALLED BY routes/attachments.js (POST / with an entry_id; DELETE · PUT · PATCH /:id) · routes/books.js POST /events (paperOf) · tests/books-evidence-attach.test.cjs · tests/books-evidence-s1.realstack.cjs
 * FLOW      POST { entry_id, name, data_base64 } → seat (the owner or a seat that can edit; never a key, a viewer, an auditor, a firm) → the columns exist (migration b887; else 503 in words, nothing stored) → bytes: size ≤ 6 MB, type by the FIRST BYTES (JPEG · PNG · PDF; lib/order-input
 *           MAGIC_BYTES), never by name or declared type → the entry is THIS shop's (else the one 404) → sha-256 → storage.putForParticipants (entry_id, sha256; one row, the shop's own) → { id, name, mime, size, entry_id, duplicate? }; the same bytes again on the same entry → the one already there, with already: true
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ NO chit is invented (a chit is a document between parties); the file reads as evidence through lib/books-evidence (same shape: files[], count). HEIC is out (a converter is a new dependency): the web sends JPEG.
 * ⚠️ An adviser firm attaches only through POST /api/books/evidence (the books door: X-Books-For + a live adviser grant, the client's entity); POST /api/attachments is the firm's OWN books and refuses the header. An auditor, a reviewer or a key never attaches.
 * ⚠️ The hash finds EXACT copies only: a re-photographed receipt has another hash and stays silent (said on purpose, critic change 6).
 */
const crypto = require('crypto');
const storage = require('./storage');
const { withEntity } = require('../db');
const { MAGIC_BYTES, magicMatches } = require('./order-input');
const { words, MAX_BYTES } = require('./attachments-contract');
const { lockKeys } = require('./xact-lock');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** the accepted type of a buffer by its first bytes, or null: 'application/pdf' · 'image/jpeg' · 'image/png' */
const typeOf = (buffer) => Object.keys(MAGIC_BYTES).find((mime) => magicMatches(mime, buffer)) || null;

/**
 * may THIS request add evidence to the books it acts in: not a key; a request that names a member's books (X-Books-For) only once the books door has found a live ADVISER grant (it stamps acting_for_grant and the synthetic editor identity; a header alone, or an auditor or reviewer look, is nothing);
 * and an editor level (lib/access): the owner always is. FW2-03: an adviser acts for the owner, so the receipt lands in the CLIENT's books (the entity the door resolved), never the firm's own.
 */
function mayAttach(req) {
  if (req.api_key) return false;
  const named = !!(req.headers && req.headers['x-books-for']);
  if (req.acting_for_grant ? !(req.identity && req.identity.acting_preset === 'adviser') : named) return false;
  return !require('./rail').byLevel(require('./access').levelOf(req.identity), 'amend');
}

/** the file in a request body → { buffer, mime }, or { refuse } for an empty file (400), one over the size (413) or a type not allowed (415) */
function fileOf(body) {
  const buffer = Buffer.from(String(body.data_base64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
  if (buffer.length === 0) return { refuse: { status: 400, ...words.emptyFile() } };
  if (buffer.length > MAX_BYTES) return { refuse: { status: 413, ...words.tooLarge() } };
  const mime = typeOf(buffer);
  return mime ? { buffer, mime } : { refuse: { status: 415, ...words.typeNotAllowed() } };
}
/** the change-log row of a receipt added: books_change_log, table 'receipt', row = the entry, new = the file id and its sha-256 (never the bytes) and, under an adviser grant, who and which firm (reqctx.actingWho); the grant id is stamped by logChange from reqctx.actingGrantId. No new column. */
function trailOf(req, entryId, fileId, sha256, name) {
  const who = require('./reqctx').actingWho();
  return { by: (req.identity && req.identity.identity_id) || null, table_name: 'receipt', row_id: entryId, field: 'attached', old: null, new: JSON.stringify(Object.assign({ file_id: fileId, sha256, name }, who ? { by_name: who.name || null, by_firm: who.firm || null } : {})) };
}
/** who put each file on these entries under an adviser grant, from the row trailOf wrote: Map(file id → { name, firm }). A file the shop added itself has no name there and no word. The handle is the shop's own (RLS) */
async function addedByOf(handle, entryIds) {
  const who = new Map();
  const found = entryIds.length ? await handle.query("SELECT l.new FROM journal_entry je JOIN books_change_log l ON l.entity_id = je.entity_id AND l.row_id = je.entry_id::text AND l.table_name = 'receipt' AND l.field = 'attached' WHERE je.entry_id = ANY($1::uuid[])", [entryIds.map(String)]) : { rows: [] };
  found.rows.forEach((row) => {
    const said = row.new ? JSON.parse(row.new) : {};
    if (said.by_name || said.by_firm) who.set(String(said.file_id), { name: said.by_name, firm: said.by_firm });
  });
  return who;
}

/** the very same file already on this entry (same bytes), as the answer for it: nothing is stored or logged a second time. The same file on ANOTHER entry is stored, with the exact-copy note */
async function alreadyOn(db, entryId, sha256) {
  const held = (await storage.listForEntries([String(entryId)], db)).find((row) => row.sha256 === sha256);
  return held ? { id: held.id, name: held.name, mime: held.mime, size: held.size, entry_id: entryId, already: true } : null;
}

/**
 * FIN-241: look, store and log as ONE act: one transaction, locked on this entry and these bytes, so the same file sent twice at the same moment is stored and logged once; the second waits and is answered
 * with the one already there → { held } or { id }.
 */
async function storeOnce(req, entity, file) {
  await storage.ready(); /* its own connections: before the lock is taken, never under it */
  return withEntity(entity, async (db) => {
    await lockKeys(db, entity, ['receipt:' + file.entry_id + ':' + file.sha256]);
    const held = await alreadyOn(db, file.entry_id, file.sha256);
    if (held) return { held };
    const id = await storage.putEntryFile(db, entity, file);
    await require('./books-store').logChange(db, entity, trailOf(req, file.entry_id, id, file.sha256, file.name)); /* the owner's record: who attached what, under which grant (the row names the grant itself) */
    return { id };
  });
}

/**
 * putOnEntry(req, entity, body) → { refuse } | { ok }. body = { entry_id, name, data_base64 }. Nothing is stored on a refusal.
 */
async function putOnEntry(req, entity, body) {
  if (!mayAttach(req)) return { refuse: { status: 403, ...words.notEntrySeat() } };
  if (!(await storage.hasEntryColumns())) return { refuse: { status: 503, ...words.entryNotReady() } };
  const { buffer, mime, refuse } = fileOf(body);
  if (refuse) return { refuse };
  if (!UUID.test(String(body.entry_id))) return { refuse: { status: 404, ...words.entryNotFound() } };
  const mine = await withEntity(entity, (db) => db.query(`SELECT 1 FROM journal_entry WHERE entity_id = $1 AND entry_id = $2`, [entity, body.entry_id]));
  if (!mine.rows.length) return { refuse: { status: 404, ...words.entryNotFound() } };
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const name = String(body.name).slice(0, 200);
  const file = { entry_id: body.entry_id, sha256, name, mime, size: buffer.length, buffer, uploaded_by: (req.identity && req.identity.identity_id) || null };
  const { held, id } = await storeOnce(req, entity, file);
  if (held) return { ok: held };
  const twin = await withEntity(entity, (db) => require('./books-evidence').entryFilesFor(db, [String(body.entry_id)]));
  const out = { id, name, mime, size: buffer.length, entry_id: body.entry_id };
  if (twin.dup.has(String(body.entry_id))) out.duplicate = twin.dup.get(String(body.entry_id));
  return { ok: out };
}

/** DELETE / PUT / PATCH on a file id: a file on an entry answers 409 ADD_ONLY (null otherwise: the id is not one of these and the router answers as it always did) */
async function guardChange(entity, id) {
  if (!UUID.test(String(id)) || !(await storage.hasEntryColumns())) return null;
  const row = await storage.meta(id, entity);
  return row && row.entry_id ? { status: 409, ...words.addOnly() } : null;
}

/**
 * paperOf(req, entity) → null (no paper sent) | { refuse } (answered before anything is posted) | { keep(out) → null | the words to add to the answer }. A paper sent WITH an entry (POST /events
 * `attachment` { name, data }) goes through the same door as one added afterwards. The entry stands if the paper then fails, and the answer says so.
 */
async function paperOf(req, entity) {
  const sent = (req.body || {}).attachment;
  if (sent == null || sent === '') return null;
  if (!mayAttach(req)) return { refuse: { status: 403, ...words.notEntrySeat() } };
  if (!(await storage.hasEntryColumns())) return { refuse: { status: 503, ...words.entryNotReady() } };
  const paper = { name: sent.name || 'paper', data_base64: sent.data };
  const { refuse } = fileOf(paper);
  if (refuse) return { refuse };
  return { keep: (out) => keepPaper(req, entity, paper, out) };
}
/** the paper onto the entry just posted → null, or what to tell the person */
async function keepPaper(req, entity, paper, out) {
  if (!out || !out.ok || !out.entry_id) return null;
  try {
    if ((await putOnEntry(req, entity, Object.assign({ entry_id: out.entry_id }, paper))).ok) return null;
  } catch (failure) {
    require('./logger').warn('the paper sent with an entry was not kept', { entity, error: failure.message });
  }
  return 'The entry is recorded, but the paper was not kept: attach it on the entry.';
}

module.exports = { put: putOnEntry, paperOf, guardChange, typeOf, mayAttach, addedByOf };
