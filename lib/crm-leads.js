// @stage tested
// @stage-note [CB CRM L3] Leads from a CSV the browser parsed: normalise (the one phone helper) · dedupe (phone, then name; in the file and against the
// @stage-note shop's parties) · cap 500 · ONE transaction of set-based statements. Pure half (normalise · plan) tested without a database.
'use strict';
/**
 * lib/crm-leads.js — the call-desk's first list, imported (round L3, 2026-10-12).
 *
 * ⭐ A LEAD IS A PARTY (L1): nothing here makes a second contact list. A row that is new MINTS a local party (local-identity.mintMany — mint()'s
 *   rules for a set), goes on customer_list as added_via 'lead', and gets its first stage from the ONE memberships writer (memberships.addMany).
 * ⭐ ONE CALCULATION: the phone is normalised by rewards.holderOf (the helper the counter and Add lead already use) — never a second rule here.
 *   Two phones are the same when their digits are the same ("+91 98400 12321" = "+919840012321"; "98400 12321" is NOT the same as either — the
 *   helper keeps what was typed, and this file does not guess a country code).
 * ⭐ DEDUPE, IN ORDER: a row with no name, an email-shaped name or a bad phone is skipped · the same phone (then the same name, mint's rule)
 *   twice in the file keeps the first · a phone or minted name the shop already has → MERGE: the row's new facts only (a missing phone or city, one
 *   timeline note); the party keeps its stage and added_via, whatever it is (customer, supplier or lead — A-F-46).
 * ⭐ SET-BASED: one SELECT for the shop's matching parties, mintMany (4), one UPDATE for phones/cities, one INSERT on customer_list, the number
 *   block (party-fields.ensureNos: 3), addMany (2), one INSERT of notes — a dozen statements for 500 rows, never 500.
 * ⚠️ BEFORE b297 the writer refuses in words (memberships.need → 503 LEADS_NOT_MIGRATED); nothing is created. `dry: true` plans and writes nothing.
 * ⚠️ email is NOT written to identities.email (a minted party has no account — mint()'s rule): it is kept as the party's e-mail (party-contact.fillMany, A-F-47, one
 *   statement, never over one the shop already holds) and goes with source and note into ONE timeline
 *   note (crm-followups.noteMany, b276) so the call desk reads it on the record. business → customer_list.legal_name (b274) when the column is there.
 * ⭐ CRM-248: a DELETED party (lib/party-live) is never matched by phone (the row is added as a new party) nor merged into by name (skipped, in words).
 *
 * OWNS  the lead import (normalise · plan · importLeads)
 * CALLED BY  routes/crm.js POST /leads/import
 * FLOW  normalise → plan(rows, existing) → mintMany → customer_list → merges → first stage → notes
 * CARD  11-crm-and-marketing/crm-leads
 */
const IMPORT_ROW_CAP = 500;
const TOO_MANY = 'Import up to 500 leads at a time. Split the file.';
const NOTHING = 'Nothing to import.';
const SKIP_WHY = {
  NO_NAME: 'No name',
  EMAIL_NAME: 'That looks like an email',
  BAD_PHONE: 'Phone does not look right',
  LONG_NAME: 'Name too long',
  SAME_PHONE: 'Same phone as row ',
  SAME_PHONE_AS: 'Same phone as ',
  SAME_NAME: 'Same name as row ',
  CUSTOMER: 'Already a customer',
  SUPPLIER: 'Already a supplier',
  LEAD: 'Already a lead',
  DELETED: 'Same name as a deleted party'
};
const refuse = (msg, status, code) => {
  const e = new Error(msg);
  e.status = status || 400;
  if (code) e.code = code;
  return e;
};
const trimmed = (v, n) =>
  String(v == null ? '' : v)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
