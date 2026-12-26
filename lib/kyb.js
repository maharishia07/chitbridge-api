// lib/kyb.js — the "KNOW YOUR BUSINESS" value panel. Computes facts from data CB ALREADY holds, each carrying a TRUST
// OWNS      the Know-Your-Business facts, each with its trust rung, computed from data already held
// FLOW      entity context → section builders (withEntity) → { facts, rungs } for routes/kyb.js
// CARD      21-compliance-attestation-and-trade/know-your-business
// CALLED BY lib/entity-header.js, routes/kyb.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// RUNG. NOT a governance feature and makes no governance claim. Four sections, each behind a small internal interface
// (input: entity context → output: { facts, rungs }) so they can be recomposed/moved later without rework.
// Discipline (same as the security work): entity-scoped withEntity · rungs written by the PLATFORM (never a client
// field — the T1 rule) · fail-closed · thresholds/windows are CONFIG (not constants) · numbers rounded at the edge.
// See CB-CLI-DIRECTIVE-know-your-business-panel.
const { withEntity } = require('../db');
const log = require('./logger');
const counterBill = require('./counter-bill'); /* ACC-206 C4: the ONE pick of a bill's total, as SQL */
const { daysLeft } = require('./days-left');
const readiness = require('./readiness');
const govresolve = require('./govresolve'); /* VERT-13: THE resolver of the shop's trade */
const profile = require('./profile');
const limits = require('./limits');

// ── CONFIG (cascade-config, NOT hardcoded constants) — env-overridable now; move to the governance cascade later. ──
function cfg() {
  return {
    EXPIRY_WINDOW_DAYS: limits.intFromEnv('KYB_EXPIRY_WINDOW_DAYS', 60), // "expiring soon" window
    CONCENTRATION_FLAG_PCT: limits.numFromEnv('KYB_CONCENTRATION_PCT', 40, { max: 100 }), // flag a buyer above this % of business
    FIELD_CACHE_HOURS: limits.intFromEnv('KYB_FIELD_CACHE_HOURS', 24, { min: 0 }),
    // STRUCTURAL requirements are NOT certificates — they can't be acquired now (turnover, track record, plant size).
    // Config-driven so the list is data, not code. Seeded minimally; extend in the cascade. `markets` = where it applies.
    STRUCTURAL: JSON.parse(process.env.KYB_STRUCTURAL || 'null') || [
      {
        key: 'turnover-threshold',
        label: 'Minimum annual turnover',
        note: 'Some tenders/markets require a turnover floor — a structural gap, not a certificate.',
        markets: ['EU', 'US']
      },
      {
        key: 'track-record',
        label: 'Multi-year export track record',
        note: 'Built over time by trading — cannot be acquired now.',
        markets: ['EU', 'US', 'JP']
      }
    ]
  };
}
const round1 = (n) => Math.round(Number(n || 0) * 10) / 10;
const daysUntil = (d, zone) => daysLeft(d, require('./shop-clock').today(zone)); /* the ONE days-left count, on the shop's day where the caller knows it */

