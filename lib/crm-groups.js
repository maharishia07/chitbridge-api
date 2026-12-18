// @stage tested
// @stage-note [CB CRM · T3-P2-CRM] Segments & groups as ONE answer (counts · offers · who may be sent offers), the group writes, and the group send.
'use strict';
/*
 * OWNS      segments and groups as one answer, and the consented group send.
 * CALLED BY routes/crm.js.
 * FLOW      reach → consent gate → verified WhatsApp line → notify
 * CARD      11-crm-and-marketing/crm-groups
 */
/**
 * lib/crm-groups.js — what the shop's customers divide into, and what can be done with a set of them (T3-P2-CRM, 2026-10-14).
 *
 * ⭐ ONE DEFINITION, READ — NEVER A SECOND ONE. A segment is lib/customer-groups SEGMENT_SQL, read by lib/crm.rows; a named group is
 *   customer_list.groups[] (b205), the same array the offers engine reads ('group:<name>', customer-groups.groupsOf). This module counts the
 *   rows lib/crm.list already answers the CRM page with — so the Groups screen's numbers ARE the list's numbers — and adds what memory
 *   cannot know: the offers that name each group (ONE statement over definition_version.rules) and the shop's own high-value rule, in words.
 * ⭐ CONSENT FIRST. "who may be sent offers" is lib/privacy.mayAll's verdict per party (contact_prefs on the list, ?with=consent), counted
 *   by its CODE; a send asks the same verdict, and the ONE sender (lib/whatsapp-out.notify) asks lib/privacy.gate again — fail closed.
 * ⚠️ A provider send is one call per recipient (Meta has no batch): capped at SEND_CAP per call, said in the budget line.
 *
 *   overview(owner, who)                 → { segments[], groups[], groups_migrated, consent_migrated, channel, purpose, customers, may }
 *   setGroup(h, owner, body)             → { name, added, removed, count }        POST /api/crm/groups { name, add[], remove[] } — one transaction
 *   dropGroup(h, owner, name)            → { name, removed }                      DELETE /api/crm/groups/:name — the owner
 *   send(owner, key, body)               → { key, dry, members, may, refused[], refused_by[], sent[], sent_n, failed_n, refused_n }
 *
 * owns: segments & groups as one answer; the group writes; the group send (no table of its own — customer_list.groups, party_contact_pref)
 * called by: routes/crm.js (/segments · /groups · /segments/:key/send)
 * FLOW  POST send → sendChannelOf() [offers only, R3] → crm.list(consent) → verdictOf() per member → whatsapp-out.notify()
 * // CARD 11-crm-and-marketing/crm-groups
 */
const { waiting } = require('./not-migrated');
const crypto = require('crypto');
const customerGroups = require('./customer-groups');
const privacyRules = require('./privacy');
const followups = require('./crm-followups');
const refusal = followups.bad;

const CHANNEL = 'whatsapp',
  PURPOSE = 'marketing';
const SEND_CAP = 100,
  TEXT_MAX = 1000,
  IDS_CAP = 500,
  GROUPS_PER_CUSTOMER = 20;
