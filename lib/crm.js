// @stage tested
// @stage-note [CB CRM] The party read model (Phase 3): the shop's customers and suppliers as ONE row per party, assembled from
// @stage-note what exists — nothing stored, no money computed. routes/crm.js shapes the answers.
'use strict';
/**
 * lib/crm.js — A PARTY IS NOT A NEW TABLE (docs/design/crm/DATA.md §4).
 *
 * ⭐ ONE ROW PER PARTY. A party on both lists is the same identity on both (customer_list.customer_identity_id ·
 *   supplier_list.supplier_entity_id), so the list is the union keyed on that id, with two role flags (Q4, provisional).
 *   The old GET /customers keeps its contract (it drops a both-sides party on purpose); this is the new shape.
 * ⭐ THE FILTERS ARE HERE, IN ONE PLACE, over rows the SQL flags (so the rule is readable and tested, not buried in a WHERE):
 *     · merged_into set on a list row → that row is never listed (the first reader of b274's column; opening its id opens the survivor)
 *     · hidden_at set (b276, "Remove from my parties", Q10) → never listed, history untouched
 *     · the shop itself (a self-trade chit leaves a list row naming the owner as its own party; a shop is never its own party, H3)
 *     · another population (lib/istest sameWorldSql, b249's rule) → never listed
 * ⭐ MONEY IS READ. Dues come from lib/party-fields decorate (the Ledger's own stored figures, CBReceivables) exactly as
 *   GET /customers and /suppliers show them; a both-sides party NETS once, the way routes/books.js /dues does (the two
 *   signed figures added). The CRM never sums a bill. Nothing here rounds anything.
 * ⭐ A COST-BLIND READER (RAIL-146i, `blind` = the route's ONE cost.isCostBlind read): the supplier-side balance, a both-sides net and the
 *   supplier's credit limit are purchase money — lib/dues-view hides them (null + cost_hidden:true) AFTER markLate, so `overdue` is from the
 *   real figure. Finance owns that rule; this file only calls it.
 * ⭐ A READER THE BOOKS REFUSE (Y-F-05, `no_money` = the route's ONE routes/books gates.mayReadMoney read, false): dues are books money, so the cashier/viewer seat gets the
 *   list with every dues figure null + cost_hidden:true (the books' GET /dues refuses the same seat in words) — the same lib/dues-view call, `overdue` still from the real figure.
 * ⭐ ON CHITBRIDGE is lib/local-identity.verdict — the one answer — never decided in the browser.
 * ⚠️ BEFORE b274 / b276 the columns are missing: they are read through to_jsonb, so a missing column is a NULL, not a failure.
 * Q8 (provisional): the whole list in memory up to CAP parties; above it `truncated: true` and the screen pages.
 *
 * OWNS  the CRM's one party list/record read, the dues net, and removeParty (hide, never delete)
 * CALLED BY  routes/crm.js · routes/relationships.js (DELETE /suppliers/:id) · lib/crm-groups.js
 * FLOW  rows() → dues() → assemble() → list()/one()   DELETE → removeParty() [either side open → 409 HAS_DUES]
 * // CARD 11-crm-and-marketing/crm-parties
 */
const { LIST_CAP, shopRule, rows } = require('./crm-rows'); /* the party read: the two list statements, split out of this file */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PartyMoney = require('./crm-party-money');
function dbModule() {
  return require('../db');
}
const withEntity = (e, fn) => dbModule().withEntity(e, fn);
const trySavepoint = (db, fn, fb) => dbModule().trySavepoint(db, fn, fb);
/** the ONE place a party record's last bill date is built: the newest of the given moments or days, said as a day (YYYY-MM-DD), never an ISO moment (a chit says a moment, the ledger a day) */
const lastBillDay = (...times) => { const days = times.filter(Boolean).map((t) => (t instanceof Date ? t.toISOString() : String(t)).slice(0, 10)).sort(); return days.length ? days[days.length - 1] : null; };
const toIso = (date) => (date == null ? null : date instanceof Date ? date.toISOString() : String(date));
const num = (verdict) => (verdict == null ? null : Number(verdict));

