// FLOW      source key ──▶ getSource / listSources (seeded, or sourceFromRow of a DB row) ──▶ build ──▶ the PROPOSAL (schema + items) a business confirms ──▶ resolve / detachedKeys
// lib/catalogue-build.js — FIRST LIGHT of the `ai:catalogue-structure@v1` slot.
// CALLED BY routes/assist.js, routes/catalogue.js, routes/till.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// OWNS the AI handler that turns a catalogue source into a schema and items (the proposal a business confirms); the DB-backed source rows load through loadSource.
// CARD 06-catalogue-pim/catalogue-build
// The AI handler that turns a CATALOGUE SOURCE (a brand PDF) into: (a) a client-facing SCHEMA (the fields a finish
// carries) and (b) structured ITEMS with COLOUR. Same shape as lib/compliance.js:
//   • DETERMINISTIC FLOOR = the AI-handler's structured output, SEEDED from the source (royale-play.pdf · Taana Baana
//     textures — read + structured by the handler). This is the "interpret once → the schema/items" step.
//   • routes/assist.js adds a model-drafted designer INTRO when a model is configured (best-effort; degrades cleanly).
//   • Returns the PROPOSAL (a draft the business confirms) — mint to a real catalogue_schema/items later.
// IP-safe: encodes the STRUCTURE + colour palettes; cites the source. Colours are representative hex for the demo.

