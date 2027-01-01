'use strict';
/**
 * lib/country-asks.js — THE SETUP QUESTIONS A COUNTRY'S PACK PUTS TO THE SHOP, and the answers kept per shop.
 * OWNER     cb-country
 * RISK      money
 * OWNS      the questions a country's pack puts to the shop AT SETUP, beyond the tax number (AE-F-03, Walk AE 21 Nov): which Emirate (region), which return period
 *           (period: the pack's staggers, else its frequencies), inside a designated zone (zone), which legal form (form), which tax basis (basis: only where the pack offers more than one), and on the cash basis the ground for it (basis_ground: only where the pack lists grounds, CTRY-149, warn only) — asksOf(pack, basis),
 *           the answers kept per shop (mergeAsked); a question is `required` when the books cannot switch on without it (lib/country-setup-missing reads that, W-28)
 * CALLED BY lib/country-setup.js (profile → asks · asked; save → particulars) · lib/books-period.js (the return reads the held answers)
 * FLOW      pack members (returns.emirates · returns.periodChoices · designatedZones · legalForms) → asksOf → the setup screen draws them → PUT /country-setup { particulars }
 *           → entity_governance.tax_registration.asked → the return reads them (a question on the return screen only overrides, never stores)
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 * One home: entity_governance.tax_registration.asked (FIELDS.md: country-setup `asked`). The pack decides which questions exist — a pack with none of the
 * members asks nothing, and no country is named here.
 */
const KEYS = ['region', 'period', 'zone', 'form', 'basis', 'basis_ground', 'payg_period'];
const YES = 'yes';
const NO = 'no';
/** the 400 for a bad setup answer: its words (`say`, so the one renderer shows them, never a generic line) and the field it is about */
const refuse = (message, field, code) => Object.assign(new Error(message), { status: 400, code: code || 'COUNTRY_SETUP_BAD', say: message, field: field ? 'particulars.' + field : 'particulars' });

/**
 * asksOf(pack, basis?) → [{ key, label, kind: 'choice', options: [{ value, label }], why }] — what this pack asks, in the order it asks.
 * `label` is the pack's own word (region: its words.region, e.g. Emirate · State). `basis` (the held or sent tax basis) decides ONE question: basis_ground is asked only on 'cash'.
 */
function asksOf(pack, basis) {
  if (!pack) return [];
  const words = (require('./country').meta(pack) || {}).words || {};
  const returns = pack.returns || {};
  return [regionAsk(pack, returns, words), periodAsk(returns), zoneAsk(pack), formAsk(pack), withCashGround(basisAsk(pack), pack, basis), groundAsk(pack, basis), paygAsk(returns)].filter(Boolean);
}
/** not on cash yet: the basis question carries the ground question a pick of cash opens, so the screen asks it at once and not after a save */
function withCashGround(ask, pack, basis) {
  const ground = ask && basis !== 'cash' ? groundAsk(pack, 'cash') : null;
  if (ground) delete ground.afterRegistration;
  return ground ? Object.assign(ask, { on_cash: ground }) : ask;
}
/** the ask as the wire carries it: afterRegistration only decides who is asked (internal), it never leaves the server */
function withoutMarker(ask) {
  const onTheWire = Object.assign({}, ask);
  delete onTheWire.afterRegistration;
  return onTheWire;
}
/**
 * asksForShop(pack, registered, basis?) → asksOf(pack, basis) without the questions that are only a REGISTERED shop's (`afterRegistration`: the return period, the tax basis): a shop that said "not registered" (false, never null) has no return to lodge, so is not asked (G1 NW-18).
 * Unknown (null) keeps every ask, as before. `kind` (the registration kind: regular · composition · unregistered · unknown) drops the return period for a kind the pack lists in returns.periodNotAskedFor.
 */
function asksForShop(pack, registered, basis, kind) {
  return asksOf(pack, basis)
    .filter((ask) => !(ask.afterRegistration && registered === false))
    .filter((ask) => !(ask.key === 'period' && periodSkipped(pack, kind)))
    .map(withoutMarker);
}
/**
 * periodSkipped(pack, kind) → true when the pack names this registration kind in returns.periodNotAskedFor (India: composition, apart from the monthly or quarterly choice): the ONE reader of that list.
 * A kind not said yet ('unknown', null) is never skipped: the question stays until the kind is known, as an unknown registration keeps every ask. A pack without the key skips nothing.
 */
