'use strict';
/**
 * tests/acc514-default-tax-truth.realstack.cjs — ACC-514: A REGISTERED INDIA SHOP'S NEW SALES INVOICE STARTS ON 18, NOT "No GST" (the owner 11 Dec, ATHI-DECISIONS 5be812249: the same rule in every country).
 * Rule under test (GET /api/books/events, the grid the Add-an-entry forms read; the field `tax_rate` carries the start):
 *   IN, registered, a tax number          → default "18" (the pack's standard rate), and default_needs_supplier_number true (a BILL starts on it only when the supplier's tax number is on file)
 *   IN, said NOT registered               → default "0" (No tax), no supplier-number flag
 *   AU, said NOT registered               → default "0", no flag (the same rule; AU's own pack rate never starts on a shop that does not charge)
 * Equality with the pack: the "18" is read from the grid and compared with the India pack's standard rate (lib/tax-packs.packFor), never typed twice.
 * Runs on a box (sit-realstack.sh), never on a laptop.
 * CARD 15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'a514' + (Date.now() % 1e9).toString(36).padStart(6, '0');

/** the tax_rate fields of the grid, with the start each carries */
async function taxFieldsOf(shop) {
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const grid = ok(await j('/api/books/events', { token: shop.token }), 'events').b;
  const fields = (grid.events || []).flatMap((event) => (event.fields || []).filter((field) => field.key === 'tax_rate' && Array.isArray(field.options)).map((field) => ({ kind: event.kind, field })));
  return fields;
}

(async () => {
  console.log('\n── acc-514 default tax on ' + H.API + ' · run ' + RUN + ' ──');
  ok(await j('/health'), 'health');
  const indiaRate = require('../lib/regulation').packFor('IN').tax.default_rate; /* the pack's own starting rate: India has several rates, so no one standard rate */
  const inReg = await freshShop(RUN + 'r', 'In514', { tax: { registered: true, number: '33AAAPK9001M1ZW', scheme: 'regular' } });
  const inNot = await freshShop(RUN + 'n', 'In514n', { tax: { registered: false } });
  const auNot = await freshShop(RUN + 'u', 'Au514', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } });
  await kase('A514-a', 'IN registered: every tax_rate field starts on the pack standard rate, and a bill needs the supplier number', async () => {
    const fields = await taxFieldsOf(inReg);
    expect(fields.length > 0, 'no tax_rate field on the grid');
    fields.forEach(({ kind, field }) => expect(String(field.default) === String(indiaRate) && field.default_needs_supplier_number === true, kind + ' starts on ' + field.default + ' needs-number ' + field.default_needs_supplier_number + ' (pack ' + indiaRate + ')'));
  });
  await kase('A514-b', 'IN said not registered: every tax_rate field starts on 0 (No tax), no supplier-number flag', async () => {
    const fields = await taxFieldsOf(inNot);
    expect(fields.length > 0, 'no tax_rate field on the grid');
    fields.forEach(({ kind, field }) => expect(String(field.default) === '0' && !field.default_needs_supplier_number, kind + ' starts on ' + field.default + ' flag ' + field.default_needs_supplier_number));
  });
  await kase('A514-c', 'AU said not registered: the same rule, 0 and no flag', async () => {
    const fields = await taxFieldsOf(auNot);
    expect(fields.length > 0, 'no tax_rate field on the grid');
    fields.forEach(({ kind, field }) => expect(String(field.default) === '0' && !field.default_needs_supplier_number, kind + ' starts on ' + field.default + ' flag ' + field.default_needs_supplier_number));
  });
  await kase('A514-d', 'AU registered (an ABN): every tax_rate field starts on the AU pack rate, no supplier-number flag (the same rule as India; AU unchanged: its one rate)', async () => {
    const auRate = require('../lib/regulation').packFor('AU').tax.standard_rate;
    const auReg = await freshShop(RUN + 'g', 'Au514r', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016' } });
    const fields = await taxFieldsOf(auReg);
    expect(fields.length > 0, 'no tax_rate field on the grid');
    fields.forEach(({ kind, field }) => expect(String(field.default) === String(auRate) && !field.default_needs_supplier_number, kind + ' starts on ' + field.default + ' flag ' + field.default_needs_supplier_number + ' (pack ' + auRate + ')'));
  });
  finish('acc514-default-tax', process.env.TRUTH_JSON || null);
})().catch((e) => { console.error(e); process.exitCode = 1; });