const ORDER = ['new', 'regular', 'high_value', 'inactive'];
const WORDS = { new: 'New', regular: 'Regular', high_value: 'High value', inactive: 'Inactive' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** the rule each segment follows, in words — the numbers are the shop's own (lib/crm.shopRule), the defaults customer-groups.segmentSql's */
function ruleWords(rule) {
  const { pct, min } = customerGroups.highValueRule(rule);
  return {
    high_value: 'top ' + pct + '% by sales in 12 months (paid at once or on account, credit notes taken off), at least ' + min + ' sales',
    inactive: 'no bill in 90 days',
    regular: '3 or more bills',
    new: 'fewer than 3 bills'
  };
}

/** a key on the wire → { kind: 'segment', key } | { kind: 'group', name } | null — the SAME values an offer's "Only for" stores */
function keyOf(k) {
  const s = String(k == null ? '' : k).trim();
  if (customerGroups.SEGMENTS.indexOf(s) >= 0) return { kind: 'segment', key: s };
  if (/^group:/.test(s)) {
    const name = customerGroups.cleanName(s.slice(6));
    return name ? { kind: 'group', name } : null;
  }
  return null;
}
/** the customers (never a lead) in a segment or a group, from the list's own rows */
function members(parties, k) {
  return (parties || []).filter((item) => {
    const c = item && item.customer;
    if (!c || !require('./crm').isCustomer(item)) return false; /* BW-01: the ONE customer rule (a billed lead is a customer; a pure lead is counted apart) */
    return k.kind === 'segment' ? c.segment === k.key : Array.isArray(c.groups) && c.groups.indexOf(k.name) >= 0;
  });
}
/** S35: a group none of THIS shop's customers carries (unknown, or another shop's) is DELETE /groups/:name's 404 — a group exists only as a tag on its customers (b205); a segment always exists */
function mustBeCarried(parties, target) {
  const carries = (item) => !!(item && item.customer && Array.isArray(item.customer.groups) && item.customer.groups.indexOf(target.name) >= 0);
  if (target.kind === 'group' && !(parties || []).some(carries)) throw refusal('No group by that name.', 404, 'NOT_FOUND');
}
const consentOf = (party, channel, purpose) =>
  (party.contact_prefs && party.contact_prefs.may && party.contact_prefs.may[channel] && party.contact_prefs.may[channel][purpose]) || privacyRules.mayMessage([], channel, purpose);
/** MK-B (Athi 4 Dec): the words of a customer not asked because a bill is overdue and the shop did not choose them for this send */
const OVERDUE_WHY = 'They have an overdue bill and were not chosen for this send. Tick them in the list to include them.';
/** the ONE flag: crm.markLate's `dues.overdue` (M149); marketing only reads it */
const isOverdue = (party) => !!(party.dues && party.dues.overdue === true);
/**
 * the verdict for one member: the consent gate's answer first (never overridden), then MK-B — a customer with an OVERDUE bill is asked only when the shop CHOSE them for this send (`chosen`: a Set of party ids, or null).
 * "Overdue" is the party's `dues.overdue`, the ONE flag crm.markLate sets from the books' dues (M149); no second test lives here (tests/marketing-one-overdue.test.cjs).
 */
function verdictOf(party, channel, purpose, chosen) {
  const consent = consentOf(party, channel, purpose);
  if (consent.may && isOverdue(party) && !(chosen && chosen.has(String(party.party_id)))) return { may: false, code: 'OVERDUE', why: OVERDUE_WHY };
  return consent;
}
/** who may be sent offers, by the server's code — never a count a page could make */
function reach(list, channel, purpose) {
  const byCode = {};
  let count = 0;
  list.forEach((item) => {
    const verdict = verdictOf(item, channel, purpose, null);
    if (verdict.may) count++;
    else byCode[verdict.code] = (byCode[verdict.code] || 0) + 1;
  });
  return {
    may: count,
    not: list.length - count,
    refused_by: Object.keys(byCode)
      .sort()
      .map((code) => ({ code, n: byCode[code] }))
  };
}

/** the offers that name a group or a segment ("Only for"), live or draft — ONE statement; before b160 there is no table → none */
async function offersByGroup(handle, owner) {
  try {
    const found = await handle.query(
      `SELECT v.rules->>'customer_group' AS g, count(*)::int AS n FROM definition d
        JOIN definition_version v ON v.definition_id = d.definition_id AND v.version = d.current_version
       WHERE d.entity_id = $1 AND d.kind = 'offer' AND d.status IN ('live', 'draft') AND (v.rules->>'customer_group') IS NOT NULL GROUP BY 1`,
      [owner]
    );
    const out = {};
    found.rows.forEach((x) => {
      out[String(x.g)] = Number(x.n) || 0;
    });
    return out;
  } catch (e) {
    if (e && e.code === '42P01') return {};
    throw e;
  }
}

/** the server's may/why for each action on the screen (hat-gate refuses too; this is the sentence the button carries) */
function mays(who) {
  const w = who || {};
  const edit = w.owner || w.editor,
    ok = { may: true, code: 'OK', why: '' };
  return {
    group: edit ? ok : { may: false, code: 'VIEW_ONLY', why: 'Your login can only view.' },
    send: edit ? ok : { may: false, code: 'VIEW_ONLY', why: 'Your login can only view.' },
    delete: w.owner ? ok : { may: false, code: 'OWNER_ONLY', why: 'Only the owner deletes a group.' }
  };
}

/** the four segments, each with its rule in words, its count, its manual overrides, the offers naming it and who may be reached */
function segmentRows(customers, offers, words) {
  return ORDER.map((key) => {
    const ms = members(customers, { kind: 'segment', key });
    return {
      key,
      name: WORDS[key],
      rule: words[key],
      count: ms.length,
      overrides: ms.filter((item) => item.customer.segment_override).length,
      offers: offers[key] || 0,
      reach: reach(ms, CHANNEL, PURPOSE)
    };
  });
}
/** every named group (the names the shop made, and any a customer carries), A to Z, each with its count, its offers and who may be reached */
function groupRows(customers, madeNames, offers) {
  const seen = {};
  madeNames.forEach((item) => {
    seen[item] = 1;
  });
  customers.forEach((item) =>
    ((item.customer && item.customer.groups) || []).forEach((entry) => {
      seen[entry] = 1;
    })
  );
  return Object.keys(seen)
    .sort((first, second) => first.localeCompare(second))
    .map((name) => {
      const ms = members(customers, { kind: 'group', name });
      return { key: 'group:' + name, name, count: ms.length, offers: offers['group:' + name] || 0, reach: reach(ms, CHANNEL, PURPOSE) };
    });
}

/** the Groups screen's one answer: the four segments, the named groups, the customer count and the server's may/why — read from the same rows the Parties list shows */
async function overview(owner, seat) {
  const crmReads = require('./crm');
  const list = await crmReads.list(owner, { consent: true }); /* the same rows the Parties list shows — one reading, one number */
  const shopRead = await crmReads.withEntity(owner, async (h) => ({ rule: await crmReads.shopRule(h, owner), offers: await offersByGroup(h, owner) }));
  const names = await customerGroups.namesOf({ seller_id: owner, withEntity: crmReads.withEntity });
  const words = ruleWords(shopRead.rule),
    customers = list.parties.filter(crmReads.isCustomer);
  const segments = segmentRows(customers, shopRead.offers, words);
  const groups = groupRows(customers, names.names, shopRead.offers);
  return {
    segments,
    groups,
    groups_migrated: !!names.migrated,
    consent_migrated: !!list.consent_migrated,
    channel: CHANNEL,
    purpose: PURPOSE,
    customers: customers.length,
    may: mays(seat)
  };
}

const ids = (v, what) => {
  const out = [];
  (Array.isArray(v) ? v : []).forEach((x) => {
    const s = String(x || '');
    if (UUID.test(s) && out.indexOf(s) < 0) out.push(s);
  });
  if (out.length > IDS_CAP) throw refusal(what + ' at most ' + IDS_CAP + ' at a time.', 400, 'TOO_MANY');
  return out;
};
const notMigrated = (e) => {
  if (e && e.code === '42703') return refusal(waiting('Named groups', true, 'Groups cannot be named or listed yet.'), 409, 'GROUPS_NOT_MIGRATED');
  return e;
};

/** put these customers in the group (those not already in it); how many were placed; a customer in more than GROUPS_PER_CUSTOMER groups is refused */
async function placeInGroup(handle, owner, name, who) {
  const updated = await handle.query(
    `UPDATE customer_list SET groups = array_append(COALESCE(groups, '{}'), $2) WHERE owner_entity_id = $1 AND customer_identity_id = ANY($3::uuid[])
      AND ${require('./party-live').liveSql('customer_list')} AND NOT ($2 = ANY(COALESCE(groups, '{}'))) RETURNING customer_identity_id, cardinality(groups) AS n`,
    [owner, name, who]
  );
  if (updated.rows.some((x) => Number(x.n) > GROUPS_PER_CUSTOMER)) throw refusal('A customer can be in at most ' + GROUPS_PER_CUSTOMER + ' groups.', 400, 'TOO_MANY_GROUPS');
  return updated.rows.length;
}
/** take these customers out of the group (those who were in it); how many were taken out */
async function takeFromGroup(handle, owner, name, who) {
  const updated = await handle.query(
    `UPDATE customer_list SET groups = array_remove(groups, $2) WHERE owner_entity_id = $1 AND customer_identity_id = ANY($3::uuid[])
      AND $2 = ANY(COALESCE(groups, '{}')) RETURNING customer_identity_id`,
    [owner, name, who]
  );
  return updated.rows.length;
}
/** a group = a name + who is in it: add[] placed, remove[] taken out, in the caller's ONE transaction; the count after is the answer */
async function setGroup(handle, owner, body) {
  const node = body || {},
    name = customerGroups.cleanName(node.name);
  if (!name) throw refusal('Name the group: up to 40 letters, digits, spaces, - & /.', 400, 'BAD_NAME');
  const toAdd = ids(node.add, 'Add'),
    toRemove = ids(node.remove, 'Remove').filter((x) => toAdd.indexOf(x) < 0);
  if (!toAdd.length && !toRemove.length) throw refusal('Say who to add or remove.', 400, 'NOTHING_TO_DO');
  try {
    const added = toAdd.length ? await placeInGroup(handle, owner, name, toAdd) : 0;
    const removed = toRemove.length ? await takeFromGroup(handle, owner, name, toRemove) : 0;
    const counted = await handle.query(`SELECT count(*)::int AS n FROM customer_list WHERE owner_entity_id = $1 AND $2 = ANY(COALESCE(groups, '{}'))`, [owner, name]);
    return { name, added, removed, count: Number(counted.rows[0] && counted.rows[0].n) || 0 };
  } catch (e) {
    throw notMigrated(e);
  }
}
/** the group is gone from every customer who was in it (one statement); the offers that named it are the page's warning, read before */
async function dropGroup(db, owner, rawName) {
  const name = customerGroups.cleanName(rawName);
  if (!name) throw refusal('That is not a group name.', 400, 'BAD_NAME');
  try {
    const dropped = await db.query(
      `UPDATE customer_list SET groups = array_remove(groups, $2) WHERE owner_entity_id = $1 AND $2 = ANY(COALESCE(groups, '{}')) RETURNING customer_identity_id`,
      [owner, name]
    );
    if (!dropped.rows.length) throw refusal('No group by that name.', 404, 'NOT_FOUND');
    return { name, removed: dropped.rows.length };
  } catch (e) {
    throw notMigrated(e);
  }
}

/** the channel a group send names — WhatsApp only today; and R3: the purpose is ALWAYS offers, so a caller naming any other (a hand-made 'service') is refused */
function sendChannelOf(asked) {
  const channel = String(asked.channel || CHANNEL).toLowerCase();
  if (asked.purpose != null && String(asked.purpose).toLowerCase() !== PURPOSE)
    throw refusal('A message to a group is an offer, so it needs their consent for offers.', 400, 'PURPOSE_FIXED');
  if (privacyRules.CHANNELS.indexOf(channel) < 0) throw refusal('Channel is phone, sms, whatsapp, email or chitbridge.', 400, 'BAD_CHANNEL');
  if (channel !== 'whatsapp') throw refusal('Only WhatsApp can be sent from here today.', 400, 'CHANNEL_NOT_SENDABLE');
  return channel;
}

/**
 * a message to everyone in a segment or a group — `dry` says what WOULD happen (who may, who not and why, by code) and sends nothing;
 * a real send goes through the ONE sender per allowed member. Only WhatsApp can be sent from here today; every other channel says so.
 */
async function send(owner, key, body) {
  const k = keyOf(key);
  if (!k) throw refusal('That is not a segment or a group.', 400, 'BAD_KEY');
  const asked = body || {},
    channel = sendChannelOf(asked),
    text = messageTextOf(asked);
  const crmReads = require('./crm');
  const list = await crmReads.list(owner, { consent: true });
  mustBeCarried(list.parties, k); /* S35 */
  const ms = members(
    list.parties.filter(crmReads.isCustomer),
    k
  );
  const chosen = new Set((Array.isArray(asked.include_overdue_ids) ? asked.include_overdue_ids : []).map(String)),
    split = splitByConsent(ms, channel, PURPOSE, chosen);
  const send_ref = crypto.randomUUID();
  const out = sendAnswer({ target: k, send_ref, dry: !!asked.dry, channel, members: ms.length, split });
  if (asked.dry) return out;
  if (split.may.length > SEND_CAP)
    throw refusal('Send to at most ' + SEND_CAP + ' at a time: this reaches ' + split.may.length + '. Make a smaller group.', 400, 'TOO_MANY');
  const whatsApp = require('./whatsapp-out'),
    line = await shopLine(crmReads, owner);
  await sendEach(owner, split.may, { line, text, send_ref }, out, split.toLog);
  /* MKT (b776): the people not messaged get their receipts too — one INSERT through the one writer — so "Offers sent" lists the WHOLE group, refused with the reason */
  const written = await whatsApp.logRefused(owner, send_ref, split.toLog);
  out.refusals_logged = written.logged;
  out.refusals_unlogged = written.migrated === false || written.failed === true; /* silence is the bug: a 0 must tell "not recorded" from "nobody refused" */
  return out;
}

/** the message the shop wrote, trimmed; refused in words when empty or too long for the opt-out line the sender adds (CON-2 C4) */
function messageTextOf(asked) {
  const text = String(asked.text == null ? '' : asked.text).trim();
  if (!text) throw refusal('Write the message.', 400, 'NO_TEXT');
  const room = TEXT_MAX - require('./optout').footerRoom();
  if (text.length > room) throw refusal('Keep the message under ' + room + ' characters.', 400, 'TOO_LONG');
  return text;
}
/** the answer a send gives before anything is attempted: who is in, who may be asked, who is left out and why (by code) */
function sendAnswer(facts) {
  const { target, split } = facts;
  return {
    key: target.kind === 'segment' ? target.key : 'group:' + target.name,
    send_ref: facts.send_ref,
    dry: facts.dry,
    channel: facts.channel,
    purpose: PURPOSE,
    members: facts.members,
    may: split.may.length,
    refused: split.refused.slice(0, 200),
    refused_by: Object.keys(split.by)
      .sort()
      .map((code) => ({ code, n: split.by[code] })),
    sent: [],
    sent_n: 0,
    failed_n: 0,
    refused_n: split.refused.length,
    overdue: split.overdue
  };
}
/** one overdue customer the shop may choose: who, what they owe (the books' figure), how late (crm.markLate), and whether this send includes them */
const overdueRow = (item, chosen) => ({ party_id: item.party_id, name: item.display_name, owes_minor: item.dues.owes_us_minor, late_days: item.dues.overdue_days == null ? null : item.dues.overdue_days, chosen });
/** who may be messaged, who may not (with the gate's code), and the not-messaged as receipts to log (MKT b776) */
function splitByConsent(ms, channel, purpose, chosen) {
  const out = { may: [], refused: [], toLog: [], by: {}, overdue: [] };
  ms.forEach((item) => {
    const verdict = verdictOf(item, channel, purpose, chosen);
    if (isOverdue(item) && (verdict.may || verdict.code === 'OVERDUE')) out.overdue.push(overdueRow(item, verdict.may));
    if (verdict.may) return out.may.push(item);
    out.refused.push({ party_id: item.party_id, name: item.display_name, code: verdict.code, why: verdict.why });
    out.toLog.push({ party_id: item.party_id, to_ref: item.phone, reason: verdict.why, basis: { code: verdict.code, pref_id: null, at: null } });
    out.by[verdict.code] = (out.by[verdict.code] || 0) + 1;
  });
  return out;
}

/** the shop's own VERIFIED WhatsApp line (b123 · b126; SEC-FIX3 S7: a declared one is only a claim), ONE statement; none → every send is refused by the sender in words (never a 500) */
async function shopLine(crmModule, owner) {
  try {
    const found = await crmModule.withEntity(owner, (handle) =>
      handle.query(
        `SELECT address, provider_ref FROM channel_binding WHERE entity_id = $1 AND channel = 'whatsapp' AND status = 'verified' ORDER BY verified_at DESC NULLS LAST, created_at LIMIT 1`,
        [owner]
      )
    );
    return found.rows[0] || null;
  } catch (e) {
    if (e && (e.code === '42P01' || e.code === '42703')) return null;
    throw e;
  }
}

/** a member with no phone: refused in words, shown in the answer and logged as a receipt */
function refuseNoPhone(person, out, toLog) {
  out.sent.push({ party_id: person.party_id, name: person.display_name, status: 'refused', reason: 'No phone number.' });
  toLog.push({ party_id: person.party_id, to_ref: null, reason: 'No phone number.', basis: { code: 'NO_PHONE', pref_id: null, at: null } });
  out.refused_n++;
}
/** one allowed member through the ONE sender: the outcome goes into the answer (sent_n · refused_n · failed_n) */
async function sendOne(owner, person, ctx, out) {
  const result = await require('./whatsapp-out').notify(owner, {
    to_ref: person.phone,
    from_ref: ctx.line && ctx.line.address,
    provider_ref: ctx.line && ctx.line.provider_ref,
    text: ctx.text,
    party_id: person.party_id,
    purpose: PURPOSE,
    send_ref: ctx.send_ref
  });
  const status = (result && result.status) || 'failed';
  out.sent.push({ party_id: person.party_id, name: person.display_name, status, reason: (result && result.reason) || null });
  if (status === 'sent') out.sent_n++;
  else if (status === 'refused') out.refused_n++;
  else out.failed_n++;
}
/** the one sender, once per allowed member: a member with no phone is refused in words (and logged); every other outcome is the sender's */
async function sendEach(owner, allowed, ctx, out, toLog) {
  for (const person of allowed) {
    if (person.phone) await sendOne(owner, person, ctx, out);
    else refuseNoPhone(person, out, toLog);
  }
}

module.exports = {
  CHANNEL,
  PURPOSE,
  SEND_CAP,
  TEXT_MAX,
  ORDER,
  WORDS,
  ruleWords,
  keyOf,
  members,
  reach,
  verdictOf,
  splitByConsent,
  offersByGroup,
  mays,
  overview,
  setGroup,
  dropGroup,
  send
};
