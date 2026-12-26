/* OWNS the trade-readiness roll-up: the entity's standards, the gathered documents and the destination-resolved lanes
 * CALLED BY lib/forms, kyb, profile; routes/chits, entities, governance
 * FLOW standard keys (boilerplate or global) -> docs -> gathered evidence -> items (+ the India-only GST invoice-header item) -> summary
 * CARD 23-compliance-trade-and-attestation/trade-readiness */
const versionref = require('./versionref');
const log = require('./logger');
// lib/readiness.js — TRADE READINESS roll-up + destination-resolved lanes. GENERIC: requirements are DERIVED from
// rules + attributes, never enumerated. The bridge (b91): required = HOME rules (origin export) ∪ DESTINATION rules
// (their import) ∪ UNIVERSAL (org quality, product hazard). Each STANDARD carries the predicate; resolution matches.
// See SPEC-trade-lane-confidence.md. Guidance on each gap = go as far as we can verify, GUIDE the rest.
const { query, withEntity } = require('../db');
const { paperState } = require('./days-left');

// ── shared helpers ──────────────────────────────────────────────────────────
async function docsFor(keys) {
  if (!keys || !keys.length) return [];
  try {
    const result = await query(
      `SELECT standard_key, doc_key, title, scope, frequency, display_order
         FROM standard_document WHERE standard_key = ANY($1) ORDER BY standard_key, display_order`,
      [keys]
    );
    return result.rows;
  } catch (e) {
    log.fellBack('readiness docsFor: the read failed — answered with none', e);
    return [];
  }
}
async function gatheredFor(entity_id) {
  const map = {};
  try {
    const History = require('./paper-history');
    const earlier = (await History.there()) ? History.EARLIER : { columns: '', join: '' }; /* CMP-62: what each paper said before its last change */
    const gatheredRows = await withEntity(entity_id, (c) =>
      c.query(`SELECT held.standard_key, held.doc_key, held.status, held.evidence_ref, held.valid_until, held.verification${earlier.columns} FROM entity_compliance held ${earlier.join} WHERE held.entity_id = $1`, [entity_id])
    );
    for (const row of gatheredRows.rows) map[row.standard_key + '|' + row.doc_key] = row;
  } catch (e) {
    log.fellBack('readiness gatheredFor: the read failed — carried on without it', e);
  }
  return map;
}
// the TRUST RUNG of a gathered clearance: verified (registry-checked) > attested (a party vouched) > documented
// (a chit/document on the rail) > declared (a bare claim). Derived from the verification stamp + the evidence.
function rungOf(evidence) {
  if (!evidence) return null;
  const v = evidence.verification || {};
  if (v.method === 'registry') return 'verified';
  if (v.method === 'attested') return 'attested';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(evidence.evidence_ref || ''))) return 'documented'; // an evidence chit_id
  return 'declared';
}
/** CMP-62: when a record from before the last save is kept, until when it ran and when it was replaced */
const earlierOf = (evidence) => (evidence && evidence.earlier_at ? { earlier: { valid_until: evidence.earlier_until || null, replaced_at: evidence.earlier_at } } : {});
function buildItems(docs, gathered, guidanceByStd) {
  const today = require('./shop-clock').today();
  return docs.map((item) => {
    const evidence = gathered[item.standard_key + '|' + item.doc_key];
    let status = 'pending';
    if (evidence) {
      status = evidence.status || 'gathered';
      const { paper } = paperState(evidence.valid_until, today); /* the ONE days-left count (lib/days-left): the last valid day is still valid */
      if (paper === 'expired') status = 'expired';
      else if (paper === 'renew_soon') status = 'expiring';
    }
    const isMet = status === 'gathered' || status === 'expiring';
    return {
      ...earlierOf(evidence),
      standard: item.standard_key,
      doc: item.doc_key,
      title: item.title,
      scope: item.scope,
      frequency: item.frequency,
      status,
      rung: evidence ? rungOf(evidence) : null,
      evidence_ref: (evidence && evidence.evidence_ref) || null,
      valid_until: (evidence && evidence.valid_until) || null,
      verified_at: (evidence && evidence.verification && evidence.verification.verified_at) || null, // WHEN the platform confirmed it
      verified_by: (evidence && evidence.verification && evidence.verification.provider) || null, // which source confirmed it
      guidance: (!isMet && guidanceByStd && guidanceByStd[item.standard_key]) || null
    }; // guide the rest
  });
}
function summarize(items) {
  const metCount = items.filter((item) => item.status === 'gathered' || item.status === 'expiring').length;
  return {
    total: items.length,
    met: metCount,
    pending: items.filter((item) => item.status === 'pending').length,
    expiring: items.filter((item) => item.status === 'expiring').length,
    expired: items.filter((item) => item.status === 'expired').length,
    ready: items.length > 0 && items.every((item) => item.status === 'gathered' || item.status === 'expiring'),
    percent: items.length ? Math.round((metCount / items.length) * 100) : 0,
    verified: items.filter((item) => item.rung === 'verified').length,
    attested: items.filter((item) => item.rung === 'attested').length,
    documented: items.filter((item) => item.rung === 'documented').length
  };
}

