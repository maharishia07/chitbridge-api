'use strict';
/**
 * lib/books-cash-ground.js — THE DECLARED GROUND FOR THE GST CASH BASIS, and the words that WARN (never refuse) when it is missing or the shop's own sales look over a limit (CTRY-149)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      eligibilityOf(pack) (the pack's own member, else null) · groundOptionsOf(pack) · warningsOf(pack, asked, turnover) (the pack's eligibility() answer, in words that say "unconfirmed") ·
 *           turnoverOf(pack, rows, currency) (ONE reading of the shop's own sales: the pack's return on the ACCRUAL reading, ex-GST, a LOWER BOUND of aggregated turnover) · windowsOf(pack, day) (previous income year,
 *           year to date: the pack's own year start) · ownTurnover(...) (the two windows read through books-period.taxReturn) · windowRead(...) (the window door inside taxReturn) · noteWords(...) (BAS notes) ·
 *           setupWarnings(...) · paintWarnings / warned (the saved profile's ground question carries them) · todoLines(handle, entity, pack) (the To do line cash_basis_ground) · historyWith(asked, ground, day) · withHistory(handle, entity, kept) (the dated, append-only history)
 * CALLED BY lib/country-asks.js (the ask) · lib/country-setup.js (save: the ground history, the answer's warnings) · lib/books-period.js taxReturn (the window door; the BAS notes) · lib/books-todo.js (the To do line)
 * FLOW      pack.tax.timing.eligibility (the grounds) ──▶ the ask basis_ground (only on cash) ──▶ entity_governance.tax_registration.asked.basis_ground (+ basis_ground_history)
 *           own sales: books-period.taxReturn(window, accrual forced) ──▶ turnoverOf ──▶ pack.returns.basis.eligibility ──▶ { code, words } ──▶ setup answer · BAS notes
 * CARD      14-accounting/README
 * ⭐ WARN ONLY (Athi, 10 Dec 2026): nothing here refuses, moves a figure or restates a lodged period. The turnover limits are UNCONFIRMED (the law text is unread): every warning says so, and no limit is typed here.
 * The pack (AU 1.0.9, engines) holds the grounds and the warn rule; a pack without the member (every pack before it, every other country) has no ask, no warning and no line.
 */
const UNCONFIRMED = 'Unconfirmed: ';
/* the pack's turnover boxes: GST-inclusive sales and the GST on them (AU BAS G1 and 1A); until the pack names them (eligibility.turnover = { box, tax_box }) these are read as the BAS labels */
const SALES_BOX = 'G1';
const SALES_TAX_BOX = '1A';

/** the node at a path of a pack, or undefined when any step is missing */
function pathOf(root, steps) {
  let node = root;
  for (const step of steps) node = node == null ? undefined : node[step];
  return node;
}
/** the pack's own eligibility member (grounds + the warn rule), or null: a pack without it asks and warns nothing */
function eligibilityOf(pack) {
  const eligibility = pathOf(pack, ['tax', 'timing', 'eligibility']);
  const hasGrounds = !!eligibility && Array.isArray(eligibility.grounds);
  const hasRule = typeof pathOf(pack, ['returns', 'basis', 'eligibility']) === 'function';
  return hasGrounds && hasRule ? eligibility : null;
}
/** the choices of the ask: the pack's grounds as { value, label } (never typed here) */
const groundOptionsOf = (pack) => ((eligibilityOf(pack) || {}).grounds || []).map((ground) => ({ value: String(ground.id), label: String(ground.words || ground.id) }));
/** a warning's words always say the rule is unconfirmed, even when the pack's own words forget (a limit is never stated as fact) */
const unconfirmedWords = (words) => (/unconfirmed/i.test(String(words || '')) ? String(words) : UNCONFIRMED + String(words || 'the rule for the cash basis'));

/** the turnover the pack's eligibility() is asked with: both years, each a number or null (unknown) */
const knownTurnover = (turnover) => {
  const given = turnover || {};
  const orNull = (minor) => (minor == null ? null : minor);
  return { previous_year_minor: orNull(given.previous_year_minor), likely_year_minor: orNull(given.likely_year_minor) };
};
/** warningsOf(pack, asked, turnover) → [{ code, words }]: the pack's eligibility() answer for a shop on cash; [] for any other basis, or a pack without the member. null turnover = unknown = no limit warning. */
function warningsOf(pack, asked, turnover) {
  if (!eligibilityOf(pack) || !asked || asked.basis !== 'cash') return [];
  const answer = pack.returns.basis.eligibility({ ground: asked.basis_ground || null, turnover: knownTurnover(turnover) });
  return answer && answer.warn ? [{ code: String(answer.code), words: unconfirmedWords(answer.words) }] : [];
}

