// @guard
/**
 * tests/acc-341-close-unread-ticket.test.cjs — ACC-341: A GST CLOSE THAT CANNOT READ A PAYMENT RAISES ONE TICKET.
 * OWNER     cb-accounting
 * RISK      money (a close that posts on the old base, with nobody told)
 * OWNS      the case: the payment-naming column is absent (taxColumnsReady().period false) → the close still posts on the old base, the answer's paid_note says so, ONE ticket reaches the desk
 * CALLED BY CI (api tests, enrolled in .github/workflows/ci.yml)
 * CARD      14-accounting/README
 * FLOW      a close with a payment in the books and the column absent → ticket calls counted (raiseticket.raise stubbed, never the network) → a repeat close raises no second (same client_ref)
 * FAILS WHEN  the unreadable close raises no ticket, raises two, names no period, or the paid_note does not say the old base was used; a readable close raises one by mistake
 * Run: CB_ENGINES_DIR=<engines checkout> node tests/acc-341-close-unread-ticket.test.cjs
 */
'use strict';
const path = require('path');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
async function section(title, fn) { console.log('\n── ' + title + ' ──'); try { await fn(); } catch (e) { fail++; console.log('   FAIL threw: ' + (e && e.stack || e)); } }

const SHOP = '11111111-1111-4111-8111-111111111111';
const FY = '2026-27', OCTOBER = 7; /* April is 1 */

/** a fresh IN shop with output CGST 10000 and input CGST 4000 journalled in October; raiseticket.raise is counted, never sent */
async function world(columnReady) {
  const X = H.load();
  await X.B.enable(X.db, SHOP, {});
  const code = {};
  X.T.accounts.filter((a) => a.entity_id === SHOP).forEach((a) => { code[a.role] = a.code; });
  const journal = (lines, ref) => X.B.postEntry(X.db, SHOP, { type: 'manual', owner: true, date: '2026-10-10', currency: 'INR', narration: 'GST ' + ref, source_ref: 'k:' + ref, lines });
  await journal([{ account: code.cash, dr: 100 }, { account: code.output_cgst, cr: 100 }], 'out');
  await journal([{ account: code.input_cgst, dr: 40 }, { account: code.cash, cr: 40 }], 'in');
  const BP = require(path.join(H.API, 'lib', 'books-period'));
  const setting = await X.store.setting(X.db, SHOP);
  const calls = [];
  require(path.join(H.API, 'lib', 'money-check')).raiserOf = async (entity) => ({ entity_id: entity });
  require(path.join(H.API, 'lib', 'raiseticket')).raise = async (from, who, t) => { calls.push({ from, t }); return { raised: true, chit_id: 'ticket-' + calls.length }; };
  if (!columnReady) X.store.taxColumnsReady = async () => ({ period: false });
  const close = () => BP.gstClose(SHOP, setting, { fy: FY, period: OCTOBER }, SHOP);
  return { close, calls };
}

(async () => {
  console.log('\n══ ACC-341 · a close that cannot read a payment raises one ticket ══');
  await section('U1 · the naming column is absent: the close posts on the old base, says so, and ONE ticket is raised', async () => {
    const W = await world(false);
    const c = await W.close();
    ok('the close still posts (the old behaviour, never refused)', c.ok === true, JSON.stringify(c));
    ok('the paid_note says the payments could not be read AND that the old base was used', /not matched to tax periods/.test(c.paid_note || '') && /old base/.test(c.paid_note || ''), String(c.paid_note));
    ok('exactly one ticket was raised', W.calls.length === 1, 'calls ' + W.calls.length);
    const t = (W.calls[0] || {}).t || {};
    ok('the ticket is an incident to the desk with a fixed key per close', t.kind === 'incident' && t.audience === 'platform' && /^gstclose-unread:.+:2026-27/.test(String(t.client_ref || '')), JSON.stringify(t.client_ref));
    ok('the subject names the period and the detail says the old base was used', /2026-27 month 7/.test(String(t.subject)) && /old base/.test(String(t.detail)), String(t.subject) + ' | ' + String(t.detail));
    const again = await W.close();
    ok('a repeat close (a replay) raises no second ticket', W.calls.length === 1 && again.duplicate === true, 'calls ' + W.calls.length + ' ' + JSON.stringify(again));
  });
  await section('U2 · the naming column is there: a readable close raises nothing', async () => {
    const W = await world(true);
    const c = await W.close();
    ok('the close posts', c.ok === true, JSON.stringify(c));
    ok('no ticket', W.calls.length === 0, 'calls ' + W.calls.length);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