// ── the entity's own standards (boilerplate, else global) — the non-destination "My readiness" ──
async function standardKeysFor(entity_id, origin, loadActive = activeStandards) {
  try {
    const { entityBoilerplateKey, resolveBoilerplate } = require('./boilerplate');
    const boilerplateKey = await entityBoilerplateKey(withEntity, entity_id);
    if (boilerplateKey) {
      const boilerplate = await resolveBoilerplate(boilerplateKey);
      if (boilerplate && boilerplate.standards) {
        const k = Object.values(boilerplate.standards).map((item) => versionref.keyOf(item));
        if (k.length) return k;
      }
    }
  } catch (e) {
    log.fellBack('readiness standardKeysFor: the read failed — carried on without it', e);
  }
  try {
    const rows = await loadActive(); /* red1128: the one read of the active standards, shared with the floor below */
    return rows.filter((x) => homeRuleHolds(x, origin)).map((x) => x.standard_key); /* K-F-06: a shop sees the standards of ITS country (and the ones for any), not every country's */
  } catch (e) {
    log.fellBack('readiness standardKeysFor: the read failed — answered with none', e);
    return [];
  }
}
/** N2: the GST Rule 46 invoice-header item belongs to India's pack - a shop of another country (or none stated) is not asked for it */
function isIndiaParty(party) {
  return String(party.country || '').toUpperCase() === 'IN';
}
const GSTIN_PROOF = new Map([
  ['verified', 'verified against the registry'],
  ['checked', 'check digit and state agree']
]);
/** how the GSTIN on the bills was proved, in words: registry · check digit and state · copied from the store's system · as typed; then its date and any profile issues */
function gstinNoteOf(gstinField, issues) {
  const how = gstinField.rung === 'copied' ? 'copied from ' + (gstinField.source || "the store's system") : GSTIN_PROOF.get(gstinField.rung) || 'as typed';
  return 'GSTIN ' + how + (gstinField.as_of ? ' · ' + String(gstinField.as_of).slice(0, 10) : '') + (issues.length ? ' · ⚠ ' + issues.map((item) => item.issue).join('; ') : '');
}
/** the invoice-header clearance item: gathered when the supplier details are complete, else pending with what is missing */
function invoiceHeaderItem(party, rung, note) {
  return {
    standard: 'IN-GST',
    doc: 'invoice_header',
    title: 'Invoice header — supplier details (GST Rule 46)',
    scope: 'org',
    frequency: 'once',
    status: party.complete ? 'gathered' : 'pending',
    rung,
    evidence_ref: null,
    valid_until: null,
    verified_at: null,
    verified_by: null,
    guidance: party.complete ? note : 'Missing: ' + party.missing.join(', ') + ' — ' + party.fix
  };
}
/** FLOOR: never empty while active standards exist — the docs of every active standard the home rule holds, when the resolved keys gave none */
async function floorDocs(activeOnce, home, keys, docs) {
  try {
    const floorKeys = (await activeOnce()).filter((x) => homeRuleHolds(x, home)).map((x) => x.standard_key);
    const standardDocs = await docsFor(floorKeys);
    if (standardDocs.length) return { keys: floorKeys, docs: standardDocs };
  } catch (e) {
    log.fellBack('readiness resolveReadiness: the read failed — carried on without it', e);
  }
  return { keys, docs };
}
/** the roll-up of one entity's trade readiness: resolved standards -> docs -> gathered evidence -> items, plus the invoice-header, GSTIN and registration-word rows */
async function resolveReadiness(entity_id) {
  const home = await originOf(entity_id);
  const activeOnce = once_(activeStandards);
  let keys = await standardKeysFor(entity_id, home, activeOnce);
  let docs = await docsFor(keys);
  if (!docs.length) ({ keys, docs } = await floorDocs(activeOnce, home, keys, docs));
  const items = buildItems(docs, await gatheredFor(entity_id), null);
  /* ⭐ the INVOICE HEADER is a clearance too (GST Rule 46 — Athi, 2026-09-04: "tied with trade ready"): the same
     reader the Invoice row uses, so the two can never disagree. Never fails the roll-up if the read itself fails. */
  const partyOnce = once_(() => require('./profile').invoiceParty(entity_id)); /* red1128: ONE read of the bills' party for the header, the GSTIN row and the registration word */
  try {
    const party = await partyOnce();
    const { rung, note } = await headerRungOf(entity_id, party);
    /* N2: the GST Rule 46 invoice-header item belongs to India's pack - any other shop (or none stated) is not asked for it */
    if (isIndiaParty(party)) items.push(invoiceHeaderItem(party, rung, note));
  } catch (e) {
    log.fellBack('readiness resolveReadiness: the helper failed — carried on without it', e);
  }
  /* ⭐ ONE GSTIN (walk 2026-10-09, K1): the GST Registration row said NOT HELD while the shop's bills printed its GSTIN — two answers to one
     fact. The counter reads the GSTIN from invoiceParty (identity column, else the profile vault), so this row reads THE SAME. Held with no
     registry proof is 'declared' — said so, never 'not held'. */
  try {
    if (items.some((item) => item.standard === 'gst-registration' && item.status === 'pending'))
      adoptBillGstin(items, await partyOnce());
  } catch (e) {
    log.fellBack('readiness resolveReadiness: the helper failed — carried on without it', e);
  }
  /* E-F-02 (walk E, 21 Nov): the registration's NAME is the shop's country's, never India's GSTIN on an Australian shop (ABN) */
  try {
    const party = await partyOnce();
    countryRegistrationWords(items, party && party.country);
  } catch (e) {
    log.fellBack('readiness resolveReadiness: the registration word failed — left as stored', e);
  }
  return { standards: keys, clearances: items, summary: summarize(items) };
}
/** the invoice-header clearance's rung and note: the LOWEST rung of the fields it is made of, and how the GSTIN was proved; a failed read leaves what was set so far (log only) */
async function headerRungOf(entity_id, party) {
  const profile = require('./profile');
  const profileMap = require('./profile-map');
  /* ⭐ THE RUNG FOLLOWS THE PROFILE MAP (Athi, 2026-09-05: "that should get Trade ready updated, so when another connects from
     the supplier network it reflects better"). The header's rung is the LOWEST rung among the fields it is made of:
     declared (typed) → documented (copied from the store's own books, or checked by our arithmetic) → verified (registry).
     A counterparty reading this entity's readiness sees the same item, so the view improves the moment the sync runs. */
  let rung = party.complete ? 'declared' : null,
    note = null;
  try {
    const assessment = profileMap.assess(await profile.profileValues(entity_id));
    const nestedKeys = ['legal_name', 'gstin', 'state', 'address'].concat(assessment.fields.phone.value ? ['phone'] : assessment.fields.email.value ? ['email'] : []);
    const rungs = nestedKeys.map((item) => (assessment.fields[item] && assessment.fields[item].rung) || 'declared');
    const lowest = rungs.reduce((total, item) => (profileMap.rank(item) < profileMap.rank(total) ? item : total), 'verified');
    if (party.complete) rung = lowest === 'verified' ? 'verified' : lowest === 'declared' ? 'declared' : 'documented';
    const gstinField = assessment.fields.gstin;
    if (party.complete && gstinField && gstinField.value) note = gstinNoteOf(gstinField, assessment.issues);
  } catch (e) {
    log.fellBack('readiness resolveReadiness: failed — carried on without it', e);
  }
  return { rung, note };
}
/** a function that runs once and hands the same promise to every later caller */
function once_(make) {
  let held = null;
  return () => held || (held = make());
}
/** the GST Registration row reads the GSTIN the bills print (invoiceParty): held with no registry proof is 'declared' — pure, tested */
function adoptBillGstin(items, party) {
  const row = (items || []).find((item) => item.standard === 'gst-registration' && item.doc === 'gstn');
  if (!row || row.status !== 'pending' || !party || !party.gstin) return false;
  row.status = 'gathered';
  row.rung = 'declared';
  row.guidance = 'Declared, not yet verified against the GST registry — this is the GSTIN ' + party.gstin + ' your bills print.';
  return true;
}