/** the trimmed text, or null when it is empty */
const textOrNull = (value, max) => trimmed(value, max) || null;
const fold = (name) => require('./local-identity').fold(name);
const digitsOf = (phone) => String(phone == null ? '' : phone).replace(/[^0-9]/g, '');
/** CRM-243: the ONE phone-match key (lib/stores phoneMatchKey: the last 9 digits) — "+91 98400 12321" and "9840012321" are one number, as addCustomer's R7 rule already says */
const keyOf = (phone) => require('./stores').phoneMatchKey(phone);
const tailOf = (col) => require('./stores').phoneTailSql(col);

/** why a name cannot be imported (none, too long, or an email-shaped one: mint()'s rule, an identifier is the wrong field), else null */
function nameWhy(name) {
  if (!name) return SKIP_WHY.NO_NAME;
  if (name.length > 120) return SKIP_WHY.LONG_NAME;
  return name.indexOf('@') >= 0 ? SKIP_WHY.EMAIL_NAME : null;
}

/** one row, cleaned — the phone through the ONE helper; `why` when it cannot be imported */
function cleanRow(rowIn, index) {
  const rawRow = rowIn && typeof rowIn === 'object' ? rowIn : {};
  const row = {
    row: index + 1,
    name: trimmed(rawRow.name, 121),
    phone: null,
    digits: null,
    key: '',
    email: textOrNull(rawRow.email, 120),
    business: textOrNull(rawRow.business, 200),
    city: textOrNull(rawRow.city, 80),
    source: textOrNull(rawRow.source, 80),
    note: textOrNull(rawRow.note, 1000),
    why: null
  };
  row.why = nameWhy(row.name);
  const phoneText = trimmed(rawRow.phone, 40);
  if (!row.why && phoneText) {
    const holder = require('./rewards').holderOf({ phone: phoneText });
    if (!holder || holder.scheme !== 'phone') row.why = SKIP_WHY.BAD_PHONE;
    else {
      row.phone = holder.value;
      row.digits = digitsOf(holder.value);
      row.key = keyOf(holder.value);
    }
  }
  return row;
}

/** normalise(rows) → the cleaned rows, deduped WITHIN the file (phone first, then name); throws 400 for nothing / too many */
function normalise(rows) {
  if (!Array.isArray(rows) || !rows.length) throw refuse(NOTHING, 400, 'NO_ROWS');
  if (rows.length > IMPORT_ROW_CAP) throw refuse(TOO_MANY, 400, 'TOO_MANY');
  const out = rows.map(cleanRow),
    byPhone = new Map(),
    byName = new Map();
  out.forEach((item) => {
    if (item.why) return;
    if (item.key) {
      const left = byPhone.get(item.key);
      if (left) {
        item.why = SKIP_WHY.SAME_PHONE + left;
        return;
      }
      byPhone.set(item.key, item.row);
    }
    const k = fold(item.name),
      first = byName.get(k);
    if (first) {
      item.why = SKIP_WHY.SAME_NAME + first;
      return;
    }
    byName.set(k, item.row);
  });
  return out;
}

/**
 * why an existing party is NOT merged into: only a DELETED one (CRM-248). ⭐ A match onto a customer, a supplier or a lead is a MERGE that adds the row's new
 * facts only (a missing phone or city, one note on the timeline) and NEVER moves the stage or rewrites added_via: a lead is EARLIER than a customer
 * (walk A, A-F-46: a customer owing A$1,100 went back to "New lead" and left the Parties list, Owe me and the late dues).
 */
function whyNotMerged(e) {
  return e.removed ? SKIP_WHY.DELETED : null;
}

/**
 * plan(rows, existing) → the rows with `outcome` (add · merge · skip) and, for a match, `party_id`.
 * `existing`: the shop's parties that share a phone (digits) or a minted name: { identity_id, digits, name_fold, minted, on_customer, added_via, txn_count, supplier, removed }
 * ⭐ CRM-248: a DELETED party (removed: lib/party-live) is never a merge target. Its phone matches nobody (the row is added as a new party). Its NAME cannot be
 * minted again as a different party (mint() is find-or-mint on the name), so that row is skipped with the word and the deleted party is left alone — restore
 * versus new is the owner's decision (docs/critique/CRM-247-248.md), never made here.
 */
