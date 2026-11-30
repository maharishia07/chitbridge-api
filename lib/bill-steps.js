'use strict';
// OWNS      where a bill is in its life, derived from my copy, my ledger and what the other party chose to share: received and issued steps, no status column
// FLOW      my copy + my ledger + shared bill_step rows (lib/bill-privacy) + the dispute ──▶ one function ──▶ the step and the history lines
// @stage tested
// CALLED BY lib/folder-views.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// @stage-note WHERE A BILL IS IN ITS LIFE — one function over what MY copy and MY ledger hold, plus what the other party chose to
// @stage-note share. No status column; never the other shop's internal steps.
/**
 * CARD 01-rail-core-the-chit/folders
 * lib/bill-steps.js — THE BILL LIFECYCLE, DERIVED (BACKLOG "BILLS TO ACCEPT", Athi 2026-10-01).
 *
 *   Received side (B-2100):  Received → Goods checked → Bill accepted (or Disputed) → Closed (goods in + accepted)
 *   Issued side   (B-1300):  Issued → (Disputed → Dispute settled) → Closed when MY ledger has it paid in full
 *                            (a walk-in bill — nobody else on it — is closed when issued)
 *   Either side   (R-1400):  money lines — SHOWN, never holding a bill open
 *
 * ⚠️⚠️ EACH SHOP'S STEPS ARE ITS OWN (Athi, 2026-10-01: "goods verified and accounted are internal status, not between two
 * shops … only the dispute can be a both-side message"). The seller NEVER reads the buyer's copy — its status, deliveries,
 * use choice or ledger — and the buyer never reads the seller's. "Accepted by customer" is gone. What crosses:
 *   · the dispute (chit_disputes — the one shared record): Disputed while open, Dispute settled once resolved;
 *   · the other party's steps their OWN folder made external (state_log 'bill_step' rows written by lib/bill-privacy at that
 *     folder's messaging level) — by default only R-1400: "R-1400 · Chola Auto Care paid ₹300 · ₹181.65 due".
 * My own history lines are my own bill_step rows (none of them when my folder's level is 'none'); my status, goods-in and
 * ledger still decide the STEP, because a step is a fact about my copy, not a message.
 *
 * ⭐ EVERY LINE NAMES WHICH ACCEPTANCE IT IS: the CODE of the folder that owns it, who (user id) and when —
 *   B-2100 · Goods checked · chola-ravi · 01 Oct 14:20   ·   R-1400 · Paid ₹300 of ₹481.65 · tallytest
 */
const folderInventory = require('./folder-inventory');
const billPrivacy = require('./bill-privacy');
const { withEntity } = require('../db');

/* the owning folder of each step, from the inventory — never typed twice */
const codeWhere = (p) => (folderInventory.INVENTORY.find(p) || {}).code || null;
const CODE = {
  received: codeWhere((f) => f.side === 'received'),
  issued: codeWhere((f) => f.side === 'issued'),
  money: codeWhere((f) => f.when && f.when.doc === 'receipt'),
  dispute: codeWhere((f) => f.kind === 'dispute')
};
/* ⚠️ the same three statuses lib/books-hooks.js buyerGate reads as the buyer's acceptance (ACCEPTED / REFUSED there) */
const ACCEPTED = /^(accepted|in_progress|completed)$/,
  REFUSED = /^(rejected|cancelled)$/;
const ACCEPTED_ACT = /^status_(accepted|in_progress|completed)$/,
  REFUSED_ACT = /^status_(rejected|cancelled)$/;
const LABEL = {
  received: 'Received',
  goods_checked: 'Goods checked',
  accepted: 'Bill accepted',
  disputed: 'Disputed',
  closed: 'Closed',
  refused: 'Bill refused',
  issued: 'Issued',
  settled: 'Dispute settled'
};
const later = (a, b) => (!a ? b : !b ? a : new Date(a.at || 0) >= new Date(b.at || 0) ? a : b);
const byAt = (a, b) => new Date(a.at || 0) - new Date(b.at || 0);