/**
 * CRM-PARTY-MONEY (REQ-CRM-PARTY-MONEY, design DESIGN-CRM-PARTY-MONEY): the money of every listed party is read from the books' ONE per-party reader (books-dues partyDues), both
 * sides of each party at once, on the shop's own books day. CRM adds nothing: it renames what the reader gives (crmDues below). The non-money fields still come from the decorator.
 * → { c, s, money } — money: { off } (ledger off) | { unknown } (the read failed: null, never 0) | { rows: Map party_id → the reader's row, day }
 */
async function dues(owner, cust, entries) {
  const partyFields = require('./party-fields');
  const nestedList = cust.map((item) => ({ party_id: item.party_id })),
    innerList = entries.map((item) => ({ party_id: item.party_id }));
  const ids = Array.from(new Set(nestedList.concat(innerList).map((item) => String(item.party_id))));
  if (!ids.length) return { c: new Map(), s: new Map(), money: { rows: new Map() } }; /* no party listed: nothing to read, no trip */
  /* ONE transaction for the whole read: the decorator's two passes and the books' reader share it (a shim hands them the open handle), so the list costs one trip, not three */
  return withEntity(owner, async (db) => {
    const inThisHandle = async (_owner, fn) => fn(db);
    if (nestedList.length) await partyFields.decorate(inThisHandle, owner, nestedList, 'party_id', 'customer', { noMoney: true });
    if (innerList.length) await partyFields.decorate(inThisHandle, owner, innerList, 'party_id', 'supplier', { noMoney: true });
    return { c: new Map(nestedList.map((x) => [String(x.party_id), x])), s: new Map(innerList.map((x) => [String(x.party_id), x])), money: await PartyMoney.moneyIn(db, owner, ids) };
  });
}

/** which kind of party: local (minted) · person · business — walk-ins are their own rows */
function kindOf(row) {
  if (require('./handle').isMinted(row.user_id)) return 'local';
  if (row.entity_kind === 'shopper' || row.customer_type === 'end_customer') return 'person';
  return 'business';
}

const shopGstinOf = (taxIds) => ((taxIds || []).find((item) => item.scheme === 'GSTIN') || {}).value || null; /* the GSTIN the shop itself holds for the party, or null */
/** the reader rules of DATA.md §7 — phone: the contact phone, else the sign-in target; GSTIN: the shop's word wins, theirs shows when it has none */
function readerFacts(party, taxIds, theirs) {
  const mine = shopGstinOf(taxIds);
  const th = theirs ? String(theirs).trim().toUpperCase() : null;
  return {
    is_lead: isLead(party), phone: party.phone || null, /* W-47: THE lead rule, once */
    gstin: { value: mine || th, source: mine ? 'shop' : th ? 'profile' : null, theirs: th, differs: !!(mine && th && mine !== th) }
  };
}

/** a party as the list carries it at its first row: identity, contact, the rail verdict (may_trade), empty roles and no number yet */
function newParty(row, verdictOf) {
  const verdict = verdictOf({ on_rail: row.on_rail, same_world: row.same_world, user_id: row.user_id, status: row.status, display_name: row.display_name });
  return {
    party_id: String(row.party_id),
    display_name: row.display_name,
    user_id: row.user_id,
    bridge_id: row.bridge_id,
    email: require('./resolveuserid').realEmail(row.email),
    /* O6/C9: an internal …@<shop>.cr handle is never sent as an e-mail. LENSSEC-1129 (APP 11 / DPDP / UAE PDPL minimisation): another
       business's sign-in phone (otp_contact) is never a party's contact; only the contact it published (phone), or, for a party THIS shop
       minted, the number the shop itself typed (it is stored on otp_contact, party-fields.js) */
    phone: require('./party-phone').phoneOf(row), /* the one phone rule (lib/party-phone; DRIFT 35b: the customer list reads it too) */
    gstn: row.gstn || null,
    city: row.city || null,
    status: row.status,
    kind: null,
    on_chitbridge: !!verdict.ok,
    may_trade: verdict.ok ? { ok: true } : { ok: false, why: verdict.why },
    roles: { customer: false, supplier: false },
    party_no: null,
    last_activity: null
  };
}
/** the customer side of a party: its list row, segment, trade counts, groups and how it was added */
function customerPart(row) {
  return {
    list_id: row.customer_list_id || null,
    segment: row.segment,
    segment_override: row.segment_override || null,
    txn_count: Number(row.txn_count) || 0,
    last_txn_at: toIso(row.last_txn_at),
    groups: Array.isArray(row.groups) ? row.groups : [],
    customer_type: row.customer_type,
    added_via: row.added_via
  };
}
/** the supplier side of a party: its list row, category, preferred, supply kind, notes and how it was added */
function supplierPart(row) {
  return {
    list_id: row.supplier_list_id || null,
    category: row.category || null,
    preferred: !!row.preferred,
    supply_kind: row.supply_kind || null,
    notes: row.notes || null,
    added_via: row.added_via
  };
}

