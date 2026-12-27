'use strict';
// lib/amend.js — line-level corrections, and THE LIVE SET (b138).
// OWNS  the amendment record of a line (chit_line_amendment) and the ONE definition of what a line reads as now: liveSet / liveLines
// FLOW  route /amend → clean(edits) (shape, 400 in words) → record() appends amendments → liveSet(lines, amendments) for every reader
// CARD 01-rail-core-the-chit/amend-reprice-costs
// CALLED BY lib/groupsum.js, lib/reprice.js, routes/chits.js, scripts/prove-amend.js, scripts/prove-lot.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// OWNS      line-level corrections as new rows (never a mutation), the live set, and the receipt lock (guard) that refuses a correction disturbing what has gone out
// FLOW      edits → prepare (clean) → guard (what was delivered, one statement) → record (a row per edit) → liveSet / liveLines for every total and view      CARD 01-rail-core-the-chit/amend-reprice-costs
//
// Athi, 2026-08-11: *"just new line item, with all the amendments"* and *"old line deleted and new line is
// nothing — assume if the stock is not available the sku line will become empty."*
//
// ── ⚠️ NOTHING HERE MUTATES A CHIT ──────────────────────────────────────────────────────────────────────────────
// `chit_detail.line_items` keeps what the reader produced, forever. A correction is a NEW row carrying a whole
// replacement line, and the screen shows the old one struck through above it. Both remain true statements about
// different moments — a chit that quietly became right is indistinguishable from one that was always right, and
// only one of those can be defended six weeks into an argument.
//
// ── ⭐ THE LIVE SET IS THE POINT OF THIS FILE ───────────────────────────────────────────────────────────────────
//        live set  =  original lines  −  removed  +  latest replacement per line
// EVERY total, view and sum must compute from it. A forecast built on the original reading tells him to buy what
// the machine misheard. This is not a display concern.
//
// ── ⚠️ REMOVAL IS null, NOT ZERO ────────────────────────────────────────────────────────────────────────────────
// `line: null` says "this is not happening". `quantity: 0` says "zero crates" — a real number that leaks into
// totals. One operation covers amend and remove, so there is no second path to keep honest.
const { waiting } = require('./not-migrated');
const chitCeiling = require('./chit-ceiling'); /* RAIL-205: the widest quantity and price the chit_line columns hold */
const { withEntity, onEntity } = require('../db');
const { round: roundMoney } = require('./money'); /* ⭐ money.round — the one rounder (SPEC-money-one-reader.md): half away from zero, on the decimal value */

const notMigrated = (e) => e && (e.code === '42P01' || e.code === '42703');
/** an input the caller can fix, refused in words: status 400 and a registered code (AMEND_*), so the door answers the sentence itself (API-6 finding, 25 Oct: the sentence never reached the screen) */
const refused = (code, sentence) => Object.assign(new Error(sentence), { status: 400, code });
/** RAIL-148: one sentence for a line_id and a line_index that name two different lines (lib/cost-write.js uses it too) */
const MISMATCH = "line_id and line_index name two different lines; send the line's own id (or its number alone).";
const gone = () => {
  const x = new Error(waiting('Amendments', true, 'Nothing was changed; the chit stays as it is.'));
  x.status = 503;
  return x;
};

/** The fields a replacement line may carry — the same shape chit_detail.line_items uses. */
const LINE_COLUMNS = 'line_id, seq, particulars, quantity, unit, unit_size, price, comment, asked_as, asked_unit, raw_phrase, removed, removed_reason, needs_human, flags'; /* the one column list of a live line: readLines here, routes/chits.js one-shot CTE */
const LINE_FIELDS = ['particulars', 'quantity', 'unit', 'unit_size', 'price', 'comment'];
/* ⚠️ `ambiguity_resolved` IS NOT `misread_by_ai`, and the difference is the whole record. "Misread" says the
   machine got it wrong; this says the machine was RIGHT to refuse — the sender's words genuinely answered to more
   than one catalogue item — and a named person chose between them. Filing a resolution as a misreading would
   blame the reader for the customer's ambiguity, and six weeks later the trail would say the AI erred when it did
   the one correct thing available to it. */
const REASONS = ['misread_by_ai', 'customer_clarified', 'rate_agreed', 'stock_unavailable', 'ambiguity_resolved', 'other'];