const SOURCES = {
  'beta-royale-play@v1': {
    source: 'royale-play.pdf',
    for_entity: 'Beta',
    title: 'Beta Traders — Royale Play designer wall finishes',
    collection: 'Taana Baana',
    // The SCHEMA the client chooses by — three facets: Design · Colour · Application.
    schema: {
      name: 'Designer Wall Finish',
      facets: { design: ['texture_family', 'region', 'effect', 'scale'], colour: ['combinations', 'sheen'], application: ['tools', 'coats'] },
      fields: [
        { key: 'name', label: 'Finish', type: 'text' },
        { key: 'texture_family', label: 'Texture', type: 'enum', values: ['weave', 'check', 'tie-dye', 'polka', 'thread', 'geometric'] },
        { key: 'region', label: 'Region', type: 'enum', values: ['North', 'South', 'East', 'West'] },
        { key: 'effect', label: 'Effect', type: 'multi', values: ['luminous', 'rustic', 'bold', 'playful', 'earthy', 'elegant'] },
        { key: 'scale', label: 'Best for', type: 'enum', values: ['single big wall', 'accent', 'large space'] },
        { key: 'sheen', label: 'Sheen', type: 'enum', values: ['matte', 'metallic', 'pearl'] },
        { key: 'combinations', label: 'Colour combinations', type: 'colour-combos' },
        { key: 'tools', label: 'Applied with', type: 'multi', values: ['sponge', 'trowel', 'roller', 'brush', 'special tool'] },
        { key: 'coats', label: 'Coats', type: 'text' }
      ]
    },
    items: [
      {
        name: 'Tussar',
        texture_family: 'weave',
        region: 'East',
        effect: ['luminous', 'elegant'],
        scale: 'single big wall',
        sheen: 'metallic',
        inspiration: 'Bhagalpur tussar silk — catches the light and draws the eye.',
        tools: ['trowel', 'sponge'],
        coats: '1 base + 2 effect',
        combinations: [
          {
            name: 'Silk Route',
            colours: [
              { name: 'Raw Silk', hex: '#C9A86A' },
              { name: 'Bronze Glow', hex: '#8C6B3F' }
            ]
          },
          {
            name: 'Golden Weave',
            colours: [
              { name: 'Antique Gold', hex: '#B8860B' },
              { name: 'Champagne', hex: '#D8C89A' }
            ]
          }
        ]
      },
      {
        name: 'Madras Check',
        texture_family: 'check',
        region: 'South',
        effect: ['rustic', 'bold'],
        scale: 'large space',
        sheen: 'matte',
        inspiration: 'The handloom check — crisscrossed lines bring rustic symmetry and theatre.',
        tools: ['roller', 'brush'],
        coats: '1 base + 1 effect',
        combinations: [
          {
            name: 'Rustic Grid',
            colours: [
              { name: 'Terracotta', hex: '#B5651D' },
              { name: 'Slate', hex: '#4A5A5A' }
            ]
          },
          {
            name: 'Sunbaked',
            colours: [
              { name: 'Ochre', hex: '#CC7722' },
              { name: 'Umber', hex: '#8B5A2B' }
            ]
          }
        ]
      },
      {
        name: 'Bandhej',
        texture_family: 'tie-dye',
        region: 'West',
        effect: ['earthy', 'bold'],
        scale: 'accent',
        sheen: 'matte',
        inspiration: 'The ancient tie-dye of Gujarat & Rajasthan — dots stamped over a crinkled, freshly-dyed look.',
        tools: ['sponge', 'special tool'],
        coats: '1 base + 2 effect',
        combinations: [
          {
            name: 'Desert Bloom',
            colours: [
              { name: 'Madder Red', hex: '#A83232' },
              { name: 'Sand', hex: '#D8C3A5' }
            ]
          },
          {
            name: 'Indigo Tie',
            colours: [
              { name: 'Indigo', hex: '#3F5E78' },
              { name: 'Sand', hex: '#D8C3A5' }
            ]
          }
        ]
      },
      {
        name: 'Ikkat',
        texture_family: 'thread',
        region: 'South',
        effect: ['elegant', 'luminous'],
        scale: 'single big wall',
        sheen: 'pearl',
        inspiration: 'Pochampally ikat — a soft, blurry weave that lets furniture and accents pop.',
        tools: ['trowel', 'brush'],
        coats: '1 base + 2 effect',
        combinations: [
          {
            name: 'Blurred Weave',
            colours: [
              { name: 'Teal Blur', hex: '#2E7C7C' },
              { name: 'Ivory', hex: '#F0EAD6' }
            ]
          },
          {
            name: 'Coral Thread',
            colours: [
              { name: 'Coral', hex: '#E2725B' },
              { name: 'Ivory', hex: '#F0EAD6' }
            ]
          }
        ]
      },
      {
        name: 'Pom Pom',
        texture_family: 'polka',
        region: 'North',
        effect: ['playful', 'bold'],
        scale: 'accent',
        sheen: 'matte',
        inspiration: 'Pure joy — bursts of colour in playful dots over a textured ground.',
        tools: ['sponge', 'special tool'],
        coats: '1 base + 1 effect',
        combinations: [
          {
            name: 'Festive Dots',
            colours: [
              { name: 'Marigold', hex: '#F4A81D' },
              { name: 'Rose', hex: '#D6567B' }
            ]
          },
          {
            name: 'Playful Sky',
            colours: [
              { name: 'Sky', hex: '#6FA8DC' },
              { name: 'Marigold', hex: '#F4A81D' }
            ]
          }
        ]
      },
      {
        name: 'Kilim',
        texture_family: 'geometric',
        region: 'West',
        effect: ['rustic', 'earthy'],
        scale: 'large space',
        sheen: 'matte',
        inspiration: 'Nomadic flat-weave geometry — bold motifs for a statement wall.',
        tools: ['roller', 'trowel'],
        coats: '1 base + 2 effect',
        combinations: [
          {
            name: 'Nomad Geometry',
            colours: [
              { name: 'Rust', hex: '#9C4A2F' },
              { name: 'Cream', hex: '#EDE1C8' }
            ]
          },
          {
            name: 'Olive Weave',
            colours: [
              { name: 'Olive', hex: '#6B6B3A' },
              { name: 'Cream', hex: '#EDE1C8' }
            ]
          }
        ]
      }
    ]
  }
};

// LAYER SPLIT (the whole point): the SCHEMA + COLOUR + DESIGN is the EXPENSIVE, SHARED, minted-ONCE layer — the
// brand/source catalogue every retailer reuses (WITHOUT RLS, a share-read reference). An entity like Beta does NOT
// redo the interpretation — it ADOPTS the shared catalogue and only overlays its own COMMERCIALS (per-entity, WITH
// RLS). These are the only fields the retailer fills.
const { query } = require('../db'); // catalogue_source is WITHOUT RLS → plain query() (no withEntity)
const log = require('./logger');
const sellablePrice = require('./sellable-price'); // CAT-324: when a stored price cannot be sold
const money = require('./money'); // the one tolerant price reader (a bare number or { amount, currency })
const VERSION = 'v1';