/** a customer list row into its party: its kind, customer part, lead stage and last activity */
function takeCustomerRow(party, row) {
  party.kind = kindOf(row);
  party.customer = customerPart(row);
  /* a lead IS a party (added_via 'lead'); its stage is the latest memberships row, 'lead' before any move; the first trade makes it a customer */
  party.lead = row.added_via === 'lead' ? { stage: (Number(row.txn_count) || 0) > 0 ? 'customer' : row.lead_stage || 'lead', since: row.lead_at || null } : null;
  if (row.last_txn_at && (!party.last_activity || toIso(row.last_txn_at) > party.last_activity)) party.last_activity = toIso(row.last_txn_at);
}

/** one side's credit terms as the party carries them: days and limit, null where the side says nothing */
const termsOf = (side) => ({
  credit_days: side.credit_days == null ? null : side.credit_days,
  credit_limit_minor: side.credit_limit_minor == null ? null : side.credit_limit_minor
});

/** a field from the customer side's decorated row, else the supplier side's, else null */
const eitherSide = (customer, supplier, field) => (customer && customer[field]) || (supplier && supplier[field]) || null;

/** the credit terms of the sides this party holds a role on: { customer?, supplier? } */
function termsOfRoles(roles, customer, supplier) {
  const terms = {};
  if (roles.customer && customer) terms.customer = termsOf(customer);
  if (roles.supplier && supplier) terms.supplier = termsOf(supplier);
  return terms;
}

/** a party with the decorator's figures of both sides folded in: number, legal name, nickname, state, tax ids, terms, the books' dues and the reader facts */
function withSideFacts(item, dueMap) {
  const customer = dueMap.c.get(item.party_id),
    supplier = dueMap.s.get(item.party_id);
  item.party_no = item.party_no || eitherSide(customer, supplier, 'party_no');
  item.legal_name = eitherSide(customer, supplier, 'legal_name');
  item.nickname = (customer && customer.nickname) || null;
  item.state_code = eitherSide(customer, supplier, 'state_code');
  item.tax_ids = (customer && customer.tax_ids && customer.tax_ids.length ? customer.tax_ids : supplier && supplier.tax_ids) || [];
  item.terms = termsOfRoles(item.roles, customer, supplier);
  item.dues = PartyMoney.crmDues(dueMap.money, item.party_id, item.roles);
  Object.assign(item, readerFacts(item, item.tax_ids, item.gstn));
  item.name = item.nickname || item.display_name;
  return item;
}

/** a walk-in as the list carries it: a phone holding unclaimed points, no party behind it */
const walkInOf = (item) => ({
  walk_in: true,
  party_id: null,
  kind: 'walk-in',
  phone: item.phone,
  points: Number(item.points) || 0,
  last_activity: toIso(item.last_at)
});

const foldPair = (row) => [String(row.party_id), String(row.merged_into)]; /* a row merged into another party → [its id, the survivor's id] as text: the ONE reading of `merged_into`, shared by assemble and every reader that follows a merge */
/**
 * assemble({cust, sup, walk}, dues) → { parties, walk_ins, folded } — pure: rows in, one row per party out.
 * `folded` maps a merged-away party_id → the party it was merged into (so a record of an old id opens the survivor).
 */