/**
 * ⭐⭐ lifecycle(f) — THE step function. Pure: same facts, same answer, no clock.
 *   f.side          'received' | 'issued'
 *   f.status        my copy's current_status
 *   f.created       { by, at }        the copy arrived / was issued
 *   f.disputes      [{ by, at }]      open disputes on the chit (the shared record)
 *   f.settled       [{ by, at }]      resolved disputes
 *   f.goods         { lines, complete, started, by, at } | null   (MY goods-in only)
 *   f.accepted      { by, at } | null my own acceptance · f.refused my own refusal
 *   f.posted        { by, at } | null the ledger entry for this chit, in MY ledger
 *   f.money         { settled: bool } | null   MY ledger: nothing left open on it (paid in full)
 *   f.waiting       issued side: someone other than me is on the bill (false = a walk-in)
 *   f.owed          issued side: my ledger has money still open on it (a walk-in on credit is NOT closed)
 *   f.books         { on, in_books: { owed_minor, amount_minor, date } | null } | undefined   THE BOOKS' per-bill owed (lib/bill-owed): decides `open` (REQ-UNPAID-BILLS) — undefined/on:false = no books, the step decides as before
 *   f.lines         [{ code, label, by, at, theirs }]  the written steps: mine (my bill_step rows) and theirs (shared)
 *   f.levels        { code: level } MY folders' messaging levels — a level of 'none' writes no line of mine
 * → { step, code, label, by, at, open, paid, owed_minor, of_minor, part_paid, bill_date, party_id, party_uncovered_minor, waiting_to_post, history: [{ step, code, label, by, at, theirs? }] }
 */
