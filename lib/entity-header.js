'use strict';
/**
 * entity-header.js — N19: ONE header read. GET /api/entities/header -> { business, licences[], trade_ready }.
 *
 * The shell's sheet (public/app/shell.js) fills itself from exactly this shape. ONE read (I19): the shop's row, its profile (sectors +
 * vault), its gathered licences and its identity-document verdicts go out together through db.readBatch — ONE round trip, plus the two
 * cached schema probes. lib/kyb.yourself() / resolveReadiness are many trips (standards, documents, boilerplate, the invoice header)
 * and are not called; the licence rows come from the same entity_compliance rows they read, with kybDates.daysUntil and readiness.rungOf.
 * No band, penalty or core list lives here: they are lib/licence-rules.js (data, country-keyed). The page computes nothing.
 *
 * The identity-document verdicts are read only through lib/iddoc-verify.js (the guard): available() / docsStatement() / docsState().
 * OWNS the header answer (business · licences · trade_ready) · CALLED BY routes/entities.js GET /header and lib/sides.js (the same trade_ready).
 * FLOW  readBatch (shop · profile · licences · verdicts) → build → { business, licences[], trade_ready }      CARD 28-platform-and-operations/entity-header
 */
const rules = require('./licence-rules');
const log = require('./logger');
const kybDates = require('./kyb');
const iddoc = require('./iddoc-verify');
const profileMap = require('./profile-map');
const { taxFactsOf, numberRegisters } = require('./tax-facts'); /* CMP-13: the one reader of the owner's registration answer (moved out of country-setup) */
const packWords = require('./pack-words'); /* AU-WORDS: the trade-ready checks are the shop's pack's list, the tax id called by its word */

const isFilled = (value) => value != null && String(value).trim() !== '';
const PAN_OF_GSTIN = /^\d{2}([A-Z]{5}\d{4}[A-Z])[1-9A-Z]Z[0-9A-Z]$/;
const TRADE_LICENCE =
  /trade.?licen|shop.?(and|&)?.?establish/i; /* a gathered row that IS the trade licence (the UAE's check; licence-rules SHOP matches the same words) */

/** the four statements, in order: me · profile · gathered licences · identity-document verdicts. */
function statements(entity_id, { policyFlags }) {
  return [
    {
      text:
        'SELECT display_name, address, phone, gstn, country, currency_code, vertical' +
        (policyFlags ? ', policy_flags' : '') +
        ' FROM identities WHERE identity_id = $1',
      params: [entity_id]
    },
    { text: 'SELECT sectors, vault FROM entity_profile WHERE entity_id = $1', params: [entity_id] },
    { text: 'SELECT standard_key, doc_key, status, evidence_ref, valid_until, verification FROM entity_compliance WHERE entity_id = $1', params: [entity_id] },
    iddoc.docsStatement(entity_id)
  ];
}
/** VERT-1: the constitution's vertical rides the SAME batch (govresolve owns the statement), so the header stays one trip */
function verticalStatement(entity_id) {
  return require('./govresolve').constitutionVerticalStatement(entity_id);
}

/** the vault's "Business identity" rows by tag, plus the best rung each tag holds */
function vaultTags(vault) {
  const tag = {},
    rung = {};
  for (const section of (vault && vault.sections) || []) for (const row of section.rows || []) noteVaultRow(row, tag, rung);
  return { tag, rung };
}
/** one vault row into the tag map (the first value wins) and the rung map (the best rung wins); a row with no tag or no value is skipped */
function noteVaultRow(row, tag, rung) {
  if (!row || !row.tag || !isFilled(row.value)) return;
  if (tag[row.tag] === undefined) tag[row.tag] = String(row.value).trim();
  if (profileMap.rank(row.rung) > profileMap.rank(rung[row.tag])) rung[row.tag] = row.rung;
}

/** the owner's answer to "registered for the tax?" (CMP-13): through tax-facts.taxFactsOf, the one reader (governance tax_registration first, then the number, then the flag):
 *  true · false (an answer) · null = nothing said (never assumed "not registered") */
function taxRegistered_(taxRegistration, number, flags, country) {
  return taxFactsOf(taxRegistration && typeof taxRegistration === 'object' ? taxRegistration : null, number || null, flags, numberRegisters(country)).registered;
}

