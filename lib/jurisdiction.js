/* ADOPTED from chitbridge-engines v1.110.0 · jurisdiction · sha256 925046d09211911087191598c5735eaaec184503e28100487b57ab42e139f440 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · jurisdiction. Edited ONLY in chitbridge-engines/src/jurisdiction.js; every platform adopts a released version of it. */
'use strict';
/**
 * lib/jurisdiction.js — WHERE A PARTY IS, AND WHAT THAT DECIDES. Pure: no database, no network, no state.
 *   (classic script shape — written so it CAN be vendored to the browser, like the other engines)
 *
 * ⭐⭐ IT IS VENDORED NOW ([TILL-105], 2026-09-19) as /engine/jurisdiction.js — the wiring this header called a
 * backlog item for eight days. What follows is kept because it is the reason it matters.
 * ⚠️⚠️ IT WAS NOT VENDORED, AND AN EARLIER VERSION OF THIS LINE CLAIMED IT WAS. `public/engine/` holds twelve engines —
 * money, nums, docnumber, tax, offers, rewards, locale, lots, gs1, pricing, search, qr — and jurisdiction is
 * not among them. So the counter cannot decide, offline, which payment schemes a shop's COUNTRY allows; it is
 * a server answer only.
 *
 * ⭐ The shape is right and the wiring is missing, which is a backlog item rather than a defect. What was a
 * defect is the sentence: a header claiming a file exists sends somebody looking for it, and a claim in a
 * comment is believed exactly as much as a claim in code. Found 2026-09-11 while writing this file's tests.
 *
 * The owner, 2026-09-10: *"can we convert the country, currency, ie the localisation as a capability so it can be used in
 * any product?"*
 *
 * ── ⭐⭐ WHAT THIS OWNS, AND WHAT IT DELIBERATELY DOES NOT ───────────────────────────────────────────────────────
 * It owns the PURE country-shaped answers — the ones that are the same for everybody and need nothing looked up:
 *   · which country a party is in, derived from what is known about them
 *   · what a shop in that country can be PAID by, as (scheme, value) pairs
 *   · which of those schemes we can honestly encode, and which we can only record
 *
 * It does NOT own three things, on purpose:
 *   1. THE GOVERNED FACTS PER REGION — currency, units, language, jurisdiction — which live in the `region_layer`
 *      TABLE and are read by lib/regional.js. Those are policy a platform operator can change; a table in code
 *      would be a second opinion that drifts from the one the platform actually enforces.
 *   2. FORMATTING — how a figure or a date is rendered. That is CBLocale (app/locale.js), which is ECMA-402 and
 *      CLDR, and knows far more about 200 locales than any list we would keep.
 *   3. TRANSLATION — which language a string is shown in. Region BOUNDS the languages offered (RFC 4647), but the
 *      choice is the reader's, and the strings are a catalogue, not a country fact.
 *
 * ⚠️ SO THE CAPABILITY IS THREE PARTS, NOT ONE FILE: this pure core · `region_layer` for what an operator governs ·
 * CBLocale for how it is rendered. Collapsing them would make the pure part un-shippable, because the moment it
 * needs a database it stops being usable in a product that has not got ours.
 */