/** is the shop's money the pack's money (a limit in the pack's currency is never compared with another's minor units); an unnamed currency is not held against it */
const sameMoney = (pack, currency) => !currency || !pack.currency || String(currency) === String(pack.currency);
/** the amount of one box of a filed return, or null */
function boxAmount(filed, code) {
  const box = (filed.boxes || []).find((item) => item.code === code);
  return box ? Number(box.amount_minor) : null;
}
/**
 * turnoverOf(pack, rows, currency) → minor | null — the shop's own sales in the rows, EX-GST: the pack's return worked on the ACCRUAL reading (no cash option: an unpaid invoice is turnover), its sales box less the GST on it.
 * Turnover is a LOWER BOUND of aggregated turnover (the shop's own books only). Opening balances are not sales (the pack leaves them out of the box, as the BAS does). A shop whose books are in another currency than the
 * pack's answers null (unknown): the limit is in the pack's money and is never compared with another currency's minor units.
 */
function turnoverOf(pack, rows, currency, periodId) {
  if (!pack || !sameMoney(pack, currency)) return null;
  const filed = require('./gst-returns').returnFor(pack, periodId || '2026-07', (rows || []).filter((item) => item.role), { simpler: true });
  const sales = filed && filed.ok ? boxAmount(filed, SALES_BOX) : null;
  return sales == null ? null : require('./books-money-ops').diffMinor(sales, boxAmount(filed, SALES_TAX_BOX) || 0, pack.currency); /* the books' one money door, never a bare difference */
}

/** the two income-year windows from the pack's own year start: the previous year (whole) and this year to `day` */
function windowsOf(pack, day) {
  const packs = require('./books-engines').packs(), addDays = require('./books').addDays;
  const fiscalYear = packs.fiscalYearOf(day, pack), range = packs.fyRange(fiscalYear, pack);
  const previous = packs.fyRange(packs.fiscalYearOf(addDays(range.start, -1), pack), pack);
  return { previous: { start: previous.start, end: previous.end }, current: { start: range.start, end: day } };
}
/**
 * windowRead(given) — the window door INSIDE books-period.taxReturn (its 5th argument { accrual, window }): the window's movements (read by taxReturn's own door, `moved`) through the pack's return, the basis FORCED to accrual
 * by optionsFor's explicit option (never the cash reader, never a second sales sum over ledger roles). Answers { turnover_minor } with the base.
 */
async function windowRead(given) {
  const { handle, entity, ctx, pack, base, window, currency, moved } = given;
  const basis = await require('./books-return-tax-basis').optionsFor(handle, entity, ctx, pack, { start: window.start, end: window.end, accrual: true });
  const forced = !basis.opts && !basis.refusal; /* the explicit option reads accrual: any cash option here would be a bug */
  return Object.assign(base, { turnover_minor: forced ? turnoverOf(pack, moved.rows, currency, window.start.slice(0, 7)) : null });
}
/** ownTurnover(handle, entity, shop, pack, day) → { previous_year_minor, likely_year_minor } (null where unknown): the previous income year and the year to date, each through the return door with accrual forced */
async function ownTurnover(handle, entity, shop, pack, day) {
  const windows = windowsOf(pack, day), period = require('./books-period');
  const read = async (window) => (await period.taxReturn(entity, shop, {}, handle, { accrual: true, window })).turnover_minor;
  return knownTurnover({ previous_year_minor: await read(windows.previous), likely_year_minor: await read(windows.current) });
}

/**
 * paintWarnings(profile, warnings) → the profile with the warnings ON the basis_ground question (the setup screen draws every question it is sent, so the words show with no new answer key and no route change):
 * `warnings` [{ code, words }] and the words appended to its `why`. A profile that does not ask the question (accrual, not registered) is returned as it is.
 */
