/**
 * lib/govresolve.js — the GOV cascade (constitution → installation → entity) and the ONE answer to the shop's trade.
 * OWNS      setupReady (GREY-VERT) · resolveEntityGovernance · resolveInstallationGovernance · currencyRefusal · mintedOf · verticalOf / verticalFrom (VERT-1) · tradeWordsOf · sectorsOrTrade (VERT-13)
 * CALLED BY routes/entities.js · lib/readiness.js · lib/profile.js · lib/adopt.js · lib/stock-from-chit.js · lib/entity-header.js · routes/products.js
 * FLOW      stamp → constitution (memo) → installation (memo) → cascade() ; verticalOf: readBatch(identity · sectors · constitution) → verticalFrom
 * CARD      20-settings-governance-and-plan/governance-7-layers-govcontext
 */
const versionref = require('./versionref');
const log = require('./logger');
const lotfields = require('./lotfields'); /* VERT-1: the goods pack of the resolved trade (verticalFrom) */
// lib/govresolve.js — resolve an ENTITY's full governance from ATTRIBUTES (no content in code).
// Cascade: universe (base constitution = allowed bounds) → entity's constitution (vertical: defaults/jurisdiction/caps)
//          → entity's installation (picks currency/tz/region/languages, tighten-only within allowed) → entity.
// Everything is self-healing: any missing table/row/column falls back, never throws. See b72/b73/b74.
const { query, withEntity, readBatch } = require('../db');
const { memo } = require('./confcache'); // platform config is read once a minute, not once a request

/**
 * ⭐ CACHED — see lib/confcache.js. `constitution` has no writer anywhere in the API; it is migration-only, and
 * this was read TWICE per resolve (base, then the entity's vertical) on the hottest endpoint on the platform.
 *
 * ⚠️ THE try/catch STAYS OUTSIDE THE MEMO, DELIBERATELY. A throw must reach the caller as "unreadable → fall
 * back", and must NOT be written to the cache. Caching a database blip's null would hold the fallback for a
 * full minute after the database came back — and a missing envelope PERMITS ANY CURRENCY (see currencyRefusal
 * below), so a cached failure would not narrow the answer, it would widen it.
 */
async function readConstitution(key, fresh) {
  try {
    return await memo(
      'constitution:' + key,
      async () => {
        const r = await query(
          `SELECT constitution_key, version, governance, capabilities FROM constitution WHERE constitution_key = $1 AND active = true LIMIT 1`,
          [key]
        );
        return r.rows[0] || null;
      },
      null,
      fresh
    );
  } catch (e) {
    log.fellBack('govresolve readConstitution: the read failed — answered with nothing', e);
    return null;
  }
}
/**
 * ⭐ CACHED, on the same rules as readConstitution above — `installation` is migration-only too.
 * GOV-SPIN: `country` (b382) is read through to_jsonb(i) so the SAME query answers before b382 runs (null) and after — no schema probe.
 */
async function readInstallation(key, fresh) {
  try {
    return await memo(
      'installation:' + key,
      async () => {
        const r = await query(
          `SELECT installation_key, label, cloud_provider, region, zone, domain, currency, timezone, languages, vertical_key, root_key_ref, to_jsonb(i)->>'country' AS country FROM installation i WHERE installation_key = $1 AND active = true LIMIT 1`,
          [key]
        );
        return r.rows[0] || null;
      },
      null,
      fresh
    );
  } catch (e) {
    log.fellBack('govresolve readInstallation: the read failed — answered with nothing', e);
    return null;
  }
}
// pick the installation's value if it's within the allowed set (or there's no allowed set), else the default
function bounded(instVal, allowedArr, defVal) {
  if (instVal == null) return defVal != null ? defVal : null;
  if (Array.isArray(allowedArr) && allowedArr.length && allowedArr.indexOf(instVal) < 0) return defVal != null ? defVal : instVal;
  return instVal;
}

