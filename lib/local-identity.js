/* ⭐ Every kind of id, its shape and which of them may be sent to: docs/NAMESPACE.md, with the
   machine-checked table in docs/namespace.yaml (guard: tests/namespace.test.cjs). */
/**
 * ── lib/local-identity.js · AN ID FOR SOMEONE WHO NEVER REGISTERED ─────────────────────────────────────────────
 *
 * Athi, 2026-09-10, in two goes, and the second one is the design:
 *
 *   *"Still we need the user id, so we can attach item and so on against that id. We create id internally, so the
 *   existing mechanism will not break."*
 *
 *   *"Follow the existing path. Only thing is he is not a recipient — so you can't bring him to the rail or
 *   something. Otherwise for all practical purposes he is a bridge user. If you want, mark the user id as some
 *   char prefixed with the entity id and then some marker, so we can identify — like our customer and so on."*
 *
 * ⭐⭐⭐ BOTH CORRECTIONS POINT THE SAME WAY, AND MY FIRST TWO ATTEMPTS WENT THE OTHER WAY. I tried a NULL
 * `supplier_entity_id`, then a new `identity_type = 'local'`. Each made the local supplier a special case, and a
 * special case has to be handled everywhere: adoption resolves a supplier by id, a purchase attaches by id, spend
 * groups by id, every screen shows a bridge id. One special case means a null branch or a type check in every one
 * of those, forever, and every branch is a place the next query forgets to look.
 *
 * ⭐ THE CORNER HARDWARE SHOP IS JUST AN ENTITY. Same table, same identity_type, same bridge id, same joins.
 * Nothing downstream changes at all. What marks him is his HANDLE — `~acmetraders.corner-hardware` — and the `~`
 * carries the single real difference: he never registered, so he can never be reached.
 *
 * ⚠️ AND THE MARKER COSTS NO MIGRATION. `identities` already has a unique index on lower(user_id), so embedding
 * the owner in the handle makes "one Corner Hardware per shop" fall out of an index that exists — while two
 * different shops may each have their own, which they must. The grammar is in lib/handle.js with the other three.
 *
 * ── ⚠️⚠️ "HE IS NOT A RECIPIENT" ──────────────────────────────────────────────────────────────────────────────
 * A chit addressed to someone who cannot sign in would sit as sent for ever, with the sender waiting on an answer
 * that cannot come. Enforcement is NOT in this file — minting is not where that decision belongs. It is at each
 * path that turns a typed identifier into a counterparty (recipient resolution, business search, adding a supplier
 * or customer), each asking handle.isMinted(). This file only makes the mark; those files honour it.
 *
 * ⚠️ AND HE DOES NOT BECOME A REAL ACCOUNT LATER. Athi: *"never migrate offline to on-line — the bridge id may be
 * different and it will be chaos"*, softened to *"if there are opportunity and if we foresee no issues then we can
 * allow, but not now"*, with the shape already settled: *"debit the older one and credit the new one."* A transfer
 * entry between two ids that both keep existing — which having minted a real id is what makes possible.
 *
 * OWNS  minting a local (never-registered) party and the one add-customer sequence (addCustomer, by phone first — R7)
 * CALLED BY  routes/crm.js · routes/relationships.js · lib/move-in.js · routes/suppliers
 * FLOW  addCustomer → customerByPhone() [exists] → mint() → customer_list row → contact → party number
 * // CARD 11-crm-and-marketing/local-identity
 */
'use strict';
const { shopCountrySql } = require('./country-setup'); /* GOV-AU1 #164 · STD2: the owning shop's country, one fragment */
const genBridge = require('./bridgeid').generateBridgeId;
const handle = require('./handle');
const schema = require('./schema');
const log = require('./logger');
const { boundRead } = require('./bound-read'); /* SEC-198: the identities read runs under its own id's binding */

/** OPS-41 / K-DB: the entity_kind a minted party gets — 'local' once b769 lets identities_entity_kind_chk accept it; before Athi
 *  runs b769, 'supplier' (what every mint wrote until now) and one log line, so a mint never fails on the constraint. */
