// @guard
/* tests/crm-audience-1204.test.cjs: the marketing audience as a list (lib/crm-audience.js, REQ-1133 section 14): the rows of a segment or a group, searched, sorted, paged, or every matching id; the consent and overdue columns come from lib/crm-groups.
 * CARD      06-crm-and-marketing/groups
 * HAND CASES: (i) select all matching: ?ids=1 with q answers exactly the party ids that match, each once, in the sort order; (ii) q matches name or phone; (iii) overdue=1 keeps only the overdue, overdue=0 the others; (iv) a customer who said no is listed with
 * its consent code and is never dropped from the list; (v) one page of 50 when nothing is asked, with total, and page 2 reads the rest; (vi) an unknown sort key refuses 422 in a sentence; (vii) a group no customer carries refuses 404 as the send does;
 * (viii) a cost-blind or money-less reader gets owes_minor and late_days as null while the overdue flag stands; (ix) a lead is never in the audience. The crm list is stubbed: no DB, no network. */
'use strict';
const assert = require('assert'), path = require('path');
let fail = 0;
const t = async (name, fn) => { try { await fn(); console.log('  ok  ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n      ' + e.message); } };
const CG = require('../lib/crm-groups');
const may = (ok, code) => ({ contact_prefs: { may: { [CG.CHANNEL]: { [CG.PURPOSE]: ok ? { may: true } : { may: false, code } } } } });
const party = (n, over) => Object.assign({
  party_id: 'P' + String(n).padStart(4, '0'), display_name: (n % 2 ? 'Odd ' : 'Even ') + n, phone: '0400 000 ' + String(n).padStart(3, '0'),
  customer: { segment: 'regular', groups: n % 2 ? ['Friends'] : [], last_txn_at: n % 4 ? '2026-11-' + String(10 + (n % 18)).padStart(2, '0') : null },
  dues: { owes_us_minor: n * 100, overdue: n % 3 === 0, overdue_days: n % 3 === 0 ? n : null }
}, may(n % 5 !== 0, 'SAID_NO'), over || {});
let parties = Array.from({ length: 120 }, (_, at) => party(at + 1));
let lastListOptions = null;
const crmPath = require.resolve('../lib/crm');
require.cache[crmPath] = { id: crmPath, filename: crmPath, loaded: true, exports: { list: async (owner, options) => { lastListOptions = options; return { parties }; }, isLead: (p) => !!p.lead && p.lead.stage !== 'customer', PAGE: 500 } };
const A = require('../lib/crm-audience');
const owner = { entity_id: 'E1' };
(async () => {
  await t('ids=1 with q answers exactly the matching party ids, each once, in the sort order', async () => {
    const got = await A.audience(owner, 'regular', { q: 'odd 1', ids: '1', sort: 'owes_minor' });
    const want = parties.filter((p) => /odd 1/i.test(p.display_name)).sort((a, b) => a.dues.owes_us_minor - b.dues.owes_us_minor).map((p) => p.party_id);
    assert.deepStrictEqual(got.ids, want); assert.strictEqual(got.total, want.length); assert.strictEqual(new Set(got.ids).size, got.ids.length);
  });
  await t('q matches the phone too', async () => assert.deepStrictEqual((await A.audience(owner, 'regular', { q: '000 007', ids: '1' })).ids, ['P0007']));
  await t('overdue=1 keeps only the overdue, overdue=0 the others, all everyone', async () => {
    const on = await A.audience(owner, 'regular', { overdue: '1', ids: '1' }), off = await A.audience(owner, 'regular', { overdue: '0', ids: '1' }), all = await A.audience(owner, 'regular', { ids: '1' });
    assert.strictEqual(on.total + off.total, all.total); assert.ok(on.ids.every((id) => parties.find((p) => p.party_id === id).dues.overdue));
    assert.ok(off.ids.every((id) => !parties.find((p) => p.party_id === id).dues.overdue));
  });
  await t('a customer who said no is listed with its consent code, never dropped', async () => {
    const page = await A.audience(owner, 'regular', { q: 'even 10', limit: '200' }), no = page.rows.find((r) => r.party_id === 'P0010');
    assert.ok(no && no.consent === 'SAID_NO'); assert.strictEqual(page.rows.find((r) => r.party_id === 'P0100').consent, 'SAID_NO');
    assert.strictEqual((await A.audience(owner, 'regular', { q: 'odd 11' })).rows[0].consent, 'OK');
  });
  await t('one page of 50 when nothing is asked, with the total; page 2 reads the rest', async () => {
    const first = await A.audience(owner, 'regular', {}), second = await A.audience(owner, 'regular', { page: '2' });
    assert.strictEqual(first.rows.length, 50); assert.strictEqual(first.total, 120); assert.strictEqual(second.page, 2);
    assert.strictEqual(new Set(first.rows.concat(second.rows).map((r) => r.party_id)).size, 100);
  });
  await t('an unknown sort key refuses 422 in a sentence', async () => {
    let e = null; try { await A.audience(owner, 'regular', { sort: 'password' }); } catch (x) { e = x; }
    assert.ok(e && e.status === 422 && e.code === 'SORT_NOT_ALLOWED' && e.message === 'You cannot sort by that.');
  });
  await t('a group no customer carries refuses as the send does', async () => {
    let e = null; try { await A.audience(owner, 'group:Nobody', {}); } catch (x) { e = x; }
    assert.ok(e && (e.status === 404 || e.code === 'NOT_FOUND'), e && e.message);
  });
  await t('a bad key and a bad overdue value are refused in a sentence', async () => {
    let a = null, b = null; try { await A.audience(owner, 'nonsense', {}); } catch (x) { a = x; } try { await A.audience(owner, 'regular', { overdue: 'maybe' }); } catch (x) { b = x; }
    assert.ok(a && a.code === 'BAD_KEY' && b && b.status === 400);
  });
  await t('a cost-blind or money-less reader: the options reach the crm list, money is what the list hides, the overdue flag stands', async () => {
    parties = [party(3, { dues: { owes_us_minor: null, overdue: true, overdue_days: null, cost_hidden: true } })];
    const got = await A.audience(owner, 'regular', { blind: true }, { blind: true, no_money: true });
    assert.deepStrictEqual([lastListOptions.blind, lastListOptions.no_money], [true, true]);
    assert.strictEqual(got.rows[0].owes_minor, null); assert.strictEqual(got.rows[0].late_days, null); assert.strictEqual(got.rows[0].overdue, true);
  });
  await t('a lead is never in the audience', async () => {
    parties = [party(1), party(2, { lead: { stage: 'new' } })];
    assert.deepStrictEqual((await A.audience(owner, 'regular', { ids: '1' })).ids, ['P0001']);
  });
  console.log(fail ? fail + ' failed' : 'all ok'); process.exitCode = fail ? 1 : 0;
})();