/** the installation's stated country (b382) as ISO-2, or null — and null when the constitution's `allowed.countries` does not hold it */
function countryOf(inst, allowedArr) {
  const c = String((inst && inst.country) || '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return null;
  if (Array.isArray(allowedArr) && allowedArr.length && allowedArr.indexOf(c) < 0) return null;
  return c;
}

const STAMP_SQL = `SELECT constitution_key, constitution_version, installation_key FROM entity_governance WHERE entity_id = $1 LIMIT 1`;
/** the rows of STAMP_SQL: the ones the caller already read under this entity's binding (opts.stampRows), else one read inside withEntity */
async function stampRowsOf(entityId, opts) {
  if (opts && opts.stampRows) return opts.stampRows;
  return (await withEntity(entityId, (c) => c.query(STAMP_SQL, [entityId]))).rows;
}
/**
 * @param {object} [opts] `{ fresh: true }` bypasses the platform-config cache — see the note on lib/confcache.js.
 *        Read paths omit it; the currency guard below does not.
 */
async function resolveEntityGovernance(entity_id, opts) {
  const fresh = !!(opts && opts.fresh);
  // the entity's own stamp (WITH RLS → read inside withEntity); `opts.stampRows` = the rows of STAMP_SQL the caller already read under this entity's binding (GET /me rides it in its one readBatch trip)
  let stamp = null;
  try {
    stamp = (await stampRowsOf(entity_id, opts))[0] || null;
  } catch (e) {
    log.fellBack('govresolve resolveEntityGovernance: the read failed — carried on without it', e); /* no stamp / table */
  }

  const constKey = (stamp && stamp.constitution_key) || 'base';
  const instKey = (stamp && stamp.installation_key) || 'platform-0';
  return cascade({ constKey, instKey, stamp, fresh, resolved_from: stamp ? 'entity_stamp' : 'fallback', fallback: !stamp });
}

/**
 * ── ⭐⭐⭐ THE SAME CASCADE, FROM AN INSTALLATION ALONE — this is what makes it work for CTP ─────────────────────
 *
 * Athi, 2026-09-16: *"verify the constitution matrix, so it resolves correctly here; if not, bring it to the
 * same place, so it works for CTP."*
 *
 * ⚠️⚠️ IT DID NOT WORK FOR CTP, AND IT FAILED SILENTLY. resolveEntityGovernance is keyed by a LOCAL entity and
 * reads `entity_governance` under RLS. A party arriving over the wire has no row here at all — so for a foreign
 * sender the stamp came back null and the cascade quietly resolved them as `base` @ `platform-0`, the way a
 * brand-new local shop would resolve. An Emirati supplier's chit would have been governed as a default Indian
 * one, with nothing on screen saying so. [[feedback-silence-is-the-bug]]
 *
 * ⭐ THE RULE ALREADY EXISTED — IN SQL. `identities_stamp_world()` (b254) stamps a new entity by reading
 * `installation.vertical_key` and using THAT as the constitution: installation → vertical → constitution. And a
 * remote peer has an `installation` row here (b257, `hosted_locally = false`) carrying exactly that column. So
 * a foreign party's governance is resolvable from `from.installation_key` alone, with no entity row and no
 * RLS context — this function is that rule in JavaScript, and `resolveEntityGovernance` now goes through the
 * same cascade. One cascade, two doors.
 *
 * ⚠️ AND IT SAYS WHERE ITS ANSWER CAME FROM. `resolved_from` is `entity_stamp` · `installation` · `fallback`,
 * and `fallback: true` means "I could not find you and this is the default" — a fact, printed, not a quiet
 * substitution.
 */
async function resolveInstallationGovernance(installation_key, opts) {
  const fresh = !!(opts && opts.fresh);
  const instKey = String(installation_key || '').trim() || 'platform-0';
  const inst = await readInstallation(instKey, fresh);
  /* the SAME rule as identities_stamp_world(): the installation's vertical IS its constitution */
  const constKey = (inst && inst.vertical_key) || 'base';
  return cascade({ constKey, instKey, stamp: null, fresh, resolved_from: inst ? 'installation' : 'fallback', fallback: !inst });
}

/** ⭐ ONE cascade. Everything below this line used to be the body of resolveEntityGovernance, unchanged. */
async function cascade({ constKey, instKey, stamp, fresh, resolved_from, fallback }) {
  const universe = await readConstitution('base', fresh); // universal allowed bounds
  const cons = constKey === 'base' ? universe : (await readConstitution(constKey, fresh)) || universe;
  const inst = await readInstallation(instKey, fresh);

  const uG = (universe && universe.governance) || {};
  const cG = (cons && cons.governance) || {};
  const allowed = cG.allowed || uG.allowed || {};
  const defaults = Object.assign({}, uG.defaults || {}, cG.defaults || {});
  const iLangs = inst && Array.isArray(inst.languages) ? inst.languages : null;

  const basics = {
    currency: bounded(inst && inst.currency, allowed.currencies, defaults.currency),
    timezone: bounded(inst && inst.timezone, allowed.timezones, defaults.timezone),
    region: bounded(inst && inst.region, allowed.regions, defaults.region),
    /* GOV-SPIN: the country the installation STATES (b382), inside the constitution's optional `allowed.countries`. NO default — a country
       nobody stated is null and registration asks (GOV-AU1); one outside the envelope is null too, never silently swapped for another. */
    country: countryOf(inst, allowed.countries),
    languages:
      iLangs && iLangs.length
        ? iLangs.filter((item) => !Array.isArray(allowed.languages) || !allowed.languages.length || allowed.languages.indexOf(item) >= 0)
        : defaults.languages || []
  };

  // allowances = the max_* knobs on the capabilities this constitution grants
  const grantedCaps = (cons && cons.capabilities) || (universe && universe.capabilities) || [];
  const allowances = [];
  try {
    if (grantedCaps.length) {
      /* ⭐ CACHED per granted SET, not per capability — the query is one round trip for the whole list, so the
         set is the unit that was actually asked for. Sorted so two entities granted the same capabilities in a
         different order share one entry. `capability` is migration-only, like the two tables above. */
      const cr = await memo(
        'capability:' + grantedCaps.slice().sort().join(','),
        () => query(`SELECT capability_key, governance FROM capability WHERE capability_key = ANY($1) AND active = true`, [grantedCaps]),
        null,
        fresh
      );
      cr.rows.forEach((row) => {
        const open = (row.governance && row.governance.open) || {};
        Object.keys(open).forEach((item) => {
          if (item.indexOf('max_') === 0) allowances.push({ capability: row.capability_key, resource: item.slice(4), limit: open[item] });
        });
      });
    }
  } catch (e) {
    log.fellBack('govresolve: the read failed — carried on without it', e); /* capability table absent */
  }

  return {
    constitution: versionref.format(constKey, (cons && cons.version) || (stamp && stamp.constitution_version)),
    installation: inst
      ? {
          key: inst.installation_key,
          label: inst.label,
          cloud: inst.cloud_provider,
          region: inst.region,
          zone: inst.zone,
          domain: inst.domain,
          key_ref: inst.root_key_ref,
          country: countryOf(inst, null),
          timezone: inst.timezone || null
        }
      : { key: instKey },
    basics,
    /**
     * ⭐⭐ THE ENVELOPE, NOT JUST THE POINT INSIDE IT. Athi, 2026-08-20: *"if the region changes, can it have
     * different currency? Under region there can be MULTIPLE currencies, one of the currency will be chosen."*
     *
     *  is the RESOLVED answer — one currency, one zone. Returning only that told a client what the
     * value IS and never what it MAY BE, so a screen could show the resolved currency and had no way to offer
     * the choice the constitution actually permits. The layer CAPS; the entity picks inside it. Without this
     * the second half of that sentence had nowhere to live.
     */
    allowed: {
      currencies: allowed.currencies || null,
      timezones: allowed.timezones || null,
      regions: allowed.regions || null,
      languages: allowed.languages || null,
      /* GOV-SPIN: the countries a registrant may choose (tighten-only); null = every registered country pack */
      countries: allowed.countries || null
    },
    capabilities: grantedCaps,
    jurisdiction: cG.jurisdiction || uG.jurisdiction || null,
    allowances,
    /* ⭐ WHERE THIS ANSWER CAME FROM — `entity_stamp` · `installation` · `fallback`. A caller that ignores
       `fallback: true` is choosing to treat a default as a fact; before 2026-09-16 it had no way to know. */
    resolved_from,
    fallback: !!fallback
  };
}

/** SET-81: shape AND membership — three letters ISO 4217 does not hold ('XYZ') are as malformed as 'zz9'. CUR-1b: the list is money's (isReadableCurrency: the active codes and the withdrawn ones), the ONE list; a withdrawn code is then refused in words by newMoneyWords_, never called malformed */
function notACurrency_(code) {
  return !/^[A-Z]{3}$/.test(code) || !require('./money').isReadableCurrency(code);
}
/** CUR-1b: money's refusal sentence for a code a NEW amount may not use (withdrawn: the successor named), or '' when the code is an active ISO 4217 money */
function newMoneyWords_(code) {
  try {
    require('./money').refuseNewCurrency(code);
    return '';
  } catch (e) {
    return e.message;
  }
}
/**
 * ⭐⭐ THE ONE PLACE THAT ANSWERS "MAY THIS ENTITY PRICE IN THIS CURRENCY?" — returns null for yes, or a
 * refusal naming the permitted set.
 *
 * ⚠⚠ IT EXISTS BECAUSE THE ANSWER WAS ONLY BEING ASKED IN ONE OF THE THREE PLACES THAT SET THE COLUMN.
 * PATCH /entities/profile checked the envelope; POST /network-design/build did not, and it both CREATES stores
 * with a currency and UPDATES one when a store's place moves. So a network operator could mint a store in a
 * currency the same platform refused on the profile screen — not a loophole anyone opened, just a second write
 * path added later without the first one's guard. The AED business in production arrived by a third route (a
 * seed script running raw SQL), which is how the gap got noticed.
 *
 * ⚠️ SHAPE IS CHECKED TOO, and separately. A missing envelope permits ANY string, and currency_code is
 * varchar(3) — so 'zz9' fits the column, survives every layer, and then renders forever as the literal 'zz9'
 * because Intl throws on it and money() falls back to the raw code. An unbounded list is not an unvalidated one.
 */
async function currencyRefusal(entity_id, want) {
  const code = String(want == null ? '' : want).toUpperCase();
  if (notACurrency_(code)) {
    return { code: 'CURRENCY_MALFORMED', message: JSON.stringify(String(want)) + ' is not a currency code. Use the three-letter ISO 4217 code, like SGD.' };
  }
  /* CUR-1b (DECISIONS 80c547c7): a withdrawn code is readable on old records but never a shop's money for NEW documents - refused here, at the setting door, in money's own words (the same sentence country-setup.documentRefusal says: one source, naming the real successor) */
  const moneyWords = newMoneyWords_(code);
  if (moneyWords) return { code: 'CURRENCY_NOT_ALLOWED', message: moneyWords };
  let permitted = null;
  try {
    /**
     * ⭐⭐ `fresh` — THIS ONE READ REFUSES THE CACHE, AND THE TEST THAT MADE ME SEE IT IS
     * tests/currency-envelope.test.cjs, which flips the envelope and asserts the very next call obeys it.
     * The failure was mine and it was the right failure: I had cached `constitution` for a minute to take four
     * round trips off the PROFILE PAINT, and quietly applied the same minute to the WRITE-PATH GUARD.
     *
     * ⚠️ A tightening would then not bite for up to sixty seconds, on every process, invisibly — and the
     * direction is the dangerous one: the stale envelope is the WIDER one, so an order in a currency the
     * constitution had just forbidden would be accepted and recorded. `/entities/me` may read a minute-old
     * envelope; a refusal may not. Latency is bought on the read path only.
     */
    const entityGovernance = await resolveEntityGovernance(entity_id, { fresh: true });
    permitted = entityGovernance && entityGovernance.allowed && entityGovernance.allowed.currencies;
  } catch (e) {
    log.fellBack(
      'govresolve currencyRefusal: failed — carried on without it',
      e
    ); /* ⚠️ governance unreadable → do NOT invent a restriction. An envelope that appears because a
                     lookup failed would refuse legitimate trade for a reason nobody could see. */
  }
  if (Array.isArray(permitted) && permitted.length && permitted.indexOf(code) < 0) {
    return { code: 'CURRENCY_NOT_ALLOWED', message: code + ' is not available here. Choose one of: ' + permitted.join(', ') + '.', allowed: permitted };
  }
  return null;
}

/**
 * mintedOf — WHAT THIS ENTITY WAS MINTED ON, NEXT TO WHAT IS ACTIVE NOW (the CB Sides panel; governance/resolver.driftOf compares them).
 * The stamp (entity_governance) and the active constitution are read HERE and nowhere else in lib/ — this file is the one reader of the
 * governance tables (tests/govresolve-ctp.test.cjs). One trip for the stamp (readBatch), the constitution from the one-minute cache.
 *   -> { constitution_key, minted, active, boilerplate_key?, boilerplate_version?, blueprint_key?, blueprint_version? }  or null (no stamp)
 * opts.cols: which of the optional stamp columns exist ({ boilerplate_key: true, … } from schema.hasColumns) — a missing column is never selected.
 * A stamp with no readable active constitution answers active:null — "we cannot tell", which driftOf keeps as unknown.
 */
async function mintedOf(entity_id, opts) {
  const have = (opts && opts.cols) || {};
  const extra = ['boilerplate_key', 'boilerplate_version', 'blueprint_key', 'blueprint_version'].filter((item) => have[item]);
  const [stampRows] = await readBatch(entity_id, null, [
    {
      params: [entity_id],
      text:
        'SELECT constitution_key, constitution_version AS minted' +
        extra.map((item) => ', ' + item).join('') +
        ' FROM entity_governance WHERE entity_id = $1 LIMIT 1'
    }
  ]);
  const stamp = (stampRows.rows && stampRows.rows[0]) || null;
  if (!stamp) return null;
  const cons = await readConstitution(stamp.constitution_key || 'base');
  return Object.assign({ boilerplate_key: null, boilerplate_version: null, blueprint_key: null, blueprint_version: null }, stamp, {
    active: (cons && cons.version) || null
  });
}

/* ── ⭐⭐ THE ONE ANSWER TO "WHAT TRADE IS THIS SHOP" (VERT-1, VERTICAL-BOX-AUDIT §2) ──────────────────────────────────
   Athi, 18 Oct: "each box should do its functionality without having to worry about the vertical". Five readers asked the
   trade five ways (adopt · readiness · profile · stock-from-chit · entity-header); they all ask HERE now.
   Order: the shop's constitution vertical (GOV layer 3) → identities.vertical → the first sector the shop declared.
   `key` is that word; `pack` is lotfields.packFor over key + sectors (the goods' required lot fields). A box may read the
   answer as config; it never tests the key itself. */
const UNSTATED_TRADE = new Set(['', 'general', 'base', 'universal']); /* placeholders that state no trade (b229: 'general' = never asked) */
const TRADE_WORD_MAX = 40; /* identities.vertical is varchar(40) */
/** tradeWordOf(value) → the trade word lower-cased, or null for an empty or placeholder value */
function tradeWordOf(value) {
  const word = String(value == null ? '' : value)
    .trim()
    .toLowerCase()
    .slice(0, TRADE_WORD_MAX);
  return UNSTATED_TRADE.has(word) ? null : word;
}
/** sectorsOf(value) → the declared sectors as a clean list of words */
function sectorsOf(value) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.map(tradeWordOf).filter(Boolean);
}
/**
 * verticalFrom({ constitution, vertical, sectors }) → { key, pack, source, sectors } — pure, tested.
 * source: 'constitution' · 'identity' · 'sectors' · 'none' (a fact, so a caller can say "not stated" instead of guessing).
 */