async function mintKind(query) {
  try {
    if (await schema.checkAllows('identities_entity_kind_chk', 'local', query)) return 'local';
  } catch (e) {
    log.fellBack('local-identity: the entity_kind check was not read — minting as supplier', e);
    return 'supplier';
  }
  log.warn('local-identity: b769 not run yet — minting entity_kind supplier, not local');
  return 'supplier';
}

/** the refusal ({ status: 400, error }) for a name that is empty, too long or an email in the wrong field; null when it is fine */
function nameRefusal(clean) {
  if (!clean) return { status: 400, error: { error: 'Invalid', message: 'Give the supplier a name' } };
  if (clean.length > 120) return { status: 400, error: { error: 'Invalid', message: 'That name is too long' } };
  /* ⚠️ A NAME THAT IS ACTUALLY AN IDENTIFIER is almost always the wrong field. Someone pastes a real business's
     email into "name" and silently gets a private lookalike: it says added, then the catalogue never loads and
     orders cannot be sent, with nothing anywhere explaining why. */
  if (clean.indexOf('@') >= 0) return { status: 400, error: { error: 'Invalid', message: 'That looks like an email. Add them as a ChitBridge business, or type their name instead.' } };
  return null;
}

/** the highest minted number a `SELECT user_id ... LIMIT 1` answer holds (0 when none) */
const topNumberOf = (top) => (top.rows[0] ? (handle.mintedParts(top.rows[0].user_id) || {}).n || 0 : 0);

/** a name as typed, trimmed with inner spaces folded to one (case kept) */
function tidyName(name) {
  return String(name == null ? '' : name)
    .trim()
    .replace(/\s+/g, ' ');
}
/** the owner's own handle (deps.ownerHandle, else its user_id or bridge_id read once): what the minted ids hang from */
async function ownerHandleOf(query, owner, options) {
  if (options.ownerHandle) return options.ownerHandle;
  const me = await boundRead(query, owner, `SELECT user_id, bridge_id FROM identities WHERE identity_id = $1`, [owner]);
  return (me.rows[0] && (me.rows[0].user_id || me.rows[0].bridge_id)) || '';
}
/** the entity this owner already minted under `prefix` with this name (same shop twice = same row), or undefined */
async function sameNameRow(query, owner, prefix, clean) {
  const found = await query(
    `SELECT identity_id, bridge_id, display_name, user_id FROM identities
      WHERE parent_entity_id = $1 AND user_id LIKE $2 AND lower(btrim(display_name)) = $3
      LIMIT 1`,
    [owner, prefix + '%', fold(clean)]
  );
  return found.rows[0];
}

/**
 * ⭐⭐ FIND OR MINT. Recording a fourth purchase from "Corner Hardware" must land on the SAME id, or the spend
 * figure splits across rows nobody adds up — the same reason lib/supply-store.ensure() exists for supply items.
 *
 * ⚠️ IT LOOKS FIRST *AND* LEANS ON THE UNIQUE INDEX, deliberately. The SELECT answers the ordinary case; the index
 * is the only thing that stops two tills recording the same purchase at the same instant from minting two
 * suppliers, because both would pass a check-then-insert.
 *
 * @param owner      the minting entity's identity_id
 * @param ownerHandle its user_id — or its bridge_id, for an entity registered before user_ids existed
 * @returns {{identity_id, bridge_id, display_name, user_id, created}} or {{error, status}}
 */
