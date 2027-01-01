'use strict';
/**
 * lib/pay-details.js — a person's pay details: what is kept, who may see it, what is refused (PPL-51, M1). No tax is calculated here.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      FACT_KEYS · factsConflict(facts) (a casual is not full-time) · payDetailsGate(req) the ONE pay seat check · hoursGate(req) the ONE hours seat check · check(body, country) → { value } or { refuse } · shape(row) the read view (bank masked) · mergeRow(old, value) · logAccess(req, personId, action, fields) · isTfnKey · isDay
 * CALLED BY routes/people.js GET and PUT /:id/pay (the shape and the checks) · tests/pay-details.test.cjs
 * FLOW      body ──▶ check (closed keys, TFN refusal, pack allowlist) ──▶ bank sealed by lib/vaultcrypto ──▶ employee_pay ──▶ shape (last four of the bank only)
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NO TFN IS EVER STORED (cb-compliance 22 Dec): tfn_declaration_held is a FLAG that the declaration is in the shop's own records. A key that names a TFN, and a free-text value shaped like one
 *   (8 or 9 digits, grouped by spaces or dashes), are refused with PAY_TFN_REFUSED. A bare 9-digit fund member number is allowed (real data); that limit is stated, not hidden.
 * ⭐ WHO (pay): the owner and the in-house accountant of the whole business (lib/owner isInHouseAccountant). A firm seat, every other seat and the person themself through this door are refused (Q1: firm seats read totals only).
 * ⭐ WHO (hours): the owner and a manager who can edit (lib/owner isManagerWhoEdits).
 * ⭐ LOGGED: every read and write is a log line with the actor, the person and the FIELD NAMES, never a value (a weaker control than an audit table; the table is listed for the access area).
 * Money: rate_minor is whole minor units of rate_currency (CUR-1: its own ISO 4217 code, never the shop's by silence), per year (salary) or per hour (hourly); Postgres returns bigint as text, so every read goes through rateOf.
 */
const owner = require('./owner');
const logger = require('./logger');
const bankHeld = require('./bank-account-held');
const vault = require('./vaultcrypto');

const BASES = ['salary', 'hourly'];
const FREQUENCIES = ['weekly', 'fortnightly', 'monthly'];
/** the employment facts (b962; Fair Work reg 3.32(c)-(f), 3.37): kept beside the pay row by lib/pay-facts-store.js, not part of the row the first save needs */
const FACT_KEYS = ['hours_basis', 'engagement', 'ordinary_week_minutes', 'fund_chosen_on'];
const NEUTRAL = ['pay_basis', 'rate_minor', 'rate_currency', 'frequency', 'start_date', 'end_date', 'bank', 'fund_name', 'fund_ref', 'pack'].concat(FACT_KEYS, ['change_note']);
const HOURS_BASES = ['full_time', 'part_time'];
const ENGAGEMENTS = ['permanent', 'temporary', 'casual'];
const MAX_WEEK_MINUTES = 10080; /* minutes in a week: a typing slip above it */
const TFN_KEY = /tfn|tax[_ ]?file/i;
const GROUPED_TFN = /(^|\D)\d{3}[ -]\d{3}[ -]\d{2,3}(\D|$)/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TEXT = /^[\p{L}\p{N} .,'&()/-]{1,80}$/u;
const REQUIRED = ['pay_basis', 'rate_minor', 'rate_currency', 'frequency', 'start_date'];
const MAX_RATE = 100000000000; /* 1 billion in minor units: a typing slip, not a wage */

/** each country pack's own facts and how each is judged: data/pay-pack-keys.json (the per-pack allowlist; another country's keys are added with its pack, never guessed here) */
const PACK_RULES = require('../data/pay-pack-keys.json');
const KIND_TESTS = {
  flag: (value) => typeof value === 'boolean',
  digits: (value, rule) => new RegExp('^\\d{' + rule.length + '}$').test(value),
  code: (value, rule) => new RegExp('^[A-Za-z0-9]{' + rule.min + ',' + rule.max + '}$').test(value),
  oneOf: (value, rule) => rule.options.includes(value)
};
/** the checkers of one country's pack (undefined when it has no pack): key → (value) => ok */
function packKeysOf(country) {
  const rules = PACK_RULES.packs[String(country || '').toUpperCase()];
  return rules && Object.fromEntries(Object.keys(rules).map((key) => [key, (value) => KIND_TESTS[rules[key].kind](value, rules[key])]));
}

const WORDS = {
  seat: 'Only the owner and your own bookkeeper can see or change what a person is paid.',
  tfn: 'Do not enter a tax file number here. Tick "declaration held" instead: the number stays in your own records.',
  none: 'Pay details cannot be saved yet. They will be available shortly.'
};

/** who sees or changes pay: the owner, or the in-house accountant of the whole business; never a key, a firm seat or any other seat (the one door here that writes the books, POST /pay-run, asks the books gate too) */
const payDetailsGate = (req) => owner.isOwner(req) || owner.isInHouseAccountant(req);
/** who acts on another person's hours (record, cancel, read, approve, reopen): the owner, or a manager who can edit */
const hoursGate = (req) => owner.isOwner(req) || owner.isManagerWhoEdits(req);

const refuse = (code, detail) => ({ refuse: { code, detail } });
const isWhole = (amount) => Number.isSafeInteger(amount) && amount >= 0 && amount <= MAX_RATE;
const isText = (text) => typeof text === 'string' && TEXT.test(text.trim()) && !GROUPED_TFN.test(text);

const grouped = (value) => GROUPED_TFN.test(String(value));
/** a refusal for a value: a TFN-shaped one gets its own code and words, anything else the plain sentence */
const badValue = (value, plain) => (grouped(value) ? refuse('PAY_TFN_REFUSED', WORDS.tfn) : refuse('PAY_DETAILS_INVALID', plain));

/** the pack part of a body for the shop's country → { value } or a refusal: only the pack's own keys, each checked */
function packOf(pack, country) {
  if (pack === undefined) return { value: undefined };
  const allowed = packKeysOf(country);
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) return refuse('PAY_DETAILS_INVALID', 'The pack facts are a list of named values.');
  if (!allowed) return refuse('PAY_DETAILS_INVALID', "There is no pay pack for this shop's country yet, so there are no country facts to keep.");
  const bad = Object.keys(pack).map((key) => packFault(key, pack[key], allowed)).find(Boolean);
  return bad || { value: pack };
}

