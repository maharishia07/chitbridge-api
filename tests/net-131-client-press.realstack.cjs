'use strict';
/**
 * tests/net-131-client-press.realstack.cjs — NET-131 step A: the client's ONE press (lib/client-draft-press) on a REAL Postgres, as the role the api runs as (cb_app, row security on). The draft is made by the test.
 * A second, owner connection only switches the firm on, reads what was written, and (cb-db) turns identity row security and two of its policies off and on.
 * HAND-COMPUTED  opening: 1200 Inventory Dr 1,500.00, 1011 Accumulated depreciation Cr 600.00 → 900.00 is not explained yet (suspense Cr 90000); the trial balance is 1,500.00 each side.
 *   1 yes: one business, one sign-in, the agency connection accepted, the grant the client chose, the number claimed, the draft taken and its figures gone.
 *   2 the three choices give adviser/adviser_posts · adviser/owner_approves · auditor, costs as chosen.
 *   3 the press fails after each step: every table of the database has the rows it had, the draft is still 'sent'.   4 two presses at once: one business.
 *   5 the same number already here, the same address already signing in, a changed draft, a start day outside the year, a firm no longer switched on: refused, nothing made.
 *   6 balances later: no journal entry.   7 it works with identity row security off, without the creator policy and without the grant-party policy.
 *   8 MUTANTS: without the policy identities_read_my_firm the press refuses and leaves nothing; without the last rebind to the firm it refuses and leaves nothing.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 CB_OWNER_DB_URL=postgres://postgres:postgres@localhost:5432/cb_s41 node tests/net-131-client-press.realstack.cjs
 * CARD      04-network/connections-and-invitations
 */
const url = process.env.DATABASE_URL || '';
const ownerUrl = process.env.CB_OWNER_DB_URL || process.env.DATABASE_URL_OWNER || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
const ownerParts = /^postgres(?:ql)?:\/\/[^@]*@([^:/]+)/.exec(ownerUrl);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2]) || !ownerParts || !ALLOWED_HOSTS.test(ownerParts[1])) {
  console.error('REFUSED: needs DATABASE_URL as cb_app and CB_OWNER_DB_URL, both on localhost, the compose db or a SIT host (a throwaway database)');
  process.exit(3);
}
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'net131_test_secret_at_least_32_chars_padding';
const fs = require('fs');
const path = require('path');
const Module = require('module');
const crypto = require('crypto');
const { Client } = require('pg');
const API = path.join(__dirname, '..');
const lib = (name) => require(path.join(API, 'lib', name));
const { query, withEntity } = require(path.join(API, 'db'));
const net = require(path.join(API, 'src', 'services', 'network'));
const press = lib('client-draft-press');

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const RUN = 'n131' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const owner = new Client({ connectionString: ownerUrl });
const own = async (sql, params) => (await owner.query(sql, params)).rows;

/** every public table's row count, as the owner: "nothing was made" is asked of the whole database, not of a list I remembered */
async function snapshot() {
  const tables = await own("SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition ORDER BY 1");
  const out = {};
  for (const { t } of tables) out[t] = (await own('SELECT count(*)::int AS n FROM public."' + t + '"'))[0].n;
  return out;
}
const differs = (a, b) => Object.keys(Object.assign({}, a, b)).filter((t) => a[t] !== b[t]).map((t) => t + ' ' + a[t] + '→' + b[t]).join(', ');

/** an ABN that passes the check digits (weights 10,1,3,5,7,9,11,13,15,17,19; the first digit less one; divisible by 89) */
function abn() {
  const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  for (;;) {
    const d = Array.from({ length: 11 }, () => crypto.randomInt(10));
    if (d[0] === 0) continue;
    if (d.reduce((sum, x, i) => sum + (i === 0 ? x - 1 : x) * weights[i], 0) % 89 === 0) return d.join('');
  }
}