async function mint(owner, name, deps) {
  const options = deps || {};
  const query = options.query || require('../db').query;
  const clean = tidyName(name);
  const refused = nameRefusal(clean);
  if (refused) return refused;
  const kind = options.kind || 'sup';

  /* the owner's own handle — the minted id hangs from it, and it is what makes the id specific to this business */
  const ownerHandle = await ownerHandleOf(query, owner, options);
  const prefix = handle.mintedPrefix(ownerHandle, kind);

  /**
   * ⭐⭐ THE SAME SHOP TWICE MUST BE THE SAME ROW — matched on the NAME, because the handle is now a number and
   * can no longer answer this. Recording a fourth purchase from "Corner Hardware" has to land on the id the first
   * three did, or the spend figure splits across rows nobody adds up and nothing on screen says so.
   * ⚠️ Scoped by the KIND prefix as well as the parent, or a customer and a supplier who share a name — a shop
   * that both buys from and sells to the same trader, which is ordinary — would collapse into one record.
   */
  const found = await sameNameRow(query, owner, prefix, clean);
  if (found) return Object.assign({ created: false }, found);

  /**
   * ⭐ THE NEXT NUMBER IS AN ORDINAL, NOT A COUNT — max + 1, never rows + 1. With 0001 and 0003 present the next
   * is 0004; a count would hand out 0003 again and attach a new supplier to a removed one's purchase history.
   * ⚠️ Two writers can read the same max. That is what the retry below is for — the unique index on lower(user_id)
   * is the authority, and losing the race is a normal outcome, not an error.
   */
  return allocateMinted(query, options.savepoint, { owner, prefix, clean, ownerHandle, kind });
}

/** inserts the next free number under the owner, retrying a lost race up to 5 times (see the notes in mint) */
async function allocateMinted(query, savepoint, at) {
  const { owner, prefix, clean, ownerHandle, kind } = at;
  for (let attempt = 0; attempt < 5; attempt++) {
    /* ⚠️ LENGTH FIRST. The number is zero-padded to four, so plain text ordering is right up to 9999 and wrong
       the moment it widens — '10000' sorts before '9999' and the counter would silently restart. */
    const top = await query(
      `SELECT user_id FROM identities WHERE user_id LIKE $1
        ORDER BY length(user_id) DESC, user_id DESC LIMIT 1`,
      [prefix + '%']
    );
    const last = topNumberOf(top);
    const nextHandle = handle.minted(ownerHandle, kind, last + 1 + attempt);
    if (nextHandle.error) return { status: 400, error: { error: 'Invalid', message: nextHandle.error } };
    try {
      /* ⭐ THE EXISTING PATH, with nothing special about it: identity_type 'entity', active, its own bridge id.
         ⚠️ No email and no password — there is no account to sign in to, and giving it either would create one. */
      const made = await insertMinted(query, savepoint, [genBridge(), clean, nextHandle.handle, owner, await mintKind(query)]);
      return Object.assign({ created: true }, made.rows[0]);
    } catch (e) {
      if (!(e && e.code === '23505')) throw e;
      /* ⚠️ TWO CONSTRAINTS CAN RAISE THIS, and they mean opposite things. The NAME index means the other writer
         already created this very supplier — their row is the answer. The HANDLE index means they merely took the
         number we wanted — try the next one. Telling them apart matters: retrying a name clash would loop, and
         returning someone else's row on a number clash would return the wrong supplier entirely. */
      const twin = await sameNameRow(query, owner, prefix, clean);
      if (twin) return Object.assign({ created: false }, twin);
    }
  }
  return { status: 409, error: { error: 'Busy', message: 'Could not allocate an ID for ' + clean + '. Try once more.' } };
}

/**
 * insertMinted(query, savepoint, params) → the INSERT of a new minted entity. CRM-226: inside the CALLER'S transaction a 23505 aborts the whole transaction ("current transaction
 * is aborted" on the retry's next read, a 500). With `savepoint` the INSERT sits in a plain SAVEPOINT that is rolled back on ANY error and the error is rethrown unchanged — so mint's
 * retry loop can still read the error code (db.trySavepoint swallows it and cannot carry it). Only for a transaction handle: on the autocommit pool a SAVEPOINT has no transaction to live in.
 */
async function insertMinted(query, savepoint, params) {
  if (savepoint) await query('SAVEPOINT mint_insert');
  try {
    const inserted = await query(
      `INSERT INTO identities (bridge_id, display_name, user_id, identity_type, parent_entity_id, status, created_by, entity_kind, country)
         VALUES ($1, $2, $3, 'entity', $4, 'active', $4, $5, ${shopCountrySql(4)})
         RETURNING identity_id, bridge_id, display_name, user_id`,
      params
    );
    if (savepoint) await query('RELEASE SAVEPOINT mint_insert');
    return inserted;
  } catch (e) {
    if (savepoint) await query('ROLLBACK TO SAVEPOINT mint_insert');
    throw e;
  }
}

