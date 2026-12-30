'use strict';
/**
 * lib/entities-prefs.js — the person's own preference sets (locale, ui): the whitelist of keys and checks, the merge-patch SQL, prefPatch, the own-property lookup.
 * OWNS      PREF_SETS · START_PAGES · NET_VIEWS · loginKeyFault (the one check of start and netview) · MERGE_PATCH_SQL · prefPatch · prefSetOf (no route, no state)
 * CALLED BY routes/entities.js (PATCH /me/prefs/:kind and the ui_prefs write); re-exported there for its tests
 * FLOW      prefSetOf(kind) -> prefPatch(set, body) -> { set, drop } or { error } -> MERGE_PATCH_SQL(column)
 * CARD      28-platform-and-operations/entities-routes
 */


/**
 * PATCH /entities/me/prefs/:kind — store one of the PERSON's own preference sets (b165 locale · b166 ui).
 *
 * ⚠️ ONE HANDLER, TWO COLUMNS — generalised rather than copied. Two near-identical prefs endpoints would drift
 * the first time one of them gained validation, an audit line or a rate limit, and the one nobody remembered
 * would be the one carrying somebody's accessibility setting.
 *
 * ⚠️ SEPARATE FROM PATCH /profile, deliberately. /profile edits the BUSINESS — its GSTN, address, logo, shop
 * status. This edits how one human reads the screen. Folding a personal preference into the business profile
 * would mean a co-assist could not change their own language or contrast without write access to their
 * employer's record, and that an owner editing the firm's address would be touching the same object as their
 * clerk's numerals.
 *
 * ⚠️ THE TARGET ROW IS NEVER TAKEN FROM THE BODY. identity_id comes from the verified token, so the only row a
 * caller can write is their own. There is no id parameter to get wrong.
 *
 * ⚠️ AND THE COLUMN NAME IS NEVER TAKEN FROM THE URL. :kind selects an entry in PREF_SETS below; the column
 * string comes from that entry and never from req.params. An unknown kind is a 404, not a query. Interpolating
 * a caller-supplied identifier into SQL is exactly how a whitelist stops being a whitelist.
 */
/* Requirement 23: the pages a login may choose to open at sign-in, and the views of the Network page. CLOSED LISTS of ids, never an address:
   the web holds its own id → path map and treats a value it does not know as the index. */
const NET_VIEWS = Object.freeze(['all', 'bank', 'work', 'due']);
/* a view of the Network page is also a page to start on, under network-<view> ('all' is the page itself): one list */
const START_PAGES = Object.freeze(['home', 'sell', 'accounts', 'bank', 'finance', 'crm', 'catalogue', 'stock', 'employees', 'tasks', 'network', ...NET_VIEWS.slice(1).map((view) => `network-${view}`)]);
/** the keys that belong to one LOGIN, each with the values it may hold */
const LOGIN_KEYS = Object.freeze({ start: START_PAGES, netview: NET_VIEWS });

/**
 * loginKeyFault(prefs, shopDoor) → null, or the words that refuse. The ONE check of `start` and `netview`, asked by every writer of ui_prefs:
 * the prefs door (the caller's own row: the value must be on its list; null or '' removes it) and PATCH /profile (shopDoor: it writes the SHOP's row,
 * which is the owner's own login, so an editor could set or remove the owner's choice there: refused whatever the value).
 */
function loginKeyFault(prefs, shopDoor) {
  for (const [key, allowed] of Object.entries(LOGIN_KEYS)) {
    if (!Object.prototype.hasOwnProperty.call(prefs, key)) continue;
    if (shopDoor) return `${key} is each login's own choice and is not saved on the business profile`;
    if (prefs[key] && !allowed.includes(prefs[key])) return `Unknown ${key === 'start' ? 'start page' : 'Network view'}`;
  }
  return null;
}

