'use strict';
/**
 * tests/legalforms-adopt.realstack.cjs — adopt176-1224: an AU shop can answer its legal form, and GET /api/governance/country-setup reads the business type from it.
 * Why it exists: engines v1.176.0 gave the AU pack `legalForms` (sole_trader, partnership, company, trust). Before it, AU shops were never asked the form, so entity_basis and takes_drawings
 * stayed null and the bank board could not offer Personal -> Owner drawings.
 *   LF-1 the AU country-setup asks the form, with the pack's four answers
 *   LF-2 an AU sole trader: PUT form sole_trader, GET says entity_basis sole_trader · takes_drawings true
 *   LF-3 an AU company: GET says entity_basis company · takes_drawings false
 *   LF-4 an AU shop that has not said: both null (never guessed)
 * Fails when undone: the pins go back to reg-au 1.0.18 (no legalForms: the form is not asked, a PUT of it is dropped, both fields stay null).
 * Run: BOX_LANE=<lane> node tests/legalforms-adopt.realstack.cjs against a booked SIT box's own api (API_BASE, tests/lib/run-target.cjs); never production.
 * CARD 20-settings-governance-and-plan/README
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'lfa' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
const read = async (shop) => ok(await j('/api/governance/country-setup', { token: shop.token }), 'country-setup GET').b;
const answer = async (shop, form) => {
  const now = await read(shop);
  const body = Object.assign({ country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: now.tax }, { particulars: Object.assign({}, now.asked || {}, { form }) });
  return ok(await j('/api/governance/country-setup', { method: 'PUT', token: shop.token, body }), 'country-setup PUT ' + form).b;
};

(async () => {
  console.log('\n── legalForms adopt on ' + H.API + ' · run ' + RUN + ' ──');
  ok(await j('/health'), 'health');
  const sole = await freshShop(RUN + 's', 'LF sole', AU), company = await freshShop(RUN + 'c', 'LF company', AU), silent = await freshShop(RUN + 'n', 'LF none', AU);

  await kase('LF-1', 'the AU country-setup asks the legal form, with the four answers the AU pack lists', async () => {
    const ask = ((await read(sole)).asks || []).find((a) => a.key === 'form');
    expect(!!ask, 'the form question is not asked');
    const seen = (ask ? ask.options : []).map((o) => o.value).join(',');
    expect(seen === 'sole_trader,partnership,company,trust', 'forms offered: ' + seen);
  });
  await kase('LF-2', 'an AU sole trader: GET country-setup says entity_basis sole_trader and takes_drawings true', async () => {
    await answer(sole, 'sole_trader');
    const g = await read(sole);
    expect([g.entity_basis, g.takes_drawings].join(' ') === 'sole_trader true', 'saw ' + g.entity_basis + ' ' + g.takes_drawings + ' keys: ' + Object.keys(g).join(','));
  });
  await kase('LF-3', 'an AU company: entity_basis company and takes_drawings false', async () => {
    await answer(company, 'company');
    const g = await read(company);
    expect([g.entity_basis, g.takes_drawings].join(' ') === 'company false', 'saw ' + g.entity_basis + ' ' + g.takes_drawings + ' keys: ' + Object.keys(g).join(','));
  });
  await kase('LF-4', 'an AU shop that has not said its form: both null, never guessed', async () => {
    const g = await read(silent);
    expect(g.entity_basis === null && g.takes_drawings === null, 'saw ' + g.entity_basis + ' ' + g.takes_drawings + ' keys: ' + Object.keys(g).join(','));
  });
  finish('legalforms-adopt', process.env.LF_JSON);
})().catch((e) => { console.error(e); process.exitCode = 1; });