function periodSkipped(pack, kind) {
  const skipped = pack && pack.returns && Array.isArray(pack.returns.periodNotAskedFor) ? pack.returns.periodNotAskedFor : [];
  return !!kind && kind !== 'unknown' && skipped.indexOf(kind) >= 0;
}
/** the region question (Emirate · State): only when the pack lists regions */
function regionAsk(pack, returns, words) {
  const regions = returns.emirates || pack.emirates;
  if (!Array.isArray(regions) || !regions.length) return null;
  const region = words.region || 'Region';
  return { key: 'region', label: region, kind: 'choice', options: regions.map((r) => ({ value: String(r), label: String(r) })), why: 'The return is filed for the one ' + region.toLowerCase() + ' the shop trades from.' };
}
/** the return-period question: only when the pack states returns.periodChoices [{ value, label, frequency, stagger? }] — read as data, never built from another shape (W-43) */
function periodAsk(returns) {
  const why = 'The tax authority gave the shop one period pattern; the return follows it.';
  const choices = returns.periodChoices;
  if (Array.isArray(choices) && choices.length) return { key: 'period', label: 'Return period', kind: 'choice', required: true, afterRegistration: true, options: choices.map((c) => ({ value: String(c.value), label: String(c.label) })), why };
  const frequencies = Array.isArray(returns.frequencies) ? returns.frequencies.filter((f) => FREQUENCY_WORDS[f]) : [];
  if (frequencies.length < 2) return null; /* W-06: a pack with ONE period asks nothing; with a choice the owner answers it, never a silent quarterly (a pack with no periodChoices yet offers its frequencies) */
  return { key: 'period', label: (returns.short || 'Return') + ' period', kind: 'choice', required: true, afterRegistration: true, options: frequencies.map((f) => ({ value: f, label: FREQUENCY_WORDS[f] })), why };
}
const FREQUENCY_WORDS = { monthly: 'Every month', quarterly: 'Every three months (quarterly)' };
/**
 * the tax-basis question (W-06): only when the pack's timing offers more than one basis. A basis the pack lists but the books cannot read yet is `coming`: shown, not takeable, never the default.
 * NZ-BASIS-ASK (23 Dec 2026): a pack that declares `tax.timing.offered` (the bases the LAW offers, with its own words) is asked from that list; `timing.bases` is then the BUILT subset and the rest are `coming` with `notBuilt`.
 * A pack with no `offered` is asked exactly as before (AU accrual / cash).
 */
function basisAsk(pack) {
  const timing = pack.tax && pack.tax.timing;
  const offered = offeredBases(timing);
  const bases = offered ? offered.map((row) => String(row.id)) : declaredBases(timing);
  if (bases.length < 2) return null;
  const options = basisOptions(pack, timing, offered, bases);
  return { key: 'basis', label: 'How ' + ((pack.tax && pack.tax.scheme) || 'tax') + ' is reported', kind: 'choice', required: true, afterRegistration: true, options, why: 'The books report the tax on one basis. A basis the tax rules do not read yet is shown, not takeable.', cite: timing.cite || null };
}
/** the bases a pack with no offered list declares (timing.bases), else none */
function declaredBases(timing) {
  return timing && Array.isArray(timing.bases) ? timing.bases : [];
}
/** the basis options in order: the offered list (NZ: the law's words, timing.bases the built subset) or the old accrual / cash words; the first built one FIRST (accrual · invoice: what the books read when nothing is answered) */
function basisOptions(pack, timing, offered, bases) {
  const words = { accrual: 'Accrual (non-cash): tax is reported when invoiced', cash: 'Cash: tax is reported when paid' };
  const built = offered ? timing.bases.map(String).filter((b) => b !== 'cash' || basesRead(pack).includes('cash')) : basesRead(pack); /* declared built AND readable: a listed word with no reader stays coming */
  const label = (b) => (offered ? offeredLabel(offered.find((row) => String(row.id) === String(b))) : words[b] || String(b));
  const notBuilt = (b) => !!offered && !built.includes(b);
  const options = bases.map((b) => Object.assign({ value: String(b), label: label(b), coming: !built.includes(b) }, notBuilt(b) ? { notBuilt: true } : {}));
  const first = offered ? built[0] : 'accrual';
  return options.sort((x, y) => (y.value === first) - (x.value === first));
}
/** the pack's offered bases [{ id, eligible, report }] (tax.timing.offered.offered), or null when the pack declares none */
function offeredBases(timing) {
  const rows = timing && timing.offered && Array.isArray(timing.offered.offered) ? timing.offered.offered.filter((row) => row && row.id) : [];
  return rows.length ? rows : null;
}
/** the words of one offered basis, the pack's own: "Payments basis: when paid or received (who may: …)" — nothing typed per country */
function offeredLabel(row) {
  const name = String(row.id).charAt(0).toUpperCase() + String(row.id).slice(1) + ' basis';
  return name + ': ' + String(row.report || '') + (row.eligible && row.eligible !== 'anyone' ? ' (for: ' + row.eligible + ')' : '');
}
/**
 * how often the shop reports PAYG withholding (W1 / W2): only where the pack reads them (returns.payg). Not required: the whole return period is the default. A shop that files its
 * return quarterly but reports PAYG monthly shows, on the quarterly statement, the LAST month's W1 / W2 (read from the shop's own lodged statements, five real books, Dec 2026).
 * UNCONFIRMED against the tax office's text: cb-country to cite (FIELDS.md payg_period).
 */