/** the per-login keys with a closed list of values, in the order they are refused: key, what it may hold, the refusal's words */
const LISTED_PREFS = [
  ['font', ['default', 'grotesk', 'serif', 'wide', 'mono'], 'Unknown reading font'], /* avatar.js FONTS */
  ['weight', ['normal', 'bold'], 'Unknown text weight'],
  ['stripes', ['off', 'light', 'strong'], 'Unknown row stripes setting'],
  ['fs', ['s', 'm', 'l', 'xl'], 'Unknown text size'],
  ['motion', ['auto', 'reduce', 'full'], 'Unknown motion setting']
];
/** icuRefusal(build, words) → null when ICU can build it, else the words: ICU answers a tag or zone it does not know with a RangeError, and only that is a refusal */
function icuRefusal(build, words) {
  try {
    build();
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return words;
  }
  return null;
}
const PREF_SETS = {
  /* The six keys the localisation layer reads. `lang` and `locale` are language tags; the rest are the UTS #35
     locale keywords, stored by their own subtag names so the column reads as the standard writes it. */
  locale: {
    column: 'locale_prefs',
    keys: ['lang', 'langs', 'region', 'locale', 'nu', 'hc', 'ca', 'fw', 'tz', 'workdays'],
    /* ⚠️ `langs` IS A LIST, so it is the one key whose value may contain commas — RFC 4647 calls it a language
       priority list ("Tamil, then English, then Hindi"). Widening the generic pattern for every key to admit
       commas would have been the smaller edit and the wrong one: a comma has no business in a numbering system
       or an hour cycle, and a validator that accepts more than it needs to stops being a validator. */
    /* CU3: `tz` is an IANA zone (`Asia/Kolkata`, `America/Argentina/Buenos_Aires`) and `workdays` an ISO weekday list
       (`1,2,3,4,5,6`, 1 = Monday) — CBLocale sent both and the old key list dropped them silently. The generic pattern
       admits neither `/` nor `,`, and one rejected key fails the whole save, so each carries its own. */
    patterns: {
      langs: /^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})*(,[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})*){0,2}$/,
      tz: /^[A-Za-z][A-Za-z0-9_+-]{0,30}(\/[A-Za-z0-9_+-]{1,30}){0,2}$/,
      workdays: /^[1-7](,[1-7]){0,6}$/
    },
    /**
     * ⚠️ ICU VALIDATES THE VALUES, NOT A HAND-WRITTEN LIST. BCP 47 admits thousands of valid tags; a whitelist of
     * the nine the screen currently offers would reject the tenth the day someone needs it, and would drift out
     * of step with CLDR every release. Syntax is checked generically above; MEANING is checked by asking Intl to
     * build the tag. If it can format with it, it is a real subtag. Adopting the standard's own validator beats
     * maintaining our opinion of what the standard contains.
     */
    check(prefs) {
      const list = ['nu', 'hc', 'ca', 'fw'].filter((item) => prefs[item]).map((item) => `${item}-${prefs[item]}`);
      const tag = (prefs.locale || prefs.lang || 'en') + (list.length ? '-u-' + list.join('-') : '');
      const format = () => [new Intl.NumberFormat(tag), new Intl.DateTimeFormat(tag)];
      /* the zone is ICU's to judge too — never a hand-kept list */
      const zone = () => prefs.tz && new Intl.DateTimeFormat('en', { timeZone: prefs.tz });
      return icuRefusal(format, 'That combination is not a locale ICU recognises') || icuRefusal(zone, 'Unknown time zone');
    }
  },
  /**
   * Appearance. ⚠️ HERE A CLOSED LIST IS RIGHT, and the contrast with locale above is the point: these are OUR
   * enumerations, not a standard's. There is no external registry of themes that could add a sixteenth without
   * us knowing, so anything outside the list is a bug or a probe rather than a value we have not caught up with.
   * The theme itself stays open-ended in shape (a short slug) so shipping a new one needs no migration here.
   */
  ui: {
    column: 'ui_prefs',
    keys: [
      'theme',
      'fs',
      'motion',
      'stripes',
      'edition',
      'font',
      'weight',
      'kural',
      'start',
      'netview'
    ] /* kural (SET-WALK1 W7): the Thirukkural band — auto · on · off, the owner's choice */ /* stripes: row stripes off | light | strong (small-fixes round); edition: which showing of Home (web manifest `editions`, AX1) — open-ended like theme, it HIDES doors, never grants · font, weight: CU3 (were device-only) */,
    check(prefs) {
      const bad = LISTED_PREFS.find(([name, allowed]) => prefs[name] && !allowed.includes(prefs[name]));
      if (bad) return bad[2];
      if (prefs.edition && !/^[a-z][a-z0-9-]{0,23}$/.test(prefs.edition)) return 'Unknown edition';
      return loginKeyFault(prefs);
    }
  }
};

/**
 * ⭐ RFC 7386 MERGE-PATCH FOR A PREFS COLUMN — the ONE expression every ui_prefs / locale_prefs write uses (CU2).
 * $1 = the keys to set (jsonb) · $3 = the keys to remove (text[]). A key the caller did not send is left alone; a key
 * sent as null or '' is removed ("follow the default"). `||` alone cannot remove, and `= $1` erased what it did not name.
 */
const MERGE_PATCH_SQL = (col) => `(COALESCE(${col}, '{}'::jsonb) - $3::text[]) || $1::jsonb`;

/** prefPatch(set, body) → { set, drop } or { error }. Whitelisted keys only; '' / null = drop; a bad value = error. */
function prefPatch(set, payload) {
  const out = {},
    drop = [];
  for (const key of set.keys) {
    if (!(key in payload)) continue; // not sent = not touched
    const value = String(payload[key] == null ? '' : payload[key]).trim();
    if (!value) {
      drop.push(key);
      continue;
    } // empty = "follow the default": removed
    // Short alphanumeric-and-hyphen tokens. Anything else is not one of these values at all.
    const pattern = (set.patterns && set.patterns[key]) || /^[A-Za-z0-9][A-Za-z0-9-]{0,34}$/;
    if (!pattern.test(value)) return { error: `${key} is not a valid value` };
    out[key] = value;
  }
  return { set: out, drop };
}

/**
 * prefSetOf(kind) → the preference set the kind names, or null.
 * ⚠️ hasOwnProperty, NOT A TRUTHY LOOKUP — found by red-teaming this endpoint rather than by a failure.
 *
 * `PREF_SETS[kind]` walks the PROTOTYPE CHAIN, so `kind=__proto__`, `constructor`, `toString` and
 * `valueOf` all return something truthy and sail past the 404. None of them can write to a table — the
 * column comes from `set.column`, which is undefined for all of them — but the request then throws deep
 * inside the handler and surfaces as a 500 with a confusing log, when the honest answer is "no such set".
 *
 * The rule this is a case of: a whitelist consulted with bracket notation is not a whitelist unless the
 * lookup is own-property. That is the same class as interpolating a caller's string into SQL, one step back.
 */
const prefSetOf = (kind) => (Object.prototype.hasOwnProperty.call(PREF_SETS, kind) ? PREF_SETS[kind] : null);

module.exports = { PREF_SETS, START_PAGES, NET_VIEWS, loginKeyFault, MERGE_PATCH_SQL, prefPatch, prefSetOf };