/** record()'s default inside step: nothing to do, the prepared list as it is (RAIL-147) */
const sameList = async (_connection, prepared) => prepared;
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** a quantity or price from a line: the number, null when blank (left out), or a 400 naming the field when it is not a number */
function numberField(field, raw) {
  const value = num(raw);
  if (value === undefined) {
    const refusal = new Error('"' + field + '" must be a number'); /* RAIL-133 + Q19: the field is named, the value typed is never echoed (the frozen shape carries no code) */
    refusal.status = 400;
    throw refusal;
  }
  return value;
}
/** the plain fields of a replacement line, in LINE_FIELDS order: numbers checked, text trimmed, blanks left out */
function cleanFields(line) {
  const out = {};
  for (const field of LINE_FIELDS) {
    if (line[field] === undefined) continue;
    if (field === 'quantity' || field === 'price') {
      const value = numberField(field, line[field]);
      if (value !== null) out[field] = value;
      continue;
    }
    const text = String(line[field]).trim();
    if (text) out[field] = text;
  }
  return out;
}
/**
 * ⭐ THE LOT — which consignment this line actually is. GS1 (10) batch · (17) expiry · (21) serial.
 * ⚠️ IT IS ON THE LINE, NOT THE CATALOGUE ITEM, and that is the whole correction. A batch on the product means a
 * new product per lot; a batch on the movement means one product with many consignments, which is what is
 * actually true. gs1.lotOf() decides the shape — one definition, so a lot recorded by a person and a lot read
 * off a delivery note cannot disagree about what a batch is.
 */
function cleanLot(line) {
  return line.lot === undefined ? null : require('./gs1').lotOf(line.lot);
}
/* ⚠️ THE MOMENT TRAVELS TOO. Whitelisting only the ids would have quietly dropped as_of and hash on the one
   path where a PERSON fixed the base — leaving the strongest resolution as the only one that could not say
   what the item was when it was chosen. */
const REF_KEYS = [['item_id', 64], ['sku', 64], ['as_of', 40], ['hash', 64]];
/**
 * ⚠️ `ref` IS HANDLED SEPARATELY BECAUSE THE FIELD LOOP WOULD DESTROY IT. Every other field is coerced with
 * String(), and String({item_id:…}) is "[object Object]" — the correction would save, the line would look
 * amended, and the reference would be a five-word string that matches nothing forever. Exactly the class of
 * silent shape damage clean()'s own comment was written about.
 *
 * ⚠️ AND ONLY THE KNOWN KEYS TRAVEL. A picker posting the whole catalogue row would put a price object,
 * a status and a synonym list inside the reference, where nothing reads them and everything must keep them.
 * null when the reference names no item.
 */
function cleanRef(ref) {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return null;
  const kept = {};
  for (const [key, longest] of REF_KEYS) if (ref[key]) kept[key] = String(ref[key]).slice(0, longest);
  /* Defaulted, not inferred: an amendment that carries a reference got it from a person choosing. */
  kept.how = ['exact', 'synonym', 'contains', 'fuzzy', 'picked', 'human'].includes(ref.how) ? ref.how : 'human';
  return kept.item_id || kept.sku ? kept : null;
}

/**
 * clean(line) — accept only the known shape, coerced.
 *
 * ⚠️ REJECTS A NON-NUMERIC QUANTITY RATHER THAN COERCING IT. Number("2 box") is NaN, which would store as null and
 * read on screen as "no quantity" — the correction would look applied and the line would be worse than before
 * anyone touched it.
 * ⚠️ AND IT DROPS UNKNOWN KEYS. line_items is jsonb, so whatever is handed in is what gets stored — that is
 * precisely how 45 chits on beta ended up with {description, qty, rate}, a shape no downstream reader understands.
 * Rejecting the shape in one place beats tolerating it in four.
 */
function clean(line) {
  if (line === null || line === undefined) return null; // removal
  const out = cleanFields(line);
  const consignment = cleanLot(line);
  if (consignment) out.lot = consignment;
  const ref = cleanRef(line.ref);
  if (ref) out.ref = ref;
  if (!out.particulars) {
    throw refused('AMEND_LINE_NEEDS_ITEM', 'A replacement line needs an item. To remove the line, send line: null.');
  }
  if (out.quantity != null && out.price != null) out.total = roundMoney(out.quantity * out.price);
  return out;
}

/**
 * record(entity_id, chit_id, edits, who) — append corrections.
 *
 * `edits` = [{ line_index, line: {...} | null, reason_code, reason }]
 *
 * ⚠️ seq IS COMPUTED INSIDE THE TRANSACTION, from what is already stored. Taking it from the client would let two
 * taps in a bad-signal market produce two rows claiming to be the same step, and the "latest" would then depend on
 * row order rather than on what happened.
 * `inside(db, prepared)` (RAIL-147, optional) — a caller's own step run INSIDE this transaction, before anything is written and before the
 * delivery lock is asked: it may change the prepared lines in place (lib/cost-write carries a stored price it read under FOR UPDATE on the
 * same connection, so a reprice landing between a read and this write cannot be overwritten) or throw a refusal (nothing is written). It
 * returns the prepared list. A read in a SECOND transaction would be the CAT-238 lost update.
 */