/** one pack key → a refusal, or null when it is on the list and well formed */
function packFault(key, value, allowed) {
  if (TFN_KEY.test(key) && key !== 'tfn_declaration_held') return refuse('PAY_TFN_REFUSED', WORDS.tfn);
  if (!allowed[key]) return refuse('PAY_DETAILS_INVALID', 'Pay detail "' + key + '" is not kept for this country.');
  return allowed[key](value) ? null : badValue(value, '"' + key + '" is not in a form we can keep.');
}

/** the bank part → { value: { routing, account } } or a refusal; digits and letters only, so no sentence can hide in it */
function bankOf(bank) {
  if (bank === undefined || bank === null) return { value: bank };
  const shaped = typeof bank === 'object' && Object.keys(bank).every((key) => key === 'routing' || key === 'account');
  const ok = shaped && /^[0-9]{4,12}$/.test(String(bank.routing)) && /^[A-Za-z0-9]{4,34}$/.test(String(bank.account));
  return ok ? { value: { routing: String(bank.routing), account: String(bank.account) } } : refuse('PAY_DETAILS_INVALID', 'The bank needs a routing number (4 to 12 digits) and an account number (4 to 34 letters or digits).');
}

const isDay = (text) => typeof text === 'string' && DATE.test(text) && !Number.isNaN(Date.parse(text));
/** how each neutral field is judged: [test, the sentence when it fails] (null is allowed where the row says so) */
const FIELD_RULES = {
  pay_basis: [(value) => BASES.includes(value), 'Pay is a salary or hourly.'],
  frequency: [(value) => FREQUENCIES.includes(value), 'Frequency is weekly, fortnightly or monthly.'],
  rate_minor: [isWhole, 'The rate is a whole number of cents (no fraction, not negative).'],
  rate_currency: [(value) => typeof value === 'string' && /^[A-Z]{3}$/.test(value) && require('./money').isReadableCurrency(value), 'The currency is a three-letter code like AUD.'],
  start_date: [isDay, 'A date is written like 2026-03-15.'],
  end_date: [(value) => value === null || isDay(value), 'A date is written like 2026-03-15.'],
  fund_name: [(value) => value === null || isText(value), 'The fund name is plain words.'],
  fund_ref: [(value) => value === null || (typeof value === 'string' && /^[A-Za-z0-9 -]{1,30}$/.test(value) && !grouped(value)), 'The member number is letters and digits.'],
  hours_basis: [(value) => value === null || HOURS_BASES.includes(value), 'Full-time or part-time.'],
  engagement: [(value) => value === null || ENGAGEMENTS.includes(value), 'Permanent, temporary or casual.'],
  ordinary_week_minutes: [(value) => value === null || (Number.isSafeInteger(value) && value >= 0 && value <= MAX_WEEK_MINUTES), 'The agreed weekly hours are whole minutes (for example 2280 for 38 hours), or left empty.'],
  fund_chosen_on: [(value) => value === null || isDay(value), 'A date is written like 2026-03-15.'],
  change_note: [(value) => value === null || isText(value), 'A note is plain words.']
};

/** a casual employee is not a full-time one (reg 3.32(c), (d)): the two facts together, from one body or from the stored row and a change → a refusal, or null */
const factsConflict = (facts) => (facts.engagement === 'casual' && facts.hours_basis === 'full_time' ? refuse('PAY_DETAILS_INVALID', 'A casual employee is not full-time. Change one of the two.') : null);