function paygAsk(returns) {
  if (!returns || !returns.payg) return null;
  return { key: 'payg_period', label: 'How often PAYG withholding is reported', kind: 'choice', afterRegistration: true, options: [{ value: 'quarterly', label: 'With each quarterly statement' }, { value: 'monthly', label: 'Every month (the quarterly statement shows the last month)' }], why: 'A business that reports PAYG withholding monthly shows only the last month of the quarter at W1 and W2 on a quarterly statement.' };
}
/** the ground for the cash basis (CTRY-149): only on cash, and only where the pack lists grounds (AU 1.0.9: tax.timing.eligibility); the options are the pack's, never typed here. Never required: cash with no ground is allowed and warned. */
function groundAsk(pack, basis) {
  const options = basis === 'cash' ? require('./books-cash-ground').groundOptionsOf(pack) : [];
  if (!options.length) return null;
  const cite = (pack.tax.timing.eligibility || {}).cite || null;
  return { key: 'basis_ground', label: 'Why the cash basis may be used', kind: 'choice', afterRegistration: true, options, why: 'Say which rule lets the shop report on the cash basis. This is a note, never a block. Ask your accountant.', cite };
}
/** the bases the books read for this pack: accrual always; cash only where the pack carries returns.basis (AU 1.0.6, the one cash reader) — never a list typed here */
const basesRead = (pack) => (pack && pack.returns && pack.returns.basis && Array.isArray(pack.returns.basis.bases) ? pack.returns.basis.bases.map(String) : ['accrual']);
/** the designated-zone question: only when the pack has zones */
function zoneAsk(pack) {
  if (!pack.designatedZones) return null;
  return { key: 'zone', label: 'In a designated zone', kind: 'choice', options: [{ value: NO, label: 'No, mainland' }, { value: YES, label: 'Yes, inside a designated zone' }], why: 'Goods in a designated zone are treated outside the tax area.' };
}
/** the legal-form question: only when the pack lists forms (a string or { value, label }) */
function formAsk(pack) {
  if (!Array.isArray(pack.legalForms) || !pack.legalForms.length) return null;
  const options = pack.legalForms.map((f) => (typeof f === 'string' ? { value: f, label: f } : { value: String(f.value), label: String(f.label || f.value) }));
  return { key: 'form', label: 'Legal form', kind: 'choice', options, why: 'How the business is registered.' };
}
/** the held answers that still belong to this pack's questions: { region?, period?, zone?, form? } (an answer the pack no longer offers is not shown) */
function askedOf(held, pack) {
  const out = {};
  const source = held && typeof held === 'object' ? held : {};
  for (const question of asksOf(pack, source.basis)) {
    const value = source[question.key];
    if (value != null && question.options.some((o) => o.value === String(value))) out[question.key] = String(value);
  }
  if (Array.isArray(source.basis_ground_history) && source.basis_ground_history.length) out.basis_ground_history = source.basis_ground_history.filter((row) => row && row.from && row.ground).map((row) => ({ from: String(row.from), ground: String(row.ground) })); /* the dated, append-only history of the ground is carried as it is (CTRY-149) */
  return out;
}
/**
 * mergeAsked(held, sent, pack) → the answers to keep. A MERGE-PATCH like the tax answer: an omitted key is unchanged, null or '' clears one, a value must be one
 * of the pack's options, a key the pack does not ask is refused by name (400, words). `sent` undefined → held (nothing written).
 */