function lifecycle(givenFacts) {
  const x = givenFacts || {},
    side = x.side === 'issued' ? 'issued' : 'received';
  const code = CODE[side];
  const levels = x.levels || {};
  const speaks = (nestedC) => (levels[nestedC] || 'internal') !== 'none'; /* no levels given → as the defaults (internal) */
  const list = [];
  const addStep = (nestedStep, label, nestedWho, nestedC) => {
    const e = {
      step: nestedStep,
      code: nestedC || code,
      label,
      by: (nestedWho && nestedWho.by) || null,
      by_name: (nestedWho && nestedWho.by_name) || null,
      at: (nestedWho && nestedWho.at) || null
    };
    if (speaks(e.code) || e.code === CODE.dispute) list.push(e);
    return e;
  };
  const disputed = (x.disputes || []).length > 0;
  const lastDispute = (x.disputes || []).reduce((total, item) => later(total, item), null);
  let step,
    closer = null,
    current = null;

  if (side === 'received') {
    addStep('received', LABEL.received, x.created);
    const goodsFacts = x.goods;
    const goodsEntry = goodsFacts && goodsFacts.started > 0 ? addStep('goods_checked', LABEL.goods_checked, goodsFacts) : null;
    const acceptedAt = x.accepted || (ACCEPTED.test(String(x.status || '')) ? x.posted || x.created : null) || x.posted;
    const accE = acceptedAt ? addStep('accepted', LABEL.accepted, acceptedAt) : null;
    (x.settled || []).forEach((item) => addStep('settled', LABEL.settled, item, CODE.dispute));
    if (disputed) addStep('disputed', LABEL.disputed, lastDispute, CODE.dispute);
    const refused = !acceptedAt && (x.refused || REFUSED.test(String(x.status || '')));
    /* goods are IN when every live line is complete — or the bill has no lines to count (an amount-only or service bill) */
    const goodsIn = !goodsFacts || !goodsFacts.lines || goodsFacts.complete >= goodsFacts.lines;
    if (disputed) {
      step = 'disputed';
      current = {
        code: CODE.dispute,
        label: LABEL.disputed,
        by: lastDispute && lastDispute.by,
        by_name: lastDispute && lastDispute.by_name,
        at: lastDispute && lastDispute.at
      };
    } else if (refused) {
      step = 'closed';
      closer = addStep('closed', LABEL.refused, x.refused || x.created);
    } else if (accE && goodsIn) {
      step = 'closed';
      closer = addStep('closed', LABEL.closed, later(accE, goodsEntry));
    } else if (accE) {
      step = 'accepted';
      current = accE;
    } else if (goodsEntry) {
      step = 'goods_checked';
      current = goodsEntry;
    } else {
      step = 'received';
      current = { code, label: LABEL.received, by: x.created && x.created.by, by_name: x.created && x.created.by_name, at: x.created && x.created.at };
    }
  } else {
    const issuedEntry = addStep('issued', LABEL.issued, x.created);
    (x.settled || []).forEach((item) => addStep('settled', LABEL.settled, item, CODE.dispute));
    if (disputed) addStep('disputed', LABEL.disputed, lastDispute, CODE.dispute);
    const paidUp = !!(x.money && x.money.settled);
    if (disputed) {
      step = 'disputed';
      current = {
        code: CODE.dispute,
        label: LABEL.disputed,
        by: lastDispute && lastDispute.by,
        by_name: lastDispute && lastDispute.by_name,
        at: lastDispute && lastDispute.at
      };
    }
    /* closed when MY ledger has it paid in full — or a walk-in bill, which nobody else holds and nobody owes.
       ⚠️ WX-O2C (2026-10-13): "nobody owes" is MY ledger's answer (x.owed), not "no other business holds a copy" — an On-credit bill to a
       local customer (Ravi Stores, no rail copy) closed on issue and Unpaid bills › Issued never listed it. */
    else if (paidUp || (!x.waiting && !x.owed)) {
      step = 'closed';
      closer = addStep('closed', LABEL.closed, paidUp ? (x.money.at ? x.money : x.created) : x.created);
    } else {
      step = 'issued';
      current = issuedEntry;
    }
  }
  /* the written lines — mine (my own bill_step rows) and the other party's shared ones — in time order with the rest */
  (x.lines || []).forEach((item) => {
    if (item.theirs || speaks(item.code))
      list.push({
        step: item.step || 'line',
        code: item.code,
        label: item.label,
        by: item.by || null,
        by_name: item.by_name || null,
        at: item.at || null,
        theirs: !!item.theirs
      });
  });
  list.sort(byAt);
  const chosen = closer || current || list[0] || { code, label: LABEL[step] };
  /* ⭐ REQ-UNPAID-BILLS (FABLE-1130-6): A BILL IS OPEN WHEN THE BOOKS OWE IT. The step above is a goods-and-acceptance fact: payment never closed a received bill (a paid bill stayed on the list)
     and an accepted bill with the goods in closed with money still owed (it dropped off). A bill the books do not hold yet (an unaccepted received bill) is off the list, waiting to post (To do). No books → the step, as before. */
  const bk = x.books && x.books.on ? x.books : null;
  const held = bk && bk.in_books ? bk.in_books : null;
  let open = step !== 'closed';
  if (held) open = held.owed_minor > 0;
  else if (bk && side === 'received') open = false;
  return {
    step,
    code: chosen.code || code,
    label: closer ? closer.label : chosen.label || LABEL[step] || step,
    by: chosen.by || null,
    by_name: chosen.by_name || null,
    at: chosen.at || null,
    open,
    paid: held ? held.owed_minor <= 0 : !!(x.money && x.money.settled),
    owed_minor: held ? held.owed_minor : null,
    of_minor: held ? held.amount_minor : null,
    part_paid: held ? held.owed_minor > 0 && held.amount_minor > held.owed_minor : false /* DECIDED HERE from the one per-bill owed: the page shows "of <face>" on this flag and compares nothing (STEERING §3 r14) */,
    bill_date: held ? held.date : null,
    party_id: held ? held.party_id : null,
    party_uncovered_minor: held ? held.party_uncovered_minor : null /* what the books owe this party beyond its open chits: "In your books" carries it */,
    waiting_to_post: !!(bk && !held && side === 'received' && step !== 'closed'),
    history: list
  };
}