/** withinColumns(line) → the cleaned line, or a 400 CHIT_AMOUNT_TOO_LARGE when its quantity or price is past its column (RAIL-205/191): refused before the transaction, never the 22003 of the write */
function withinColumns(line) {
  if (line) chitCeiling.refuseLine(line);
  return line;
}

/**
 * prepare(edits) — the PURE half of record(): each edit cleaned to the one stored shape, the reason code whitelisted. Exported so a CHANGE ORDER (lib/change-order.js, RAIL-106) validates a
 * proposal with the very function that will apply it on acceptance — one definition of a valid correction.
 */
function prepare(edits) {
  const rows = (Array.isArray(edits) ? edits : [edits]).filter(Boolean);
  if (!rows.length) {
    throw refused('AMEND_NOTHING', 'Nothing to amend');
  }
  return rows.map((item) => {
    const idx = Number(item.line_index);
    if (!Number.isInteger(idx) || idx < 0) {
      throw refused('AMEND_LINE_INDEX', 'line_index must be a line number');
    }
    return {
      idx,
      /* b142: a correction names the LINE, not a position. line_index is still accepted and still stored,
                because every pre-b142 amendment is addressed that way and dropping it would strand them. */
      line_id: item.line_id || null,
      line: withinColumns(clean(item.line === null ? null : item.line)),
      reason_code: REASONS.includes(item.reason_code) ? item.reason_code : 'other',
      reason: require('./books-reason').keep(item.reason, (words, code) => refused(code, words), 'AMEND_REASON_TOO_LONG').text /* ACC-210b: never cut; over the one length refused in words before anything is written */
    };
  });
}

/**
 * guard(db, entity_id, chit_id, prepared) — the RECEIPT LOCK and its three narrower rules, read-only: throws the 409 (LINE_DELIVERED / LINE_UNIT_LOCKED / LINE_BELOW_DELIVERED) when a correction
 * would disturb what has gone out. Exported for the same reason as prepare(): a proposal is checked here when it is made and again where it is applied.
 */
async function guard(db, entity_id, chit_id, prepared) {
  /**
   * ── ⭐ THE RECEIPT LOCK ───────────────────────────────────────────────────────────
   *
   * Athi, 2026-08-14: *"once the receipt is made, then no more amendments. So in the order page should be
   * greyed. We can think about it, how to protect."*
   *
   * ⚠️ THE PROTECTION LIVES HERE, NOT IN THE GREYING. A disabled button hides the action from one screen while
   * the API keeps accepting it — and everything that is not that screen (a connector, a retry, a second tab,
   * the next UI someone writes) walks straight through. The UI greying is the courtesy; this is the rule.
   *
   * ⚠️ PER LINE, NOT PER CHIT — a deliberate choice. Freezing all thirteen lines because two shipped would
   * block correcting the eleven that have not, and a chit is line-level work. So a line with ANY delivery
   * against it is settled; its neighbours stay amendable.
   *
   * ⚠️ AND IT REFUSES A REMOVAL TOO. You cannot un-order something that has already been handed over. Where
   * the delivered figure itself is wrong, b144 takes a NEGATIVE correcting entry — the record gains a
   * correction rather than losing the original, which is the same discipline as an amendment.
   *
   * ONE statement for every edit in the batch: at ~250ms per statement on the cloud link, a per-line check
   * would cost more than the write it guards.
   */
  await resolveLineIds(db, entity_id, chit_id, prepared); // RAIL-175: an edit that names a position only is judged against the line that position holds
  const ids = prepared.map((item) => item.line_id).filter(Boolean);
  if (!ids.length) return;
  const byId = new Map((await deliveredAgainst(db, entity_id, chit_id, ids)).rows.map((item) => [item.line_id, item]));
  for (const edit of prepared) {
    const current = edit.line_id ? byId.get(edit.line_id) : null;
    if (current && (Number(current.delivered) || 0) > 0) refuseDisturbingDelivered(current, edit); // nothing has gone out → amend freely
  }
}

/** the line_items the chit was SENT with (the frozen payload; positions never move), [] when the chit has none */
async function frozenItems(db, entity_id, chit_id) {
  const frozen = await db.query('SELECT line_items FROM chit_detail WHERE entity_id = $1 AND chit_id = $2 LIMIT 1', [entity_id, chit_id]);
  return (frozen.rows[0] && frozen.rows[0].line_items) || [];
}