// ── SECTION 1 · YOURSELF — what you hold, and how much to trust it. Reads entity_profile + entity_compliance. ──
async function yourself(entity_id) {
  const rd = await readiness.resolveReadiness(entity_id).catch(() => ({ clearances: [] }));
  const win = cfg().EXPIRY_WINDOW_DAYS;
  /* K4: which of these apply to THIS business - held ones always; the rest by the standard's own applicability at the shop's home country and sector
     (the same rule the trade lanes use: readiness.standardApplies). A paper with no standard row (one the shop added, the invoice header) applies. */
  let stds = null,
    cats = [],
    home = null; /* GOV-AU1: unknown home → only the standards that apply anywhere */
  try {
    const p = await profile.getProfile(entity_id).catch(log.orElse('kyb yourself: failed — answered with an empty set', {}));
    const declared = (p && p.sectors) || [];
    const sec = govresolve.sectorsOrTrade(declared, declared.length ? null : await govresolve.verticalOf(entity_id)); /* VERT-13 */
    home = await readiness.originOf(entity_id); /* TRADE-SRV1 G2: the stated country (getProfile carries no `country` — this was always null) */
    for (const s of sec.slice(0, 3)) cats = cats.concat(await readiness.verticalCategories(s));
    stds = {};
    for (const s of await readiness.activeStandards()) stds[s.standard_key] = s;
  } catch (e) {
    log.fellBack('kyb yourself: failed — answered with nothing', e);
    stds = null;
  }
  const appliesTo = (c) => {
    if (c.status === 'gathered' || c.status === 'expiring') return true;
    const s = stds && stds[c.standard];
    return s ? readiness.standardApplies(s, home, home, cats) : true;
  };
  const credentials = (rd.clearances || []).map((item) => {
    const left = daysUntil(item.valid_until, home);
    return {
      applies: appliesTo(item),
      standard: item.standard,
      doc: item.doc,
      title: item.title || item.doc,
      rung: item.rung || null, // platform-written (verified/documented/declared); never from a client field
      held: item.status === 'gathered' || item.status === 'expiring',
      valid_until: item.valid_until || null,
      expiring: left != null && left >= 0 && left <= win, // inside the expiry window
      expired: left != null && left < 0,
      days_left: left
    };
  });
  const held = credentials.filter((item) => item.held);
  return {
    section: 'yourself',
    facts: {
      credentials,
      watched: credentials.map((item) => ({ standard: item.standard, title: item.title, held: item.held })), // the list CB watches — user-extendable (the additions are the roadmap)
      summary: {
        held: held.length,
        total: credentials.length,
        verified: held.filter((item) => item.rung === 'verified').length,
        documented: held.filter((item) => item.rung === 'documented').length,
        declared: held.filter((item) => item.rung === 'declared').length,
        expiring: credentials.filter((item) => item.expiring).length
      }
    },
    note: 'Every credential shows its trust rung. `declared` = you typed it; `documented` = a real owned evidence chit; `verified` = confirmed at the source registry.'
  };
}