function plan(rows, existing) {
  const byKey = new Map(),
    byName = new Map();
  (existing || []).forEach((e) => {
    if (e.digits && !e.removed) byKey.set(keyOf(e.digits), e);
    if (e.minted && e.name_fold) byName.set(String(e.name_fold), e);
  });
  rows.forEach((item) => planRow(item, byKey, byName));
  return rows;
}

/** the party has the same last 9 digits as the row but not the same number (a deleted party matches nobody) */
const sameLastDigits = (e, item, key) => !!key && !e.removed && !!e.digits && keyOf(e.digits) === key && e.digits !== item.digits;

/** one row's outcome from the shop's parties (see plan). CRM-243: the same last 9 digits but not the same number is NAMED and skipped, never merged silently (two subscribers can share them in a 10-digit country) */
function planRow(item, byKey, byName) {
  if (item.why) {
    item.outcome = 'skip';
    return;
  }
  const key = item.key || keyOf(item.digits);
  const e = (key && byKey.get(key)) || byName.get(fold(item.name)) || null;
  if (!e) item.outcome = 'add';
  else if (sameLastDigits(e, item, key)) skipWith(item, SKIP_WHY.SAME_PHONE_AS + (e.name || 'a party on your list'));
  else mergeOrSkip(item, e);
}

/** the row is skipped, with the reason in words */
function skipWith(item, reason) {
  item.outcome = 'skip';
  item.why = reason;
}

/** the row matched a party of the shop: merged into it (facts only), or skipped with whyNotMerged's reason */
function mergeOrSkip(item, e) {
  const reason = whyNotMerged(e);
  if (!e.removed) item.party_id = String(e.identity_id); /* a deleted party's id is never handed back */
  if (reason) skipWith(item, reason);
  else item.outcome = 'merge';
}

/** the answer's shape: counts, the skipped rows with their reason, and every row's outcome (the preview paints this; it computes nothing) */
function shape(rows, dry) {
  const pick = (r) => ({ row: r.row, name: r.name, phone: r.phone, outcome: r.outcome, why: r.why || null, party_id: r.party_id || null });
  return {
    dry: !!dry,
    added: rows.filter((item) => item.outcome === 'add').length,
    merged: rows.filter((item) => item.outcome === 'merge').length,
    skipped: rows.filter((item) => item.outcome === 'skip').map((item) => ({ row: item.row, name: item.name, phone: item.phone, why: item.why })),
    rows: rows.map(pick)
  };
}

/** the shop's parties that share a phone (last 9 digits) or a minted name with the file — ONE statement, this shop's lists only, on the withEntity handle → the rows plan() reads */
async function existingParties(conn, owner, live, prefix) {
  const found = await conn.query(
    `SELECT i.identity_id, i.display_name, i.user_id,
            regexp_replace(COALESCE(i.otp_contact, ''), '[^0-9]', '', 'g') AS d1, regexp_replace(COALESCE(i.phone, ''), '[^0-9]', '', 'g') AS d2,
            (i.parent_entity_id = $1 AND i.user_id LIKE $4) AS minted,
            (cl.customer_identity_id IS NOT NULL) AS on_customer, cl.added_via, COALESCE(cl.txn_count, 0) AS txn_count,
            (sl.supplier_entity_id IS NOT NULL) AS supplier, NOT ((cl.customer_identity_id IS NOT NULL AND ${require('./party-live').liveSql('cl')}) OR (sl.supplier_entity_id IS NOT NULL AND ${require('./party-live').liveSql('sl')})) AS removed
       FROM identities i
       LEFT JOIN customer_list cl ON cl.owner_entity_id = $1 AND cl.customer_identity_id = i.identity_id
       LEFT JOIN supplier_list sl ON sl.owner_entity_id = $1 AND sl.supplier_entity_id = i.identity_id
      WHERE (cl.customer_identity_id IS NOT NULL OR sl.supplier_entity_id IS NOT NULL)
        AND (${tailOf('i.otp_contact')} = ANY($2::text[])
             OR ${tailOf('i.phone')} = ANY($2::text[])
             OR (i.parent_entity_id = $1 AND i.user_id LIKE $4 AND lower(btrim(i.display_name)) = ANY($3::text[])))`,
    [owner, live.map((item) => item.key).filter(Boolean), live.map((item) => fold(item.name)), prefix + '%']
  );
  const existing = [];
  found.rows.forEach((e) => {
    const base = {
      identity_id: e.identity_id,
      name: e.display_name,
      name_fold: fold(e.display_name),
      minted: !!e.minted,
      on_customer: !!e.on_customer,
      added_via: e.added_via,
      txn_count: e.txn_count,
      supplier: !!e.supplier, removed: !!e.removed
    };
    [e.d1, e.d2].filter(Boolean).forEach((item) => existing.push(Object.assign({ digits: item }, base)));
    if (base.minted) existing.push(Object.assign({ digits: null }, base));
  });
  return existing;
}