/**
 * countryRegistrationWords(items, country) → the items, the India-worded GST-registration row said in the shop's own country's word (pack tax id name: ABN · TRN …);
 * India (or no stated country) keeps the stored title. Pure on `items` (changes the rows in place), tested.
 */
function countryRegistrationWords(items, country) {
  const code = String(country || '').toUpperCase();
  if (!code || code === 'IN') return items;
  const word = require('./profile').taxIdWordOf(code);
  if (!word) return items;
  (items || []).forEach((item) => {
    if (item.standard !== 'gst-registration' || item.doc !== 'gstn') return;
    item.title = word + ' — tax registration';
    if (item.guidance) item.guidance = String(item.guidance).replace(/GSTIN/g, word).replace(/GST registry/g, 'tax registry');
  });
  return items;
}

// ── b91 · TRADE LANES — the generic bridge (origin rules ∪ destination rules ∪ universal) ──
async function jurisdictions() {
  /* a two-letter key reads as the country's own name (country-setup.nameOf — the one name reader), so the pre-b538 'Domestic (India)' row
     never tells a shop elsewhere that India is home; GULF and other groupings keep the table's name */
  const { nameOf } = require('./country-setup');
  try {
    const result = await query(`SELECT dest_key, name, domestic FROM jurisdiction ORDER BY display_order`);
    return result.rows.map((x) => {
      const n = codeOf(x.dest_key) ? nameOf(x.dest_key) : null;
      return { ...x, name: n && n !== x.dest_key ? n : x.name };
    });
  } catch (e) {
    log.fellBack('readiness jurisdictions: the read failed — answered with none', e);
    return [];
  } /* pre-b91: no lanes, said by an empty list */
}
/* TRADE-SRV1 G2: no sector stated → no product categories (only the rules that apply to every product), never 'paint' */
async function verticalCategories(vertical) {
  if (!vertical) return [];
  try {
    const result = await query(`SELECT category FROM vertical_category WHERE vertical = $1`, [vertical]);
    return result.rows.map((x) => x.category);
  } catch (e) {
    log.fellBack('readiness verticalCategories: the read failed — answered with none', e);
    return [];
  } /* pre-b91: no categories — the rules for every product still show */
}