function verticalFrom(facts) {
  const given = facts || {};
  const sectors = sectorsOf(given.sectors);
  const steps = [
    ['constitution', tradeWordOf(given.constitution)],
    ['identity', tradeWordOf(given.vertical)],
    ['sectors', sectors[0] || null]
  ];
  const [source, key] = steps.find((step) => step[1]) || ['none', null];
  const pack = lotfields.packFor((key ? [key] : []).concat(sectors));
  return { key, pack, source, sectors };
}
/**
 * GREY-VERT (Athi, 21 Nov: anything not fully built or not fully tested shows grey): the business setups a REGISTRANT may choose at sign-up, and whether
 * each is READY. One register, keyed by the constitution key (GOV layer 3); a key not listed is NOT ready (no proof named = not ready). It gates sign-up only:
 * a shop already stamped with a setup keeps it and keeps working (resolveEntityGovernance never reads this). The evidence for each verdict is written in
 * C:/dev/walks/READINESS-2026-11-21.md under "Business setups"; flip a verdict by changing one value here.
 */
const SETUP_READY = Object.freeze({
  base: true /* Standard: every walk and SIT combo of 20-21 Nov ran on base shops (auditor walk, COMBOS, YEARCLOSE) */,
  'service-desk': false /* no walk or SIT run of a service-desk shop; Athi 21 Nov: the service side is not tested */,
  practice: true /* W3-04 (Athi, 4 Dec: "add the firm option at sign-up"): a firm that declares itself lands on the firm home; proof in PM/REQ-FIRM-SIGNUP-2026-12-04.md */
});
/** setupReady(constitutionKey) → true only when the register says so; anything else (unknown, null) is false. Pure. */
function setupReady(constitutionKey) {
  return SETUP_READY[String(constitutionKey || '')] === true;
}
/**
 * REQ-COUNTRY-FIRST 5.1 (Athi, 30 Nov 2026: "in the dropdown, we show only countries which are ready, not others; a flag to show or hide, from the
 * governance layer, as part of country specific"; "Show AU, IN and AE at launch, and NZ once proven"): the countries a REGISTRANT may choose at sign-up,
 * and whether each is SHOWN. One register, keyed by ISO-2, beside SETUP_READY (the same flip-one-value precedent); class 'bound' (the platform decides, a
 * registrant never edits it). ABSENT = HIDDEN: a pack that is registered in the engines is not offered until someone flips its value here, so "ready" is a
 * decision, not an accident (the reverse of allowed.countries, where absent = every pack). It gates sign-up and country correction only: a shop already
 * stamped with a country keeps it and keeps working (resolveEntityGovernance never reads this). Evidence for AU, IN, AE: the sit-in matrix
 * PM/COUNTRY-PACK-BEHAVIOUR-2026-11-30.md (docs 98946fd24), LOUD-OK in every column. NZ stays false until engines #186 is proven on a box.
 */
