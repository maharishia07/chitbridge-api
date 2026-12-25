// @guard
/**
 * acc-593-rest.test.cjs — ACC-593, the last three doors: the accountant's journal on a tax ledger, a received expense's own input_tax, and the asset register's cost.
 *
 * Hand-worked (AU): a shop not registered, Repairs 100.00 + GST paid 10.00 / bank 110.00 → refused, nothing waits; prepared while registered and approved after → refused, nothing posted.
 * A received expense 330.00 with 30.00 GST: nobody said → it waits; registered → 300.00 + 30.00; not registered → cost 330.00.
 * A van for 22,000.00: not registered → register 22,000.00 (as the ledger); registered → 20,000.00.
 * Run: node tests/acc-593-rest.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-action.js · lib/books-hooks.js
 */
'use strict';
const { rig, counter, SHOP, SUPP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();
const AU = (flags) => ({ country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: flags });

/* STAND-IN: the in-memory store has no books_action_step table */
function actionSteps(db) {
  const steps = [], real = db.query.bind(db);
  db.query = async (sql, params) => {
    const text = String(sql);
    if (/INSERT INTO books_action_step/.test(text)) {
      const names = /\(([^)]*)\) VALUES/.exec(text)[1].split(',').map((one) => one.trim()), row = {};
      names.forEach((name, index) => (row[name] = params[index]));
      steps.push(Object.assign({ step_id: steps.length + 1, at: '2026-10-02T01:00:00.000Z' }, row));
      return { rows: [], rowCount: 1 };
    }
    if (/books_action_step/.test(text)) {
      const mine = /action_id = \$2/.test(text) ? steps.filter((one) => one.action_id === params[1]) : [];
      return { rows: mine, rowCount: mine.length };
    }
    return real(sql, params);
  };
  require('../lib/schema').hasTable = async () => true;
  return steps;
}
const thrown = async (run) => { try { await run(); return null; } catch (e) { return e.code || String(e.message); } };