/** decides each wanted name: already minted (its row), a repeat of an earlier name (sameAs), a refused handle (error) or a new number; → { seen: key→row, fresh: rows to insert } */
function planFresh(want, have, ownerHandle, kind, last) {
  const seen = new Map(),
    fresh = [];
  for (const row of want) {
    const key = fold(row.clean);
    if (have.has(key)) {
      Object.assign(row, { created: false }, have.get(key));
      continue;
    }
    if (seen.has(key)) {
      row.sameAs = key;
      continue;
    }
    const next = handle.minted(ownerHandle, kind, ++last);
    if (next.error) {
      row.error = next.error;
      continue;
    }
    row.user_id = next.handle;
    row.bridge_id = genBridge();
    row.display_name = row.clean;
    row.created = true;
    seen.set(key, row);
    fresh.push(row);
  }
  return { seen, fresh };
}

/** ONE multi-row insert of the fresh rows; stamps each with its identity_id. A clash on a number answers { busy: <409 answer> } for the whole call */
async function insertFreshMinted(query, owner, fresh) {
  let insertedRows;
  try {
    /* the same columns and constants as mint(): identity_type 'entity', active, its own bridge id, no email and no password */
    insertedRows = await query(
      `INSERT INTO identities (bridge_id, display_name, user_id, identity_type, parent_entity_id, status, created_by, entity_kind, country)
       SELECT v.b, v.n, v.u, 'entity', $1, 'active', $1, $5, ${shopCountrySql(1)} FROM unnest($2::text[], $3::text[], $4::text[]) AS v(b, n, u)
       RETURNING identity_id, bridge_id, display_name, user_id`,
      [owner, fresh.map((item) => item.bridge_id), fresh.map((item) => item.display_name), fresh.map((item) => item.user_id), await mintKind(query)]
    );
  } catch (e) {
    if (!(e && e.code === '23505')) throw e;
    return { busy: { status: 409, error: { error: 'Busy', message: 'Could not allocate IDs for the list. Try once more.' } } };
  }
  const byHandle = new Map(insertedRows.rows.map((item) => [String(item.user_id).toLowerCase(), item]));
  fresh.forEach((item) => {
    const got = byHandle.get(item.user_id.toLowerCase());
    if (got) item.identity_id = got.identity_id;
  });
  return {};
}

/** one name of a list: { clean } when usable, else { error: <why, in words> } (empty, over-long or email-shaped) */
function cleanOrError(item) {
  const clean = tidyName(item);
  if (!clean) return { error: 'Give them a name' };
  if (clean.length > 120) return { error: 'That name is too long' };
  if (clean.indexOf('@') >= 0) return { error: 'That looks like an email. Add them as a ChitBridge business, or type their name instead.' };
  return { clean };
}

/** a minted row as the caller reads it */
const pick = (row) => ({ created: !!row.created, identity_id: row.identity_id, bridge_id: row.bridge_id, display_name: row.display_name, user_id: row.user_id });
/** the answer for names[i]: its error, or the row it minted (a repeat of an earlier name answers that row, not created) */
function answerOf(item, seen) {
  if (item.error) return { error: item.error };
  return item.sameAs ? Object.assign(pick(seen.get(item.sameAs)), { created: false }) : pick(item);
}

/**
 * mintMany(owner, names, deps) → { rows } — mint() for a LIST (L3: a CSV of leads), the SAME rules in FOUR statements, never one per name:
 * the owner's handle · the names already minted under this kind · the top number · ONE multi-row insert. rows[i] answers names[i]:
 *   { created, identity_id, bridge_id, display_name, user_id }  or  { error: <why, in words> }  (an empty, over-long or email-shaped name)
 * The same name twice in the list is ONE row (the second finds the first — mint's "same shop twice" rule). ⚠️ A handle clash (two writers took
 * the same numbers) is answered { status: 409, error } for the WHOLE call, not retried: the caller holds a transaction, so the retry is theirs.
 */