/** the first neutral field that fails its rule → a refusal, or null */
function fieldFault(body) {
  const key = Object.keys(FIELD_RULES).find((name) => body[name] !== undefined && !FIELD_RULES[name][0](body[name]));
  return key ? badValue(body[key], FIELD_RULES[key][1]) : factsConflict(body);
}

/** the first body key that is not ours → a refusal (a TFN by its own code), or null */
function keyFault(body) {
  const strange = Object.keys(body).find((key) => TFN_KEY.test(key) || !NEUTRAL.includes(key));
  if (!strange) return null;
  return TFN_KEY.test(strange) ? refuse('PAY_TFN_REFUSED', WORDS.tfn) : refuse('PAY_DETAILS_INVALID', 'Pay detail "' + strange + '" is not kept.');
}

/** a PUT body → { value: the checked fields } or { refuse: { code, detail } }; a body key outside the list is refused by name, a TFN by its own code */
function check(body, country) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse('PAY_DETAILS_INVALID', 'Send the pay details as a list of named values.');
  const bank = bankOf(body.bank);
  const pack = packOf(body.pack, country);
  const fault = keyFault(body) || fieldFault(body) || (bank.refuse && bank) || (pack.refuse && pack);
  return fault || { value: { ...body, bank: bank.value, pack: pack.value } };
}

/** the stored row as the same fields a PUT carries (the bank stays sealed in the row, so it is not here) */
const storedFields = (old) => ({ pay_basis: old.pay_basis, rate_minor: rateOf(old.rate_minor), rate_currency: old.rate_currency, frequency: old.frequency, start_date: dateOf(old.start_date), end_date: dateOf(old.end_date), fund_name: old.fund_name, fund_ref: old.fund_ref, pack: old.pack_json || {} });

/** the stored row with the checked change laid over it (a field not sent is kept) → the full set to write; null when a first save lacks what a row needs.
 *  `shopMoney` is the shop's own stated money: it fills rate_currency only on a first save that did not name one (never a guess: null stays missing); a rate in another currency than the one held is refused by the route, never converted */
function mergeRow(old, value, shopMoney) {
  const next = old ? storedFields(old) : { rate_currency: shopMoney || undefined };
  for (const key of Object.keys(value)) if (value[key] !== undefined && !FACT_KEYS.includes(key) && key !== 'change_note') next[key] = key === 'pack' ? { ...(next.pack || {}), ...value.pack } : value[key];
  return REQUIRED.every((key) => next[key] !== undefined && next[key] !== null) ? next : null;
}

/** the retention day for a leaver: the end date plus seven years, by the one calendar helper (null while the person works) */
const retainUntil = (endDate) => (endDate ? require('./books-engines').addYears(endDate, 7) : null);

/** bigint arrives as text: the ONE converter to a whole number (null stays null) */
const rateOf = (stored) => (stored === null || stored === undefined ? null : Number(stored));
const dateOf = (day) => day || null; /* the store casts dates to text in SQL, so a date is already 'YYYY-MM-DD' */

/** seal the bank for the row (throws 503 VAULT_ENC_UNCONFIGURED without a key: fail closed) */
const sealBank = (bank) => (bank ? vault.encryptVault(bank) : null);

/** the sealed bank as the last four of each number, or null when none is held */
function bankView(envelope) {
  const bank = envelope && vault.isEnvelope(envelope) ? vault.decryptVault(envelope) : null;
  return bank && bank.account ? { routing_masked: bankHeld.masked(bankHeld.tailOf(bank.routing)), account_masked: bankHeld.masked(bankHeld.tailOf(bank.account)) } : null;
}

/** the read view: the bank as the last four only, never the number; AU facts come back under `pack` */
const shape = (row) => ({
  person_id: row.person_id,
  pay_basis: row.pay_basis,
  rate_minor: rateOf(row.rate_minor),
  rate_currency: row.rate_currency,
  frequency: row.frequency,
  start_date: dateOf(row.start_date),
  end_date: dateOf(row.end_date),
  bank: bankView(row.bank_enc),
  fund_name: row.fund_name || null,
  fund_ref: row.fund_ref || null,
  pack: row.pack_json || {},
  hours_basis: row.hours_basis || null,
  engagement: row.engagement || null,
  ordinary_week_minutes: row.ordinary_week_minutes === undefined ? null : row.ordinary_week_minutes,
  fund_chosen_on: row.fund_chosen_on || null,
  updated_at: row.updated_at
});

/** one log line: who, which person, read or write, the field NAMES (never a value), with the request id */
function logAccess(req, personId, action, fields) {
  logger.info('pay details ' + action, { event: action, request_id: req.id || (req.headers && req.headers['x-request-id']) || null, actor: req.identity && req.identity.identity_id, person_id: personId, fields: fields || [] });
}

const isTfnKey = (key) => TFN_KEY.test(key);


module.exports = { FACT_KEYS, factsConflict, storedFields, payDetailsGate, hoursGate, isTfnKey, isDay, check, mergeRow, retainUntil, sealBank, shape, logAccess, rateOf, WORDS, packKeysOf, NEUTRAL };