function paintWarnings(profile, warnings) {
  const asks = (profile.asks || []).map((ask) => (ask.key === 'basis_ground' && warnings.length ? Object.assign({}, ask, { warnings, why: [ask.why].concat(warnings.map((item) => item.words)).join(' ') }) : ask));
  return Object.assign(profile, { asks });
}
/** warned(handle, entity, pack, asked, profile) → the saved profile with the setup warnings painted on its ground question */
async function warned(handle, entity, pack, asked, profile) {
  return paintWarnings(profile, await setupWarnings(handle, entity, pack, asked));
}
/** the held setup answers of the shop (the one reader, books-return-tax-basis) */
const heldOf = (handle, entity) => require('./books-return-tax-basis').heldAsked(handle, entity);
/** noteWords(handle, entity, shop, pack, day, onCash) → [words]: the BAS notes for a shop read on cash: the ground missing, or both limits looking over (the pack's warning, "unconfirmed"); [] otherwise. Words only: no figure moves. */
async function noteWords(handle, entity, shop, pack, day, onCash) {
  if (!onCash || !eligibilityOf(pack)) return [];
  const asked = Object.assign({ basis: 'cash' }, (await heldOf(handle, entity)) || {}, { basis: 'cash' });
  return warningsOf(pack, asked, await ownTurnover(handle, entity, shop, pack, day)).map((warning) => warning.words);
}
/** setupWarnings(handle, entity, pack, asked) → [{ code, words }]: the warnings the setup answer carries when cash is chosen (the shop's books may not be on yet: then no turnover, so only a missing ground warns) */
async function setupWarnings(handle, entity, pack, asked) {
  if (!eligibilityOf(pack) || !asked || asked.basis !== 'cash') return [];
  const shop = await require('./books').settingOf(handle, entity);
  const turnover = shop ? await ownTurnover(handle, entity, shop, pack, require('./shop-clock').today(shop)) : null;
  return warningsOf(pack, asked, turnover);
}

/** todoLines(handle, entity, pack) → [{ kind, count, words, action }]: ONE line for a shop already on cash with no stored ground (grandfathered: no refusal, no change to any figure); closes once a ground is stored */
async function todoLines(handle, entity, pack) {
  if (!eligibilityOf(pack)) return [];
  if (!(await require('./books-return-tax-basis').isCashNow(handle, entity))) return [];
  const held = await heldOf(handle, entity);
  if (held && held.basis_ground) return [];
  return [{
    kind: 'cash_basis_ground',
    count: 1,
    words: 'Your tax is reported on the cash basis, but you have not said which rule lets you use it. Unconfirmed: the rules for who may use it are still being checked. Say which applies, and ask your accountant. Nothing is changed or refused meanwhile.',
    action: { label: 'Say why cash basis', screen: 'gst', call: 'PUT /api/governance/country-setup' }
  }];
}

/** the day the ground is declared: the shop's own day (its books' setting when on); with no setting yet, the clock's default day */
const declaredDay = (shop) => require('./shop-clock').today(shop || null);
/** withHistory(handle, entity, kept) → the answers to store: `kept` plus the dated history of the ground (one row when the ground changed) */
async function withHistory(handle, entity, kept) {
  const shop = kept && kept.basis_ground ? await require('./books').settingOf(handle, entity) : null;
  const history = historyWith(kept, kept && kept.basis_ground, declaredDay(shop));
  return history.length ? Object.assign(kept, { basis_ground_history: history }) : kept;
}
/** the dated rows held in the answers (rows without a day or a ground are dropped) */
const heldHistory = (asked) => (Array.isArray((asked || {}).basis_ground_history) ? asked.basis_ground_history.filter((row) => row && row.from && row.ground) : []);
/** historyWith(asked, ground, day) → the dated, append-only history of the ground: a row only when the ground CHANGES (the same ground again adds none; clearing adds none, the old rows stay) */
function historyWith(asked, ground, day) {
  const held = heldHistory(asked), last = held[held.length - 1];
  if (!ground || (last && last.ground === ground)) return held;
  return held.concat([{ from: String(day), ground: String(ground) }]);
}
module.exports = { eligibilityOf, groundOptionsOf, warningsOf, turnoverOf, windowsOf, windowRead, ownTurnover, noteWords, setupWarnings, todoLines, historyWith, withHistory, paintWarnings, warned };