async function mintMany(owner, names, deps) {
  const options = deps || {};
  const query = options.query || require('../db').query;
  const kind = options.kind || 'sup';
  const rows = (names || []).map(cleanOrError);
  const ownerHandle = await ownerHandleOf(query, owner, options);
  const prefix = handle.mintedPrefix(ownerHandle, kind);
  const want = rows.filter((item) => item.clean);
  if (!want.length) return { rows };
  const found = await query(
    `SELECT identity_id, bridge_id, display_name, user_id FROM identities
      WHERE parent_entity_id = $1 AND user_id LIKE $2 AND lower(btrim(display_name)) = ANY($3::text[])`,
    [owner, prefix + '%', want.map((item) => fold(item.clean))]
  );
  const have = new Map(found.rows.map((item) => [fold(item.display_name), item]));
  const top = await query(`SELECT user_id FROM identities WHERE user_id LIKE $1 ORDER BY length(user_id) DESC, user_id DESC LIMIT 1`, [prefix + '%']);
  const last = topNumberOf(top);
  const { seen, fresh } = planFresh(want, have, ownerHandle, kind, last);
  if (fresh.length) {
    const inserted = await insertFreshMinted(query, owner, fresh);
    if (inserted.busy) return inserted.busy;
  }
  return { rows: rows.map((item) => answerOf(item, seen)) };
}

/** the lookup key for "same supplier, typed differently" — must fold exactly as the b218 index does */
function fold(name) {
  return tidyName(name).toLowerCase();
}

/** ⭐ the one question a screen asks: can I call them, or only write down what I bought? */
function onRail(row) {
  return !!row && !handle.isMinted(row.user_id);
}

/**
 * ⭐⭐ THE SAME QUESTION, ASKED IN SQL, for a read that answers it for a whole list (the counter's snapshot) and for the
 * gate that checks the counter's answer (routes/chits.js, the till key). A party who can RECEIVE a chit: an active
 * business entity — never a minted local record (`~` handle, above), never a storefront shopper (an OTP buyer, or the
 * lightweight 'shopper' entity a network order creates), who has no Intake to accept or dispute anything in.
 * `a` is the alias of the identities row. (The two-sided counter bill, 2026-10-01.)
 */
function onRailSql(a) {
  return (
    `(${a}.identity_type = 'entity' AND ${a}.status = 'active' AND COALESCE(${a}.user_id, '') NOT LIKE '~%'` +
    ` AND COALESCE(${a}.entity_kind::text, '') <> 'shopper')`
  );
}

/**
 * ⭐⭐ THE ONE "MAY THIS PARTY TRADE WITH ME?" — onRail + population, in one place (CB CRM, BRIDGE.md §2).
 * The test was split three ways (tillMaySend, till.js's snapshot, the add routes); each now asks here. The SQL is
 * lib/istest's (b249's rule, held to the migration by tests/may-trade.test.cjs) — this wraps it, never copies it.
 *   mayTrade(owner, party, db?) → { ok: true } | { ok: false, why, say }
 *   why: 'local' · 'inactive' · 'shopper' · 'other_population' · 'unknown'   say: the sentence a person reads
 * mayTradeSql(a, me) is the same question for a whole list (a = the other party's identities alias, me = this shop's id).
 */
/**
 * verdict(row) — the words for one party's answer. `row` carries what the SQL above says about them: on_rail, same_world,
 * user_id, status, display_name (+ theirs / mine, the two sandboxes, for the sentence). Pure: the single-party question
 * (istest.mayTrade) and a whole list (the CRM's read) both read their rows through here, so the reasons never drift.
 */