/* the checks (FIT §B row 6) are the PACK's list (pack-words.tradeChecksFor, AU-WORDS): IN asks Address · Phone · PAN on file · GSTIN;
   AU Address · Phone · ABN · ACN · GST registered; AE Address · Phone · TRN · Trade licence; no country → Address · Phone · Tax number. `key` is the code. */
function tradeChecks({ country, address, addrRung, gstin, docs, compliance, acn: companyNumber, taxRegistered }) {
  const doneOf = {
    address: isFilled(address) && profileMap.rank(addrRung) >= profileMap.rank('copied'),
    phone: !!(docs.PHONE && docs.PHONE.verified),
    pan: !!(docs.PAN && docs.PAN.held) || PAN_OF_GSTIN.test(gstin),
    tax_id: isFilled(gstin),
    acn: isFilled(companyNumber) /* CMP-13: AU — the company number the vault holds under the tag `acn` */,
    gst_registration:
      taxRegistered !== null &&
      taxRegistered !== undefined /* CMP-13: AU — done once the owner has ANSWERED; AW-12: the label says WHICH answer (pack-words.registrationCheckLabel), so the tick never reads "registered" for a no */,
    trade_licence: (compliance || []).some((row) => TRADE_LICENCE.test(String(row.standard_key || '') + ' ' + String(row.doc_key || '')))
  };
  return packWords.tradeChecksFor(country, taxRegistered).map((check) => ({ key: check.key, label: check.label, done: !!doneOf[check.key] }));
}
/** the business column of the sheet: name, legal name, address, phone and the shop's money */
function businessOf(shop, tag, address) {
  return {
    name: shop.display_name || null,
    legal_name: tag.legal_name || null,
    address,
    phone: tag.phone || shop.phone || null,
    currency:
      shop.currency_code ||
      null /* AU-WORDS: the shop's money (identities.currency_code) — the shell paints its symbol as the money icon; null = unknown, the page shows ¤ */
  };
}
/** one gathered entity_compliance row as a licence row: the rule's words when a rule knows it, else the row's own keys */
function gatheredLicence(item, rule, coreSet, country) {
  const days = kybDates.daysUntil(item.valid_until, country);
  const band = rules.bandOf(rule, days);
  return Object.assign(rule ? ruleWords(rule, coreSet) : rowWords(item), {
    number_masked: (item.verification || {}).number_masked || null,
    valid_until: require('./books-engines').ymd(item.valid_until) /* a `date` column (b90) — THE reader, the same day in every zone */,
    days_left: days,
    band,
    note: rules.noteOf(rule, band)
  });
}
/** the words of a licence a rule knows: its scheme, label, renewal door and whether its source is cited (false = "verify") */
function ruleWords(rule, coreSet) {
  return { scheme: rule.scheme, label: rule.label, core: coreSet.has(rule.scheme), renew_url: rule.renew_url || null, rule_verified: rule.verified === true };
}
/** the words of a gathered row no rule knows: its own keys, never a band or a door */
function rowWords(item) {
  return {
    scheme: String(item.standard_key || ''),
    label: String(item.doc_key || item.standard_key || '').replace(/[_-]+/g, ' '),
    core: false,
    renew_url: null,
    rule_verified: null
  };
}
/** licences: every gathered row (whatever schemes the shop holds) + every core scheme not yet held, as "not added" */
function licencesOf({ country, vertical, sectors, compliance, constitution }) {
  const { pack } = require('./govresolve').verticalFrom({ constitution, vertical, sectors }); /* VERT-1: THE resolver */
  const coreSet = new Set(rules.coreSchemes(country, pack ? pack.key : null));
  const seen = new Set();
  const licences = (compliance || []).map((item) => {
    const rule = rules.ruleFor(country, item.standard_key, item.doc_key);
    if (rule) seen.add(rule.scheme);
    return gatheredLicence(item, rule, coreSet, country);
  });
  for (const coreRule of rules.rulesFor(country).schemes) {
    if (!coreSet.has(coreRule.scheme) || seen.has(coreRule.scheme)) continue;
    licences.push({
      scheme: coreRule.scheme,
      label: coreRule.label,
      number_masked: null,
      valid_until: null,
      days_left: null,
      band: null,
      core: true,
      renew_url: coreRule.renew_url || null,
      note: null,
      rule_verified: coreRule.verified === true
    });
  }
  return licences;
}
/** the best rung the address holds: the profile's provenance or the vault's, whichever ranks higher */
function addressRungOf(flags, rung) {
  const provenance = (flags.profile_provenance && flags.profile_provenance.address) || {};
  return profileMap.rank(provenance.rung) > profileMap.rank(rung.address) ? provenance.rung : rung.address;
}
/** the tax number on file, upper-cased: the vault's first, then the shop row's */
function gstinOf(tag, shop) {
  return String(require('./tax-facts').displayTaxNumberOf(shop.gstn, tag.gstin) || '').toUpperCase(); /* W-04: the column first (Your business writes it), the vault row only as the fallback to show */
}
/** the shop's policy flags, {} when the column is absent or empty */
function flagsOf(shop) {
  return shop.policy_flags && typeof shop.policy_flags === 'object' ? shop.policy_flags : {};
}
/**
 * build — pure. input: { me, profile, compliance[], docs (docsState), vault (decrypted+sanitised), now }.
 * `now` is for tests only.
 */