/**
 * resolveLineIds(db, entity_id, chit_id, prepared) — RAIL-175: an edit that names a line by line_index alone takes the line_id the frozen payload holds at that position, IN PLACE, so the receipt lock
 * (deliveredAgainst asks by line_id), the live row (writeLine) and the audit row all see the same line. Without it a delivered line could be removed by number: no lock, no live-row write, yet an
 * audit row that lib/groupsum replays. A position the payload holds no id for (a chit sent before line ids existed, a position past the end) stays unresolved: no id means nothing can have been
 * delivered against it, so there is nothing to guard. No edit without a line_id, no read.
 */
async function resolveLineIds(db, entity_id, chit_id, prepared) {
  if (prepared.every((item) => item.line_id)) return;
  const items = await frozenItems(db, entity_id, chit_id);
  for (const item of prepared) {
    const named = !item.line_id && items[item.idx] && items[item.idx].line_id;
    if (named) item.line_id = String(named);
  }
}

/**
 * deliveredAgainst(db, entity_id, chit_id, ids) — the ONE statement that reads what has gone out against each of the edited lines ({ rows: [{ line_id, particulars, ordered_unit, delivered }] }).
 * An environment that has not run b144 yet has no deliveries, so it answers no rows instead of failing.
 */
async function deliveredAgainst(db, entity_id, chit_id, ids) {
  try {
    /**
     * ⚠️ ONE DEFINITION OF "DELIVERED", NOT A COPY OF IT.
     *
     * This began as an inline sum here — signed, `deliver` only, in the line's own unit. Then the worklist
     * needed the same figure, and two hand-written copies of one rule is how two screens start disagreeing
     * about how much is owed. b153's `chit_line_delivered_qty()` is now the single definition and both
     * callers ask it. It also fixes what the inline copy got right by accident and b152's function got
     * wrong: only MY OWN claim counts, never the counterparty's.
     */
    return await db.query(
      `SELECT l.line_id, l.particulars, l.unit AS ordered_unit,
              chit_line_delivered_qty(l.chit_id, l.line_id) AS delivered
         FROM chit_line l
        WHERE l.entity_id = $1 AND l.chit_id = $2 AND l.line_id = ANY($3::uuid[])`,
      [entity_id, chit_id, ids]
    );
  } catch (e) {
    /* Pre-b144 there are no deliveries, so there is nothing to guard. An un-migrated environment must not
       start refusing corrections it has always accepted. */
    if (!notMigrated(e)) throw e;
    return { rows: [] };
  }
}

/** the 409 a refused correction throws: a registered LINE_* code and a sentence that names the line and what went out */
function lineLocked(code, message) {
  return Object.assign(new Error(message), { status: 409, code });
}

const unitKey = (unit) =>
  String(unit == null ? '' : unit)
    .trim()
    .toLowerCase();

/** rule 3: a delivered line may not be removed — what has gone out stays on the order */
function refuseRemoval(edit, said) {
  if (edit.line !== null) return;
  throw lineLocked(
    'LINE_DELIVERED',
    said.name +
      ' cannot be removed — ' +
      said.outQty +
      ' has already been delivered against it. ' +
      'Record a negative delivery instead, which keeps both the original and the correction on the record.'
  );
}
/**
 * ⚠️ AN OMITTED UNIT IS A CHANGE TO NULL, NOT "LEAVE IT ALONE" — and reading it as the latter was a
 * live bypass of this whole guard, found by the e2e suite an hour after the guard was written.
 *
 * An amendment stores a full REPLACEMENT line, so a payload without `unit` writes NULL over "kg". Every
 * existing kg delivery then belongs to a different unit than the line, `delivered` computes as 0, and
 * the below-delivered rule below waves through a reduction it exists to refuse. The screen never does
 * this — amendSave copies the whole live line — but the API accepted it from anything else, which is
 * precisely the class of hole that only shows up when something other than the screen calls in.
 */
function refuseUnitChange(current, edit, said) {
  const newUnit = edit.line.unit === undefined ? '' : edit.line.unit;
  if (unitKey(newUnit) === unitKey(current.ordered_unit)) return;
  throw lineLocked(
    'LINE_UNIT_LOCKED',
    'The unit of ' +
      said.name +
      ' cannot be changed from ' +
      (current.ordered_unit || '—') +
      ' to ' +
      (String(newUnit).trim() || 'nothing') +
      ' — ' +
      said.outQty +
      ' has already been delivered in ' +
      'the original unit, and changing it would leave that delivery counting against nothing. Send the ' +
      'unit unchanged with the correction.'
  );
}
/**
 * ⚠️ AN OMITTED QUANTITY IS A CHANGE TO NULL TOO (RAIL-174) — the same bypass as the unit, one field over. writeLine stores the whole
 * replacement line, so a payload without `quantity` writes NULL over the ordered figure and the line reads as "no quantity" under goods
 * that already left. REFUSED rather than carried from the stored line: a carry would put a figure on the record that the sender never
 * wrote, and hidden state is what an amendment is not allowed to have. The sender says the quantity (the screen always does).
 */