const COUNTRY_SHOWN = Object.freeze(Object.fromEntries(Object.entries(require('../data/country-shown.json')).filter(([key]) => /^[A-Z]{2}$/.test(key)))); /* the data file's rows: ISO-2 keys only, so its _about note is not a country */
/** countryShown(code) → true only when the register says so; anything else (unknown, a pack with no entry, junk, null) is hidden. Pure. */
function countryShown(code) {
  const key = String(code || '').trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(COUNTRY_SHOWN, key) && COUNTRY_SHOWN[key] === true;
}
/**
 * tradeWordsOf(trade) → the words a goods pack matches on, the resolved trade FIRST then the declared sectors
 * (VERT-13: the one list the readers hand to lotfields' sectors door — adopt's receiver, stocked, the Product Lab). Pure.
 */
function tradeWordsOf(trade) {
  return trade ? [trade.key].concat(trade.sectors || []).filter(Boolean) : [];
}
/**
 * sectorsOrTrade(declared, trade) → the sectors a readiness or KYB judgement runs over (VERT-13). The shop's own declaration of the
 * goods it sells stays the list, as the shop wrote it; only when it declared none does the resolved trade stand in, so a reader
 * that was told the shop's trade by laneOf never judges "every product" for a shop whose trade is stated. Pure.
 */
