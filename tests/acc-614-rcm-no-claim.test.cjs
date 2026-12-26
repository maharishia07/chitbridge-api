// @guard
/**
 * acc-614-rcm-no-claim.test.cjs — ACC-614: reverse charge in a shop that may not claim it is a COST, on the ledger of the line it belongs to, and in the asset register.
 *
 * Hand-worked (IN): an asset 10,000.00 + 18% under reverse charge. Composition → Vehicles 11,800.00, input tax 0.00, register 11,800.00. Registered → 10,000.00, claim 1,800.00.
 * Registered, at the 5% that gives no credit → 10,500.00 in the ledger and the register. A mixed bill (asset 10,000.00 + own use 2,000.00, composition) → 11,800.00 and 2,360.00.
 * A return takes back what THE BILL posted: claimed then → the claim comes back; nothing claimed → off the cost; a 5% line of a partly claimed bill → off the cost.
 * (AE): an import for resale 10,000.00 + 5%. May not claim → cost 10,500.00, input tax 0.00. May claim → cost 10,000.00, input 500.00.
 * Posted through books-hooks and the real posting engine. Run: node tests/acc-614-rcm-no-claim.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-hooks-use.js · lib/books-hooks.js
 */
'use strict';
const { rig, counter, SHOP, SUPP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

const IN_BUYER = { Gstin: '33AAAAA0000A1Z5', LglNm: 'Example Shop', State: '33', Pos: '33', Country: 'IN', RegType: 'regular' };
const CARRIER = { LglNm: 'Example Transport', State: '33', Country: 'IN', RegType: 'unregistered' };
const AE_BUYER = { Gstin: '100000000000003', LglNm: 'Example Trading', Country: 'AE', RegType: 'regular' };
const AE_SELLER = { LglNm: 'Example Exporter', Country: 'CN' };
const van = (price, rate, name) => ({ particulars: name || 'Van', quantity: 1, price, hsn: '996511', gst_rate: rate, rcm_category: 'gta' });

/** the rig's books of one shop, with a way to post a verdict and read what moved, by ledger role (major units) */
async function shopOf(shopRow, setting) {
  const R = await rig(shopRow);
  if (!R) return null;
  const { X } = R, K = require('../lib/books-hooks'), taxCopy = require('../lib/tax-copy');
  let said = 'regular';
  require('../lib/country-setup').registrationOfShop = async () => said;
  const copies = new Map(); /* a real bill always has its chit copy: the note's side reads the bill from it (ACC-628) */
  taxCopy.copyOn = async (handle, id) => (copies.has(String(id)) ? { chit_id: String(id) } : null);
  taxCopy.entryFor = async (header) => ({ invoice: copies.get(header.chit_id) });
  const roleOf = (code) => (X.T.accounts.find((account) => account.entity_id === SHOP && account.code === code) || {}).role;
  const moved = (from) => {
    const sums = {};
    X.T.lines.slice(from).forEach((line) => {
      const role = roleOf(line.code);
      sums[role] = (sums[role] || 0) + (Number(line.dr_minor) - Number(line.cr_minor)) / 100;
    });
    return sums;
  };
  const post = async (events) => {
    const from = X.T.lines.length;
    for (const event of events) {
      const answer = await X.B.postEntry(X.db, SHOP, event);
      if (!answer.ok) throw new Error('not posted: ' + JSON.stringify(answer));
    }
    return moved(from);
  };
  const invoice = (lines, seller, buyer, currency, id) => {
    const made = require('../lib/tax-lines').invoiceFor({ lines, seller, buyer, currency, chit_id: id }).invoice;
    copies.set(id, made);
    return made;
  };
  const verdict = (id, made, uses, currency) =>
    K.classify({ chit: { chit_id: id, created_at: '2026-10-02T05:00:00Z', purpose: 'invoice', business_json: {}, currency_code: currency }, entry: { sells: false, seller: { entity_id: SUPP }, invoice: made },
      setting, status: 'accepted', uses, assets: true });
  return { R, X, K, post, invoice, verdict, say: (word) => { said = word; } };
}
const input = (sums) => ['input_cgst', 'input_sgst', 'input_igst', 'input_vat'].reduce((total, role) => total + (sums[role] || 0), 0);
const registerOf = (events) => [].concat(...events.map((event) => event.asset_register || [])).map((row) => row.cost);

async function india() {
  const S = await shopOf(null, { enabled: true, walkin_grain: 'day', country: 'IN', functional_currency: 'INR' });
  if (!S) return false;
  const asset = { asset_class: 'vehicles', lines: [{ use: 'asset', name: 'Van' }] };
  const bought = async (id, said, lines, uses) => {
    S.say(said);
    const made = S.invoice(lines, CARRIER, IN_BUYER, 'INR', id);
    const answer = await S.K.withBuyerCredit(SHOP, S.verdict(id, made, uses, 'INR'), 'IN');
    if (answer.kind !== 'post') throw new Error(id + ': ' + JSON.stringify(answer));
    const events = answer.events || [answer.event];
    return { made, events, sums: await S.post(events) };
  };
  const seen = (got) => [got.sums.ppe_vehicles, input(got.sums), registerOf(got.events)];

  const composition = await bought('b-comp', 'composition', [van(10000, 18)], asset);
  eq('composition, asset 18%: ledger 11,800.00, no input tax, register 11,800.00', seen(composition), [11800, 0, [11800]]);
  ok('the invoice\'s own rows are not touched', require('../lib/tax').moneyOf(composition.made, 'INR').rcm.rows.every((row) => row.itc === true));
  eq('registered, asset 18%: 10,000.00, claim 1,800.00', seen(await bought('b-reg', 'regular', [van(10000, 18)], asset)), [10000, 1800, [10000]]);
  eq('registered, asset at the 5% with no credit: 10,500.00 in both', seen(await bought('b-five', 'regular', [van(10000, 5)], asset)), [10500, 0, [10500]]);
  const mixed = await bought('b-mixed', 'composition', [van(10000, 18), van(2000, 18, 'Desk')], { asset_class: 'vehicles', lines: [{ use: 'asset', name: 'Van' }, { use: 'use', name: 'Desk' }] });
  eq('mixed bill, composition: the asset 11,800.00 · own use 2,360.00 · register 11,800.00', [mixed.sums.ppe_vehicles, mixed.sums.sundry_expense, input(mixed.sums), registerOf(mixed.events)], [11800, 2360, 0, [11800]]);

  const back = async (billId, said, lines, id) => {
    S.say(said);
    const made = S.invoice(lines, CARRIER, IN_BUYER, 'INR', id);
    const event = { type: 'purchase_return', party: SUPP, by_rate: S.K.byRateOf(made, 'INR').rows, rcm: require('../lib/tax').moneyOf(made, 'INR').rcm.rows, against_ref: billId, date: '2026-10-03', currency: 'INR', source_ref: 'chit:' + id };
    const answer = await S.K.withBuyerCredit(SHOP, { kind: 'post', event }, 'IN');
    return S.post([answer.event]);
  };
  await bought('b-claimed', 'regular', [van(10000, 18)], undefined);
  const claimed = await back('b-claimed', 'composition', [van(10000, 18)], 'r-claimed');
  eq('a bill that claimed, returned after the shop went to composition: the claim comes back off', [input(claimed), claimed.purchase_returns], [-1800, -10000]);
  await bought('b-none', 'composition', [van(10000, 18)], undefined);
  const none = await back('b-none', 'regular', [van(10000, 18)], 'r-none');
  eq('a bill that claimed nothing, returned after registering: 11,800.00 off the cost, no claim', [input(none), none.purchase_returns], [0, -11800]);
  await bought('b-part', 'regular', [van(10000, 18), van(4000, 5, 'Crates')], undefined);
  const part = await back('b-part', 'regular', [van(4000, 5, 'Crates')], 'r-part');
  eq('a partly claimed bill, the 5% line returned: 4,200.00 off the cost, the claim stays', [input(part), part.purchase_returns], [0, -4200]);
  S.R.close();
  return true;
}

async function emirates() {
  const S = await shopOf({ country: 'AE', currency_code: 'AED', gstn: '100000000000003', timezone: 'Asia/Dubai', policy_flags: { gst_registration: 'regular' } },
    { enabled: true, walkin_grain: 'day', country: 'AE', functional_currency: 'AED' });
  if (!S) return;
  const bought = async (id, said) => {
    S.say(said);
    const made = S.invoice([{ particulars: 'Imported goods', quantity: 1, price: 10000, gst_rate: 5, rcm_category: 'import_goods' }], AE_SELLER, AE_BUYER, 'AED', id);
    const answer = await S.K.withBuyerCredit(SHOP, S.verdict(id, made, undefined, 'AED'), 'AE');
    if (answer.kind !== 'post') throw new Error(id + ': ' + JSON.stringify(answer));
    const sums = await S.post(answer.events || [answer.event]);
    return [(sums.purchases || 0) + (sums.purchases_reverse_charge || 0), input(sums)];
  };
  eq('Emirates import 10,000.00 + 5%, may not claim: cost 10,500.00, input tax 0.00', await bought('a-none', 'unregistered'), [10500, 0]);
  eq('Emirates import, may claim: unchanged, cost 10,000.00 and input 500.00', await bought('a-reg', 'regular'), [10000, 500]);
  S.R.close();
}

(async () => {
  console.log('\n══ ACC-614: reverse charge in a shop that may not claim it ══\n');
  if (await india()) await emirates();
  done();
})().catch((e) => { ok('the run finished', false, String((e && e.stack) || e).slice(0, 900)); done(); });