/**
 * importLeads(owner, rows, { by, dry }) → { dry, added, merged, skipped: [{ row, name, phone, why }], rows: [{ row, name, phone, outcome, why, party_id }] }
 * ONE transaction (withEntity). `dry` plans (the one SELECT) and writes nothing — the preview.
 */
async function importLeads(owner, fileRows, o) {
  const opt = o || {};
  const rows = normalise(fileRows);
  const db = require('../db');
  await require('./memberships').need();
  return db.withEntity(owner, (conn) => importRows(conn, owner, rows, opt));
}

/** the import inside the shop's one transaction (conn = the withEntity handle): plan from the shop's parties, then (unless `dry`) steps 1-8 */
async function importRows(conn, owner, rows, opt) {
  const handle = require('./handle');
  const ownerRow = await conn.query(`SELECT user_id, bridge_id FROM identities WHERE identity_id = $1`, [owner]);
  const ownerHandle = (ownerRow.rows[0] && (ownerRow.rows[0].user_id || ownerRow.rows[0].bridge_id)) || '';
  const prefix = handle.mintedPrefix(ownerHandle, 'cus');
  await require('./local-identity').takeMintLock(conn, owner); /* CRM-226: the shop's mint lock before the matches are read, so two imports (or an import and an add) take turns */
  const live = rows.filter((item) => !item.why);
  /* the shop's parties that share a phone (by digits) or a minted name with the file — ONE statement, this shop's lists only, on the withEntity handle */
  const existing = await existingParties(conn, owner, live, prefix);
  plan(rows, existing);
  if (opt.dry) return shape(rows, true);

  const adds = rows.filter((item) => item.outcome === 'add'),
    merges = rows.filter((item) => item.outcome === 'merge');
  await mintNewParties(conn, owner, adds, ownerHandle);
  const fresh = adds.filter((item) => item.outcome === 'add');
  await writeContacts(conn, owner, fresh.concat(merges));
  const addedIds = await listAsLeads(conn, owner, fresh);
  await numberAndStage(conn, owner, addedIds, opt);
  await keepNotesAndMails(conn, owner, rows, opt);
  return shape(rows, false);
}

/** 1 · the new parties, minted as a set (mint()'s rules); a row the mint refuses is skipped with its reason */
async function mintNewParties(conn, owner, adds, ownerHandle) {
  if (!adds.length) return;
  const minted = await require('./local-identity').mintMany(
    owner,
    adds.map((item) => item.name),
    { query: conn.query.bind(conn), kind: 'cus', ownerHandle }
  );
  if (minted.error) throw refuse(minted.error.message || 'Could not add them.', minted.status || 409, 'MINT_REFUSED');
  adds.forEach((item, index) => {
    const answer = minted.rows[index];
    if (answer.error) {
      item.outcome = 'skip';
      item.why = answer.error;
    } else item.party_id = String(answer.identity_id);
  });
}

