/**
 * books-amount-only.test.cjs — SPD-63: a reader that wants only a return's figures gets the SAME return with no sentences (they read the whole debtors book once per period asked).
 * The figures are the return's own; the field is LEFT OUT (never an empty list), so a reader that asks for amounts and reads a sentence fails loudly.
 * Run: node tests/books-amount-only.test.cjs
 */
'use strict';
const path = require('path');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };
const SHOP = '11111111-1111-4111-8111-636363636363', DAY = '2026-11-05';
const SETTING = { enabled: true, walkin_grain: 'day', country: 'AE', functional_currency: 'AED' };

(async () => {
  const X = H.load();
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why + '\n\n0 checks'); return; }
  const Periods = require(path.join(H.API, 'lib', 'books-period')), Basis = require(path.join(H.API, 'lib', 'books-return-tax-basis'));
  const Hooks = require(path.join(H.API, 'lib', 'books-hooks'));
  X.T.identities.push({ identity_id: SHOP, gstn: '100456789000003', display_name: 'AE shop', country: 'AE', policy_flags: {} });
  await X.store.saveSetting(X.db, SHOP, SETTING);
  await X.B.enable(X.db, SHOP, { by: SHOP, today: DAY });
  Hooks.forget(SHOP);
  const settings = await X.B.settingOf(X.db, SHOP), asked = { stagger: 3, period: '2026-10/2026-12' };
  const made = Basis.notesWith;
  let sentences = 0;
  Basis.notesWith = async (...args) => { sentences++; return made(...args); };

  const whole = await Periods.taxReturn(SHOP, settings, asked, X.db);
  ok('the return as asked by the page: its sentences are built and sent as a list', sentences === 1 && Array.isArray(whole.notes));
  const amounts = await Periods.taxReturn(SHOP, settings, asked, X.db, { amountOnly: true });
  ok('amount only: the sentences are not built at all', sentences === 1);
  ok('amount only: the field is left out, not empty', !('notes' in amounts));
  const figures = (form) => JSON.stringify([form.period.id || form.period.period, form.boxes, form.payable_minor, form.refund_minor, form.net_minor]);
  ok('amount only: period, boxes and amounts are the return page\'s own', figures(amounts) === figures(whole));

  const given = [];
  const real = Periods.taxReturn;
  Periods.taxReturn = async (...args) => { given.push(args[4]); return real(...args); };
  const figure = await require(path.join(H.API, 'lib', 'books-cashflow-return')).returnPeriodFigure(X.db, SHOP, settings, DAY);
  console.log('     saw', JSON.stringify(given), JSON.stringify(figure));
  ok('the one amount reader (returnPeriodFigure) asks for amounts only and still answers', given.length === 1 && given[0] && given[0].amountOnly === true && !!figure && typeof figure.payable_minor === 'number');

  console.log('\n   ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
