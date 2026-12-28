'use strict';
/**
 * tests/lib/honeycomb-shop.cjs - the one AU shop the honeycomb cases share (PM/HONEYCOMB.cjs SIDES, PATHS): books from 1 Sep 2026, a cheque account that opens at 10,000.00, an empty
 * savings account, an outside firm with access, and every place a bank figure is read.
 * OWNS      the shop set-up, the doors the Bank page presses, and the readers of the places. No expected figure lives here: each case file holds its own, worked by hand.
 * REUSES    tests/lib/in-realstack-shop.cjs (database guard, sign-in stand-in, business, caller, mounted app).
 * CALLED BY tests/honeycomb-*.realstack.cjs. Require it BEFORE any route.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const { ownerOf, rig, query, withEntity, API, net } = require('./in-realstack-shop.cjs');
const path = require('path');
const crypto = require('crypto');

/* the journal with a second person: its doors answer 404 unless CB_JOURNALS is on (lib/books-journal-list.on, read at call time) */
process.env.CB_JOURNALS = 'on';

/** `prefix` marks this file's shops and bank refs; `expected` = the checks the file holds, so fewer ran is a failure */
function honeycomb(prefix, expected, more) {
  const R = rig(prefix);
  const RUN = R.RUN;
  const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);
  /** the reference of statement line n, as the Bank page sends it */
  const ref = (n) => 'bank:' + FP + '-' + n;
  const ok = (what, cond, info) => R.ok(what, cond, info === undefined ? '' : JSON.stringify(info));
  /** read and compare in one line: the red says what was read */
  const is = (what, got, want) => ok(what, JSON.stringify(got) === JSON.stringify(want), { got, want });
  const call = R.call;
  /** a step the case cannot go on without: a refusal stops the run with what was answered */
  async function must(what, asked) {
    const got = await asked;
    if (got.status >= 300) throw new Error(what + ': ' + got.status + ' ' + JSON.stringify(got.body).slice(0, 600));
    return got.body;
  }
  const get = (M, route) => must(route, call(M.own, 'GET', '/api/books' + route));
  const post = (M, what, route, body) => must(what, call(M.own, 'POST', '/api/books' + route, body));

  async function business(tag) {
    const biz = await R.business(tag, { country: 'AU', currency: 'AUD' });
    biz.own = ownerOf(biz);
    return biz;
  }
  async function person(firm, tag, costs = true, hat = 'act') {
    const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', true, $5, $6) RETURNING identity_id, display_name", [firm.bridgeId + tag, 'Person ' + tag + ' ' + RUN, firm.id, (firm.bridgeId + tag).toLowerCase(), costs, hat]);
    return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: firm.id, bridge_id: firm.bridgeId, display_name: row.display_name, access_level: 'editor', whole_entity: true, can_see_costs: costs, hat };
  }
  /** a typed journal of the owner: rows of [ledger code, debit, credit] in cents → the answer (entry_id, entry_no) */
  const entry = (M, date, tag, rows) => post(M, 'entry ' + tag, '/entries', { narration: tag, date, client_ref: tag + '-' + RUN, lines: rows.map(([c, dr, cr]) => (dr ? { code: c, dr_minor: dr } : { code: c, cr_minor: cr })) });
  const event = (M, body) => post(M, 'event ' + body.client_ref, '/events', body);

  /** the shop with its books on from 1 Sep, a second bank account under the bank group, its ledgers by role, and the opening 10,000.00 */
  async function shopOf(tag, basis) {
    const M = await business(tag);
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: basis || 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
    await post(M, 'books on', '/enable', { start_date: '2026-09-01' });
    const chartNow = async () => { const got = await get(M, '/accounts'); return got.accounts || got.rows || got; };
    const bank = (await chartNow()).find((a) => a.role === 'bank');
    await post(M, 'savings account', '/accounts', { name: 'Savings K', parent_code: bank.parent_code });
    const chart = await chartNow();
    const code = (test, what) => { const found = chart.find((a) => !a.is_group && test(a)); if (!found) throw new Error('no ledger: ' + what + ' in ' + JSON.stringify(chart.map((a) => [a.code, a.name, a.role]))); return found.code; };
    /* by role, never by name: /accru/ also names Accrued income, an asset */
    const role = (name) => code((a) => a.role === name, name);
    M.acct = {
      cheque: bank.code, savings: code((a) => a.name === 'Savings K', 'Savings K'), suspense: role('suspense'), card: role('card'), debtors: role('debtors'), gst: role('gst_collected'),
      capital: role('capital'), sales: role('sales'), power: role('electricity'), accrued: role('accrued_expenses'), fees: role('bank_charges')
    };
    await entry(M, '2026-09-01', 'opening', [[M.acct.cheque, 1000000, 0], [M.acct.capital, 0, 1000000]]);
    return M;
  }
  /** an outside firm, connected and given the books (adviser who posts), and one person of it → the person */
  async function firmFor(M, posting = 'adviser_posts', tag = 'p') {
    const P = await business(tag);
    await net.approve({ edgeId: (await net.requestConnect({ parentId: P.node.id, childId: M.node.id }, P.node)).id }, M.node);
    const A = await person(P, 'a');
    await must('grant', call(M.own, 'POST', '/api/books-grants', { grantee: P.id, purpose: 'bank and books', consent: true, preset: 'adviser', posting }));
    A.firm = P;
    return A;
  }

  /** keep a statement file of an account (its lines: [date, words, cents]) and say how many are still to answer → what the sign-off and the undo need */
  async function keep(M, code, from, to, closingMinor, open, lines) {
    const rows = lines && lines.length ? lines : [[from, code + ' ' + from, 0]];
    const text = 'Date,Description,Amount\n' + rows.map(([d, words, cents]) => d + ',' + words + ' ' + RUN + ',' + (cents / 100).toFixed(2)).join('\n') + '\n';
    const sha = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    const kept = await post(M, 'keep statement', '/bank/statement-files', { account: code, name: 'hc-' + code + '-' + from + '.csv', text, sha256: sha, currency: 'AUD', period_from: from, period_to: to, closing_minor: closingMinor });
    const file = { id: kept.file.id, account_id: kept.file.account_id, code, from, to, sha };
    await count(M, file, open || 0);
    return file;
  }
  const count = (M, file, open) => post(M, 'count lines', '/bank/statement-files/' + file.id + '/count', { open_lines: open });
  /** sign a kept statement: the books figure sent is `books` (the hand figure), the server holds it against its own → the raw answer */
  const sign = (M, file, opening, closingBank, books, extra) => call(M.own, 'POST', '/api/books/bank/statements', Object.assign({ account: file.code, period_from: file.from, period_to: file.to, opening_minor: opening, closing_bank_minor: closingBank, closing_books_minor: books, difference_minor: extra && extra.exceptions_minor !== undefined ? 0 : closingBank - books, unmatched_lines: 0, currency: 'AUD', file_hash: file.sha.slice(0, 16), file_sha256: file.sha }, extra || {}));
  const reopen = (M, signed, code) => post(M, 're-open', '/bank/statements/' + signed.statement.seq + '/reopen', { account: code, reason: 'honeycomb case' });
  /** the Bank page's tick on a line: it is this entry */
  const accept = (M, code, key, entryNos) => post(M, 'accept ' + key, '/bank/marks', { account: code, marks: [{ act: 'accept', key, how: 'manual', ledger: entryNos }] });

  /* ---- the places a bank figure is read ---- */
  const trial = (M, asOf) => get(M, '/trial-balance?asOf=' + asOf);
  /** debit less credit of one ledger on a trial balance already read */
  const netOf = (tb, code) => { const row = (tb.rows || []).find((r) => String(r.code) === String(code)); return row ? (Number(row.dr_minor) || 0) - (Number(row.cr_minor) || 0) : 0; };
  /** the bank line under the trial balance for one ledger */
  const tbBankLine = (tb, code) => (tb.bank || []).find((line) => String(line.code) === String(code)) || {};
  const monthBank = async (M, key) => { const got = await get(M, '/period-end?fy=2026-27'); return ((got.months || []).find((m) => m.month === key) || {}).bank || {}; };
  /** the firm's list, two readers: the bank state with its accounts (on a fixed day), and "reconciled to" as the list's route says it */
  async function firmList(M, A, today) {
    const view = (await require(path.join(API, 'lib', 'books-practice-bank')).read([{ grantor_entity: M.id, can_see_costs: true }], today, require(path.join(API, 'lib', 'books-practice')).eachInSlices, 6)).of(M.id);
    const list = await must('practice', call(A, 'GET', '/api/books-grants/practice'));
    const mine = (list.clients || []).find((c) => String(c.entity_id) === String(M.id)) || {};
    const account = (code) => (view.accounts || []).find((a) => String(a.code) === String(code)) || {};
    return { view, account, reconciledTo: (mine.bank || {}).reconciled_to || null };
  }
  /** what the Bank page reads of its kept files, and of the sign-off of each account on or before `asOf` */
  const bankPage = (M, codes, asOf) => get(M, '/bank/statement-files?accounts=' + codes.join(',') + '&months=6&to=' + asOf.slice(0, 7) + '&asOf=' + asOf);
  async function toDo(M) {
    const rows = await get(M, '/todo');
    if (!Array.isArray(rows)) throw new Error('the to-do did not answer a list: ' + JSON.stringify(rows).slice(0, 300));
    return rows;
  }
  const dues = async (M, side) => (await get(M, '/dues?side=' + side)).total_minor;

  /** mount the doors as server.js does, run the case, say the count, leave */
  async function run(body) {
    const server = await R.serve({ '/api/books': ['books.js', 'books-statement-count.js', 'books-tax-invoice.js'].concat(more || []),'/api/books-grants': 'books-grants.js', '/api/books-actions': 'books-actions.js' });
    try {
      await body();
    } catch (err) {
      console.error(err);
      process.exitCode = 1;
    } finally {
      server.close();
      const ran = R.state.pass + R.state.fail;
      if (ran !== expected) { console.log('  FAIL ran ' + ran + ' of ' + expected + ' checks'); process.exitCode = 1; }
      console.log('\n' + R.state.pass + ' passed, ' + R.state.fail + ' failed');
      process.exit(R.state.fail ? 1 : process.exitCode || 0);
    }
  }

  return { RUN, ref, ok, is, call, must, get, post, business, person, shopOf, firmFor, entry, event, keep, count, sign, reopen, accept, trial, netOf, tbBankLine, monthBank, firmList, bankPage, toDo, dues, withEntity, run };
}

module.exports = { honeycomb };