function assemble(rawRows, dueMaps) {
  const verdictOf = require('./local-identity').verdict;
  const dueMap = dueMaps || { c: new Map(), s: new Map() };
  const by = new Map(),
    folded = new Map();
  const live = (row) => {
    if (row.merged_into) {
      folded.set(...foldPair(row));
      return false;
    }
    if (row.hidden_at) return false;
    if (row.same_world === false) return false; /* another population: never listed */
    return true;
  };
  /** one list row into its party (one record per person): the role it holds, its names, and for a customer its lead stage and last activity */
  const take = (row, role) => {
    if (!live(row)) return;
    if (role === 'supplier' && require('./party-live').isSystemRow(row)) return; /* the installation root (lib/rootlink.js) is the shop's system supplier, not one of its parties: no list, count or chip (l16 CRM) */
    const key = String(row.party_id);
    let party = by.get(key);
    if (!party) {
      party = newParty(row, verdictOf);
      by.set(key, party);
    }
    party.roles[role] = true;
    party.party_no = party.party_no || row.party_no || null;
    if (role === 'customer') takeCustomerRow(party, row);
    else {
      party.kind = party.kind || kindOf(row);
      party.supplier = supplierPart(row);
    }
  };
  (rawRows.cust || []).forEach((item) => take(item, 'customer'));
  (rawRows.sup || []).forEach((item) => take(item, 'supplier'));
  const parties = Array.from(by.values()).map((item) => withSideFacts(item, dueMap));
  const walk_ins = (rawRows.walk || []).map(walkInOf);
  return { parties, walk_ins, folded };
}

/**
 * a lead: added as one, no trade behind it, no money in the books, and not moved to Customer (a supplier too is never a lead).
 * ⭐ A-F-46: a lead stage is EARLIER than a customer — a party with money open on either side (party.dues, the books' figure) or whose stage is 'customer'
 * is always on the Parties list, whatever added_via says. Heals a row an old import rewrote; the list, Owe me and the late dues all read this one test.
 */
/* ⚠️ the stage, supplier and trade parts of this rule are copied once into lib/crm-calls.js (the 'new' branch of the queue SQL); tests/crm-calls.test.cjs pins the pair */
const isLead = (party) =>
  !!(party.lead && party.customer && !party.roles.supplier && party.customer.txn_count === 0 && party.lead.stage !== 'customer' && !(party.dues && party.dues.open_side));

/**
 * roleCounts(parties) -> { suppliers, customers }: THE ONE count of customers and suppliers (SAMECOUNT A-F-59). A lead is not yet a customer (the Parties list
 * and Groups leave leads out), so Home's CRM card and rail count exactly what Parties lists: customers = role customer and not a lead.
 */
/** ⭐ ONE customer rule (BW-01): a party with the customer role that is not a lead. Archived/hidden parties never reach assemble(). Home, the CRM card, Groups and its segment tiles all read this. */
const isCustomer = (party) => !!(party && party.roles && party.roles.customer && party.customer && !isLead(party));
const roleCounts = (parties) => ({
  suppliers: parties.filter((item) => item.roles.supplier).length,
  customers: parties.filter(isCustomer).length
});

/** each party's contact_prefs { migrated, may } — lib/privacy's own map; only when asked (`consent`) */
function withPrefs(parties, rawRows, consent) {
  if (!consent) return;
  const privacy = require('./privacy');
  parties.forEach((item) => {
    item.contact_prefs = privacy.contactPrefsOf(rawRows.prefs, item.party_id);
  });
}

/**
 * GET /parties — the whole list: { parties, walk_ins, count, total, page, limit, truncated }. Leads are OUT of it by default; `{ view: 'leads' }` is only the leads
 * (with their stage, and `leads_migrated` — false until b297 runs, so the screen can say so in words).
 */
