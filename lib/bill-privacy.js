'use strict';
// OWNS      what one shop may see of the other shop's copy of a bill, and at which messaging level (none, internal, external) each bill step is written (bill_step rows)
// FLOW      a step on a bill ──▶ the owning folder's messaging level (lib/folder-inventory ceiling, a shop may only restrict) ──▶ none: nowhere | internal: my copy | external: every party
// @stage tested
// CALLED BY lib/bill-steps.js, routes/chits.js, routes/notifications.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// @stage-note A BILL'S STEPS ARE WRITTEN AT THEIR FOLDER'S MESSAGING LEVEL — none · internal (my history) · external (both).
// CARD 01-rail-core-the-chit/folders
/**
 * lib/bill-privacy.js — WHAT ONE SHOP MAY SEE OF THE OTHER SHOP'S COPY OF A BILL, AND WHERE EACH STEP IS WRITTEN.
 *
 * The owner, 2026-10-01: *"goods verified and accounted are internal status, not between two shops — internal messaging; only
 * the dispute can be a both-side message"* — then: *"money received, part paid, it has to be both sides"* — then the rule:
 * a MESSAGING LEVEL per folder, `external` (my history AND the other party's) · `internal` (mine only) · `none` (nothing
 * written). lib/folder-inventory holds each folder's level as a CEILING; a shop may only restrict it.
 *
 * A bill (lib/folder-inventory docOf: bill_received · bill_issued — the SAME classification the Bills folders and the inbox
 * use) is a DOCUMENT both shops hold. What each shop then does with its copy is that shop's own:
 *   · WRITES — every step a shop takes on a bill (its status, its goods-in, a payment against it) is ONE state_log row,
 *     action 'bill_step', detail = the step as JSON { code, step, label, party, amount_minor, of_minor, due_minor, currency },
 *     written at the level of the folder that OWNS the step: none → nowhere · internal → my copy · external → every party
 *     (state_log_fanout, b158). Goods-in rows on a bill are recorded on my copy only (lib/deliverline record { private }).
 *   · READS — the other shop's per-copy facts already on record (status history fanned before this rule, deliveries
 *     replicated, the other copy's status through chit_participants) are hidden from a bill's read and the activity feed.
 *     What the other party's own folder marked external arrives as their 'bill_step' rows and is shown, in my words.
 *   · ALWAYS BOTH — the bill itself, its creation, the dispute (raised · resolved), a void. A message a person writes TO the
 *     other shop (message_sent) stays visible too — it was written to them; flagged for the owner.
 */
const FOLDERS = require('./folder-inventory');
const log = require('./logger');
const { withEntity } = require('../db');

const BILL_KINDS = FOLDERS.LEAVES.slice(); /* bill_received · bill_issued */
/** the events both shops of a bill always see — the document's birth, the dispute, a void, a message written to them */
const SHARED_ACTIONS = ['created', 'dispute_raised', 'dispute_resolved', 'voided', 'message_sent'];
const STEP_ACTION = 'bill_step';

/** is this copy a bill (to `me`)? — copy { purpose, sender_entity_id, business_json } */
function isBill(copy, me) {
  return BILL_KINDS.indexOf(FOLDERS.docOf(copy, me)) >= 0;
}
/** the folder that OWNS a bill copy's own steps (status, goods-in): B-2100 for a bill I received, B-1300 for one I issued */
function ownerCode(copy, me) {
  const d = FOLDERS.docOf(copy, me);
  const f = FOLDERS.INVENTORY.find((x) => x.when && x.when.doc === d);
  return f ? f.code : null;
}
/** the folder that owns a payment against a bill (R-1400) */
const MONEY_CODE = (FOLDERS.INVENTORY.find((item) => item.when && item.when.doc === 'receipt') || {}).code;

/** SQL: this copy is a bill (aliases: chit_header ch, chit_status cs) */
function billSql(ch, cs) {
  return `COALESCE((${FOLDERS.docSql(ch, cs)}), '') IN (${BILL_KINDS.map((item) => "'" + item + "'").join(', ')})`;
}

/**
 * SQL: a state_log row (alias sl) on a bill that is the OTHER shop's internal step — not always-shared, not a step the
 * other party chose to make external (bill_step), and not done by me or my people. `me` is a SQL expression for my entity.
 */
function foreignStepSql(sl, me) {
  return `(${sl}.action NOT IN (${SHARED_ACTIONS.concat([STEP_ACTION])
    .map((item) => "'" + item + "'")
    .join(', ')})
           AND ${sl}.action_by_identity_id IS DISTINCT FROM ${me}
           AND NOT EXISTS (SELECT 1 FROM identities bpi WHERE bpi.identity_id = ${sl}.action_by_identity_id AND bpi.parent_entity_id = ${me}))`;
}