(async () => {
  console.log('\n══ ACC-593: the journal, the received expense and the asset register, by what the shop said about registration ══\n');
  const R = await rig(AU({ gst_registration: 'regular' }));
  if (!R) return done();
  const { X } = R, T = X.T, setup = require('../lib/country-setup');
  let said = 'regular';
  setup.registrationOfShop = async () => said;
  const action = require('../lib/books-action'), K = require('../lib/books-hooks');
  const codeOf = (role) => (T.accounts.find((a) => a.role === role) || {}).code;
  const books = await X.B.settingOf(X.db, SHOP);
  const steps = actionSteps(X.db);
  const actor = { staff: true, identity_id: '99999999-9999-4999-8999-999999999999', name: 'Keeper', role: 'bookkeeper' };
  const journal = { date: '2026-10-02', narration: 'Repairs', lines: [{ account: codeOf('rent'), dr: 100 }, { account: codeOf('gst_paid'), dr: 10 }, { account: codeOf('bank'), cr: 110 }] };
  const prepare = (ref) => action.prepareAction(SHOP, actor, { kind: 'journal', body: journal, client_ref: ref }, books);

  const held = await prepare('J-REG');
  eq('registered: the journal waits for the owner', steps.length, 1);
  said = 'unregistered';
  const before = T.entries.length;
  eq('not registered: the journal is refused and nothing waits', [await thrown(() => prepare('J-UNREG')), steps.length], ['TAX_LEDGER_UNREGISTERED', 1]);
  const owner = { identity_id: SHOP, name: 'Owner', role: 'owner' };
  const view = held.action || held;
  eq('…and the same at the owner\'s approval', [await thrown(() => action.acceptAction(SHOP, owner, view.action_id, { body_hash: view.body_hash, total_minor: view.total_minor, currency: view.currency })), T.entries.length - before], ['TAX_LEDGER_UNREGISTERED', 0]);

  const expense = () => ({ kind: 'post', event: { type: 'expense', class: 'rent', amount: 300, input_tax: { gst: 30 }, paid_from: 'bank', date: '2026-10-02', currency: 'AUD', ref: 'E1', source_ref: 'chit:e' + Math.random() } });
  said = 'unknown';
  const waits = await K.withBuyerCredit(SHOP, expense(), 'AU');
  eq('nobody said, a received expense with GST: it waits', [waits.kind, waits.code], ['queue', 'TAX_REGISTRATION_UNKNOWN']);
  said = 'regular';
  const claims = await K.withBuyerCredit(SHOP, expense(), 'AU');
  eq('registered: 300.00 + 30.00', [claims.kind, claims.event.amount, claims.event.input_credit], ['post', 300, undefined]);
  said = 'unregistered';
  const cost = await K.withBuyerCredit(SHOP, expense(), 'AU');
  const count = T.lines.length;
  await X.B.postEntry(X.db, SHOP, cost.event);
  const posted = T.lines.slice(count).map((l) => [l.code, Number(l.dr_minor) - Number(l.cr_minor)]).filter((l) => l[1] > 0);
  const onCost = posted.filter((l) => l[0] === codeOf('rent')).reduce((total, l) => total + l[1], 0);
  eq('not registered: the cost is 330.00, no GST claimed', [onCost, posted.filter((l) => l[0] === codeOf('gst_paid'))], [33000, []]);

  const invoice = require('../lib/tax').determine({ seller: { Country: 'AU', Gstin: '98765432122', LglNm: 'Van Yard' }, buyer: { Country: 'AU' }, lines: [{ name: 'Van', qty: 1, unit_price: 20000, rate: 10 }] });
  const ctx = { input: { assets: true, uses: { asset_class: 'vehicles', lines: [{ use: 'asset', name: 'Van' }] } }, entry: {}, base: { currency: 'AUD', ref: 'B1' }, date: '2026-10-02' };
  const van = () => {
    const plan = K._assetPlanOf(ctx, { asset: invoice.ItemList, _cb: invoice._cb }, false);
    return { kind: 'post', events: [{ type: 'purchase_bill', accept: 'asset', by_rate: K.byRateOf(invoice, 'AUD').rows, asset_register: plan.asset.register }] };
  };
  const unreg = await K.withBuyerCredit(SHOP, van(), 'AU');
  eq('not registered: the van is 22,000.00 in the register', unreg.events[0].asset_register.map((row) => row.cost), [22000]);
  said = 'regular';
  const reg = await K.withBuyerCredit(SHOP, van(), 'AU');
  eq('registered: the van is 20,000.00 in the register', reg.events[0].asset_register.map((row) => row.cost), [20000]);

  /* ACC-614: reverse charge on an asset. A shop that claims nothing pays the tax itself and it is part of the cost: the ledger takes it, so the register must. 10,000.00 + 18% under reverse charge = 11,800.00 */
  const inBuyer = { Gstin: '33AAAAA0000A1Z5', LglNm: 'Shop', State: '33', Pos: '33', Country: 'IN', RegType: 'regular' };
  const carrier = { LglNm: 'Example Transport', State: '33', Country: 'IN', RegType: 'unregistered' };
  const freight = require('../lib/tax-lines').invoiceFor({ lines: [{ particulars: 'Van fitting', quantity: 1, price: 10000, hsn: '996511', gst_rate: 18, rcm_category: 'gta' }], seller: carrier, buyer: inBuyer, currency: 'INR', chit_id: 'rcm-asset' }).invoice;
  const inCtx = { input: { assets: true, uses: { asset_class: 'vehicles', lines: [{ use: 'asset', name: 'Fitting' }] } }, entry: {}, base: { currency: 'INR', ref: 'B2' }, date: '2026-10-02' };
  const fitting = () => {
    const plan = K._assetPlanOf(inCtx, { asset: freight.ItemList, _cb: freight._cb }, false);
    const event = { type: 'purchase_bill', accept: 'asset', by_rate: K.byRateOf(freight, 'INR').rows, rcm: require('../lib/tax').moneyOf(freight, 'INR').rcm.rows, asset_register: plan.asset.register };
    return { kind: 'post', events: [event] };
  };
  said = 'unregistered';
  eq('not registered, reverse charge: 11,800.00 in the register', (await K.withBuyerCredit(SHOP, fitting(), 'IN')).events[0].asset_register.map((row) => row.cost), [11800]);
  said = 'regular';
  eq('registered, reverse charge: 10,000.00 in the register', (await K.withBuyerCredit(SHOP, fitting(), 'IN')).events[0].asset_register.map((row) => row.cost), [10000]);
  R.close();
  done();
})().catch((e) => { ok('the run finished', false, String((e && e.stack) || e).slice(0, 900)); done(); });