/* ⭐⭐ TRADE-SRV1 G2 · A LANE STARTS FROM THE SHOP'S STATED COUNTRY AND SECTOR — asked, never India / paint. Both readers already exist:
   the country is lib/country-setup's (identities.country, CONFIRMED by the Country setup step — the column's 'IN' default is not a statement,
   b299 ⚠️), the sector is the governance profile's (entity_profile.sectors, lib/profile.getProfile). A query value wins (the screen's picker).
   An unstated value comes back in `asked` with a CODE the client branches on (never a regex over the sentence). */
const ORIGIN_UNSTATED = 'Say which country you trade from in Country setup — every lane starts there.';
const SECTOR_UNSTATED = "Say what you sell (your sector) to see each market's product rules. Until then only the rules for every product show.";
const codeOf = (v) => {
  const c = String(v == null ? '' : v)
    .trim()
    .toUpperCase();
  return /^[A-Z]{2}$/.test(c) ? c : null;
};
/** statedOrigin(st) → the shop's country when the owner has stated it, else null — st is country-setup.status(); pure, tested */
function statedOrigin(st) {
  return st && st.country && !st.required ? codeOf(st.country.code) : null;
}
/** asks(origin, vertical) → { asked: ['origin'|'sector'], code, why } — pure, tested */
function asks(origin, vertical) {
  const asked = [];
  if (!origin) asked.push('origin');
  if (!vertical) asked.push('sector');
  return {
    asked,
    code: !origin ? 'ORIGIN_UNSTATED' : !vertical ? 'SECTOR_UNSTATED' : null,
    why: !origin ? ORIGIN_UNSTATED : !vertical ? SECTOR_UNSTATED : null
  };
}
/** originOf(entity) → the shop's stated country or null (country-setup.status — cached a minute per shop) */
async function originOf(entity_id) {
  try {
    return statedOrigin(await withEntity(entity_id, (h) => require('./country-setup').status(h, entity_id)));
  } catch (e) {
    log.warn('readiness.origin_unread', { entity_id, error: String(e && e.message).slice(0, 200) });
    return null;
  } /* the shop is asked, not told India */
}
/** laneOf(entity, { vertical, origin }) → { origin, vertical, asked, code, why } — the query's values, else the shop's stated ones */
async function laneOf(entity_id, request) {
  const asked = request || {};
  let origin = codeOf(asked.origin),
    vertical = asked.vertical ? String(asked.vertical).trim().toLowerCase().slice(0, 40) || null : null;
  if (!origin) origin = await originOf(entity_id);
  if (!vertical) {
    try {
      vertical = (await require('./govresolve').verticalOf(entity_id)).key;
    } catch (e) {
      /* VERT-1: THE resolver (constitution → identity → declared sector) */
      log.warn('readiness.sector_unread', { entity_id, error: String(e && e.message).slice(0, 200) });
    }
  }
  return { origin, vertical, ...asks(origin, vertical) };
}
async function activeStandards() {
  try {
    const result = await query(
      `SELECT DISTINCT ON (standard_key) standard_key, title, applicability, guidance FROM standard_source WHERE active = true AND COALESCE(facet,'') <> 'commerce' ORDER BY standard_key, minted_at DESC`
    );
    return result.rows;
  } catch (e) {
    log.fellBack('readiness activeStandards: the read failed — answered with none', e);
    return [];
  }
}
/** the HOME rule of a standard, the one reading of applicability.origin: empty or 'any' = every country; a shop whose country is not stated (null) is not narrowed */
function homeRuleHolds(standard, origin) {
  const origins = (standard.applicability || {}).origin || [];
  return !origins.length || origins.indexOf('any') >= 0 || !origin || origins.indexOf(origin) >= 0;
}
// ⭐ THE ALGORITHM — a standard applies to a lane (origin → destination, product categories) if its home-rule, its
// destination-rule, its cross-border flag AND its category all match. An empty condition = "not conditioned on this".
function standardApplies(standard, origin, dest_key, categories) {
  const applicability = standard.applicability || {},
    origins = applicability.origin || [],
    destinations = applicability.destination || [],
    cats = applicability.categories || [];
  const originOk = !origins.length || origins.indexOf('any') >= 0 || origins.indexOf(origin) >= 0; /* a lane's origin is always stated here: not homeRuleHolds, which lets an unstated one through */
  const destOk = !destinations.length || destinations.indexOf('any') >= 0 || destinations.indexOf(dest_key) >= 0;
  const crossOk = !applicability.cross_border || origin !== dest_key; // export-only rules (e.g. export policy)
  const catOk = !cats.length || cats.some((item) => categories.indexOf(item) >= 0);
  return originOk && destOk && crossOk && catOk;
}