/* ── money, as a line reads it ── */
/** the api's line money: the ONE words-for-an-amount reader is lib/money-words (the web's own rule: A$75.00 · ₹1,500.00 · AED 75.00, the currency's own digits always) */
function money(minor, cur) {
  return require('./money-words').moneyWords(minor, cur);
}
/** the number-shape tag of an amount: lakh grouping is the rupee's, every other currency 1,234,567 (the one place a caller asks it — lib/books-cashflow reads it too) */
const moneyTag = (cur) => (cur === 'INR' ? 'en-IN' : 'en-US');
/**
 * label(step, mine) — a written step, in the reader's words. Mine: "Paid ₹300 of ₹481.65". Theirs: "Chola Auto Care paid
 * ₹300 · ₹181.65 due". Any other step of theirs reads "<party>: <label>".
 */
function label(step, mine) {
  const written = step || {};
  if (written.code === MONEY_CODE && written.amount_minor != null) return mine ? myMoneyLabel(written) : theirMoneyLabel(written);
  const words = written.label || written.step || '';
  return mine ? words : (written.party ? written.party + ': ' : '') + words;
}
/** "Paid ₹300 of ₹481.65" — a money step in the words of the shop that made it */
function myMoneyLabel(step) {
  const verb = step.step === 'received' ? 'Received' : 'Paid';
  return verb + ' ' + money(step.amount_minor, step.currency) + (step.of_minor != null ? ' of ' + money(step.of_minor, step.currency) : '');
}
/** "Chola Auto Care paid ₹300 · ₹181.65 due" — a money step in the words of the other party */
function theirMoneyLabel(step) {
  const verb = step.step === 'received' ? 'received' : 'paid';
  const dueWords = step.due_minor > 0 ? ' · ' + money(step.due_minor, step.currency) + ' due' : step.due_minor === 0 ? ' · paid in full' : '';
  return (step.party || 'They') + ' ' + verb + ' ' + money(step.amount_minor, step.currency) + dueWords;
}
/** a step's JSON detail as an object, or null when it is not one */
function parseStep(detail) {
  try {
    const parsed = JSON.parse(detail);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    log.fellBack('bill-privacy parseStep: did not parse — answered with nothing', e, 'debug');
    return null;
  }
}

/**
 * ⭐⭐ writeStep(entity_id, chit_id, step, actor) — write one step of MY copy of a bill at its folder's level.
 *   step { code, step, label, party?, amount_minor?, of_minor?, due_minor?, currency? } · actor { id, name }
 * → { level, written: 'none' | 'mine' | 'all' }. ⚠️ Best-effort for the caller: it never undoes the step it describes.
 * Pre-b158 (no state_log_fanout) an external step is written to my copy only, and says so (written: 'mine', fell_back).
 */
async function writeStep(entity_id, chit_id, step, actor, _flags) {
  const flags =
    _flags || (await require('./policy').get(entity_id).catch(log.orElse('bill-privacy writeStep: the helper failed — answered with an empty set', {})));
  const level = FOLDERS.levels(flags)[step.code] || 'none';
  if (level === 'none') return { level, written: 'none' };
  const detail = JSON.stringify(step);
  const by = (actor && actor.id) || null,
    name = (actor && actor.name) || null;
  const mineOnly = () => writeMyCopyOnly(entity_id, chit_id, { by, name, detail });
  if (level === 'internal') {
    await mineOnly();
    return { level, written: 'mine' };
  }
  return writeToEveryParty(entity_id, chit_id, { by, name, detail }, level);
}

/** the external level: one fan-out call writes the step on every party's copy; a database without the fan-out (pre-b158) gets my copy only, and says so */
async function writeToEveryParty(entity_id, chit_id, row, level) {
  try {
    await withEntity(entity_id, (db) =>
      db.query('SELECT state_log_fanout($1::uuid,$2::text,$3::uuid,$4::text,$5::text) AS n', [chit_id, STEP_ACTION, row.by, row.name, row.detail])
    );
    return { level, written: 'all' };
  } catch (e) {
    if (!(e && e.code === '42883')) throw e;
    await writeMyCopyOnly(entity_id, chit_id, row);
    return { level, written: 'mine', fell_back: 'the state-log fan-out is not on this database yet' };
  }
}