(function (root) {
  /* ── ⭐ WHERE ───────────────────────────────────────────────────────────────────────────────────────────────── */

  /**
   * countryOf({ country, gstin, profile }) → ISO code | null — ISO 3166-1 alpha-2, upper case.
   *
   * ⚠️ NOT A NEW RULE. lib/profile-map.js already declares this field and how to fill it:
   *     { key: 'country', layer: 'jurisdiction', why: 'the scheme (GST vs VAT-type) and the border for
   *       cross-border supply', derive: 'IN when a GSTIN exists' }
   * This honours that line. The order is: what was stated, then what can be derived, then the profile.
   *
   * ⚠️ UNKNOWN STAYS UNKNOWN. A party whose country cannot be established is never assumed into one — a
   * jurisdiction decides the tax scheme, so guessing it is worse than not knowing it. Every caller must be able to
   * tell "we do not know" from "we know it is India".
   */
  function countryOf(o) {
    o = o || {};
    var text = String(o.country == null ? '' : o.country)
      .trim()
      .toUpperCase();
    if (/^[A-Z]{2}$/.test(text)) return text; /* VERIFY-TAX-01 row 6: two LETTERS (ISO 3166-1 alpha-2); '12' is not a country */
    /* a tax number says nothing here (it used to be 'IN' for ANY text: a legacy AU row with an ABN became India). Reading a number by format, per pack, is
       country.countryOfParty / countryOfTaxId; this file stays Tier A (requires nothing). */
    var pc =
      o.profile &&
      String(o.profile.country == null ? '' : o.profile.country)
        .trim()
        .toUpperCase();
    return pc && pc.length === 2 ? pc : null;
  }

  /* ── ⭐⭐ HOW A PARTY CAN BE PAID ────────────────────────────────────────────────────────────────────────────── */

  /**
   * ⚠️ A PAYEE ADDRESS IS A (SCHEME, VALUE) PAIR, NOT A FIELD CALLED upi_id. This is the same decision the
   * jurisdiction work already made for identifiers — a GSTIN is not "the tax number", it is one scheme's value —
   * and a payee address has exactly the same problem: there is no universal one.
   *
   * ⚠️ TWO CATEGORIES THAT LOOK ALIKE AND ARE NOT:
   *   ACCOUNT-TO-ACCOUNT, MERCHANT-PRESENTED QR — the shop shows a code, the customer's app pushes money bank to
   *     bank, nothing passes through us, and the code can be generated OFFLINE from a string. Encodable.
   *   CARD RAILS — Apple Pay, Google Pay, contactless, a card terminal. The money moves through an acquirer, the
   *     shop needs a merchant account, and touching card data drags PCI scope in. NOT ours to generate: a till can
   *     only record that a terminal took it. Offering to "generate" one would be a promise we cannot keep.
   */
  var PAY_SCHEMES = {
    upi: {
      label: 'UPI',
      countries: ['IN'],
      encodes: 'upi-deeplink',
      why: 'NPCI deep link (upi://pay). India only; the customer scans with any UPI app and the money moves bank to bank.',
      valid: function (v) {
        return isPayeeHandle(v);
      }
    },
    /**
     * ⭐ THE ONE THAT UNLOCKS SIX COUNTRIES AT ONCE, when it is built. EMVCo published the merchant-presented QR
     * specification in 2017 precisely to stop every country inventing its own, and PIX (Brazil), PromptPay
     * (Thailand), DuitNow (Malaysia), PayNow (Singapore), BharatQR (India) and HKQR (Hong Kong) are all profiles
     * of it. It is declared here — and marked not-yet-encodable — so that adding it is a row's worth of work
     * rather than a second QR generator.
     */
    emvco: {
      label: 'QR',
      countries: null,
      encodes: null,
      why: 'EMVCo merchant-presented QR (TLV). PIX, PromptPay, DuitNow, PayNow, BharatQR and HKQR are profiles of it.',
      planned: true,
      valid: function () {
        return false;
      }
    }
  };

  /** ⚠️ RECORDED, NEVER GENERATED — kept here so the list of ways to be paid is ONE list, honestly labelled. */
  var PAY_RECORD_ONLY = {
    cash: { label: 'Cash', why: 'always, everywhere' },
    card: { label: 'Card', why: 'the terminal takes it; the till records that it did' },
    wallet: { label: 'Wallet', why: 'Apple Pay, Google Pay and the like ride a card rail through an acquirer' }
  };

  /**
   * ⚠️ Deliberately narrow: handle@provider, and nothing exotic. This value goes on a code a stranger scans and
   * sends money to — a permissive check on a payee address is not generosity.
   */
  function isPayeeHandle(v) {
    return !!v && /^[\w.\-]{2,}@[\w\-]{2,}$/.test(String(v));
  }

  /**
   * payWays({ country, payees }) → [{ id, label, qr, payee }]
   *
   * COUNTRY decides what is OFFERED. The declared PAYEES decide what can be DRAWN. Cash and card are unconditional
   * because a shop can always be handed notes and can always have a terminal.
   *
   * ⚠️ A SCHEME WITH NO PAYEE IS NOT OFFERED. A QR with no address in it is worse than no QR.
   * ⚠️ AN UNKNOWN COUNTRY FILTERS NOTHING, and that is deliberate: a shop that has written down a UPI id is telling
   * us it can take UPI, and hiding it because a column is empty would be the system overruling the shopkeeper.
   */
  function payWays(o) {
    o = o || {};
    var cc = String(o.country == null ? '' : o.country)
      .trim()
      .toUpperCase();
    var payees = o.payees || {};
    var out = [{ id: 'cash', label: PAY_RECORD_ONLY.cash.label, qr: null }];
    Object.keys(PAY_SCHEMES).forEach(function (id) {
      var s = PAY_SCHEMES[id];
      if (!s.encodes) return; /* declared but not encodable yet — see emvco */
      if (s.countries && cc && s.countries.indexOf(cc) < 0) return;
      /**
       * ⚠️⚠️ VALIDATE WHAT WILL BE ENCODED, NOT WHAT WAS TYPED. This validated the raw value and trimmed only
       * when building the row — so a UPI id with a stray space, which is exactly what a copy-paste produces,
       * failed `valid()` and the scheme was DROPPED. Silently: the shop had given a perfectly good handle and
       * the counter simply did not offer UPI, with nothing anywhere saying why.
       * ⭐ Found 2026-09-11 by tests/jurisdiction.test.js, on its first run.
       */
      var v = payees[id] == null ? '' : String(payees[id]).trim();
      if (!v || !s.valid(v)) return;
      out.push({ id: id, label: s.label, qr: s.encodes, payee: v });
    });
    out.push({ id: 'card', label: PAY_RECORD_ONLY.card.label, qr: null });
    return out;
  }

  /* ── ⭐⭐⭐ WHEN MUST A SHOP REGISTER FOR TAX ([TILL-105]) ─────────────────────────── */

  /**
   * Athi, 2026-09-19: *"GSTN registration is required only if your sale crosses so and so… that is what the
   * small seller interested to see. not a threat."*
   *
   * ⭐ THE POINT IS REASSURANCE, NOT COMPLIANCE. A shop opening the counter for the first time and reading
   * "GSTIN: not set" sees a form it has failed. Reading "you register once you pass ₹40 lakh a year" it learns
   * something about its own future — and most small shops learn they are fine.
   *
   * ⚠️ THE SHAPE IS docnumber.js's, on purpose: keyed by country, every set carries `verified`, and a country
   * nobody has studied gets a set that SAYS so rather than a number somebody guessed. A threshold is a legal
   * fact and a confident wrong one is worse than an honest absence.
   *
   * ⚠⚠ IT IS A SUMMARY AND SAYS SO. India's is not one figure — goods and services differ, and the
   * north-eastern and hill states are half — so the parts travel and the caveat is shown WITH the number.
   * Flattening it to "₹40 lakh" would tell a shop in Assam the wrong thing by exactly a factor of two.
   */
  var REGISTRATION = {
    IN: {
      country: 'IN',
      name: 'India · GST',
      verified: true,
      decimals: 2,
      as_of: '2019-04-01',
      /* ⚠️ `amount` is in MAJOR units (plain rupees) and kept for old callers; `amount_minor` is the same figure in minor units, the unit every pack holds (VERIFY-TAX-01 row 28). The caller formats with the shop's own money formatter, never this file */
      bands: [
        { what: 'goods', amount: 4000000, amount_minor: 400000000, words: '₹40 lakh' },
        { what: 'services', amount: 2000000, amount_minor: 200000000, words: '₹20 lakh' }
      ],
      caveat: 'half that in the north-eastern and hill states',
      note: 'a summary — confirm with your accountant before you rely on it'
    },
    /* v1.34.0 (AU1): GST Act 1999 s.23-15 — register once GST turnover reaches A$75,000 (A$150,000 for a non-profit); s.144-5 — taxi and
       ride-sourcing drivers register from the first dollar. ato.gov.au › Registering for GST. The money rule itself lives in reg-au (tax.registration). */
    AU: {
      country: 'AU',
      name: 'Australia · GST',
      verified: true,
      decimals: 2,
      as_of: '2007-07-01',
      bands: [
        { what: 'turnover', amount: 75000, amount_minor: 7500000, words: 'A$75,000' },
        { what: 'non-profit', amount: 150000, amount_minor: 15000000, words: 'A$150,000' }
      ],
      caveat: 'taxi and ride-sourcing drivers register from the first dollar',
      note: 'a summary — confirm with your accountant before you rely on it'
    },
    /* v1.37.0 (AE1): VAT Executive Regulation (Cabinet Decision 52 of 2017 as amended) Art. 7(1) — mandatory registration at AED 375,000 of taxable supplies over the previous
       12 months (or expected in the next 30 days); Art. 8(1) — voluntary from AED 187,500 of supplies OR taxable expenses; DL Art. 13(2) — a non-resident registers with no
       threshold. The money rule itself lives in reg-ae (tax.registration); the facts are chitbridge-web docs/research/UAE-VAT-FACTS-2026-10.md §5. */
    AE: {
      country: 'AE',
      name: 'United Arab Emirates · VAT',
      verified: true,
      decimals: 2,
      as_of: '2018-01-01',
      bands: [
        { what: 'mandatory', amount: 375000, amount_minor: 37500000, words: 'AED 375,000' },
        { what: 'voluntary', amount: 187500, amount_minor: 18750000, words: 'AED 187,500' }
      ],
      caveat: 'a business with no place of residence in the UAE registers from the first dirham',
      note: 'a summary — confirm with your accountant before you rely on it'
    },
    /* VERIFY-TAX-01 row 28: JP, MY and SG hold their figure in their pack (tax.registration, in MINOR units); it is NOT copied here (one home, and country-literals counts the copies), so this table answers 'not yet studied' for them: read the pack's tax.registration instead. */
    '*': {
      country: '*',
      name: 'Not yet studied',
      verified: false,
      as_of: null,
      decimals: null,
      bands: [],
      caveat: null,
      note: 'the registration threshold for this country has not been checked'
    }
  };

  /**
   * ⭐ registrationRule(country) — never null, and it says whether anybody has checked it.
   * `registrationRule('BR').verified === false` is the honest answer to "when must a Brazilian shop register".
   * ⚠️ The COUNTRY is the anchor, and the counter derives it from the device (CBGov) rather than asking —
   * Athi: *"the country is identified from device details, so that can anchor the questions."*
   */
  function registrationRule(country) {
    var k = String(country || '')
      .trim()
      .toUpperCase();
    return REGISTRATION[k] || REGISTRATION['*'];
  }

  var API = {
    countryOf: countryOf,
    REGISTRATION: REGISTRATION,
    registrationRule: registrationRule,
    payWays: payWays,
    isPayeeHandle: isPayeeHandle,
    PAY_SCHEMES: PAY_SCHEMES,
    PAY_RECORD_ONLY: PAY_RECORD_ONLY
  };

  root.CBJurisdiction = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : this);