function refuseQuantityBelow(edit, said, delivered) {
  if (edit.line.quantity === undefined || edit.line.quantity === null) {
    throw lineLocked(
      'LINE_BELOW_DELIVERED',
      said.name + ' needs its quantity in the correction — ' + said.outQty + ' has already been delivered, and a correction without a quantity would erase the ordered figure. Send the quantity (at least ' + delivered + ') with it.'
    );
  }
  if (Number(edit.line.quantity) >= delivered) return;
  throw lineLocked(
    'LINE_BELOW_DELIVERED',
    said.name +
      ' cannot be reduced to ' +
      edit.line.quantity +
      ' — ' +
      said.outQty +
      ' has already been delivered. To send some back, record a negative delivery; that keeps both the ' +
      'original and the return on the record.'
  );
}
/**
 * refuseDisturbingDelivered(current, edit) — `current` is a line with something delivered against it; throws when `edit` would disturb that.
 *
 * ── ⭐ PARTIAL DELIVERY STAYS AMENDABLE ─────────────────────────────────────────────────────
 *
 * Athi, 2026-08-14: *"partial delivery can be amendable, that is what makes it interesting."* Author's
 * decision, and it replaces the rule he set on 2026-08-13 (*"once the receipt is made, then no more
 * amendments"*), which I implemented as "any delivery at all locks the line".
 *
 * ⚠️ THIS IS A RELAXATION OF A SHIPPED GUARD, MADE ON THE AUTHOR'S EXPLICIT INSTRUCTION, AND IT IS
 * FLAGGED RATHER THAN DONE QUIETLY. The old rule was too early: 40 of 100 delivered froze the 60 still
 * owed, which is precisely the part someone legitimately needs to change. The receipt — settlement — is
 * the right lock, and "a delivery happened" was only ever a proxy for it.
 *
 * ⚠️ SO IT IS REPLACED BY THREE NARROWER RULES, NOT BY NOTHING. Net, these refuse things the old blanket
 * lock also refused, and permit only the case he named:
 *
 *   1. QUANTITY MAY NOT FALL BELOW WHAT HAS GONE OUT. Amending 100 down to 20 when 40 was delivered is
 *      not an amendment, it is a return — it needs a negative event so both the original and the
 *      correction stay on the record. Without this rule, "amendable" is a quiet way to make delivered
 *      goods disappear from the arithmetic, which is the worst thing an order document can do.
 *   2. THE UNIT MAY NOT CHANGE ONCE ANYTHING IS DELIVERED. This one is created by the mixed-unit fix
 *      itself: change a line from kg to piece and every existing kg delivery becomes off-unit, so
 *      `delivered` silently drops to zero and the line reopens fully. A hazard that did not exist this
 *      morning, closed the same day it was introduced.
 *   3. A DELIVERED LINE MAY NOT BE REMOVED. Unchanged from the old rule. You cannot un-order something
 *      that has already been handed over.
 */
function refuseDisturbingDelivered(current, edit) {
  const delivered = Number(current.delivered) || 0;
  const said = {
    name: current.particulars ? '“' + current.particulars + '”' : 'this line',
    outQty: delivered + (current.ordered_unit ? ' ' + current.ordered_unit : '')
  };
  refuseRemoval(edit, said);
  refuseUnitChange(current, edit, said);
  refuseQuantityBelow(edit, said, delivered);
}

/**
 * refuseMismatch(db, entity_id, chit_id, prepared) — RAIL-148, for EVERY caller: an edit that gives both keys must give the same line. The live row is written by line_id and the audit row
 * by line_index, so a pair naming two lines would change line A and record line B. A 400; read-only; an edit with no line_id, or a position the frozen payload has no id for, is not judged.
 */
async function refuseMismatch(db, entity_id, chit_id, prepared) {
  if (!prepared.some((item) => item.line_id)) return;
  const items = await frozenItems(db, entity_id, chit_id);
  for (const item of prepared) {
    const named = item.line_id && items[item.idx] && items[item.idx].line_id;
    if (named && String(named) !== String(item.line_id)) throw refused('AMEND_LINE_INDEX', MISMATCH);
  }
}