function build({ me: shopRow, profile: profileRow, compliance, docs, vault, constitution, taxRegistration }) {
  const shop = shopRow || {},
    profile = profileRow || {};
  const { tag, rung } = vaultTags(vault);
  const country = shop.country || null; /* GOV-AU1: unknown → no country's licence rules (licence-rules.rulesFor), never India's */
  const address = tag.address || shop.address || null;
  const gstin = gstinOf(tag, shop);
  const flags = flagsOf(shop);
  const addrRung = addressRungOf(flags, rung);

  const business = businessOf(shop, tag, address);

  const licences = licencesOf({ country, vertical: shop.vertical, sectors: profile.sectors, compliance, constitution });

  const checks = tradeChecks({ country, address, addrRung, gstin, docs: docs || {}, compliance, acn: tag.acn, taxRegistered: taxRegistered_(taxRegistration, gstin, flags, country) });
  return { business, licences, trade_ready: { checks, done: checks.filter((check) => packWords.OPTIONAL_CHECKS.indexOf(check.key) < 0).every((check) => check.done) } };
}

/** the profile vault decrypted and sanitised; null when it cannot be read (logged, never thrown: the header answers with nothing from it) */
function openVault(sealed) {
  try {
    return require('./profile').sanitizeVault(require('./vaultcrypto').decryptVault(sealed || null));
  } catch (failure) {
    log.fellBack('entity-header read: the helper failed — answered with nothing', failure);
    return null;
  }
}
/**
 * read — the whole header for one entity: the two cached probes, ONE readBatch, build(). The route (GET /api/entities/header) and
 * the CB Sides panel (lib/sides.js — the Trade-proof row IS trade_ready, 3 of 4) both call THIS, so the proof is computed once.
 * Throws on a database failure; the caller words it.
 */
async function read(entity_id, actor_id) {
  const schema = require('./schema');
  const { readBatch } = require('../db');
  /* two cached probes: the batch aborts whole on a missing table / column (deploy-before-migration) */
  const [docsOn, cols] = await Promise.all([iddoc.available(), schema.hasColumns('identities', ['policy_flags'])]);
  const batch = statements(entity_id, { policyFlags: !!cols.policy_flags });
  const out = await readBatch(entity_id, actor_id, (docsOn ? batch : batch.slice(0, 3)).concat([verticalStatement(entity_id)]));
  return build(answerOf(out, docsOn));
}
/** the batch's answers as build's input: the shop row, profile (its vault opened), licences, verdicts and the constitution row (CMP-13: tax_registration rides it, no extra trip) */
function answerOf(out, docsOn) {
  const firstRow = (result) => ((result && result.rows) || [])[0];
  const consRow = firstRow(out[out.length - 1]) || {};
  const prof = firstRow(out[1]) || {};
  return {
    me: firstRow(out[0]),
    profile: prof,
    vault: openVault(prof.vault),
    compliance: out[2].rows || [],
    docs: docsOn ? iddoc.docsState(out[3].rows) : {},
    constitution: consRow.vertical || null,
    taxRegistration: consRow.tax_registration || null
  };
}

module.exports = { statements, build, vaultTags, read };