/* T2-NATDEF's originOf (the profile's country) is superseded by the one above (INT6c): the STATED country from Country setup, asked with a code when none */
// resolveForDestination(entity, dest, vertical, origin) → readiness DERIVED for exporting FROM origin TO dest, w/ guidance.
async function resolveForDestination(entity_id, dest_key, vertical, origin) {
  const lane = await laneOf(entity_id, { vertical, origin }); /* G2: stated or asked — never India / paint */
  origin = lane.origin;
  const juris = await jurisdictions(),
    jurisdiction = juris.find((x) => x.dest_key === dest_key);
  if (!origin)
    return {
      origin: null,
      vertical: lane.vertical,
      destination: dest_key,
      dest_name: (jurisdiction && jurisdiction.name) || dest_key,
      domestic: false,
      asked: lane.asked,
      code: lane.code,
      why: lane.why,
      standards: [],
      clearances: [],
      summary: summarize([])
    };
  const cats = await verticalCategories(lane.vertical);
  const stds = (await activeStandards()).filter((item) => standardApplies(item, origin, dest_key, cats));
  const keys = stds.map((item) => item.standard_key);
  const guidance = {};
  for (const s of stds) guidance[s.standard_key] = s.guidance;
  const items = buildItems(await docsFor(keys), await gatheredFor(entity_id), guidance);
  return {
    origin,
    vertical: lane.vertical,
    destination: dest_key,
    dest_name: (jurisdiction && jurisdiction.name) || dest_key,
    domestic: dest_key === origin,
    asked: lane.asked,
    code: lane.code,
    why: lane.why,
    standards: keys,
    clearances: items,
    summary: summarize(items)
  };
}