/** 2 · the phone (and city, when the column is there) on the shop's OWN minted rows — a registered party's own details are never touched */
async function writeContacts(conn, owner, targets) {
  const hasCity = await require('./schema').hasColumn('identities', 'city');
  const contact = targets.filter((item) => item.phone || (hasCity && item.city));
  if (!contact.length) return;
  await conn.query(
    `UPDATE identities i SET otp_contact = COALESCE(i.otp_contact, v.phone)${hasCity ? ', city = COALESCE(i.city, v.city)' : ''}
                   FROM unnest($2::uuid[], $3::text[], $4::text[]) AS v(id, phone, city)
                  WHERE i.identity_id = v.id AND i.parent_entity_id = $1`,
    [owner, contact.map((item) => item.party_id), contact.map((item) => item.phone), contact.map((item) => (hasCity ? item.city : null))]
  );
}

/** 3 · on the customer list as leads (one statement); a row already there (a race) is a merge, not an add → the Set of ids that really were added */
async function listAsLeads(conn, owner, fresh) {
  if (!fresh.length) return new Set();
  const legal = await require('./schema').hasColumn('customer_list', 'legal_name');
  const inserted = await conn.query(
    `INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, added_via, txn_count, last_txn_at${legal ? ', legal_name' : ''})
                             SELECT $1, v.id, 'entity', 'lead', 0, NULL${legal ? ', v.legal' : ''} FROM unnest($2::uuid[], $3::text[]) AS v(id, legal)
                             ON CONFLICT (owner_entity_id, customer_identity_id) DO NOTHING RETURNING customer_identity_id`,
    [owner, fresh.map((item) => item.party_id), fresh.map((item) => item.business)]
  );
  const addedIds = new Set(inserted.rows.map((row) => String(row.customer_identity_id)));
  fresh.forEach((item) => {
    if (!addedIds.has(item.party_id)) item.outcome = 'merge';
  });
  return addedIds;
}

/** 5 and 6 · party numbers for the new rows (the one series, one block; absent before b274 → none) and their first stage through the ONE writer — NEW leads only; a merged party keeps the stage it has (A-F-46) */
async function numberAndStage(conn, owner, addedIds, opt) {
  if (addedIds.size) await require('../db').trySavepoint(conn, () => require('./party-fields').ensureNos(conn, owner, [...addedIds]), null);
  const stageIds = [...addedIds];
  if (stageIds.length) await require('./memberships').addMany(conn, owner, { kind: 'lead_stage', items: stageIds.map((id) => ({ item_id: id, group: 'lead' })), by: opt.by || null });
}

/** 7 and 8 · what a row carried beyond name and phone: one note on the record's timeline (b276; absent → not kept) and the e-mail where the record reads it (A-F-47: party_contact; a shape that is no address is skipped, not an error) */
async function keepNotesAndMails(handle, owner, rows, opt) {
  const notes = rows
    .filter((item) => item.party_id && (item.outcome === 'merge' || (item.outcome === 'add' && (item.email || item.source || item.note))))
    .map((item) => ({
      party_id: item.party_id,
      body: [(item.outcome === 'merge' ? 'Merged from import' : 'Imported') + (item.source ? ' from ' + item.source : ''), item.email ? 'Email ' + item.email : '', item.note || ''].filter(Boolean).join('. ')
    }));
  if (notes.length && (await require('./schema').hasTable('party_interaction'))) await require('./crm-followups').noteMany(handle, owner, notes, opt.by || null);
  const partyFields = require('./party-fields');
  const mails = rows
    .filter((item) => (item.outcome === 'add' || item.outcome === 'merge') && item.party_id && item.email)
    .map((item) => {
      try {
        return { party_id: item.party_id, email: partyFields.cleanContact({ email: item.email }).email };
      } catch (e) {
        require('./logger').fellBack('lead import: an e-mail that is not an address is skipped, the lead is still kept', e, 'debug');
        return null;
      }
    });
  await require('../db').trySavepoint(handle, () => require('./party-contact').fillMany(handle, owner, mails), 0);
}

module.exports = { CAP: IMPORT_ROW_CAP, TOO_MANY, NOTHING, WHY: SKIP_WHY, cleanRow, normalise, plan, shape, importLeads };