function sectorsOrTrade(declared, trade) {
  const declaredList = Array.isArray(declared) ? declared : [];
  if (declaredList.length) return declaredList;
  return trade && trade.key ? [trade.key] : [];
}
/** the constitution's vertical for this shop's stamp — ONE statement, so a caller's own readBatch can carry it (entity-header) */
function constitutionVerticalStatement(entity_id) {
  return {
    /* CMP-13: the owner's tax answer rides the same row (to_jsonb(g): no column name, so a shop before b299 reads null instead of aborting the batch); LEFT JOIN: a shop with no constitution still has its answer */
    text: "SELECT c.vertical, to_jsonb(g) -> 'tax_registration' AS tax_registration FROM entity_governance g LEFT JOIN constitution c ON c.constitution_key = g.constitution_key AND c.active = true WHERE g.entity_id = $1 LIMIT 1",
    params: [entity_id]
  };
}
/**
 * W3-04 (Athi, 4 Dec 2026: "add the firm option at sign-up"): the ONE word a firm's setup carries as its constitution vertical, and the ONE SQL test "this entity declared itself a firm"
 * (the same rows constitutionVerticalStatement reads, the same active-constitution join). It grants nothing: lib/people firmSql reads it for words and landing only; client books access stays each client's own grant.
 */