// resolveLaneMatrix(entity, vertical, origin) → readiness % per destination + gap standards (the eye-opener). All DERIVED.
async function resolveLaneMatrix(entity_id, vertical, origin) {
  const lane = await laneOf(entity_id, { vertical, origin }); /* G2: stated or asked — never India / paint */
  origin = lane.origin;
  if (!origin) return { vertical: lane.vertical, origin: null, asked: lane.asked, code: lane.code, why: lane.why, lanes: [] };
  const juris = await jurisdictions(),
    cats = await verticalCategories(lane.vertical);
  const allStds = await activeStandards(),
    gathered = await gatheredFor(entity_id);
  const titles = {};
  for (const s of allStds) titles[s.standard_key] = s.title;
  /* ONE documents read for every lane (was one per lane — a per-row query that grew with b538's two lanes) */
  const perLane = juris.map((item) => allStds.filter((standard) => standardApplies(standard, origin, item.dest_key, cats)).map((entry) => entry.standard_key));
  const allDocs = await docsFor([...new Set([].concat(...perLane))]);
  const out = [];
  for (const [i, d] of juris.entries()) {
    const keys = perLane[i];
    const items = buildItems(
      allDocs.filter((x) => keys.indexOf(x.standard_key) >= 0),
      gathered,
      null
    );
    const summary = summarize(items);
    const gapKeys = [...new Set(items.filter((item) => item.status !== 'gathered' && item.status !== 'expiring').map((item) => item.standard))];
    /* domestic = the lane whose key is the shop's own country (G2) — computed, not the table's flag (which said India for every shop) */
    out.push({
      dest_key: d.dest_key,
      dest_name: d.name,
      domestic: d.dest_key === origin,
      percent: summary.percent,
      met: summary.met,
      total: summary.total,
      ready: summary.ready,
      gaps: gapKeys.map((item) => titles[item] || item)
    });
  }
  return { vertical: lane.vertical, origin, asked: lane.asked, code: lane.code, why: lane.why, lanes: out };
}