function verdict(row) {
  if (!row) return { ok: false, why: 'unknown', say: 'not found on ChitBridge' };
  const name = row.display_name || 'This business';
  if (!row.on_rail) {
    if (handle.isMinted(row.user_id)) return { ok: false, why: 'local', say: name + ' is not on ChitBridge' };
    if (String(row.status || '') !== 'active') return { ok: false, why: 'inactive', say: name + ' is no longer active on ChitBridge' };
    return { ok: false, why: 'shopper', say: name + ' cannot receive chits on ChitBridge' };
  }
  if (!row.same_world) return { ok: false, why: 'other_population', say: name + ' is in the ' + row.theirs + ' sandbox and this shop is in ' + row.mine };
  return { ok: true };
}
async function mayTrade(owner, party, db) {
  const v = await require('./istest').mayTrade(owner, party, db);
  return v && v.ok ? { ok: true } : { ok: false, why: (v && v.code) || 'unknown', say: v && v.why };
}
function mayTradeSql(a, me) {
  return require('./istest').mayTradeSql(a, me);
}

/**
 * phoneOf(raw) → { phone } (null when none was given) · { bad: true } — ⭐ THE ONE PHONE CHECK for a party (CRM-MINT1, 14 Oct).
 * It is the reward engine's own holderOf (≥ 8 digits, + kept), so the phone a customer is added with is the same key their
 * points sit under. The manual add kept its own 6–20 check and the import its own; a number one door accepted another refused.
 */
function phoneOf(raw) {
  if (!String(raw == null ? '' : raw).trim()) return { phone: null };
  const h = require('./rewards').holderOf({ phone: raw });
  return h && h.scheme === 'phone' ? { phone: h.value } : { bad: true };
}

/** R7: the customer on this shop's list whose phone or sign-in contact is this number (same last 9 digits) → { identity_id, display_name, user_id } | null
 *  ⭐ CRM-248: a DELETED customer (lib/party-live) is not a match — their number adds a new customer instead of answering "already on your list as <the deleted one>". */
async function customerByPhone(conn, owner, phone) {
  const { phoneMatchKey, phoneTailSql } = require('./stores'),
    key = phoneMatchKey(phone);
  if (!key) return null;
  const found = await conn.query(
    `SELECT i.identity_id, i.display_name, i.user_id FROM customer_list cl JOIN identities i ON i.identity_id = cl.customer_identity_id
                            WHERE cl.owner_entity_id = $1 AND ${require('./party-live').liveSql('cl')} AND $2 IN (${phoneTailSql('i.phone')}, ${phoneTailSql('i.otp_contact')}) ORDER BY i.created_at LIMIT 1`,
    [owner, key]
  );
  return found.rows[0] || null;
}

/** the sentence for an add that found the customer already there — by phone it names who has the number; `byName` is the caller's own words for a name match */
function existsWords(added, byName) {
  return added.by === 'phone' ? 'That phone number is already on your list as ' + added.local.display_name + '.' : byName;
}

/**
 * ── ⭐⭐ addCustomer(h, owner, c) — A LOCAL CUSTOMER, THE ONE WAY (CRM-MINT1, 14 Oct) ─────────────────────────────────────
 * The add-customer sequence was copied four times (CRM lead · walk-in → party · Relationships "+ customer" · the move-in import):
 * mint (kind 'cus') · the contact · the customer_list row · the party number. Here once, on the CALLER'S transaction (h = the
 * withEntity handle), so a refusal anywhere leaves nothing behind.
 *   c = { name, phone?, gstin?, email?, via: 'manual' | 'lead' | 'import' (the move-in — b227/b297 allow no 'move_in'), number?: false to leave numbering to a later PF.patch }
 *   phone must already have passed phoneOf.
 * → { local, customer_list_id, party_no } · { refused: { status, error } } (the mint said no) · { exists: true, local } (on the list)
 *   · { local, customer_list_id, party_no, restored: true } (CRM-247: the same NAME was a deleted party — it is back, nothing new was made)
 * ⚠️ the FIRST statement is the shop's mint lock (lib/xact-lock): the caller's handle MUST be a transaction (withEntity). Lock order: party-mint, then the number series (ensureNo), then the
 *    points holders (reward-store.lockOn, walk-ins) — nothing takes them the other way round; the b782 merge lock (party-fields.checkMergeTarget) is never held with a mint.
 * ⚠️ the contact is written only for a row NEW to the list, and only into empty slots (COALESCE) — never over what is there.
 */