/** one amendment row per prepared edit (its seq one past the latest stored for that line), each followed by its live row; the rows as stored */
async function appendEach(db, entity_id, chit_id, prepared, actor) {
  const out = [];
  for (const edit of prepared) {
    const inserted = await db.query(
      `INSERT INTO chit_line_amendment (chit_id, entity_id, line_index, line_id, seq, line, reason_code, reason, actor_id, actor_name)
           SELECT $1,$2,$3,$4::uuid,
                  COALESCE((SELECT MAX(seq) FROM chit_line_amendment
                             WHERE entity_id=$2 AND chit_id=$1 AND line_index=$3), 0) + 1,
                  $5::jsonb,$6,$7,$8,$9
           RETURNING amendment_id, line_index, line_id, seq, line, reason_code, reason, actor_name, created_at`,
      [
        chit_id,
        entity_id,
        edit.idx,
        edit.line_id,
        edit.line === null ? null : JSON.stringify(edit.line),
        edit.reason_code,
        edit.reason,
        actor.actor_id || null,
        actor.actor_name || null
      ]
    );
    out.push(inserted.rows[0]);
    /* ⚠️ THE LIVE ROW FOLLOWS, IN THE SAME TRANSACTION. Audit and state land together or not at all — a
       correction that logged but did not apply would read as done and change nothing. Silent no-op before
       b142, which is correct: with no chit_line there is no live row to move, and liveSet() still computes
       the same answer by replaying the audit over the frozen payload. */
    await writeLine(db, entity_id, chit_id, edit.line_id, edit.line, edit.reason_code);
  }
  return out;
}

/** record(…): one amendment row per edit, the live row moved with it, in one transaction (givenDb: the caller's own, joined) */
async function record(entity_id, chit_id, edits, actor = {}, inside = sameList, givenDb = null) {
  const cleaned = prepare(edits);
  try {
    return await onEntity(entity_id, givenDb, async (db) => { /* LV-04: a caller's own transaction (the accept of a round) is joined, never a second one */
      if (!actor.agreedBefore) await require('./rail-status').refuseClosed(db, entity_id, chit_id, 'changed'); /* ORD-107: asked once for amend, reprice and an agreed round; agreedBefore = the other side's confirmation of an acceptance already given */
      const prepared = await inside(db, cleaned); /* RAIL-147: the caller's inside-the-transaction step first (the doc above: the cost carry under FOR UPDATE), then the receipt lock */
      await refuseMismatch(db, entity_id, chit_id, prepared);
      await guard(db, entity_id, chit_id, prepared);
      return { amendments: await appendEach(db, entity_id, chit_id, prepared, actor) };
    });
  } catch (e) {
    if (e.status) throw e;
    if (notMigrated(e)) throw gone();
    throw e;
  }
}

/**
 * ⭐ readLines(entity_id, chit_id) — the LIVE lines, as rows (b142).
 *
 * ⚠️ RETURNS null WHEN b142 IS NOT APPLIED, and that is the contract: callers fall back to replaying amendments
 * over `chit_detail.line_items`. The same answer, computed two ways, so the feature works on both sides of the
 * migration and neither path is a special case that only runs once.
 *
 * ⚠️ ORDERED BY seq, THEN line_id. Two lines sharing a seq would otherwise come back in whatever order the planner
 * chose — "the one you selected comes as the last record", in a new coat.
 */
async function readLines(entity_id, chit_id, givenDb, _rows) {
  if (_rows) return _shapeLines(_rows);
  try {
    const result = await onEntity(entity_id, givenDb, (db) =>
      db.query(
        `SELECT ${LINE_COLUMNS}
         FROM chit_line WHERE entity_id = $1 AND chit_id = $2 ORDER BY seq, line_id`,
        [entity_id, chit_id]
      )
    );
    return _shapeLines(result.rows);
  } catch (e) {
    if (notMigrated(e)) return null;
    throw e;
  }
}

/** a stored numeric column as a number, null when it holds none */
const numberOrNull = (value) => (value === null || value === undefined ? null : Number(value));
/**
 * ⚠️ EXTRACTED SO THE PRE-FETCHED PATH CANNOT DRIFT FROM THE QUERY PATH. The caller may now read every row-set in
 * a single statement (~250ms each on this link, so six statements is a second and a half of pure waiting) and hand
 * the rows in. If the shaping were duplicated at the call site, the two would diverge the first time a field was
 * added — and a line rendered from one path would silently differ from the same line rendered by the other.
 */
function _shapeLines(rows) {
  return (rows || []).map((x) =>
    Object.assign(
      {
        line_id: x.line_id,
        seq: x.seq,
        particulars: x.particulars,
        quantity: numberOrNull(x.quantity),
        price: numberOrNull(x.price),
        removed: x.removed,
        needs_human: x.needs_human
      },
      x.unit ? { unit: x.unit } : {},
      x.unit_size ? { unit_size: x.unit_size } : {},
      x.comment ? { comment: x.comment } : {},
      x.asked_as ? { asked_as: x.asked_as } : {},
      x.asked_unit ? { asked_unit: x.asked_unit } : {},
      x.raw_phrase ? { raw_phrase: x.raw_phrase } : {},
      x.removed_reason ? { removed_reason: x.removed_reason } : {},
      x.flags || {}
    )
  );
}