// A user can ADD a credential CB has never heard of (village NOC, municipal licence). Lands `declared`; rises to
// `documented` only with a real owned evidence chit — reuses gatherDocument (which enforces the ownership check + strips
// any client-supplied verification, so it can NEVER mint verified/attested from a self-write). standard_key is the caller's.
async function addCredential(entity_id, { title, standard_key, doc_key, evidence_ref, valid_until }) {
  const std = String(
    standard_key ||
      'custom-' +
        String(title || '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .slice(0, 40)
  ).slice(0, 60);
  const doc = String(doc_key || 'certificate').slice(0, 60);
  if (!title && !standard_key) {
    const e = new Error('a title or standard_key is required');
    e.status = 400;
    throw e;
  }
  // NO verification passed → at most `documented` (with an owned chit) or `declared`. Platform sets the rung.
  await readiness.gatherDocument(entity_id, { standard_key: std, doc_key: doc, evidence_ref, valid_until, status: 'gathered' });
  return { added: { standard: std, doc, title: title || std } };
}

// ── SECTION 2 · POSITION — what you can reach, and what blocks the rest. Reads Section 1 + lane requirement rules. ──
async function position(entity_id, { vertical, origin } = {}) {
  /* TRADE-SRV1 G2: resolveLaneMatrix reads the stated country and sector (readiness.laneOf) — asked when unstated, never India / paint */
  const matrix = await readiness
    .resolveLaneMatrix(entity_id, vertical || null, origin || null)
    .catch(log.orElse('kyb position: the lanes failed — answered with none', { lanes: [] })); /* no lanes shown, said by the empty list */
  const structural = cfg().STRUCTURAL;

  // markets-unlocked per standard: how many destinations that gap standard gates (the "+N markets" value).
  const gatesCount = {};
  (matrix.lanes || []).forEach((item) =>
    (item.gaps || item.missing || []).forEach((entry) => {
      const k = entry.standard || entry;
      gatesCount[k] = (gatesCount[k] || 0) + 1;
    })
  );

  const lanes = (matrix.lanes || []).map((item) => {
    const missing = (item.gaps || item.missing || []).map((entry) => {
      const k = entry.standard || entry;
      return {
        standard: k,
        title: entry.title || k,
        kind: 'closeable',
        unlocks: gatesCount[k] || 1,
        path: 'Acquire ' + (entry.title || k) + ' → unlocks ' + (gatesCount[k] || 1) + ' market(s).'
      };
    });
    // structural gaps that apply to this destination — SHOWN, LABELLED, no "how to fix".
    const structGaps = structural
      .filter((s) => (s.markets || []).includes(item.dest_key))
      .map((entry) => ({
        standard: entry.key,
        title: entry.label,
        kind: 'structural',
        note: entry.note
      }));
    return {
      dest_key: item.dest_key,
      dest_name: item.dest_name || item.dest_key,
      readiness_pct: round1(item.percent != null ? item.percent : (item.summary && item.summary.percent) || 0),
      met: (item.met != null ? item.met : item.summary && item.summary.met) || 0,
      total: (item.total != null ? item.total : item.summary && item.summary.total) || 0,
      gaps: missing.concat(structGaps)
    };
  });
  // rank the CLOSEABLE gaps across all lanes by value ÷ effort (value = markets unlocked; effort = config weight, default 1).
  const ranked = Object.keys(gatesCount)
    .map((item) => ({ standard: item, unlocks: gatesCount[item], score: round1(gatesCount[item] / 1) }))
    .sort((first, second) => second.score - first.score);
  // DIRECTIONAL buckets — the "where can I sell more" view at a glance: reachable NOW · ONE step away · STRUCTURAL.
  const reach = { reachable_now: [], one_step: [], structural: [] };
  lanes.forEach((item) => {
    const closeable = item.gaps.filter((entry) => entry.kind === 'closeable');
    const struct = item.gaps.filter((entry) => entry.kind === 'structural');
    if (closeable.length === 0 && struct.length === 0) reach.reachable_now.push({ dest: item.dest_name, dest_key: item.dest_key });
    else if (closeable.length === 1 && struct.length === 0) reach.one_step.push({ dest: item.dest_name, dest_key: item.dest_key, needs: closeable[0].title });
    else if (struct.length > 0) reach.structural.push({ dest: item.dest_name, dest_key: item.dest_key, blocked_by: struct.map((entry) => entry.title) });
    else reach.one_step.push({ dest: item.dest_name, dest_key: item.dest_key, needs: closeable.map((entry) => entry.title).join(' + ') });
  });
  return {
    section: 'position',
    facts: { reach, lanes, ranked_actions: ranked },
    note: 'Where you can sell, directionally: REACHABLE NOW (you hold what\'s needed) · ONE STEP AWAY (a certificate you can acquire, with the markets it unlocks) · STRUCTURAL (turnover / track record — shown and labelled, not something to "fix" now).'
  };
}

/**
 * tradeRowsOf(entity_id) → the entity's OWN chit copies with their money (per-copy, withEntity).
 * total_value is NOT coalesced to 0, and currency_code is selected. A null value is "not applicable" — an offer nobody has agreed, or a non-monetary
 * chit — and coalescing it to 0 turned both into zero-value TRADES that diluted the concentration ratio this section exists to compute.
 * The money is on chit_detail (one row per header copy); the header carries none (CMP-55).
 * "No trade" is a true answer only when the read worked: a failed read is a fault, not an empty book.
 */
async function tradeRowsOf(entity_id) {
  try {
    const r = await withEntity(entity_id, (c) =>
      c.query(
        `SELECT h.direction, h.sender_entity_display_name, h.all_recipients, ${counterBill.billTotalSql('h', 'd.total_value')} AS total_value, d.currency_code, h.purpose, h.created_at
         FROM chit_header h
         LEFT JOIN chit_detail d ON d.chit_id = h.chit_id AND d.entity_id = h.entity_id AND d.direction = h.direction
         WHERE h.entity_id = $1`,
        [entity_id]
      )
    );
    return r.rows || [];
  } catch (e) {
    log.error('kyb risk: the trade read failed — the risk section is not answered', { err: e && e.message, entity_id });
    throw e;
  }
}

// ── SECTION 3 · RISK — where your exposure actually sits. Reads trade history + credential expiries. Names, never advises. ──
async function risk(entity_id) {
  const win = cfg().EXPIRY_WINDOW_DAYS,
    flagPct = cfg().CONCENTRATION_FLAG_PCT;
  // trade history: the entity's OWN chit copies (per-copy, withEntity). Counterparty = the other party; value = total_value.
  const rows = await tradeRowsOf(entity_id);

  const counterparty = (row) => {
    if (row.direction === 'received') return row.sender_entity_display_name || 'unknown';
    const ar = row.all_recipients || [];
    const to = (Array.isArray(ar) ? ar : []).filter((x) => x.role === 'receiver' || x.role === 'to').map((x) => x.display_name);
    return to[0] || 'unknown';
  };
  // ── CONCENTRATION, SPLIT BY CURRENCY ────────────────────────────────────────────────────────────────────────
  // Athi, 2026-07-31: "any summary operation, clearly split based on currency… if the chit does not hold a currency,
  // that means it is information or helpdesk kind of activity."
  //
  // This summed every chit into one number regardless of denomination, so an entity trading in INR and AED got a
  // concentration ratio computed over INR + AED added together — a confident figure that means nothing. And every
  // help-desk ticket counted as a zero-value trade, inflating the denominator's row count while adding no value.
  //
  // Three states, kept apart:
  //   currency + value   a monetary claim → aggregated, within its own currency
  //   currency + null    monetary, not yet agreed (an offer) → counted, never valued
  //   NO currency        activity, not money → counted separately, never in a money total
  const nonMonetary = rows.filter((item) => !item.currency_code).length;
  // chit_detail.total_value is 0.00 for a chit with no money block (a receipt, a note): a zero is "not valued" like a null, never a zero-value TRADE (CMP-55)
  const isValued = (item) => item.currency_code && item.total_value != null && Number.isFinite(Number(item.total_value)) && Number(item.total_value) > 0;
  const pending = rows.filter((item) => item.currency_code && !isValued(item)).length;
  const valued = rows.filter(isValued);

  const buckets = {}; // currency → { byParty, total, n }
  valued.forEach((row) => {
    const cur = String(row.currency_code).toUpperCase();
    const b = buckets[cur] || (buckets[cur] = { byParty: {}, total: 0, n: 0 });
    const v = Number(row.total_value);
    const cp = counterparty(row);
    b.byParty[cp] = (b.byParty[cp] || 0) + v;
    b.total += v;
    b.n++;
  });

  const byCurrency = Object.keys(buckets)
    .map((item) => {
      const b = buckets[item];
      const ps = Object.keys(b.byParty)
        .map((entry) => ({ counterparty: entry, value: round1(b.byParty[entry]), pct: b.total ? round1((b.byParty[entry] / b.total) * 100) : 0 }))
        .sort((first, x) => x.value - first.value);
      return { currency: item, total: round1(b.total), chits: b.n, top: ps[0] || null, parties: ps.slice(0, 8) };
    })
    .sort((first, second) => second.total - first.total);

  // Backward-compatible fields describe the LARGEST currency, so a single-currency entity — the overwhelming case —
  // sees exactly what it saw before. `by_currency` is where a multi-currency entity gets the truth.
  const primary = byCurrency[0] || null;
  const parties = primary ? primary.parties : [];
  const top = primary ? primary.top : null;
  const n = valued.length;

  // expiry exposure: credentials expiring inside the window (a paper a live/likely deal may need).
  const rd = await readiness.resolveReadiness(entity_id).catch(() => ({ clearances: [] }));
  const expiring = (rd.clearances || [])
    .filter((item) => {
      const d = daysUntil(item.valid_until);
      return d != null && d >= 0 && d <= win;
    })
    .map((item) => ({ title: item.title || item.doc, valid_until: item.valid_until, days_left: daysUntil(item.valid_until), rung: item.rung }));

  const facts = { exposures: [] };
  if (top && top.pct >= flagPct)
    facts.exposures.push({
      kind: 'concentration',
      severity: top.pct >= 60 ? 'high' : 'medium',
      // The currency is named whenever there is more than one, so the figure can never be read as a whole-book number.
      fact: round1(top.pct) + '% of your ' + (byCurrency.length > 1 ? primary.currency + ' ' : '') + 'business sits with one buyer (' + top.counterparty + ').',
      detail: 'A single counterparty this large is a quiet risk — a general fact, not advice. Spreading it is a conversation for your CA / bank.'
    });
  expiring.forEach((e) =>
    facts.exposures.push({
      kind: 'expiry',
      severity: e.days_left <= 14 ? 'high' : 'medium',
      fact: e.title + ' expires in ' + e.days_left + ' day(s).',
      detail: 'A lapse can block a live or likely deal that needs this paper. Renew via the issuer.'
    })
  );
  facts.concentration = {
    top: top || null,
    parties: parties.slice(0, 8),
    chits: n,
    by_currency: byCurrency,
    // Stated, not hidden: how much activity is deliberately absent from the money view.
    excluded: { non_monetary: nonMonetary, awaiting_agreement: pending }
  };
  facts.expiring = expiring;
  return {
    section: 'risk',
    facts,
    // HARD LINE: naming an exposure is analysis; recommending a hedge/instrument is regulated advice — we do NOT.
    note: 'These are facts from your own trade data — not advice. Naming an exposure is analysis; choosing an instrument to hedge it is a regulated decision for your bank / CA.'
  };
}

// ── SECTION 4 · FIELD / DIRECTION — where's the demand, and can I reach it? THE WALLED-OFF ONE. ──
// The honest version of "find me a buyer": returns MARKETS / DEMAND / PATHS, never leads. Every result is `declared`
// (platform-set), carries a source URL + as-of date + "verify at the source"; no source → dropped. On-demand only,
// metered, cached ~24h per (entity, profile). The narrowing (constrain by the entity's own profile) IS the product.
const crypto = require('crypto');

// the demand SOURCE is pluggable and INERT until a real trade-data / search provider is configured (no fabrication —
// CB has no buyer database; a made-up "source URL" would violate this section's own rules). Same pattern as the webhooks.
function fieldProvider() {
  if (process.env.KYB_FIELD_PROVIDER && process.env.KYB_FIELD_KEY) {
    return null; // TODO(UAT): plug a real trade-data/search adapter here → returns [{market, demand, source_url, as_of}]
  }
  return null;
}

/** one short key for what the profile says, so the same profile is served from the cache */
function profileHash(p) {
  const key = JSON.stringify({ sectors: p.sectors || [], markets: p.markets || [], adopted: p.adopted || [], mode: p.trade_mode || '' });
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
}

async function field(entity_id) {
  const p = await profile.getProfile(entity_id).catch(log.orElse('kyb field: failed — answered with an empty set', {}));
  const hash = profileHash(p);
  const win = cfg().FIELD_CACHE_HOURS;
  // 1 · CACHE (idempotent billing): same entity + same profile within the window → served FREE, cached.
  try {
    const c = await withEntity(entity_id, (db) =>
      db.query(
        `SELECT result, created_at FROM kyb_field_cache WHERE entity_id = $1 AND profile_hash = $2 AND created_at > now() - ($3 || ' hours')::interval ORDER BY created_at DESC LIMIT 1`,
        [entity_id, hash, String(win)]
      )
    );
    if (c.rows[0]) return { section: 'field', cached: true, charged: false, ...c.rows[0].result };
  } catch (e) {
    log.fellBack('kyb field: the read failed — carried on without it', e); /* pre-b107 → no cache; fall through */
  }

  // 2 · the provider is inert until connected — return the walled-off "not configured" state (NOT charged, NO fabrication).
  const prov = fieldProvider();
  if (!prov) {
    return {
      section: 'field',
      cached: false,
      charged: false,
      configured: false,
      results: [],
      note: 'Field/direction search is not connected yet. When a trade-data source is plugged in, this returns WHERE the demand is (with a source URL + as-of date on every line) — never a buyer list. Always verify at the source before you act.',
      wall: true
    };
  }

  // 3 · run the search, constrained by the profile. Enforce the honesty rules on the way out.
  let list = [];
  try {
    list = await prov.search(p);
  } catch (e) {
    log.fellBack('kyb field: failed — answered with none', e);
    list = [];
  }
  const results = (list || [])
    .filter((item) => item && item.source_url && item.as_of) // F1: no source URL + as-of → DROPPED
    .map((item) => ({ market: item.market, demand: item.demand || null, source_url: item.source_url, as_of: item.as_of, rung: 'declared' })); // F2: rung is ALWAYS declared (platform-set)
  // F3: markets/demand/paths only — never a named "buyer to contact" (the provider contract returns markets, not buyers).
  const reach = await position(entity_id)
    .then((x) => x.facts.reach)
    .catch(log.orElse('kyb field: failed — answered with nothing', null)); // fold "reachable today" back in
  const out = {
    section: 'field',
    cached: false,
    charged: true,
    configured: true,
    results,
    reach,
    note: 'Found on the web — verify at the source before you act. Every line carries its source + as-of date. This is where demand is, not who to contact.',
    wall: true
  };
  // 4 · meter (once) + cache (idempotency for the 24h window).
  try {
    await withEntity(entity_id, (db) =>
      db.query("INSERT INTO usage_ledger (entity_id, meter, detail, quantity, cost_usd) VALUES ($1,'kyb.field',$2,1,$3)", [
        entity_id,
        hash,
        limits.numFromEnv('KYB_FIELD_COST_USD', 0.02, { min: 0 })
      ])
    );
    await withEntity(entity_id, (db) =>
      db.query(`INSERT INTO kyb_field_cache (entity_id, profile_hash, result) VALUES ($1,$2,$3::jsonb)`, [entity_id, hash, JSON.stringify(out)])
    );
  } catch (e) {
    log.fellBack('kyb field: the write failed — carried on without it', e); /* pre-b107 → uncached, still returned */
  }
  return out;
}

module.exports = { yourself, daysUntil, addCredential, position, risk, field, profileHash, cfg, round1 };