/** the evidence reference as it may be kept (SEC-102): a UUID-shaped one must be a chit this shop holds, else it is dropped */
async function ownedRef(entity_id, evidence_ref) {
  // T4 (reviewer 2026-07-13) — `documented` must mean a REAL evidence chit owned by this entity, not just a UUID-shaped
  // string. If evidence_ref looks like a chit_id but no owned chit exists, null it so rungOf() drops to `declared`.
  let ref = evidence_ref || null;
  if (ref && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(ref))) {
    try {
      const statusCheck = await withEntity(entity_id, (handle) => handle.query('SELECT 1 FROM chit_status WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [ref, entity_id])); /* SEC-102: owned = THIS shop's copy, said in the query, not left to RLS */
      if (!statusCheck.rows.length) ref = null; // no owned chit behind it → not a document on the rail
    } catch (e) {
      ref = null; /* SEC-102: FAIL CLOSED. A check that could not run proves nothing, and a kept ref shows as "documented" (rungOf) */
      log.fellBack('readiness: the ownership read failed — the evidence ref is dropped, the clearance stays declared', e);
    }
  }
  return ref;
}
// gatherDocument — record/refresh a gathered clearance for the acting entity.
async function gatherDocument(entity_id, { standard_key, doc_key, evidence_ref, valid_until, status, verification, trusted }) {
  if (!standard_key || !doc_key) {
    const e = new Error('standard_key and doc_key required');
    e.status = 400;
    throw e;
  }
  // T1 (reviewer 2026-07-13) — defense in depth: the verification stamp is the PLATFORM's attestation. Only a TRUSTED
  // caller (the /verify path) may assert 'registry'/'attested'. Any untrusted verification claiming those is dropped,
  // so rungOf() can never mint 'verified'/'attested' from an entity's own write, even if a future caller forgets.
  let checked = verification || {};
  if (!trusted && (checked.method === 'registry' || checked.method === 'attested')) checked = {};
  const ref = await ownedRef(entity_id, evidence_ref);
  const History = require('./paper-history');
  const kept = await History.there();
  if (!kept) log.warn('readiness: no history could be kept of this paper, the history table is not in this database (b974)', { entity_id });
  const next = { status: status || 'gathered', evidence_ref: ref, valid_until: valid_until || null, verification: checked };
  return withEntity(entity_id, async (handle) => {
    if (kept) await History.keep(handle, entity_id, { standard_key, doc_key }, next); /* CMP-62: the row as it stands, in the same transaction */
    return handle.query(
      `INSERT INTO entity_compliance (entity_id, standard_key, doc_key, status, evidence_ref, valid_until, verification)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
     ON CONFLICT (entity_id, standard_key, doc_key)
       DO UPDATE SET status = EXCLUDED.status, evidence_ref = EXCLUDED.evidence_ref, valid_until = EXCLUDED.valid_until,
         /* CMP-62: a check belongs to the number or document it was made on. A new one with no check of its own drops it; the same one saved again keeps it */
         verification = CASE WHEN EXCLUDED.verification <> '{}'::jsonb THEN EXCLUDED.verification
           WHEN EXCLUDED.evidence_ref IS NOT DISTINCT FROM entity_compliance.evidence_ref THEN entity_compliance.verification ELSE '{}'::jsonb END,
         gathered_at = now()`,
      [entity_id, standard_key, doc_key, next.status, next.evidence_ref, next.valid_until, JSON.stringify(next.verification)]
    );
  });
}

module.exports = {
  homeRuleHolds,
  rungOf,
  resolveReadiness,
  resolveForDestination,
  resolveLaneMatrix,
  gatherDocument,
  adoptBillGstin,
  countryRegistrationWords,
  activeStandards,
  standardApplies,
  verticalCategories,
  laneOf,
  originOf,
  statedOrigin,
  asks,
  ORIGIN_UNSTATED,
  SECTOR_UNSTATED
};