/** did this correction change WHICH item the line is — a pick (it carries a ref) or a different name than the stored row has */
function itemNamed(storedRow, line) {
  return !!line.ref || !!(storedRow && storedRow.particulars !== line.particulars);
}
/**
 * ── ⚠️ THE FLAGS HAVE TO FOLLOW THE CORRECTION, AND THEY DID NOT ────────────────────────────────────────
 * The UPDATE set the columns and left `flags` untouched. The detail route reads the LIVE line from
 * chit_line whenever b142 exists, so a resolved ambiguity kept its `ambiguous` flag: the name and the price
 * would update correctly and the row would go on saying "⚠️ pick item" forever, on a line somebody had
 * already picked. A screen that cannot stop asking a question it has been answered is worse than one that
 * never asked.
 *
 * ⚠️ CLEARED ONLY WHEN THE ITEM ACTUALLY CHANGED — a pick (which carries a ref) or a different name.
 * Amending only the QUANTITY on an ambiguous line leaves it just as ambiguous, and clearing the flag there
 * would hide a real unresolved question behind an unrelated edit.
 */
function correctedFlags(storedFlags, line, itemChanged) {
  const flags = Object.assign({}, storedFlags);
  if (itemChanged) {
    delete flags.ambiguous;
    delete flags.ambiguous_count;
    delete flags.variant_candidates;
    delete flags.variant_unspecified;
  }
  if (line.ref) flags.ref = line.ref;
  /* Same reasoning as the ref: chit_line is what the detail route reads, so a lot recorded by an
     amendment has to land there or the screen keeps showing the line without it. */
  if (line.lot) flags.lot = line.lot;
  return flags;
}
/** does a flag still ask a person to look at this line */
const needsHuman = (flags) => !!(flags.qty_unverified || flags.qty_rejected || flags.ambiguous || flags.variant_candidates);
/**
 * the live row of one replaced line: its columns, its corrected flags, and needs_human RECOMPUTED from them.
 * ⚠️ needs_human IS RECOMPUTED, NOT SET FALSE. The same column also carries "this quantity appears
 * nowhere in their message" — blanket-clearing it here would silently dismiss a warning about a number
 * nobody has checked, from a screen that was only ever asking about the item.
 */
async function replaceLiveLine(db, entity_id, chit_id, line_id, line) {
  const current = await db.query(
    `SELECT COALESCE(flags,'{}'::jsonb) AS flags, particulars FROM chit_line
          WHERE entity_id = $1 AND chit_id = $2 AND line_id = $3`,
    [entity_id, chit_id, line_id]
  );
  const storedFlags = (current.rows[0] && current.rows[0].flags) || {};
  const flags = correctedFlags(storedFlags, line, itemNamed(current.rows[0], line));
  await db.query(
    `UPDATE chit_line SET removed = false, removed_reason = NULL, particulars = $4, quantity = $5,
                unit = $6, unit_size = $7, price = $8, comment = $9,
                flags = $10::jsonb, needs_human = $11, updated_at = now()
          WHERE entity_id = $1 AND chit_id = $2 AND line_id = $3`,
    [
      entity_id,
      chit_id,
      line_id,
      line.particulars,
      line.quantity === undefined ? null : line.quantity,
      line.unit || null,
      line.unit_size || null,
      line.price === undefined ? null : line.price,
      line.comment || null,
      JSON.stringify(flags),
      needsHuman(flags)
    ]
  );
}

/**
 * writeLine(db, entity_id, chit_id, line_id, line) — the live row follows the correction.
 * ⚠️ CALLED INSIDE record()'s TRANSACTION, never on its own. The audit row and the live row must land together or
 * not at all; a correction that logged but did not apply would read as done and change nothing.
 * ⚠️ A null line sets removed=true rather than DELETING. A removed line stays visible as evidence that it was
 * asked for, and counts in nothing.
 */
async function writeLine(db, entity_id, chit_id, line_id, line, reason_code) {
  if (!line_id) return false;
  try {
    if (line === null) {
      await db.query(
        `UPDATE chit_line SET removed = true, removed_reason = $4, updated_at = now()
                       WHERE entity_id = $1 AND chit_id = $2 AND line_id = $3`,
        [entity_id, chit_id, line_id, reason_code || null]
      );
    } else {
      await replaceLiveLine(db, entity_id, chit_id, line_id, line);
    }
    return true;
  } catch (e) {
    if (notMigrated(e)) return false;
    throw e;
  }
}