async function list(owner, opt) {
  const options = opt || {},
    leads = options.view === 'leads';
  const limit = Math.min(LIST_CAP, Math.max(1, Number(options.limit) || LIST_CAP)),
    page = Math.max(1, Number(options.page) || 1);
  const rawRows = await rows(owner, { stages: 'always', consent: !!options.consent });
  const dueMap = await dues(owner, rawRows.cust, rawRows.sup);
  const assembled = assemble(rawRows, dueMap);
  const parties = assembled.parties.filter((item) => isLead(item) === leads && require('./crm-firm-read').matchesQuery(item, options.q, options.names_only));
  const alerts = markLate(parties, rawRows.country, dueMap.money && dueMap.money.day);
  /* G4 (MKT-SRV1): total · page · limit top-level; no ?limit asked = the whole list (CAP), today's answer */
  const shown = parties.slice((page - 1) * limit, page * limit);
  withPrefs(shown, rawRows, options.consent);
  await withUnbilled(shown, owner, options.actor, !!options.blind);
  require('./dues-view').hideParties(shown, options); /* RAIL-146i: after markLate — the flag stands, the purchase figure goes for a blind reader */
  const heads = options.heads ? PartyMoney.headsOf(parties, options, dueMap.money, !!rawRows.truncated) : undefined; /* only when asked (?heads=1): absent otherwise */
  const out = {
    parties: shown,
    walk_ins: leads ? [] : assembled.walk_ins,
    count: parties.length,
    total: parties.length,
    page,
    limit, next: page * limit < parties.length ? page + 1 : null /* CRM-261: the next page number, or null on the last */,
    truncated: !!rawRows.truncated,
    alerts
  };
  return withListExtras(out, { heads, options, leads, rawRows });
}
/** the optional parts of the list answer: the heads (asked with ?heads=1), whether consent and leads are migrated */
function withListExtras(out, facts) {
  if (facts.heads) out.heads = facts.heads;
  if (facts.options.consent) out.consent_migrated = !!facts.rawRows.prefs;
  if (facts.leads) out.leads_migrated = !!facts.rawRows.leads_ready;
  return out;
}
/**
 * ⭐ NOT BILLED YET, PER PARTY (CRM-32, walk W41): the list said "Settled" for a party whose order was unpaid but not billed yet. work-rows.unbilledByParty is the ONE
 * test (the Tasks "Billed" tag; Collections, the order sheet and the record use it too) grouped by the order's party — one select read + one marks statement for the
 * whole page, never one per row. Sets `p.unbilled` = { n, minor, currency } (n 0 = none); for a cost-blind reader (RAIL-146e, `blind`) minor is null and cost_hidden:true on any party with an order that is not the reader's sale. Left OFF when the shop has too many copies to read in one go: absent, never a wrong 0.
 */
async function withUnbilled(parties, owner, actor, blind) {
  if (!parties.length) return;
  const by = await require('./work-rows').unbilledByParty({ entity: owner, actor: actor || null, blind });
  if (by)
    parties.forEach((party) => {
      party.unbilled = by.get(String(party.party_id)) || { n: 0, minor: 0, currency: null };
    });
}

/** whole days a customer's oldest due day is past `today` (null when it is not past): the same late test markLate makes, read through the one day reader (MK-B) */
function lateDays(dayText, today) {
  const { ymd } = require('./books-engines');
  return require('./crm-followups').isLate(dayText, today) ? Math.round((Date.parse(ymd(today) + 'T00:00:00Z') - Date.parse(ymd(dayText) + 'T00:00:00Z')) / 86400000) : null;
}
/**
 * ⭐ LATE DUES, ONE RULE (M149): a party whose oldest due day is before the shop's today has `dues.overdue = true`; the list's `alerts.dues_overdue` is the count of
 * those same parties — the banner, the Dues filter and the mark on a row all read these, never their own date sum. Mutates the parties; returns the alerts.
 */
function markLate(parties, country, shopDay) {
  const followups = require('./crm-followups'),
    today = shopDay || require('./shop-clock').today(country); /* the books' day when the reader gave one, else the ONE clock cut in the shop's zone (AS-AT G1) */
  let index = 0;
  (parties || []).forEach((item) => {
    if (item.dues) {
      item.dues.overdue = Number(item.dues.owes_us_minor) > 0 && followups.isLate(item.dues.customer_oldest_due, today); /* what a CUSTOMER owes, late by the customer half's own due day (never the merged one) */
      item.dues.overdue_days = item.dues.overdue ? lateDays(item.dues.customer_oldest_due, today) : null; /* whole days past that due day, for the offer list (MK-B): the same cut isLate makes */
      item.dues.supplier_overdue = require('./books-money-ops').signMinor(item.dues.we_owe_minor, { blank: 'zero' }) === 1 && followups.isLate(item.dues.supplier_oldest_due, today); /* what we owe a SUPPLIER, late by the supplier half's own due day (the same isLate) */
      if (item.dues.overdue) index++;
    }
  });
  return { dues_overdue: index };
}