/** one bill_step row on MY copy of the bill only (the internal level, and the fallback before the fan-out exists) */
function writeMyCopyOnly(entity_id, chit_id, row) {
  return withEntity(entity_id, (db) =>
    db.query(`INSERT INTO state_log (chit_id, entity_id, action, action_by_identity_id, action_by_display_name, detail) VALUES ($1,$2,$3,$4,$5,$6)`, [
      chit_id,
      entity_id,
      STEP_ACTION,
      row.by,
      row.name,
      row.detail
    ])
  );
}

/**
 * redactRead({ header, me, state_log, participants, deliveryRows, mine }) — the chit read of a BILL, as its holder may see it.
 *   state_log     rows with action_by_identity_id; `mine(id)` says whether an identity is me or one of my people. A bill_step
 *                 row is kept (it was written to me at its owner's level) and gains `code` and `label` in MY words
 *   participants  chit_participants rows — the other copies keep who they are, never their status, read time or assignee
 *   deliveryRows  the one-shot delivery rows — the other shop's claims are dropped (their goods-in is theirs)
 * Not a bill → everything returned untouched.
 */
function redactRead(read) {
  const input = read || {},
    myId = String(input.me || '');
  if (!input.header || !isBill(input.header, myId)) return { state_log: input.state_log, participants: input.participants, deliveryRows: input.deliveryRows, private: false };
  const mine = typeof input.mine === 'function' ? input.mine : (id) => String(id || '') === myId;
  return {
    private: true,
    state_log: redactStateLog(input.state_log, mine),
    participants: (input.participants || []).map((item) =>
      String(item.entity_id) === myId ? item : { entity_id: item.entity_id, display_name: item.display_name, bridge_id: item.bridge_id }
    ),
    deliveryRows: input.deliveryRows == null ? input.deliveryRows : input.deliveryRows.map((item) => redactDelivery(item, myId))
  };
}

/** the state log of a bill as its holder may read it: shared events, written steps (in my words) and my own rows only */
function redactStateLog(rows, mine) {
  return (rows || [])
    .filter((item) => SHARED_ACTIONS.indexOf(item.action) >= 0 || item.action === STEP_ACTION || mine(item.action_by_identity_id))
    .map((item) => {
      if (item.action !== STEP_ACTION) return item;
      const step = parseStep(item.detail) || {},
        isMine = mine(item.action_by_identity_id);
      return Object.assign({}, item, { code: step.code || null, step: step.step || null, mine: isMine, detail: [step.code, label(step, isMine)].filter(Boolean).join(' · ') });
    });
}

/** one delivery row: the other shop's claim is dropped (their goods-in is theirs), my own and unclaimed rows stay */
function redactDelivery(item, myId) {
  if (!(item.delivery_id && String(item.recorded_by_entity_id) !== myId)) return item;
  return Object.assign({}, item, {
    delivery_id: null,
    dq: null,
    du: null,
    reference: null,
    note: null,
    recorded_by_entity_id: null,
    recorded_by_name: null,
    recorded_by_actor_id: null,
    recorded_by_actor_name: null,
    delivered_at: null,
    dkind: null,
    damount: null,
    dparticulars: null
  });
}

/** mineSet(entity_id, ids) → a test for "me or one of my people", read once for the identities a read names */
async function mineSet(entity_id, ids) {
  const myId = String(entity_id),
    set = new Set([myId]);
  const list = [...new Set((ids || []).filter(Boolean).map(String))].filter((item) => item !== myId);
  if (list.length) {
    try {
      const people = await withEntity(myId, (db) =>
        db.query(`SELECT identity_id FROM identities WHERE identity_id = ANY($1::uuid[]) AND parent_entity_id = $2`, [list, myId])
      );
      people.rows.forEach((person) => set.add(String(person.identity_id)));
    } catch (e) {
      log.fellBack(
        'bill-privacy mineSet: the read failed — carried on without it',
        e
      ); /* unreadable → only me counts as mine: the other side's rows stay hidden, which is the safe way to fail */
    }
  }
  return (id) => set.has(String(id || ''));
}