async function addCustomer(db, owner, fields) {
  await takeMintLock(db, owner); /* CRM-226/230/231: before the first read, so five adds of one phone or one name take turns */
  const same = await customerByPhone(db, owner, fields.phone);
  if (same) return { exists: true, local: same, by: 'phone' }; /* R7: one phone is one customer — dues, points and consent stay on the one record */
  const local = await mint(owner, fields.name, { query: db.query.bind(db), kind: 'cus', savepoint: true });
  if (local.error) return { refused: local };
  const listInsert = await db.query(
    `INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, added_via, txn_count, last_txn_at)
     VALUES ($1, $2, 'entity', $3, 0, NULL) ON CONFLICT (owner_entity_id, customer_identity_id) DO NOTHING RETURNING customer_list_id`,
    [owner, local.identity_id, fields.via || 'manual']
  );
  const isNew = listInsert.rows.length > 0;
  /* CRM-247: the name was already on the list: if that row was DELETED the same party comes back (a phone-only match was a new party above); a live one stays "exists" */
  if (!isNew && !(await require('./party-restore').restore(db, owner, local.identity_id))) return { exists: true, local };
  const email_kept = isNew ? await writeContact(db, owner, local, fields) : true;
  const party_no = fields.number === false ? null : await numberOf(db, owner, local.identity_id);
  const customer_list_id = isNew ? listInsert.rows[0].customer_list_id : await listRowId(db, owner, local.identity_id);
  return Object.assign({ local, customer_list_id, party_no, email_unsaved: !email_kept }, isNew ? {} : { restored: true });
}

/** the key every mint of a shop takes first (lib/xact-lock, the ONE seam): ids come from the owner's handle prefix, so one key per owner is enough */
const MINT_LOCK = 'party-mint';
/** hold the shop's mint lock until the caller's transaction ends — the caller MUST hold a transaction (an autocommit query would release it at once) */
const takeMintLock = (conn, owner) => require('./xact-lock').lockKeys(conn, owner, [MINT_LOCK]);

/** a NEW customer's contact: phone and tax id into the minted row's empty slots (COALESCE, never over what is there), the e-mail through its one writer → true when the e-mail was kept */
async function writeContact(conn, owner, local, fields) {
  if (fields.phone || fields.gstin)
    await conn.query(`UPDATE identities SET otp_contact = COALESCE(otp_contact, $2), gstn = COALESCE(gstn, $3) WHERE identity_id = $1 AND parent_entity_id = $4`, [
      local.identity_id,
      fields.phone || null,
      fields.gstin || null,
      owner
    ]);
  return keepEmail(conn, owner, local.identity_id, fields.email);
}

/** the party number (given once, kept): before b272 there is no number series — the customer still lands (a savepoint, as every caller did) */
const numberOf = (conn, owner, partyId) => require('../db').trySavepoint(conn, () => require('./party-fields').ensureNo(conn, owner, partyId), null);

/** the list row of a customer already on the list (a restored one) */
async function listRowId(conn, owner, partyId) {
  const found = await conn.query(`SELECT customer_list_id FROM customer_list WHERE owner_entity_id = $1 AND customer_identity_id = $2`, [owner, partyId]);
  return found.rows[0] && found.rows[0].customer_list_id;
}

/**
 * keepEmail(h, owner, partyId, email) → true when the e-mail was kept (or none was given), false when it could NOT be saved because party_contact
 * (b839) is not there yet. A shop's party e-mail is that shop's contact data, not a sign-in: it goes to the ONE writer, lib/party-contact.set, scoped
 * to the shop and not unique, so no address can be "held" by another account and nothing here varies with who else uses it (SEC-130).
 */
async function keepEmail(conn, owner, partyId, email) {
  if (!email) return true;
  return require('./party-contact').set(conn, owner, partyId, String(email).trim().toLowerCase());
}

module.exports = { mint, mintMany, takeMintLock, MINT_LOCK, mintKind, fold, onRail, onRailSql, mayTrade, mayTradeSql, verdict, phoneOf, addCustomer, keepEmail, existsWords };