/** the rows() options one() asks with: the party, and which extras the caller wants (stages, consent, no e-mail) */
function rowsOptions(party, opt) {
  const asked = opt || {};
  return { party, stages: !!asked.stages, consent: !!asked.consent, noEmail: !!asked.noEmail };
}

/** one party by id, following merged_into to the survivor (at most five hops) → { party, merged_from } or null; `opt.blind` hides purchase money (RAIL-146i), `opt.no_money` all dues (Y-F-05) */
async function partyById(owner, id, opt) {
  let current = String(id),
    from = null;
  for (let count = 0; count < 5; count++) {
    const rawRows = await rows(owner, rowsOptions(current, opt));
    const dueMap = await dues(owner, rawRows.cust, rawRows.sup);
    const assembled = assemble(rawRows, dueMap);
    if (assembled.parties.length) {
      markLate(assembled.parties, rawRows.country, dueMap.money && dueMap.money.day);
      withPrefs(assembled.parties, rawRows, !!(opt && opt.consent));
      require('./dues-view').hideParties(assembled.parties, opt); /* RAIL-146i */
      return { party: assembled.parties[0], merged_from: from, leads_ready: !!rawRows.leads_ready };
    }
    const next = assembled.folded.get(current);
    if (!next) return null;
    if (!from) from = { party_id: current, party_no: (rawRows.cust.concat(rawRows.sup).find((item) => String(item.party_id) === current) || {}).party_no || null };
    current = next;
  }
  return null;
}

/**
 * ⭐ THE FIRST BILL ENDS THE LEAD (L2C step 5, FX-L2C 2026-10-13). A counter bill is a chit sent to SELF that names its customer in
 * business_json.customer — so the post-commit auto-add in routes/chits.js (which counts RECIPIENTS) never touched the named party:
 * a lead stayed "Trial" after being billed, and Ravi Stores showed 0 trades after three years. This is the ONE bump for a party the
 * bill NAMES: txn_count + 1, last_txn_at = the bill's own moment. It UPDATEs a row that exists (the counter picks from the list) and
 * never inserts; a party that is also a recipient is bumped by the recipient block, not here (the caller skips it — no double count).
 * The stage "customer" is DERIVED from txn_count (assemble(), isLead(), routes/crm.js IS_CUSTOMER) — no second writer, no new group.
 * One statement, inside the bill's transaction (the caller wraps it in a savepoint: a CRM write never fails a chit, D-065).
 */
/** whom a counter bill NAMES (business_json.customer) — books-hooks.partyFromCustomer is the one reading of that slot; this is its CRM door */
const namedParty = (bj) => require('./books-hooks').partyFromCustomer(bj && typeof bj === 'object' ? bj.customer : null);

/** when a bill was made, for the customer's last purchase: books-hooks.postingMoment, the ONE moment of a bill (its own billed_at, else the send; FW24-W04: a July bill keyed in December is a July purchase). `now` = the send's clock */
function billMoment(business, now) {
  const sent = new Date(now || require('./shop-clock').nowMs()).toISOString();
  const moment = String(require('./books-hooks').postingMoment({ business_json: business, created_at: sent }));
  return isCalendarMoment(moment) ? moment : sent;
}
/** a moment the database can store: it reads as a time, and its day is on the calendar (31 February is not, and would lose the count) */
function isCalendarMoment(moment) {
  return !Number.isNaN(Date.parse(moment)) && require('./books-period').isCalendarDay(moment.slice(0, 10));
}

/** bills to count ($4, 0 = activity only); the last purchase is never moved back (an older bill that arrives late counts, and leaves the date) */
const TRADED_SQL = `UPDATE customer_list SET txn_count = COALESCE(txn_count, 0) + $4, last_txn_at = GREATEST(COALESCE(last_txn_at, '-infinity'::timestamptz), COALESCE($3::timestamptz, NOW()))
      WHERE owner_entity_id = $1 AND customer_identity_id = $2 RETURNING customer_identity_id AS party_id, txn_count, last_txn_at`;