async function firmOf(tag, switchedOn = true) {
  const bridgeId = 'CB' + RUN + tag;
  /* planted by the owner: under row security nobody inserts a business without a binding */
  const [identity] = await own(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id, email, status) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3, $4, 'active') RETURNING identity_id`,
    [bridgeId, 'N131 firm ' + tag + ' ' + RUN, bridgeId.toLowerCase(), bridgeId.toLowerCase() + '@test.chitbridge']);
  const id = identity.identity_id;
  await withEntity(id, (h) => net.nodeOf(id, { ensure: true }, h));
  if (switchedOn) await own("INSERT INTO client_draft_sender (entity_id, on_by, checked) VALUES ($1, 'test', 'test')", [id]);
  return { id, bridgeId };
}

const todayAU = () => lib('client-draft-rules').todayOf({ country: 'AU', timezone: 'Australia/Sydney' });
let seq = 0;
/** a sent draft, written under the firm's own binding as cb_app */
async function draftOf(firm, extra = {}) {
  seq++;
  const d = Object.assign({
    name: 'N131 Client ' + seq + ' ' + RUN, tax_no: abn(), gst: 'yes', gst_period: 'quarterly', gst_basis: 'accrual', start_day: todayAU(), email: RUN + 'c' + seq + '@test.chitbridge',
    opening: [{ code: '1200', dr_minor: 150000, cr_minor: 0 }, { code: '1011', dr_minor: 0, cr_minor: 60000 }]
  }, extra);
  const made = await withEntity(firm.id, (h) => h.query(
    `INSERT INTO client_draft (entity_id, set_up_by, state, name, country, currency, timezone, tax_no, gst, gst_period, gst_basis, start_day, email, opening, link_hash, code_hash, expires_at, sent_at)
     VALUES ($1, $1, 'sent', $2, 'AU', 'AUD', 'Australia/Sydney', $3, $4, $5, $6, $7, $8, $9, $10, 'x', now() + interval '30 days', now()) RETURNING draft_id, version`,
    [firm.id, d.name, d.tax_no, d.gst, d.gst === 'yes' ? d.gst_period : null, d.gst === 'yes' ? d.gst_basis : null, d.start_day, d.email, JSON.stringify(d.opening), crypto.randomBytes(32).toString('hex')]
  ));
  return Object.assign(d, made.rows[0]);
}
const answerOf = (extra) => Object.assign({ may: 'prepare', costs: false, agreed_at: new Date().toISOString() }, extra);
const yes = (firm, d, extra, module = press) => module.pressYes({ firm: firm.id, draftId: d.draft_id, seen: d.version, answer: answerOf(extra), context: { ip: '192.0.2.1', user_agent: 'test', locale: 'en-AU' } });
/** run a press that must be refused: the code, and that no table gained or lost a row and the draft still waits */
async function refused(what, firm, d, codes, extra, module) {
  const before = await snapshot();
  let got = null;
  try { await yes(firm, d, extra, module); } catch (e) { got = e; }
  const after = await snapshot();
  const state = (await own('SELECT state FROM client_draft WHERE draft_id = $1', [d.draft_id]))[0].state;
  ok(what + ': refused' + (codes ? ' ' + codes : ''), !!got && (!codes || [].concat(codes).includes(got.code)), got ? got.code + ' ' + got.message : 'it went through');
  ok(what + ': nothing made, the draft still waits', !differs(before, after) && state === 'sent', differs(before, after) + ' state=' + state);
}

/** a yes that must work, checked against the hand figures */
async function accepted(what, firm, choices, expect, extra) {
  const d = await draftOf(firm, extra);
  let made = null;
  try { made = await yes(firm, d, choices); } catch (e) { ok(what + ': the press works', false, e.code + ' ' + e.message + '\n' + e.stack); return null; }
  const id = made.client_entity;
  const [who] = await own('SELECT status, user_id, email, email_verified, gstn, created_by, bridge_id FROM identities WHERE identity_id = $1', [id]);
  const [draft] = await own('SELECT state, client_entity, opening, tax_no, email, link_hash, code_hash FROM client_draft WHERE draft_id = $1', [d.draft_id]);
  const edge = await own(`SELECT e.state, e.type, p.bridge_id AS parent FROM cb_edge e JOIN cb_entity c ON c.id = e.child_id JOIN cb_entity p ON p.id = e.parent_id WHERE c.bridge_id = $1`, [who.bridge_id]);
  const grant = await own('SELECT preset, posting, can_see_costs, grantee_entity FROM books_access_grant WHERE grantor_entity = $1 AND revoked_at IS NULL', [id]);
  const claim = await own('SELECT number_norm FROM business_tax_number WHERE entity_id = $1', [id]);
  const lines = await own('SELECT a.code, l.dr_minor::bigint AS dr, l.cr_minor::bigint AS cr, a.role FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1', [id]);
  const evidence = await own('SELECT 1 FROM signup_context WHERE identity_id = $1', [id]);
  ok(what + ': an active sign-in at the draft address, its number, no maker', who.status === 'active' && who.email === d.email && who.email_verified === true && who.gstn === d.tax_no && who.created_by === null && who.user_id === made.user_id, JSON.stringify(who));
  ok(what + ': the draft is taken, its figures, number, address and secrets gone', draft.state === 'taken' && draft.client_entity === id && draft.opening.length === 0 && draft.tax_no === null && draft.email === null && draft.link_hash === null && draft.code_hash === null, JSON.stringify(draft));
  ok(what + ': one accepted agency connection under the firm', edge.length === 1 && edge[0].state === 'active' && edge[0].type === 'agency' && edge[0].parent === firm.bridgeId, JSON.stringify(edge));
  ok(what + ': the access the client chose', grant.length === 1 && grant[0].preset === expect.preset && (grant[0].posting || null) === expect.posting && grant[0].can_see_costs === expect.costs && grant[0].grantee_entity === firm.id, JSON.stringify(grant));
  ok(what + ': the number claimed, the sign-up evidence written', claim.length === (d.tax_no ? 1 : 0) && evidence.length === 1, JSON.stringify([claim, evidence.length]));
  const total = (side) => lines.reduce((sum, row) => sum + Number(row[side]), 0);
  if (d.opening.length) {
    const suspense = lines.filter((row) => row.role === 'suspense');
    ok(what + ': trial balance by hand 1,500.00 each side, 900.00 in suspense', made.suspense_minor === 90000 && total('dr') === 150000 && total('cr') === 150000 && suspense.length === 1 && Number(suspense[0].cr) === 90000, JSON.stringify([made.suspense_minor, lines]));
  } else ok(what + ': balances later, nothing posted', lines.length === 0 && made.suspense_minor === 0, JSON.stringify(lines));
  return { made, d, who };
}

const PREPARE = { preset: 'adviser', posting: 'owner_approves', costs: false };

/** make `name`.`fn` do its work and then fail, once */
function breakAfter(module, fn) {
  const real = module[fn];
  module[fn] = async (...args) => {
    await real(...args);
    module[fn] = real;
    throw Object.assign(new Error('broken on purpose after ' + fn), { code: 'BROKEN_ON_PURPOSE' });
  };
  return () => { module[fn] = real; };
}

/** the press with one line of its source taken out */
function mutantPress(find, replace) {
  const file = path.join(API, 'lib', 'client-draft-press.js');
  const source = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  if (!source.includes(find)) throw new Error('mutant: the line is not there any more: ' + find);
  const mutant = new Module(file, module);
  mutant.filename = file;
  mutant.paths = Module._nodeModulePaths(path.dirname(file));
  mutant._compile(source.replace(find, replace), file);
  return mutant.exports;
}

const policyText = async (name) => (await own("SELECT pg_get_expr(polqual, polrelid) AS q FROM pg_policy WHERE polrelid = 'public.identities'::regclass AND polname = $1", [name]))[0];
/** drop one SELECT policy of identities while fn runs, then put it back as it was */
async function without(name, fn) {
  const held = await policyText(name);
  if (!held) { console.log('  note  policy ' + name + ' is not on this database'); return; }
  await own('DROP POLICY ' + name + ' ON public.identities');
  try { await fn(); } finally { await own('CREATE POLICY ' + name + ' ON public.identities FOR SELECT USING (' + held.q + ')'); }
}

async function main() {
  await owner.connect();
  /* the fresh database is built without identity row security (those are RUN files): put it on as a database that ran them has it: b860 (its column guard is proved elsewhere), grant party, b909 */
  const migration = (name) => fs.readFileSync(path.join(API, 'migrations', name), 'utf8').replace(/DO \$guard\$[\s\S]*?END \$guard\$;/, '');
  for (const name of ['RUN-2026-11-14-b860-identities-rls.sql', 'RUN-2026-11-16-identities-read-grant-party.sql', 'RUN-2026-11-22-b909-identities-creator-narrow.sql']) await owner.query(migration(name));
  const [rls] = await own("SELECT relrowsecurity AS on FROM pg_class WHERE oid = 'public.identities'::regclass");
  ok('identity row security is on for this run', rls.on === true);
  console.log('policies on identities: ' + (await own("SELECT polname FROM pg_policy WHERE polrelid = 'public.identities'::regclass ORDER BY 1")).map((r) => r.polname).join(', '));
  const firm = await firmOf('f');

  console.log('1-2 yes, the three choices');
  const first = await accepted('prepare', firm, { may: 'prepare', costs: false }, PREPARE);
  await accepted('post', firm, { may: 'post', costs: true }, { preset: 'adviser', posting: 'adviser_posts', costs: true });
  await accepted('look', firm, { may: 'look', costs: true }, { preset: 'auditor', posting: null, costs: true });
  console.log('6 balances later, no number');
  await accepted('later', firm, {}, PREPARE, { opening: [], tax_no: null, gst: 'no' });
  await refused('GST registration not answered is never stored as "no"', firm, await draftOf(firm, { gst: 'unknown', tax_no: null }), 'COUNTRY_SETUP_PENDING');

  console.log('3 a failure after each step');
  for (const [name, fn] of [['registration-row', 'registrationRow'], ['country-setup', 'save'], ['country-setup-missing', 'requireAnswers'], ['../src/services/network', 'requestEdgeOn'], ['../src/services/network', 'approveOn'], ['books', 'enable'], ['books', 'postOpening'], ['signup-context', 'insertSignupContext'], ['books-grant', 'giveOn']]) {
    const d = await draftOf(firm);
    const restore = breakAfter(name.startsWith('..') ? net : lib(name), fn);
    try { await refused('broken after ' + fn, firm, d, 'BROKEN_ON_PURPOSE'); } finally { restore(); }
  }
  {
    const d = await draftOf(firm);
    await refused('broken after the draft was marked', firm, d, 'BROKEN_ON_PURPOSE', {}, mutantPress('await markTaken(handle, firm, draft, id);\n', "await markTaken(handle, firm, draft, id);\n    throw Object.assign(new Error('after the mark'), { code: 'BROKEN_ON_PURPOSE' });\n"));
  }

  console.log('4 two presses at once');
  {
    const d = await draftOf(firm);
    const results = await Promise.allSettled([yes(firm, d), yes(firm, d)]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.find((r) => r.status === 'rejected');
    const made = await own('SELECT count(*)::int AS n FROM identities WHERE email = $1', [d.email]);
    ok('one press wins, the other is told it is gone, one business', won.length === 1 && !!lost && lost.reason.code === 'CLIENT_DRAFT_GONE' && made[0].n === 1, JSON.stringify([results.map((r) => r.status), lost && lost.reason.code, made]));
    await refused_after_taken(firm, d);
  }

  console.log('5 refusals');
  await refused('same number already a business', firm, await draftOf(firm, { tax_no: first.d.tax_no }), 'CLIENT_TAXNO_HERE');
  await refused('same address already signs in', firm, await draftOf(firm, { email: first.d.email }), 'CLIENT_HAS_SIGN_IN');
  { const d = await draftOf(firm); await withEntity(firm.id, (h) => h.query('UPDATE client_draft SET version = version + 1 WHERE draft_id = $1', [d.draft_id])); await refused('changed since the client saw it', firm, d, 'CLIENT_DRAFT_CHANGED'); }
  await refused('a start day before this year', firm, await draftOf(firm, { start_day: '2020-07-01' }), 'CLIENT_START_DAY');
  await refused('no terms tick', firm, await draftOf(firm), 'CLIENT_TERMS_NEEDED', { agreed_at: null });
  await refused('access not chosen', firm, await draftOf(firm), 'CLIENT_ACCESS_NEEDED', { may: undefined });
  await refused('registered for GST, no period', firm, await draftOf(firm, { gst_period: null }), null);
  { const off = await firmOf('o', false); await refused('a firm that is not switched on', off, await draftOf(off), 'CLIENT_DRAFT_GONE'); }
  { const other = await firmOf('p'); const d = await draftOf(firm); await refused('another firm cannot press it', other, d, 'CLIENT_DRAFT_GONE'); }

  console.log('what the policy identities_read_my_firm does not open (cb-db), and the file run twice');
  const b983 = fs.readFileSync(path.join(API, 'migrations', 'b983_client_draft.sql'), 'utf8');
  await owner.query(b983);
  await owner.query(b983);
  ok('b983 runs twice on top of itself', (await own("SELECT count(*)::int AS n FROM pg_policy WHERE polrelid = 'public.identities'::regclass AND polname = 'identities_read_my_firm'"))[0].n === 1);
  await without('identities_read_grant_party', async () => {
    const client = first.made.client_entity;
    const seen = async (id) => (await withEntity(client, (h) => h.query('SELECT 1 FROM identities WHERE identity_id = $1', [id]))).rows.length;
    const [person] = await own(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id) VALUES ($1, 'N131 firm person', 'actor', $2, 'AU', 'AUD', $3) RETURNING identity_id`,
      [firm.bridgeId + 'S', firm.id, (firm.bridgeId + 's').toLowerCase()]);
    ok('the client reads its firm: 1 row', (await seen(firm.id)) === 1);
    ok('the client reads a person of that firm: 0 rows', (await seen(person.identity_id)) === 0);
    const asking = await firmOf('q');
    const [clientNode] = await own('SELECT c.id FROM cb_entity c JOIN identities i ON i.bridge_id = c.bridge_id WHERE i.identity_id = $1', [client]);
    const [askingNode] = await own('SELECT id FROM cb_entity WHERE bridge_id = $1', [asking.bridgeId]);
    await own("INSERT INTO cb_edge (parent_id, child_id, type, state, requested_by) VALUES ($1, $2, 'agency', 'requested', $1)", [askingNode.id, clientNode.id]);
    ok('a firm that has only asked: 0 rows', (await seen(asking.id)) === 0);
    await own("UPDATE cb_edge SET state = 'disconnected' WHERE child_id = $1 AND parent_id <> $2", [clientNode.id, askingNode.id]);
    ok('the connection ended: 0 rows', (await seen(firm.id)) === 0);
  });

  console.log('7 identity row security and its policies, off');
  await own('ALTER TABLE public.identities DISABLE ROW LEVEL SECURITY');
  try { await accepted('identity row security off', firm, {}, PREPARE); } finally { await own('ALTER TABLE public.identities ENABLE ROW LEVEL SECURITY'); }
  await without('identities_read_grant_party', () => accepted('without the grant-party policy', firm, {}, PREPARE));
  await without('identities_read_counterparty', () => accepted('without the counterparty policy', firm, {}, PREPARE));
  for (const name of ['identities_created_by_me_read', 'identities_created_by_me_insert', 'identities_created_by_me_update']) await own('DROP POLICY IF EXISTS ' + name + ' ON public.identities');
  await accepted('without the creator policies', firm, {}, PREPARE);

  console.log('8 mutants');
  await without('identities_read_my_firm', async () => refused('MUTANT without identities_read_my_firm', firm, await draftOf(firm), null));
  await refused('MUTANT without the last rebind to the firm', firm, await draftOf(firm), null, {}, mutantPress('  await bind(handle, firm);\n  const done = await handle.query(', '  const done = await handle.query('));
}
/** a second yes on a taken draft */
async function refused_after_taken(firm, d) {
  let got = null;
  try { await yes(firm, d); } catch (e) { got = e; }
  ok('a taken draft cannot be pressed again', !!got && got.code === 'CLIENT_DRAFT_GONE', got ? got.code : 'it went through');
}

main()
  .catch((e) => { fail++; console.log('  FAIL the run stopped: ' + e.stack); })
  .then(async () => {
    await owner.end().catch(() => {});
    console.log('\n' + pass + ' ok, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
  });