/** one read of the ledger for a bill: its summed party_item rows, the party's items (when it has a row) and the shop's day */
async function readBillRows(db, entity_id, against_ref) {
  const reply = await db.query(
    `SELECT SUM(amount_minor) AS open_minor, SUM(amount_minor) FILTER (WHERE ref_kind = 'bill' AND ref = against_ref) AS bill_minor,
              MAX(party_id::text) FILTER (WHERE ref_kind = 'bill' AND ref = against_ref) AS party_id
           FROM party_item WHERE entity_id = $1 AND against_ref = $2`,
    [entity_id, against_ref]
  );
  const found = reply.rows[0] || {};
  const items = found.party_id ? await require('./books-store').items(db, entity_id, found.party_id) : [];
  const setting = items.length ? await require('./books-store').setting(db, entity_id) : null;
  const shopDay = require('./shop-clock').today({ country: setting && setting.country, timezone: setting && setting.timezone }); /* the SHOP's day: a receipt dated after it is not in today's picture */
  return { row: found, items, shopDay };
}

/** the bill's own amount and what is still open on it, from MY ledger's party_item rows → { of_minor, due_minor } (null where the ledger holds no row).
 *  HC-8: the due is the ONE due figure (books-engines.netOpen over the party's items): net of the bill's allocations AND of the party's receipts on account; the rows of this bill alone are the fallback when the party cannot be read */
async function billAmounts(entity_id, against_ref) {
  const { row, items, shopDay } = await withEntity(entity_id, (db) => readBillRows(db, entity_id, against_ref));
  const of_minor = row.bill_minor == null ? null : Math.abs(Number(row.bill_minor));
  const due_minor = nettedDue(items, against_ref, shopDay);
  return { of_minor, due_minor: due_minor == null ? openDue(row) : due_minor };
}
/** the bill's due as the books' ONE owed reader (books-party-bills.owedRowsOfItems: its allocations and the party's receipts on account, as at the shop's day), or null when the party has no row for it */
function nettedDue(items, against_ref, shopDay) {
  if (!items.length) return null;
  const engines = require('./books-engines');
  const mine = require('./books-party-bills').owedRowsOfItems(items.map(engines.itemOf), shopDay).find((bill) => String(bill.against_ref) === String(against_ref));
  return mine ? mine.owed_minor : null;
}
/** the older reading (no party items found): what is open on the reference, counted only when it runs the way the bill does */
function openDue(row) {
  if (row.open_minor == null) return null;
  const open = Number(row.open_minor), same = Math.sign(open) === Math.sign(Number(row.bill_minor || 0));
  return Math.max(0, Math.abs(open) * (same ? 1 : 0));
}

/**
 * ⭐ moneySteps(entity_id, payment, allocations, actor) — a payment I confirmed against my bills, one R-1400 step per bill:
 * "Paid ₹300 of ₹481.65" in my words, "<my shop> paid ₹300 · ₹181.65 due" in the other party's (when R-1400 is external).
 * The amounts are MY ledger's: the allocation, the bill's own item, what is still open on it after this allocation.
 * Only allocations against a chit that is a bill to me; anything else (an opening balance, a plain document ref) is skipped.
 * Best-effort: the payment has already been posted; a step that cannot be written never undoes it.
 * FIN-71: a bill whose step fails (the policy read included) is reported through the optional trailing onFail({ against_ref, err }) — never silent.
 * A shop truly at level none is still skipped: that is the policy's answer, not a failure. The return stays the array of written steps.
 */
async function moneySteps(entity_id, payment, allocations, actor, onFail) {
  const myId = String(entity_id),
    out = [];
  const list = (allocations || []).filter((item) => item && /^[0-9a-f-]{36}$/i.test(String(item.against_ref || '')) && Number(item.amount_minor) > 0);
  if (!list.length) return out;
  let flagsRead = null;
  const flagsOf = () => flagsRead || (flagsRead = require('./policy').get(myId)); /* read once, on the first bill; a failed read fails each bill into onFail */
  const party = await myDisplayName(myId);
  for (const allocation of list) {
    try {
      const written = await writeMoneyStep(myId, { payment, allocation, party, actor }, flagsOf);
      if (written) out.push(written);
    } catch (e) {
      log.error('bill-privacy moneySteps: the R-1400 step was not written — the payment stands', { against_ref: String(allocation.against_ref), err: e && e.message });
      await reportFailure(onFail, { against_ref: String(allocation.against_ref), err: e });
    }
  }
  return out;
}

/** my shop's name as the other party reads it in a money step (null when it cannot be read) */
function myDisplayName(myId) {
  return withEntity(myId, (db) => db.query('SELECT display_name FROM identities WHERE identity_id = $1', [myId]))
    .then((reply) => (reply.rows[0] || {}).display_name || null)
    .catch(log.orElse('bill-privacy moneySteps: the read failed — answered with nothing', null));
}