/* ── the facts, read in one statement each, each in its own transaction (a table not yet migrated costs only its fact) ── */
const quiet = async (fn, fb) => {
  try {
    return await fn();
  } catch (e) {
    /* reviews1 GF/EL counter M6: the fallback stands (a table not yet migrated costs only its fact) but the failure is SAID, never silent: a timeout would otherwise change a bill's step with no trace */
    require('./logger').warn('bill-steps: a fact read failed — its fallback was used', { err: e && e.message, code: e && e.code });
    return fb;
  }
};
const whoOf = (ids, id, name) => {
  const i = id && ids.get(String(id));
  return (i && (i.user_id || i.display_name)) || name || null;
};
/** ⭐ the person's NAME for the screen (Bills › "accepted by" showed a handle — 2026-10-02); `by` stays the stable id */
const whoName = (ids, id, name) => {
  const i = id && ids.get(String(id));
  return (i && (i.display_name || i.user_id)) || name || null;
};

/**
 * facts(entity_id, rows) → Map(chit_id → facts) for the bill rows of a folder (lib/select.js rows: chit_id,
 * current_status, created_at, all_recipients, doc_kind, sender_entity_display_name). ⚠️ Every read is MY copy, MY ledger,
 * MY state_log — and from the other party only the dispute and the bill_step rows its own folder made external.
 */
