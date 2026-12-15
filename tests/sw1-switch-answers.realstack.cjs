'use strict';
/**
 * tests/sw1-switch-answers.realstack.cjs — SWITCH-ON-SILENT-1 on a REAL Postgres as cb_app (RLS on): the switch's own rule (lib/country-setup-missing.requireAnswers) read through the REAL
 * books.settingOf (its SAVEPOINT included), the REAL country-setup save and the REAL books.enable.
 * HAND-COMPUTED  a new AU shop whose setup was stamped at sign-up (country, money, year, zone) and whose tax registration, BAS period and GST basis are NOT answered:
 *   1 books OFF: the profile says done true and lists tax_registration, period, basis; requireAnswers refuses 422 COUNTRY_SETUP_PENDING with the SAME three fields (two carried lists compared).
 *   2 the three answers saved: requireAnswers passes; books.enable switches the books on.
 *   3 books ON, then the tax answer is cleared again (a question newly unanswered): requireAnswers does NOT refuse (a shop already on is not locked out), and enable again answers its own success, the setting stays on.
 *   4 books OFF again with the same answer missing: refused with the list (the switch only skips a shop that is ON).
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/sw1-switch-answers.realstack.cjs   (CI: the integration job)
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'sw1_test_secret_at_least_32_chars_padding_x';
const path = require('path');
const API = path.join(__dirname, '..');
const { query, withEntity } = require(path.join(API, 'db'));
const CS = require(path.join(API, 'lib', 'country-setup.js'));
const M = require(path.join(API, 'lib', 'country-setup-missing.js'));
const B = require(path.join(API, 'lib', 'books.js'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 400) : '')); } };
const RUN = 'sw1' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const FIELDS = ['tax_registration', 'period', 'basis'];
const fieldsOf = (list) => (list || []).map((item) => item.field);

/** the refusal requireAnswers throws for this shop, or null when it passes */
async function refusalOf(id) {
  try { await withEntity(id, (handle) => M.requireAnswers(handle, id)); return null; } catch (failure) { return failure; }
}
/** the tax answer and the period and basis answers back to "not said": the governance row and the identity's flag */
async function clearTaxAnswer(id) {
  await withEntity(id, async (handle) => {
    await handle.query('UPDATE entity_governance SET tax_registration = NULL WHERE entity_id = $1', [id]);
    await handle.query(`UPDATE identities SET policy_flags = COALESCE(policy_flags, '{}'::jsonb) - 'gst_registration' - 'particulars' WHERE identity_id = $1`, [id]);
  });
}
async function main() {
  const { rows: [identity] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id`,
    ['CB' + RUN, 'SW1 ' + RUN, ('CB' + RUN).toLowerCase()]);
  const id = identity.identity_id;
  /* the sign-up stamp: country, money, year and zone accepted, tax NOT answered */
  await withEntity(id, (handle) => CS.save(handle, id, { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney' }, null));
  const profile = await withEntity(id, (handle) => CS.profile(handle, id, { constitution: false }));
  const shown = fieldsOf(M.missingOf(profile));
  const off = await refusalOf(id);
  ok('1 stamped at sign-up: done is true and the profile lists the open answers', profile.done === true && FIELDS.every((field) => shown.includes(field)), JSON.stringify({ done: profile.done, shown }));
  ok('1 books off: the switch refuses 422 COUNTRY_SETUP_PENDING with the same list', !!off && off.code === 'COUNTRY_SETUP_PENDING' && off.status === 422 && JSON.stringify(fieldsOf(off.missing)) === JSON.stringify(shown), off && JSON.stringify(fieldsOf(off.missing)));
  await withEntity(id, (handle) => CS.save(handle, id, { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, particulars: { period: 'quarterly', basis: 'accrual' } }, null));
  ok('2 the three answers saved: the switch passes', (await refusalOf(id)) === null);
  const first = await B.enable(null, id, { by: id });
  ok('2 enable switches the books on', !!first && first.ok !== false, JSON.stringify(first).slice(0, 200));
  await clearTaxAnswer(id);
  CS._reset();
  const open = fieldsOf(M.missingOf(await withEntity(id, (handle) => CS.profile(handle, id, { constitution: false }))));
  ok('3 the question really is open again (so a lock-out would have been possible)', open.includes('tax_registration'), JSON.stringify(open));
  const again = await refusalOf(id);
  ok('3 books on, a question newly unanswered: the switch does not lock the shop out', again === null, again && again.message);
  const second = await B.enable(null, id, { by: id });
  const held = await withEntity(id, (handle) => B.settingOf(handle, id));
  ok('3 enable again answers its own success and the books stay on', !!second && second.ok !== false && !!held && held.enabled === true, JSON.stringify(second).slice(0, 200));
  await withEntity(id, (handle) => require(path.join(API, 'lib', 'books-store.js')).saveSetting(handle, id, Object.assign({}, held, { enabled: false }))); /* the way POST /setting switches the books off */
  await clearTaxAnswer(id); /* enable may have written the answer back: the question is open again */
  CS._reset();
  const offAgain = await refusalOf(id);
  ok('4 books off again with the same answer missing: refused with the list', !!offAgain && offAgain.code === 'COUNTRY_SETUP_PENDING' && fieldsOf(offAgain.missing).includes('tax_registration'), offAgain ? offAgain.message : 'not refused; setting now ' + JSON.stringify(await withEntity(id, (handle) => B.settingOf(handle, id))).slice(0, 200));
}
main().then(async () => { console.log('\n' + pass + ' ok, ' + fail + ' failed'); try { await require(path.join(API, 'db')).pool.end(); } catch (_) {} process.exit(fail ? 1 : 0); }, (failure) => { console.error('ERROR', failure && failure.stack); process.exit(2); });
