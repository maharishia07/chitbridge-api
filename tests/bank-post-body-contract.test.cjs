// @guard
/**
 * bank-post-body-contract.test.cjs — FIN-131: the body the web's Bank adapter really sends is one POST /api/books/events takes, and it posts the net and the input tax apart.
 * UNIT      chitbridge-web public/app/cap-bank-post.js adapter (the real file, not a copy) → the real route POST /api/books/events
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * HAND CASE (AU, GST 10%): 330.00 left the bank for electricity = 300.00 + 30.00 GST → Dr 6030 300.00 · Dr 2210 30.00 · Cr 1500 330.00, with a supplier named and without.
 * It goes red when: the adapter sends the engine's raw event (`type`, `party`…) instead of a body · it sends a key the closed EVENT_BODY lacks · the api stops reading a key the adapter sends · the tax is lost or posted inside the expense.
 * NEEDS     the web checkout: CB_WEB_REPO, CB_WEB_DIR, .side/chitbridge-web or ../chitbridge-web. In CI a missing one is a FAIL, never a skip.
 */
'use strict';
const fs = require('fs');
const path = require('path');
require('../lib/country-setup-missing').requireAnswers = async () => null; /* this in-memory shop is not about the switch-on rule */
const { rig, counter, SUPP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();
const API = path.join(__dirname, '..');
const WEB = [process.env.CB_WEB_REPO, process.env.CB_WEB_DIR, path.join(API, '.side', 'chitbridge-web'), path.join(API, '..', 'chitbridge-web')].filter(Boolean).map((dir) => path.resolve(dir))
  .find((dir) => fs.existsSync(path.join(dir, 'public', 'app', 'cap-bank-post.js')));
const AU = { country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };
/** the posting engine's own event for the line, and the line as bank-preview hands it to the adapter */
const EVENT = { type: 'expense', class: '6030', paid_from: 'bank', date: '2026-10-05', amount: 300, narration: 'Origin Energy' };
const lineOf = (ref, more) => Object.assign({ ref, currency: 'AUD', line: { date: '2026-10-05', narration: 'Origin Energy', debit_minor: 33000, credit_minor: 0 }, event: Object.assign({}, EVENT), tax: { tax_minor: 3000, direction: 'input', invoice_answer: 'held' } }, more);

(async () => {
  console.log('\n══ FIN-131 · the Bank adapter\'s body against the real events door ══\n');
  if (!WEB) {
    if (process.env.CI) ok('the web checkout is beside this one', false, 'public/app/cap-bank-post.js not found');
    else console.log('   skip: no web checkout here');
    return done();
  }
  const R = await rig(AU, undefined, true);
  if (!R) { process.exitCode = 1; return; }
  const setup = require('../lib/country-setup'); /* the in-memory store has no registration columns: this shop is registered for GST */
  setup.registrationOfShop = async () => 'regular';
  const taken = require('../lib/books-contract').ROUTES['POST /events'].body;
  const sent = [];
  /* the page's api(): the answer's body, or a throw with the server's words */
  const api = async (key, options) => {
    sent.push({ key, body: options.body });
    const reply = await R.q('POST', '/events', options.body);
    if (reply.status >= 400) throw Object.assign(new Error(JSON.stringify(reply.body)), { status: reply.status, data: reply.body });
    return reply.body;
  };
  const post = require(path.join(WEB, 'public', 'app', 'cap-bank-post.js')).adapter({ api, who: { role: 'owner' } });
  const linesOf = (ref) => { const T = R.X.T, entry = T.entries.find((one) => String(one.source_ref).endsWith(ref)); return entry ? T.lines.filter((one) => one.entry_id === entry.entry_id).map((one) => [one.code, one.dr_minor, one.cr_minor]).sort() : null; };
  const WANT = [['1500', 0, 33000], ['2210', 3000, 0], ['6030', 30000, 0]];

  for (const [name, item, kind] of [
    ['an expense', lineOf('bank:fin131-plain'), 'expense'],
    ['an expense with its supplier', lineOf('bank:fin131-supplier', { party: { status: 'existing', id: SUPP, name: 'Kumar Traders', kind: 'supplier' } }), 'bank_expense_supplier']
  ]) {
    const before = R.X.T.entries.length, result = await post(item), one = sent[sent.length - 1];
    ok(name + ': the door takes the adapter\'s body', result.ok === true && one.key === 'booksEventPost', JSON.stringify(result));
    eq(name + ': its kind', one.body.kind, kind);
    eq(name + ': every key is one the closed EVENT_BODY lists', Object.keys(one.body).filter((key) => one.body[key] !== undefined && !taken.includes(key)), []);
    eq(name + ': one entry', R.X.T.entries.length - before, 1);
    eq(name + ': the net on the account, the tax on its own, the whole figure off the bank', linesOf(item.ref), WANT);
  }
  const before = R.X.T.entries.length;
  const raw = await R.q('POST', '/events', Object.assign({ client_ref: 'bank:fin131-raw' }, EVENT));
  ok('control: the engine\'s raw event is refused and posts nothing, so an adapter that sent it would fail every line above', raw.status >= 400 && R.X.T.entries.length === before, raw.status + ' ' + JSON.stringify(raw.body));
  R.close();
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