/** counts a party's bill and moves its last activity (the ONE writer of customer_list.txn_count / last_txn_at); opt.bills = how many bills to count (the books-only path; default 1) → the row or null */
async function traded(db, owner, party_id, at, opt) {
  if (!UUID.test(String(party_id || '')) || String(party_id) === String(owner)) return null;
  const row = await db.query(TRADED_SQL, [owner, party_id, at || null, opt ? Math.max(0, Number(opt.bills) || 0) : 1]);
  return row.rows[0] || null;
}

/**
 * CRM-246: a cheque RECEIVED from (or issued to) this party that has not cleared is money in flight and posts nothing yet, so dues do not show it — and removing the party would hide whose it is.
 * Asked of the books payment reader (books-store.cheques: received · deposited, or no status row yet), narrowed to the party; a shop without the books tables has no cheques → nothing held.
 * 409 HAS_DUES in words (the code the Remove button already reads); the held cheque is named by its number when it has one.
 */
async function refuseHeldCheque(conn, owner, id) {
  if (!(await require('./schema').hasTable('books_payment'))) return;
  const held = await require('./books-store').cheques(conn, owner, false, 1, id);
  if (!held.length) return;
  const no = held[0].cheque_no ? ' (no. ' + held[0].cheque_no + ')' : '';
  throw require('./crm-followups').bad('A cheque' + no + ' is held for this party and has not cleared. Clear or cancel it before you remove them.', 409, 'HAS_DUES');
}

/** a party with money open on either side is refused 409 HAS_DUES; one whose dues could not be read is refused 409 DUES_UNKNOWN; otherwise nothing (the one dues check removeParty makes) */
function mustHaveNoDues(owed) {
  if (!owed || !(owed.open_side || owed.unknown)) return;
  const unread = !!owed.unknown;
  throw require('./crm-followups').bad(unread ? 'We could not read what this party owes just now, so it was not removed. Try again in a moment.' : 'There are open dues on this party.', 409, unread ? 'DUES_UNKNOWN' : 'HAS_DUES');
}
/**
 * removeParty(owner, id) — "Remove from my parties" (Q10), the ONE remove for a customer AND a supplier row (R8: the Suppliers screen's own
 * hard DELETE is gone). It HIDES both lists' rows — nothing is deleted — and refuses while EITHER side has money open (R10: ₹5,000 owed
 * each way nets to 0 but is not settled). The caller has already answered who may (owner only). 404 NOT_FOUND · 409 HAS_DUES.
 */
async function removeParty(owner, id) {
  const found = await partyById(owner, id, { noEmail: true });
  if (!found || found.merged_from) throw require('./crm-followups').bad('Not your party.', 404, 'NOT_FOUND');
  const owed = found.party.dues;
  mustHaveNoDues(owed);
  await withEntity(owner, async (conn) => {
    await refuseHeldCheque(conn, owner, id);
    await conn.query(`UPDATE customer_list SET hidden_at = now() WHERE owner_entity_id = $1 AND customer_identity_id = $2 AND hidden_at IS NULL`, [owner, id]);
    await conn.query(`UPDATE supplier_list SET hidden_at = now() WHERE owner_entity_id = $1 AND supplier_entity_id = $2 AND hidden_at IS NULL`, [owner, id]);
  });
  return { party_id: id };
}

module.exports = { mustHaveNoDues, foldPair,
  lastBillDay,
  withUnbilled,
  removeParty,
  isLead,
  isCustomer,
  roleCounts,
  markLate,
  CAP: LIST_CAP, PAGE: require('./crm-firm-read').PAGE,
  UUID,
  rows,
  dues,
  crmDues: PartyMoney.crmDues,
  assemble,
  list,
  one: partyById,
  kindOf,
  readerFacts,
  shopRule,
  iso: toIso,
  num,
  withEntity,
  trySavepoint,
  traded,
  namedParty,
  billMoment
};