// The brand/store label for a DB-authored source. Titles are published as "Store — Product" (catfPublishBlueprint),
// so the prefix is the store; fall back to the source_key. Replaces the old hardcoded 'Beta' / 'royale-play.pdf'.
function _entityLabel(title, sourceKey) {
  const t = String(title || '')
    .split(' — ')[0]
    .trim();
  return t || sourceKey || 'source';
}

const COMMERCIALS_FIELDS = [
  { key: 'price_per_litre', label: 'Price / litre', type: 'money' },
  { key: 'pack_sizes', label: 'Pack sizes', type: 'multi', values: ['1L', '4L', '10L', '20L'] },
  { key: 'coverage_sqft', label: 'Coverage (sq ft / L)', type: 'number' },
  { key: 'availability', label: 'Availability', type: 'enum', values: ['in stock', 'made to order', 'discontinued'] },
  { key: 'lead_time_days', label: 'Lead time (days)', type: 'number' },
  { key: 'applicator_service', label: 'Applicator service offered', type: 'bool' }
];

function getSource(key) {
  return SOURCES[key] || null;
} // code-only accessor (kept for callers/tests)

/** is this database fault "the column is not there yet" (42703)? the only fault the narrow read answers */
const isMissingColumn = (err) => !!err && (err.code === '42703' || /column .* does not exist/i.test(String(err.message)));

/** the narrow read of a source (no owner / experience columns), for a database that has not got them yet; a failed read answers nothing (logged) */
async function baseColumnsRow(sourceKey) {
  try {
    const r2 = await query(
      `SELECT source_key, version, for_vertical, title, collection, schema, items, commercials_fields
           FROM catalogue_source WHERE source_key = $1 AND active = true LIMIT 1`,
      [sourceKey]
    );
    return r2.rows[0];
  } catch (_2) {
    log.fellBack('catalogue-build loadSource: the read failed — answered with nothing', _2);
    return null;
  }
}
// loadSource(key) → DB-FIRST read of the shared source (catalogue_source, WITHOUT RLS → plain query), self-healing to
// the code SOURCES seed if the table/row is absent or the DB is down. Normalised to the shape build() expects. This is
// the "minted once IN THE DB, read by reference" wiring — update the catalogue = update the row, not code.
async function loadSource(sourceKey, forEntity) {
  // Two-tier read: try with the b78 columns (owner + experience + formatting); fall back to the base set if b78 isn't
  // applied yet; fall back to the code seed if the table is absent entirely. Fully self-healing.
  let row = null;
  try {
    /* ⭐ the brand's publish waiting for its moment rides the same read (identities is not row-secured) — see
       lib/network-catalogue.js: applied once, by the first reader after the moment, and served fresh from then */
    const r = await query(
      `SELECT s.source_key, s.version, s.for_vertical, s.title, s.collection, s.schema, s.items, s.commercials_fields,
              s.owner_entity_id, s.experience, s.formatting,
              i.policy_flags #> ARRAY['network_catalogue', 'pending', s.source_key] AS pending,
              CASE WHEN $2 = '' OR s.owner_entity_id IS NULL OR s.owner_entity_id::text = $2 THEN NULL
                   ELSE ${require('./network-membership').isMemberSql('s.owner_entity_id::text', '$2')} END AS is_member
         FROM catalogue_source s LEFT JOIN identities i ON i.identity_id = s.owner_entity_id
        WHERE s.source_key = $1 AND s.active = true LIMIT 1`,
      [sourceKey, forEntity ? String(forEntity) : '']
    );
    row = r.rows[0];
    if (row && row.pending) {
      const fresh = await require('./network-catalogue')
        .applyIfDue(row.owner_entity_id, row.pending)
        .catch(log.orElse('catalogue-build loadSource: the helper failed — answered with nothing', null));
      if (fresh) row.items = fresh;
    }
  } catch (firstErr) {
    /* [REVIEWS3 GF-cat-01 M4 / EL M2] the narrow read (no owner / is_member columns) is for "the column is not there yet" only (42703); any other fault must not
       hand a non-member the brand's item list, so it answers nothing (the static source, if any) */
    if (!isMissingColumn(firstErr)) {
      log.fellBack('catalogue-build loadSource: the read failed — answered with nothing', firstErr);
      return SOURCES[sourceKey] || null;
    }
    row = await baseColumnsRow(sourceKey);
  }
  return sourceFromRow(row) || SOURCES[sourceKey] || null;
}