/** list(entity_id, chit_id) — the amendment chain of one chit, line by line, oldest first; { migrated: false } and a note when the table is not there yet */
async function list(entity_id, chit_id, givenDb, _rows) {
  /* ⚠️ PRE-FETCHED ROWS SKIP THE QUERY, NOT THE SHAPING. At ~250ms per statement the caller can read every
     row-set in ONE statement; this keeps ONE definition of what an amendment list IS. */
  if (_rows) return { amendments: _rows, migrated: true };
  try {
    const result = await onEntity(entity_id, givenDb, (db) =>
      db.query(
        /* ⚠️ line_id IS NOT OPTIONAL HERE. It was missing from this SELECT, so the detail route's
         `a.line_id === row.line_id` filter compared undefined to a uuid and EVERY chain came back empty — no
         struck-through original, ever, on any amended line. It looked like a working screen: the corrected value
         was right, the removal still rendered (that reads chit_line.removed, not the chain), and only the
         evidence was silently gone. Found by Athi's first screenshot, not by 29 passing assertions — every one of
         which checked live_set from liveSet(), the pre-b142 path, never this one. */
        `SELECT amendment_id, line_index, line_id, seq, line, reason_code, reason, actor_name, created_at
         FROM chit_line_amendment WHERE entity_id = $1 AND chit_id = $2 ORDER BY line_index, seq`,
        [entity_id, chit_id]
      )
    );
    return { amendments: result.rows, migrated: true };
  } catch (e) {
    if (notMigrated(e)) return { amendments: [], migrated: false, note: waiting('Amendments', true, 'None are listed meanwhile.') };
    throw e;
  }
}

/** listFor(entity_id, chit_ids[], givenDb) — one query for many chits, so a group sum is not N round trips; a caller's own transaction is joined. */
async function listFor(entity_id, chit_ids, givenDb) {
  if (!chit_ids || !chit_ids.length) return new Map();
  try {
    const result = await onEntity(entity_id, givenDb, (db) =>
      db.query(
        `SELECT chit_id, line_index, seq, line FROM chit_line_amendment
        WHERE entity_id = $1 AND chit_id = ANY($2::uuid[]) ORDER BY chit_id, line_index, seq`,
        [entity_id, chit_ids]
      )
    );
    const lookup = new Map();
    result.rows.forEach((x) => {
      if (!lookup.has(x.chit_id)) lookup.set(x.chit_id, []);
      lookup.get(x.chit_id).push(x);
    });
    return lookup;
  } catch (e) {
    if (notMigrated(e)) return new Map();
    throw e;
  }
}

/**
 * ⭐ liveSet(lines, amendments) — what is true NOW, plus what it used to be.
 *
 * Returns one entry per ORIGINAL line, in original order:
 *   { index, live, original, history[], removed, reason_code }
 * `live` is null when the line was removed. `history` is every superseded version, oldest first, so the screen can
 * strike them through without a second lookup.
 *
 * ⚠️ ONE ENTRY PER ORIGINAL LINE, ALWAYS — removed lines included. They must stay VISIBLE (evidence) while
 * counting NOWHERE, and dropping them here would make the chit silently disagree with the message it came from.
 * Callers that want only what counts use liveLines() below, which is the single place that exclusion happens.
 */
function liveSet(lines, amendments) {
  const byLine = new Map();
  for (const a of amendments || []) {
    if (!byLine.has(a.line_index)) byLine.set(a.line_index, []);
    byLine.get(a.line_index).push(a);
  }
  return (lines || []).map((orig, index) => {
    const chain = (byLine.get(index) || []).slice().sort((x, y) => x.seq - y.seq);
    if (!chain.length) return { index, live: orig, original: orig, history: [], removed: false };
    const latest = chain[chain.length - 1];
    /* Everything the line has ever been, oldest first: the original, then each superseded replacement. The last
       entry is excluded because it IS the live one. */
    const history = [orig].concat(
      chain
        .slice(0, -1)
        .map((item) => item.line)
        .filter((item) => item !== null)
    );
    return {
      index,
      live: latest.line,
      original: orig,
      history,
      removed: latest.line === null,
      reason_code: latest.reason_code,
      amended_at: latest.created_at,
      amended_by: latest.actor_name,
      versions: chain.length
    };
  });
}

/**
 * liveLines(lines, amendments) — ONLY what counts. The single definition of "the live set" for arithmetic.
 * ⚠️ Every total, forecast and sum must come through here. Reading chit_detail.line_items directly means totalling
 * what the machine misheard and what the trader has already struck out.
 */
function liveLines(lines, amendments) {
  return liveSet(lines, amendments)
    .filter((e) => !e.removed && e.live)
    .map((e) => e.live);
}

module.exports = { LINE_COLUMNS, record, prepare, guard, refuseMismatch, frozenItems, list, listFor, readLines, liveSet, liveLines, clean, MISMATCH, LINE_FIELDS, REASONS };