function mergeAsked(held, sent, pack, kind) {
  if (sent === undefined) return { asked: askedOf(held, pack), written: false };
  if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) throw refuse('The setup answers are { region, period, zone, form, basis, basis_ground }.');
  const out = askedOf(held, pack);
  const keys = Object.keys(sent).sort((a, b) => (a === 'basis_ground') - (b === 'basis_ground')); /* the ground is judged against the basis AFTER this save */
  for (const key of keys) applyAnswer(out, asksOf(pack, out.basis), key, sent[key], periodSkipped(pack, kind) ? kind : null);
  if (out.basis !== 'cash') delete out.basis_ground; /* back on accrual: no ground is kept */
  return { asked: out, written: true };
}
/** one sent answer into the kept set: '' clears it; a key the pack does not ask, or a value outside its options, is refused in words */
function applyAnswer(out, asks, key, sentValue, skippedKind) {
  if (KEYS.indexOf(key) < 0) throw refuse("The setup answers take region, period, zone, form, basis and basis_ground, not '" + key + "'.", key);
  const value = sentValue == null ? '' : String(sentValue).trim();
  if (!value) {
    delete out[key];
    return;
  }
  const asked = asks.find((candidate) => candidate.key === key);
  if (skippedKind && key === 'period') throw refuse('A ' + skippedKind + ' shop is not asked how often it files. Nothing was saved.', key);
  if (!asked) throw refuse('This country does not ask for the ' + key + '.', key);
  const option = asked.options.find((o) => o.value.toLowerCase() === value.toLowerCase());
  if (option && option.coming) throw refuse(asked.label + ': ' + option.label + ' is not supported yet. Choose ' + asked.options.filter((o) => !o.coming).map((o) => o.label).join(' or ') + '.', key, refusalCodeOf(option)); /* NZ-BASIS-ASK: a basis the law offers and the books cannot return yet has its own code, never a quiet invoice-basis return */
  if (!option) throw refuse(asked.label + ' is one of: ' + asked.options.map((o) => o.label).join('; ') + '.', key);
  out[key] = option.value;
}
/** the code a refused `coming` option carries: its own when the law offers it and the books cannot return it yet, else the setup's old one (undefined) */
function refusalCodeOf(option) {
  return option.notBuilt ? 'COUNTRY_BASIS_NOT_BUILT' : undefined;
}
/** W-48: the saved period value resolved THROUGH the pack's own returns.periodChoices → { frequency, stagger? } (data, never a string split); a value the pack no longer offers → null */
function periodChoiceOf(pack, value) {
  const returns = (pack && pack.returns) || {};
  const choices = returns.periodChoices;
  if (value == null || value === '') return null;
  if (!Array.isArray(choices)) return Array.isArray(returns.frequencies) && returns.frequencies.indexOf(String(value)) >= 0 ? { frequency: String(value) } : null; /* W-06: a pack without periodChoices answers by its frequency word */
  const choice = choices.find((c) => String(c.value) === String(value));
  if (!choice) return null;
  return choice.stagger == null ? { frequency: choice.frequency } : { frequency: choice.frequency, stagger: String(choice.stagger) };
}
/** the held PAYG reporting frequency ('monthly' · 'quarterly'), only where this pack asks it; else null */
function paygHeld(asked, pack) {
  const held = asked && asked.payg_period;
  return (held === 'monthly' || held === 'quarterly') && asksOf(pack).some((ask) => ask.key === 'payg_period') ? held : null;
}
/** the return reads the held answers as the query it would have been given: { emirate, frequency, stagger } — a query value the screen sends still wins */
function returnQueryOf(asked, query, pack) {
  const base = heldQuery(asked, pack);
  const sent = query || {};
  const out = Object.assign({}, sent);
  for (const key of Object.keys(base)) if (sent[key] == null || sent[key] === '') out[key] = base[key];
  return out;
}
/** the held answers as the query keys they stand for: emirate (region) · frequency / stagger (period) · payg_period */
function heldQuery(asked, pack) {
  const base = {};
  if (asked && asked.region) base.emirate = asked.region;
  const choice = asked && asked.period ? periodChoiceOf(pack, asked.period) : null;
  if (choice) Object.assign(base, choice);
  const payg = paygHeld(asked, pack);
  if (payg) base.payg_period = payg;
  return base;
}
module.exports = { KEYS, asksOf, asksForShop, periodSkipped, askedOf, mergeAsked, returnQueryOf, periodChoiceOf };