/** sourceFromRow(row) → the source object a catalogue_source row stands for, or null when it holds no items — PURE, the one definition (loadSource and the bulk read share it) */
function sourceFromRow(row) {
  if (!(row && Array.isArray(row.items) && row.items.length)) return null;
  return {
    _fromDb: true,
    source: row.source_key,
    for_entity: _entityLabel(row.title, row.source_key),
    for_vertical: row.for_vertical,
    title: row.title,
    collection: row.collection,
    version: row.version || VERSION,
    schema: row.schema || {},
    items: row.items,
    commercials_fields: Array.isArray(row.commercials_fields) && row.commercials_fields.length ? row.commercials_fields : COMMERCIALS_FIELDS,
    owner_entity_id: row.owner_entity_id || null,
    experience: row.experience || {},
    formatting: row.formatting || {},
    is_member: row.is_member === undefined ? null : row.is_member
  };
}

async function listSources() {
  try {
    const r = await query(`SELECT source_key, title, items, for_vertical FROM catalogue_source WHERE active = true ORDER BY source_key`);
    if (r.rows.length)
      return r.rows.map((row) => ({
        key: row.source_key,
        for_entity: _entityLabel(row.title, row.source_key),
        title: row.title,
        item_count: (row.items || []).length,
        for_vertical: row.for_vertical || null,
        from_db: true
      }));
  } catch (e) {
    log.fellBack('catalogue-build listSources: the read failed — carried on without it', e); /* fall through to code */
  }
  return Object.keys(SOURCES).map((item) => ({
    key: item,
    for_entity: SOURCES[item].for_entity,
    title: SOURCES[item].title,
    item_count: SOURCES[item].items.length,
    for_vertical: SOURCES[item].for_vertical || null
  }));
}

// build(sourceKey) → the structured PROPOSAL, split by LAYER (shared = schema+design+colour; entity = commercials).
// DB-first (via loadSource), self-healing to code. Async now.
async function build(sourceKey, forEntity) {
  const s = await loadSource(sourceKey, forEntity);
  if (!s) return null;
  const comFields = s.commercials_fields || COMMERCIALS_FIELDS;
  const colours = s.items.reduce((running, item) => running + (item.combinations || []).reduce((sum, entry) => sum + (entry.colours || []).length, 0), 0);
  return {
    source: s.source || 'royale-play.pdf',
    for_entity: s.for_entity || 'Beta',
    title: s.title,
    collection: s.collection,
    from_db: !!s._fromDb,
    is_member: s.is_member === undefined ? null : s.is_member, // the asking store in this brand's network? (network-membership)
    owner_entity_id: s.owner_entity_id || null, // b78 — the brand entity that AUTHORS this source (source-as-entity)
    experience: s.experience || {}, // b78 — the customer-experience blueprint that CASCADES with the catalogue
    formatting: s.formatting || {}, // b78 — brand formatting that cascades
    layers: {
      shared: 'schema + design + colour + images + EXPERIENCE (minted ONCE by the brand/source — cascades to every distributor)',
      entity: 'commercials only (price · pack · availability — the retailer fills these, per-entity)'
    },
    // Beta inherits by REFERENCE, not by copy (cb-core-principle: share-read immutable reference). Pointer + version +
    // commercials overlay only. No image/colour/design duplicated; version-frozen until it adopts a newer version.
    adoption_model: {
      source_ref: sourceKey,
      version: s.version || VERSION,
      stores: 'reference + commercials only (no content copy)',
      overlay: 'commercials keyed by shared item name/id'
    },
    schema: s.schema,
    items: s.items,
    commercials_fields: comFields,
    counts: {
      finishes: s.items.length,
      fields: s.schema && s.schema.fields ? s.schema.fields.length : 0,
      combinations: s.items.reduce((running, item) => running + (item.combinations || []).length, 0),
      colours
    }
  };
}