async function facts(entity_id, rows) {
  const myEntityId = String(entity_id);
  const bills = (rows || []).filter((item) => item.doc_kind === 'bill_received' || item.doc_kind === 'bill_issued');
  const out = new Map();
  if (!bills.length) return out;
  const ids = bills.map((item) => String(item.chit_id));
  const runQuery = (sql, args) => withEntity(myEntityId, (db) => db.query(sql, args)).then((reply) => reply.rows);
  const flags = await quiet(() => require('./policy').get(myEntityId), {});
  const levels = folderInventory.levels(flags);

  const goods = (await quiet(() => require('./deliverline').progressMany(myEntityId, ids), null)) || new Map();
  const log = await quiet(
    () =>
      runQuery(
        `SELECT sl.chit_id, sl.action, sl.action_by_identity_id AS who_id, sl.action_by_display_name AS who_name, sl.created_at AS at,
            sl.detail, i.parent_entity_id
       FROM state_log sl LEFT JOIN identities i ON i.identity_id = sl.action_by_identity_id
      WHERE sl.entity_id = $1 AND sl.chit_id = ANY($2::uuid[])
        AND sl.action IN ('created', 'bill_step', 'status_accepted', 'status_in_progress', 'status_completed', 'status_rejected', 'status_cancelled')
      ORDER BY sl.created_at`,
        [myEntityId, ids]
      ),
    []
  );
  const disputes = await quiet(
    () =>
      runQuery(
        `SELECT chit_id, status, raised_by_entity_id AS who_id, raised_by_display_name AS who_name, created_at AS at, resolved_at
       FROM chit_disputes WHERE entity_id = $2 AND chit_id = ANY($1::uuid[]) AND status IN ('open', 'resolved')`,
        [ids, myEntityId]
      ),
    []
  );
  const posted = await quiet(
    () =>
      runQuery(
        `SELECT source_chit_id AS chit_id, MIN(created_at) AS at, (array_agg(created_by ORDER BY created_at))[1] AS who_id
       FROM journal_entry WHERE entity_id = $1 AND source_chit_id = ANY($2::uuid[]) GROUP BY source_chit_id`,
        [myEntityId, ids]
      ),
    []
  );
  /* a walk-in day entry covers its bills through source_chit_ids (b273) — read apart, so a database without it costs nothing */
  const covered = await quiet(
    () =>
      runQuery(
        `SELECT x.id AS chit_id, MIN(j.created_at) AS at, (array_agg(j.created_by ORDER BY j.created_at))[1] AS who_id
       FROM journal_entry j, unnest(j.source_chit_ids) x(id)
      WHERE j.entity_id = $1 AND j.source_chit_ids && $2::uuid[] AND x.id = ANY($2::uuid[]) GROUP BY x.id`,
        [myEntityId, ids]
      ),
    []
  );
  /* MY ledger only: what is still open on each bill, and when it was last paid */
  const money = await quiet(
    () =>
      runQuery(
        `SELECT i.against_ref AS chit_id, SUM(i.amount_minor) AS open_minor,
            SUM(i.amount_minor) FILTER (WHERE i.ref_kind = 'bill' AND i.ref = i.against_ref) AS bill_minor,
            MAX(p.received_at) AS at
       FROM party_item i LEFT JOIN books_payment p ON p.entity_id = i.entity_id AND p.payment_id = i.payment_id
      WHERE i.entity_id = $1 AND i.against_ref = ANY($2::text[]) GROUP BY i.against_ref`,
        [myEntityId, ids]
      ),
    []
  );

  /* THE BOOKS' per-bill owed (lib/bill-owed): the one reader of "is this bill still owed", netted per party (a return journal with no chit link counts) */
  const booksRead = await quiet(() => withEntity(myEntityId, (db) => require('./bill-owed').read(db, myEntityId, ids)), null);

  /* every person named above, read once — the user id they sign in with, else their name */
  const idSet = new Set();
  log.forEach((item) => item.who_id && idSet.add(String(item.who_id)));
  disputes.forEach((item) => item.who_id && idSet.add(String(item.who_id)));
  posted.concat(covered).forEach((item) => item.who_id && idSet.add(String(item.who_id)));
  for (const m of goods.values()) if (m) for (const e of m.values()) (e.events || []).forEach((item) => item.by_id && idSet.add(String(item.by_id)));
  const people = new Map(
    (await quiet(() => runQuery(`SELECT identity_id, user_id, display_name FROM identities WHERE identity_id = ANY($1::uuid[])`, [[...idSet]]), [])).map((item) => [
      String(item.identity_id),
      item
    ])
  );

  const byChit = (list) => {
    const lookup = new Map();
    list.forEach((item) => {
      const k = String(item.chit_id);
      if (!lookup.has(k)) lookup.set(k, []);
      lookup.get(k).push(item);
    });
    return lookup;
  };
  const logsByChit = byChit(log),
    disputesByChit = byChit(disputes),
    postedByChit = byChit(posted.concat(covered)),
    moneyByChit = byChit(money);
  const isMine = (x) => x.who_id && (String(x.who_id) === myEntityId || String(x.parent_entity_id || '') === myEntityId);
  for (const r of bills) {
    const k = String(r.chit_id),
      side = r.doc_kind === 'bill_issued' ? 'issued' : 'received';
    const logs = logsByChit.get(k) || [];
    const person = (x) => (x ? { by: whoOf(people, x.who_id, x.who_name), by_name: whoName(people, x.who_id, x.who_name), at: x.at } : null);
    /* ⚠️ MINE ONLY — a status row fanned here by the other shop before the privacy rule is never read as mine */
    const mineAct = (a) => logs.filter((x) => a.test(x.action) && isMine(x));
    const nestedSteps = logs.filter((x) => x.action === 'bill_step').map((x) => ({ x, s: billPrivacy.parseStep(x.detail) || {} }));
    const myStep = (pred) => (nestedSteps.find((item) => isMine(item.x) && pred(item.s)) || {}).x;
    const created = logs.find((x) => x.action === 'created');
    /* goods-in: MY claims (deliverline.delivered is mine), the latest of them naming who checked */
    const goodsMap = goods.get(k);
    let goodsFacts = null;
    if (goodsMap) {
      const live = [...goodsMap.values()].filter((e) => !e.removed);
      const lastEvent = live
        .flatMap((e) => (e.events || []).filter((item) => item.mine))
        .sort((first, second) => new Date(first.at) - new Date(second.at))
        .pop();
      goodsFacts = {
        lines: live.length,
        complete: live.filter((e) => e.complete).length,
        started: live.filter((e) => e.delivered > 0).length,
        by: lastEvent ? whoOf(people, lastEvent.by_id, lastEvent.by_actor || lastEvent.by) : null,
        by_name: lastEvent ? whoName(people, lastEvent.by_id, lastEvent.by_actor || lastEvent.by) : null,
        at: lastEvent ? lastEvent.at : null
      };
    }
    const post = (postedByChit.get(k) || []).sort((first, second) => new Date(first.at) - new Date(second.at))[0];
    const firstMoney = (moneyByChit.get(k) || [])[0];
    let settled = null;
    if (firstMoney && firstMoney.bill_minor != null && Number(firstMoney.bill_minor) !== 0) {
      if (Math.sign(Number(firstMoney.bill_minor)) * Number(firstMoney.open_minor) <= 0) settled = { settled: true, at: firstMoney.at };
    } else if (post) settled = { settled: true, at: post.at }; /* posted with nothing left open: paid at the counter */
    const recips = Array.isArray(r.all_recipients) ? r.all_recipients : [];
    const list = disputesByChit.get(k) || [];
    out.set(k, {
      side,
      status: r.current_status,
      levels,
      created: created ? person(created) : { by: side === 'received' ? r.sender_entity_display_name || null : null, at: r.created_at },
      disputes: list.filter((item) => item.status === 'open').map(person),
      settled: list
        .filter((item) => item.status === 'resolved')
        .map((item) => ({
          by: whoOf(people, item.who_id, item.who_name),
          by_name: whoName(people, item.who_id, item.who_name),
          at: item.resolved_at || item.at
        })),
      goods: goodsFacts,
      accepted: person(mineAct(ACCEPTED_ACT)[0] || myStep((s) => /^(accepted|in_progress|completed)$/.test(s.step))),
      refused: person(mineAct(REFUSED_ACT)[0] || myStep((s) => /^(rejected|cancelled)$/.test(s.step))),
      posted: post ? { by: whoOf(people, post.who_id), by_name: whoName(people, post.who_id), at: post.at } : null,
      money: settled,
      books: booksRead ? { on: booksRead.on, in_books: booksRead.byChit.get(k) || null } : undefined,
      waiting: recips.some((item) => item && item.entity_id && String(item.entity_id) !== myEntityId),
      /* WX-O2C: MY ledger still has money open on it (a credit bill to a local party, no rail copy) — somebody owes, so it is not a walk-in */
      owed: !!(firstMoney && firstMoney.bill_minor != null && Number(firstMoney.bill_minor) !== 0 && !settled),
      /* the written money lines: mine as I wrote them, theirs in my words — never a status line of theirs */
      lines: nestedSteps
        .filter((item) => item.s.code === CODE.money || !isMine(item.x))
        .map((item) => ({
          step: item.s.step,
          code: item.s.code,
          label: billPrivacy.label(item.s, isMine(item.x)),
          by: whoOf(people, item.x.who_id, item.x.who_name),
          by_name: whoName(people, item.x.who_id, item.x.who_name),
          at: item.x.at,
          theirs: !isMine(item.x)
        }))
    });
  }
  return out;
}

/** steps(entity_id, rows) → the same rows, each bill carrying its lifecycle (`bill`) — what a folder listing returns */
async function steps(entity_id, rows) {
  const F = await facts(entity_id, rows);
  return (rows || []).map((item) => {
    const f = F.get(String(item.chit_id));
    return f ? Object.assign({}, item, { bill: lifecycle(f) }) : item;
  });
}

module.exports = { quiet, lifecycle, facts, steps, CODE, LABEL, ACCEPTED, REFUSED };
