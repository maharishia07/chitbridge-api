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
const MAX_ROWS = 500;
const TOO_MANY = 'Import up to 500 leads at a time. Split the file.';
const NOTHING = 'Nothing to import.';
const REASONS = {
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
const failure = (msg, status, code) => {
  const e = new Error(msg);
  e.status = status || 400;
  if (code) e.code = code;
  return e;
};
const cleanText = (v, n) =>
  String(v == null ? '' : v)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
/** a cleaned text, or null when nothing is left */
const optionalText = (value, max) => cleanText(value, max) || null;
const fold = (name) => require('./local-identity').fold(name);
const digitsOf = (phone) => String(phone == null ? '' : phone).replace(/[^0-9]/g, '');
/** CRM-243: the ONE phone-match key (lib/stores phoneMatchKey: the last 9 digits) — "+91 98400 12321" and "9840012321" are one number, as addCustomer's R7 rule already says */
const keyOf = (phone) => require('./stores').phoneMatchKey(phone);
const tailOf = (col) => require('./stores').phoneTailSql(col);

/** why a cleaned name cannot be imported, in words (null when it can) */
function nameProblem(name) {
  if (!name) return REASONS.NO_NAME;
  if (name.length > 120) return REASONS.LONG_NAME;
  if (name.indexOf('@') >= 0) return REASONS.EMAIL_NAME; /* mint()'s rule: a name that is an identifier is the wrong field */
  return null;
}

/** the phone through the ONE helper → { phone, digits, key } to set on the row, or { why } when it does not look like a phone */
function phoneFields(phoneText) {
  const holder = require('./rewards').holderOf({ phone: phoneText });
  if (!holder || holder.scheme !== 'phone') return { why: REASONS.BAD_PHONE };
  return { phone: holder.value, digits: digitsOf(holder.value), key: keyOf(holder.value) };
}

/** one row, cleaned — the phone through the ONE helper; `why` when it cannot be imported */
function cleanRow(rowIn, i) {
  const rawRow = rowIn && typeof rowIn === 'object' ? rowIn : {};
  const name = cleanText(rawRow.name, 121);
  const row = {
    row: i + 1,
    name,
    phone: null,
    digits: null,
    key: '',
    email: optionalText(rawRow.email, 120),
    business: optionalText(rawRow.business, 200),
    city: optionalText(rawRow.city, 80),
    source: optionalText(rawRow.source, 80),
    note: optionalText(rawRow.note, 1000),
    why: nameProblem(name)
  };
  const phoneText = cleanText(rawRow.phone, 40);
  if (!row.why && phoneText) Object.assign(row, phoneFields(phoneText));
  return row;
}

/** normalise(rows) → the cleaned rows, deduped WITHIN the file (phone first, then name); throws 400 for nothing / too many */
function normalise(rows) {
  if (!Array.isArray(rows) || !rows.length) throw failure(NOTHING, 400, 'NO_ROWS');
  if (rows.length > MAX_ROWS) throw failure(TOO_MANY, 400, 'TOO_MANY');
  const out = rows.map(cleanRow),
    byPhone = new Map(),
    byName = new Map();
  out.forEach((item) => {
    if (item.why) return;
    if (item.key) {
      const left = byPhone.get(item.key);
      if (left) {
        item.why = REASONS.SAME_PHONE + left;
        return;
      }
      byPhone.set(item.key, item.row);
    }
    const k = fold(item.name),
      first = byName.get(k);
    if (first) {
      item.why = REASONS.SAME_NAME + first;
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
  return e.removed ? REASONS.DELETED : null;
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
  else if (sameLastDigits(e, item, key)) skipWith(item, REASONS.SAME_PHONE_AS + (e.name || 'a party on your list'));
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

/** step 1: the new parties, minted as a set (mint()'s rules); a row the minter refuses is skipped with its words. Throws when the whole set is refused */
async function mintNewParties(localIdentity, owner, adds, ownerHandle, conn) {
  if (!adds.length) return;
  const minted = await localIdentity.mintMany(
    owner,
    adds.map((item) => item.name),
    { query: conn.query.bind(conn), kind: 'cus', ownerHandle }
  );
  if (minted.error) throw failure(minted.error.message || 'Could not add them.', minted.status || 409, 'MINT_REFUSED');
  adds.forEach((item, index) => {
    const result = minted.rows[index];
    if (result.error) {
      item.outcome = 'skip';
      item.why = result.error;
    } else item.party_id = String(result.identity_id);
  });
}

/** step 2: the phone (and city, when the column is there) on the shop's OWN minted rows — a registered party's own details are never touched */
async function keepContactDetails(conn, owner, rows) {
  const hasCity = await require('./schema').hasColumn('identities', 'city');
  const contact = rows.filter((item) => item.phone || (hasCity && item.city));
  if (!contact.length) return;
  await conn.query(
    `UPDATE identities i SET otp_contact = COALESCE(i.otp_contact, v.phone)${hasCity ? ', city = COALESCE(i.city, v.city)' : ''}
                       FROM unnest($2::uuid[], $3::text[], $4::text[]) AS v(id, phone, city)
                      WHERE i.identity_id = v.id AND i.parent_entity_id = $1`,
    [owner, contact.map((item) => item.party_id), contact.map((item) => item.phone), contact.map((item) => (hasCity ? item.city : null))]
  );
}

/** step 3: the fresh rows on the customer list as leads (one statement); a row already there (a race) becomes a merge → the ids that really were added */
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

/** step 7's rows: what a row carried beyond name and phone, as one timeline note per party */
function timelineNotesOf(rows) {
  return rows
    .filter((item) => item.party_id && (item.outcome === 'merge' || (item.outcome === 'add' && (item.email || item.source || item.note))))
    .map((item) => ({
      party_id: item.party_id,
      body: [(item.outcome === 'merge' ? 'Merged from import' : 'Imported') + (item.source ? ' from ' + item.source : ''), item.email ? 'Email ' + item.email : '', item.note || ''].filter(Boolean).join('. ')
    }));
}

/** step 8's rows: the e-mails to keep as party contact; a shape that is not an address is skipped, not an error */
function emailsOf(rows) {
  const partyFields = require('./party-fields');
  return rows
    .filter((item) => (item.outcome === 'add' || item.outcome === 'merge') && item.party_id && item.email)
    .map((item) => {
      try {
        return { party_id: item.party_id, email: partyFields.cleanContact({ email: item.email }).email };
      } catch (e) {
        require('./logger').fellBack('lead import: an e-mail that is not an address is skipped, the lead is still kept', e, 'debug');
        return null;
      }
    });
}

/** the writes of one import, on the withEntity handle, after the matches are planned (steps 1-8; every row of `rows` already has its outcome) */
async function writePlanned(conn, owner, rows, ownerHandle, by) {
  const db = require('../db');
  const adds = rows.filter((item) => item.outcome === 'add'),
    merges = rows.filter((item) => item.outcome === 'merge');
  await mintNewParties(require('./local-identity'), owner, adds, ownerHandle, conn);
  const fresh = adds.filter((item) => item.outcome === 'add');
  await keepContactDetails(conn, owner, fresh.concat(merges));
  const addedIds = await listAsLeads(conn, owner, fresh);
  /* 5 · party numbers for the new rows: the one series, one block (absent before b274 → no numbers, as Add lead) */
  if (addedIds.size) await db.trySavepoint(conn, () => require('./party-fields').ensureNos(conn, owner, [...addedIds]), null);
  /* 6 · the first stage, through the ONE writer — for the NEW leads only; a merged party keeps the stage it has (A-F-46) */
  const stageIds = [...addedIds];
  if (stageIds.length) await require('./memberships').addMany(conn, owner, { kind: 'lead_stage', items: stageIds.map((id) => ({ item_id: id, group: 'lead' })), by: by || null });
  /* 7 · what the row carried beyond name and phone → one note on the record's timeline (b276; absent → not kept) */
  const notes = timelineNotesOf(rows);
  if (notes.length && (await require('./schema').hasTable('party_interaction'))) await require('./crm-followups').noteMany(conn, owner, notes, by || null);
  /* 8 · the e-mail column lands where the record reads it (A-F-47): party_contact, the shop's own contact data */
  const mails = emailsOf(rows);
  await db.trySavepoint(conn, () => require('./party-contact').fillMany(conn, owner, mails), 0);
}

/**
 * importLeads(owner, rows, { by, dry }) → { dry, added, merged, skipped: [{ row, name, phone, why }], rows: [{ row, name, phone, outcome, why, party_id }] }
 * ONE transaction (withEntity). `dry` plans (the one SELECT) and writes nothing — the preview.
 */
async function importLeads(owner, rawRows, options) {
  const opt = options || {};
  const rows = normalise(rawRows);
  const db = require('../db');
  await require('./memberships').need();
  return db.withEntity(owner, async (conn) => {
    const ownerRow = await conn.query(`SELECT user_id, bridge_id FROM identities WHERE identity_id = $1`, [owner]);
    const ownerHandle = (ownerRow.rows[0] && (ownerRow.rows[0].user_id || ownerRow.rows[0].bridge_id)) || '';
    const prefix = require('./handle').mintedPrefix(ownerHandle, 'cus');
    await require('./local-identity').takeMintLock(conn, owner); /* CRM-226: the shop's mint lock before the matches are read, so two imports (or an import and an add) take turns */
    /* the shop's parties that share a phone (by digits) or a minted name with the file — ONE statement, this shop's lists only, on the withEntity handle */
    const existing = await existingParties(conn, owner, rows.filter((item) => !item.why), prefix);
    plan(rows, existing);
    if (opt.dry) return shape(rows, true);
    await writePlanned(conn, owner, rows, ownerHandle, opt.by);
    return shape(rows, false);
  });
}

module.exports = { CAP: MAX_ROWS, TOO_MANY, NOTHING, WHY: REASONS, cleanRow, normalise, plan, shape, importLeads };