const FIRM_VERTICAL = 'accounting-firm';
const declaresFirmSql = (entityRef) => `EXISTS (SELECT 1 FROM entity_governance dg JOIN constitution dc ON dc.constitution_key = dg.constitution_key AND dc.active = true WHERE dg.entity_id = ${entityRef} AND dc.vertical = '${FIRM_VERTICAL}')`;
/** the three statements verticalOf sends in one trip: the shop's own word · its declared sectors · its constitution's vertical */
function verticalStatements(entity_id) {
  return [
    { text: 'SELECT vertical FROM identities WHERE identity_id = $1', params: [entity_id] },
    { text: 'SELECT sectors FROM entity_profile WHERE entity_id = $1', params: [entity_id] },
    constitutionVerticalStatement(entity_id)
  ];
}
const firstRow = (result) => (result && result.rows && result.rows[0]) || {};
/**
 * verticalOf(entity_id) → verticalFrom of the shop's rows, read in ONE round trip (db.readBatch).
 * An unreadable shop answers source 'none' and says so in the log: no trade is guessed (nothing is required by default).
 */
async function verticalOf(entity_id) {
  try {
    const [identityRows, profileRows, constitutionRows] = await readBatch(entity_id, null, verticalStatements(entity_id));
    return verticalFrom({
      constitution: firstRow(constitutionRows).vertical,
      vertical: firstRow(identityRows).vertical,
      sectors: firstRow(profileRows).sectors
    });
  } catch (e) {
    log.fellBack("govresolve verticalOf: the shop's trade could not be read — answered as not stated", e);
    return verticalFrom({});
  }
}

/**
 * the entity's governance stamp AND its books switch (books-store SETTING_SQL), ONE readBatch trip under the entity's own binding (GET /api/entities/me: two trips before, the same rows).
 * → { stampRows: the rows of STAMP_SQL (for resolveEntityGovernance's opts.stampRows), ledgerRow: the books switch row or null }; a failed batch throws and the caller reads each on its own
 */
async function stampAndLedgerOf(entityId) {
  const [stampRead, ledgerRead] = await readBatch(entityId, null, [
    { text: STAMP_SQL, params: [entityId] },
    { text: require('./books-store').SETTING_SQL, params: [entityId] }
  ]);
  return { stampRows: stampRead.rows, ledgerRow: ledgerRead.rows[0] || null };
}

module.exports = {
  STAMP_SQL,
  stampAndLedgerOf,
  mintedOf,
  resolveEntityGovernance,
  resolveInstallationGovernance,
  currencyRefusal,
  verticalOf,
  verticalFrom,
  setupReady,
  COUNTRY_SHOWN,
  countryShown,
  tradeWordsOf,
  sectorsOrTrade,
  verticalStatements,
  constitutionVerticalStatement,
  FIRM_VERTICAL,
  declaresFirmSql
};