// resolve(sourceKey, commercials) → the SHARED catalogue (by reference) with the entity's COMMERCIALS overlaid per item.
async function resolve(sourceKey, commercials, opts) {
  const forEntity = (opts && opts.entity_id) || null;
  const b = await build(sourceKey, forEntity);
  if (!b) return null;
  /**
   * ⭐⭐ ONLY A MEMBER SELLS A BRAND'S PRODUCTS (Athi, 2026-09-17: "the network has to approve"). Asked for a store (opts.entity_id)
   * about a catalogue another brand owns: a store that is not in that brand's network (lib/network-membership — built under it,
   * or joined and approved) gets the catalogue with NO items, and `not_member` says why. Its own prices are untouched, so
   * approval brings everything back as it was. A catalogue nobody owns is open to all, as before.
   */
  if (forEntity && b.is_member === false) {
    b.items = [];
    b.not_member = true;
    b.adopted = Object.keys(commercials || {}).length;
    return b;
  }
  const com = commercials || {};
  /* ⚠️ against the brand's FULL list — before a withdrawn product is filtered out, which is not a detached price */
  const detached = detachedKeys(b.items, com);
  /**
   * ⭐ TWO RULES FROM THE BRAND'S PUBLISH (lib/network-catalogue.js):
   *   a RENAMED product keeps the store's overlay — the old name is looked up through `formerly`;
   *   a store that FOLLOWS the brand on a product is priced at the brand's current suggestion (its price, else its MRP),
   *   so the store moves when the brand publishes, and a store that set its own price never does.
   */
  const suggest = (it) => {
    const p = sellablePrice.soldAt(money.amountOfLoose(it.price)); // CAT-324: a negative price is no suggestion
    if (it.price != null && it.price !== '' && p !== null) return p;
    const m = sellablePrice.soldAt(money.amountOfLoose(it.mrp));
    return it.mrp != null && it.mrp !== '' && m !== null ? m : null;
  };
  b.items = b.items
    .map((item) => {
      let c = com[item.name] || (Array.isArray(item.formerly) ? item.formerly.map((entry) => com[entry]).find(Boolean) : null) || null;
      if (c && c.follow) {
        const s = suggest(item);
        if (s !== null) {
          const cur = (c.price && typeof c.price === 'object' && c.price.currency) || null;
          c = Object.assign({}, c, { price: cur ? { amount: s, currency: cur } : s });
        }
      }
      return Object.assign({}, item, { commercials: c });
    })
    /* ⭐ the brand withdrew it from THIS store (lib/network-catalogue — per-store withdrawal): not offered here, anywhere */
    .filter((item) => !(item.commercials && item.commercials.brand_withdrawn));
  b.adopted = Object.keys(com).length;
  /* ⚠️ the store's prices that no longer reach any product — said, not dropped (see detachedKeys) */
  b.detached = detached;
  return b;
}

/**
 * ── ⚠️⚠️ A PRICE THAT REACHES NO PRODUCT (BACKLOG "REFERENCED PRICES ARE KEYED BY PRODUCT NAME", option 3) ──────
 *
 * A store's overlay is keyed by the brand's product NAME. A rename is carried through `formerly`, but a key that
 * matches no current name AND no former one — a product deleted at the source, or renamed without `formerly` —
 * silently stops applying: the item goes out unpriced (and buildPublicView drops it) while the store's own screen
 * still shows the price it set. Nothing said so. [[feedback-silence-is-the-bug]]
 * ⭐ This names those keys, so a screen or a report can say "3 of your prices no longer match a product" rather
 * than the storefront quietly shrinking. It changes no data and no price — option 1 (key by the brand's stable id)
 * remains the real fix and is Athi's call.
 */
function detachedKeys(items, com) {
  const reach = new Set();
  (items || []).forEach((item) => {
    if (item && item.name != null) reach.add(String(item.name));
    (Array.isArray(item && item.formerly) ? item.formerly : []).forEach((entry) => reach.add(String(entry)));
  });
  return Object.keys(com || {}).filter((item) => !reach.has(item));
}

module.exports = { getSource, listSources, build, resolve, detachedKeys, sourceFromRow, VERSION };