/** writes the R-1400 step of one allocation → the written result, or null when the allocation is not against a bill of mine */
async function writeMoneyStep(myId, at, flagsOf) {
  const { payment, allocation, party, actor } = at;
  const copy = await require('./tax-copy').copyOf(String(allocation.against_ref), myId);
  if (!copy || !isBill(copy, myId)) return null;
  const flags = await flagsOf();
  const amounts = await billAmounts(myId, String(allocation.against_ref));
  return writeStep(
    myId,
    String(allocation.against_ref),
    {
      code: MONEY_CODE,
      step: payment && payment.direction === 'in' ? 'received' : 'paid',
      label: payment && payment.direction === 'in' ? 'Money received' : 'Money paid',
      party,
      amount_minor: Math.round(Number(allocation.amount_minor)),
      of_minor: amounts.of_minor,
      due_minor: amounts.due_minor,
      currency: (payment && payment.currency) || null
    },
    actor,
    flags
  );
}

/** hand a failed bill to the caller's onFail; whatever onFail does, it never undoes the posting or stops the next bill */
async function reportFailure(onFail, failure) {
  if (typeof onFail !== 'function') return;
  try {
    await onFail(failure);
  } catch (e) {
    log.error('bill-privacy moneySteps: onFail threw — the next bill goes on', { against_ref: failure.against_ref, err: e && e.message });
  }
}

/** an error's words for the ticket's detail: a database error (a pg code, SQL or relation text) is named as one and its text is never copied */
const DB_TEXT = /\b(select|insert|update|delete|from|where|relation|column|constraint|violates|syntax|duplicate key|pg_|state_log|party_item|deadlock)\b/i;
function plainReason(err) {
  const text = String((err && err.message) || err || '');
  if (err && typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code)) return 'a database error (' + err.code + ')';
  return DB_TEXT.test(text) ? 'a database error' : text.slice(0, 200) || 'an unknown error';
}

/**
 * ⭐ FIN-71 · raiseStepTicket(entity, payment, { against_ref, err }) — ONE Sev-3 ticket for a bill whose R-1400 step failed, so the miss is never silent.
 * client_ref 'r1400:'+payment_id+':'+against_ref: the unique index answers duplicate, so a repeat or a replay never raises a second. Runs after the commit,
 * as the shop (money-check's raiserOf) to our desk; never throws. The subject is a fixed sentence plus the two ids; the error's words go only in the detail, scrubbed.
 * NO payment id goes into the step row: state_log_fanout would copy the payer's owned id to the other party. A raise that answers raised:false is logged, nothing more.
 * → { raised: true, ticket } | { raised: false, duplicate: true } | { raised: false, why }
 */
async function raiseStepTicket(entity_id, payment, failure) {
  const payment_id = (payment && payment.payment_id) || 'unknown',
    bill = String(failure.against_ref);
  try {
    const out = await require('./raiseticket').raise(await require('./money-check').raiserOf(entity_id), { id: null, name: 'system' }, {
      kind: 'incident',
      audience: 'platform',
      ref: bill,
      subject: 'A payment was recorded but its history step is missing: payment ' + payment_id + ', bill ' + bill,
      detail:
        'The payment is posted and the books are right. The history step (R-1400) of the bill could not be written: ' + plainReason(failure.err) + '. The other party has not been told.',
      severity: 'Sev-3',
      client_ref: 'r1400:' + payment_id + ':' + bill
    });
    if (out.duplicate) return { raised: false, duplicate: true };
    if (!out.raised) log.error('money.step.raise-failed', { payment_id, against_ref: bill, why: out.why });
    return out.raised ? { raised: true, ticket: out.chit_id } : { raised: false, why: out.why };
  } catch (e) {
    log.error('money.step.raise-failed', { payment_id, against_ref: bill, err: String(e && e.message) });
    return { raised: false, why: plainReason(e) }; /* the try also wraps a DB read (raiserOf): the answer names a database error, never its text */
  }
}

/** a status a shop moves its own bill copy to, as its step reads */
const STATUS_LABEL = {
  accepted: 'Bill accepted',
  in_progress: 'Bill accepted',
  completed: 'Completed',
  partial: 'Part accepted',
  rejected: 'Bill refused',
  cancelled: 'Cancelled',
  pending: 'Reopened'
};

module.exports = {
  BILL_KINDS,
  moneyTag,
  SHARED_ACTIONS,
  STEP_ACTION,
  MONEY_CODE,
  STATUS_LABEL,
  isBill,
  ownerCode,
  billSql,
  foreignStepSql,
  writeStep,
  moneySteps,
  raiseStepTicket,
  redactRead,
  mineSet,
  label,
  parseStep,
  money
};
