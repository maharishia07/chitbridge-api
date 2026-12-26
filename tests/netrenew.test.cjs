/**
 * tests/netrenew.test.cjs — RAIL-243: A MEMBER'S CERTIFICATE RENEWS ITSELF (26 Dec 2026). The real lib/netrenew, lib/netmember and lib/netcert with the database and the
 * member's manifest stubbed: when it is due, who must ask, what holds it back (suspension, revocation, an ended certificate, a changed key, domain or population set, a change
 * made during the renewal), what is left to a person, and the days left. On main there is no lib/netrenew: a certificate is issued by hand only.
 */
// @guard
'use strict';
const path = require('path');
const G = require('./support/route-golden.cjs');
const API = G.API;

const sqls = [];
let answers = () => [];
const h = G.harness({ rows: (s, p) => { sqls.push({ s, p }); return answers(s, p); } });
const keys = require(path.join(API, 'lib', 'ctpkeys'));
const netcert = require(path.join(API, 'lib', 'netcert'));
const directory = require(path.join(API, 'lib', 'ctpdirectory'));
const net = require(path.join(API, 'lib', 'netmember'));
const renew = require(path.join(API, 'lib', 'netrenew'));

let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (extra ? '\n          ' + extra : '')); } };
const DAY = netcert.DAY_MS;
const MASTER = keys.generate('network'), MEMBER = keys.generate(), OTHER = keys.generate();
const inserts = () => sqls.filter((x) => /^INSERT INTO membership_certificate/.test(x.s));
const due = () => renew.renewDue('au-1', MEMBER.public_key);

/** a certificate of a 30-day life with `left` days to go */
const certWith = (left, patch) => Object.assign({
  v: 1, serial: 'M-old', installation_key: 'au-1', domain: 'au.example.com', public_key_hash: netcert.fingerprint(MEMBER.public_key), accepts_populations: ['live'],
  not_before: new Date(Date.now() - (30 - left) * DAY).toISOString(), not_after: new Date(Date.now() + left * DAY).toISOString(), issued_by: 'master-1'
}, patch || {});

/** the master's database: `held` is the newest certificate row, `later` what the second look under the lock finds, `barred` a suspended or revoked row on file */
function world({ held, later, barred, manifest, domain }) {
  sqls.length = 0;
  process.env.INSTALLATION_KEY = 'master-1'; process.env.CB_NETWORK_ROOT_KEY = MASTER.CB_NETWORK_ROOT_KEY; keys._reset(); net._reset();
  let looks = 0;
  answers = (s) => {
    if (/^SELECT cert, status FROM membership_certificate/.test(s)) { looks++; const row = looks > 1 && later !== undefined ? later : held; return row ? [row] : []; }
    if (/^SELECT status FROM membership_certificate .*status <> 'active'/.test(s)) return barred ? [{ status: barred }] : [];
    if (/FROM installation WHERE installation_key = \$1 AND active/.test(s)) return [{ installation_key: 'au-1', domain: domain || 'au.example.com', hosted_locally: false }];
    return [];
  };
  directory.manifestFor = async () => ({ ok: true, manifest: Object.assign({ installation_key: 'au-1', public_key: MEMBER.public_key, accepts_populations: ['live'] }, manifest) });
}
const active = (cert) => ({ cert, status: 'active' });

(async () => {
  console.log('\n══ NETWORK · the certificate renews itself ══\n');

  world({ held: active(certWith(11)) });
  let r = await due();
  t('more than a third of its life left: nothing to do', r === null && inserts().length === 0);

  world({ held: active(certWith(9)) });
  r = await due();
  const made = inserts()[0];
  t('under a third left: one new certificate, the same 30-day life', !!r && !!r.renewed && inserts().length === 1 && Math.abs(Date.parse(made.p[5]) - Date.parse(made.p[4]) - 30 * DAY) < 1000 && r.days_left >= 29, JSON.stringify(r));
  const lockAt = sqls.findIndex((x) => /pg_advisory_xact_lock/.test(x.s) && x.p[0] === 'membership:au-1');
  t('it is written under the member lock, after a second look', lockAt >= 0 && lockAt < sqls.indexOf(made));

  for (const left of [-0.01, -5, -31]) {
    world({ held: active(certWith(left)) });
    r = await due();
    t('ended ' + -left + ' days ago: not renewed, left to a person', !!r && /by hand/.test(r.held) && inserts().length === 0, JSON.stringify(r));
  }

  for (const status of ['suspended', 'revoked']) {
    world({ held: { cert: certWith(5), status }, barred: status });
    r = await due();
    t(status + ': never renewed', r === null && inserts().length === 0);
    world({ held: { cert: certWith(5), status }, barred: status });
    let refused = '';
    await net.issueTo('au-1').catch((e) => { refused = e.message; });
    t(status + ': no certificate by hand either', refused.includes('is ' + status) && inserts().length === 0, refused);
    world({ held: active(certWith(5)), barred: status });
    r = await due();
    t(status + ' on file under a newer certificate: not renewed', !!r && !!r.held && r.held.includes('is ' + status) && inserts().length === 0, JSON.stringify(r));
  }
  world({ held: active(certWith(-5)) });
  await net.issueTo('au-1');
  t('an ended certificate is issued again by hand', inserts().length === 1);
  world({ held: null });
  t('never issued: nothing (the first certificate stays a person’s act)', (await due()) === null && inserts().length === 0);

  world({ held: active(certWith(5)) });
  r = await renew.renewDue('au-1', OTHER.public_key);
  t('a question signed with another key renews nothing', /not signed with the key/.test(r.held) && inserts().length === 0, JSON.stringify(r));
  world({ held: active(certWith(5)) });
  r = await renew.renewDue('au-1');
  t('nor does a run with no signed question', /not signed with the key/.test(r.held) && inserts().length === 0);
  world({ held: active(certWith(5)) });
  await net.answer({ want: 'certificate' }, 'au-1', MEMBER.public_key);
  t('the member’s own certificate question renews it', inserts().length === 1);
  world({ held: active(certWith(5)) });
  await net.answer({ want: 'certificate' }, 'au-1', OTHER.public_key);
  t('a certificate question under another key does not', inserts().length === 0);

  world({ held: active(certWith(5)), manifest: { public_key: OTHER.public_key } });
  r = await due();
  t('a changed signing key is not certified', /signing key/.test(r.held) && inserts().length === 0, JSON.stringify(r));
  world({ held: active(certWith(5)), domain: 'elsewhere.example.com' });
  r = await due();
  t('a changed domain is not certified', /domain/.test(r.held) && inserts().length === 0);
  world({ held: active(certWith(5)), manifest: { accepts_populations: ['live', 'test'] } });
  r = await due();
  t('a changed population set is not certified', /populations/.test(r.held) && inserts().length === 0);
  world({ held: active(certWith(5, { accepts_populations: ['live', 'test'] })), manifest: { accepts_populations: ['test', 'live'] } });
  t('the same populations in another order are the same', !!(await due()).renewed);

  world({ held: active(certWith(5)), later: { cert: certWith(5), status: 'suspended' } });
  r = await due();
  t('suspended while it was being renewed: nothing is written', /changed while/.test(r.held) && inserts().length === 0);
  world({ held: active(certWith(5)), later: active(certWith(30, { serial: 'M-new' })) });
  r = await due();
  t('another run renewed it first: not issued twice', /changed while/.test(r.held) && inserts().length === 0);
  world({ held: active(certWith(5.5)) });
  directory.manifestFor = async () => ({ ok: false, why: 'timed out' });
  r = await due();
  t('an unreachable member is held with the reason, not thrown', /timed out/.test(r.held) && r.days_left === 5 && inserts().length === 0, JSON.stringify(r));

  world({ held: active(certWith(5)) });
  const first = answers;
  let reads = 0;
  answers = (s, p) => { if (/^SELECT cert, status FROM membership_certificate/.test(s) && ++reads > 1) throw new Error('the database went away'); return first(s, p); };
  r = await due();
  t('fail-closed: the second look cannot be read, so nothing is written', /went away/.test(r.held) && inserts().length === 0);

  world({});
  await net.setStanding('au-1', 'suspended', 'test');
  const lock = sqls.findIndex((x) => /pg_advisory_xact_lock/.test(x.s));
  t('a suspension takes the same lock before it writes', lock >= 0 && lock < sqls.findIndex((x) => /^UPDATE membership_certificate/.test(x.s)));

  /* ── the signed question at the door: once, and only while fresh ── */
  const crypto = require('crypto');
  const pair = crypto.generateKeyPairSync('ed25519');
  const pem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const signer = { alg: 'ed25519', sign: (hash) => crypto.sign(null, Buffer.from(hash, 'utf8'), pair.privateKey).toString('base64') };
  const ctpquery = require(path.join(API, 'lib', 'ctpquery'));
  directory.publicKeyFor = async () => ({ ok: true, public_key: pem, manifest: { installation_key: 'au-1', public_key: pem } });
  const app = h.app('/api/ctp', require(path.join(API, 'routes', 'ctp')));
  const asking = (minutesAgo) => {
    const q = ctpquery.build({ installation_key: 'au-1', population: 'live' }, { installation_key: 'master-1', domain: 'master.example.com' }, { want: 'certificate' });
    if (minutesAgo) q.at = new Date(Date.now() - minutesAgo * 60 * 1000).toISOString();
    return ctpquery.sign(q, signer);
  };
  const atDoor = (cert) => {
    world({ held: active(cert), manifest: { public_key: pem } });
    const inner = answers;
    answers = (s, p) => {
      if (/^SELECT installation_key, domain, hosted_locally, active FROM installation/.test(s)) return [{ installation_key: 'au-1', domain: 'au.example.com', hosted_locally: false, active: true }];
      if (/to_jsonb\(i\) ->> 'network_role'/.test(s)) return [{ network_role: 'master' }];
      if (/^SELECT cert, signature, status, not_after/.test(s)) return [{ cert, signature: 'x', status: 'active', not_after: cert.not_after }];
      return inner(s, p);
    };
  };
  const door = (body) => h.run(app, { url: '/api/ctp/query', body, identity: {}, ctx: {} });
  const ours = () => certWith(5, { public_key_hash: netcert.fingerprint(pem) });
  const sent = asking(0);
  atDoor(ours());
  let res = await door(sent);
  t('at the door: the member’s signed question renews', res.status === 200 && inserts().length === 1, JSON.stringify(res.body));
  atDoor(ours());
  res = await door(sent);
  t('the same question sent again renews nothing', res.status === 403 && /replayed/.test(JSON.stringify(res.body)) && inserts().length === 0, JSON.stringify(res.body));
  atDoor(ours());
  res = await door(asking(6));
  t('a recorded question older than five minutes renews nothing', res.status === 403 && /not re-asked/.test(JSON.stringify(res.body)) && inserts().length === 0, JSON.stringify(res.body));
  atDoor(certWith(-1, { public_key_hash: netcert.fingerprint(pem) }));
  res = await door(asking(0));
  t('back a day after the end: not renewed, told whom to ask', res.status === 200 && inserts().length === 0 && /ask the network.s owner to issue a new one/.test(JSON.stringify(res.body)), JSON.stringify(res.body));

  /* ── what the network's owner is told ── */
  world({ held: active(certWith(-5)) });
  r = await renew.passState('au-1');
  t('the list: an ended one waits for a person', !!r && r.days_left === 0 && /by hand/.test(r.held));
  world({ held: active(certWith(5)) });
  r = await renew.passState('au-1');
  t('the list: a quarter left and not renewed is said', !!r && /not renewed yet/.test(r.held) && inserts().length === 0);
  world({ held: active(certWith(9)) });
  t('the list: nothing to say while renewal still has time', (await renew.passState('au-1')) === null);
  world({ held: { cert: certWith(-5), status: 'revoked' } });
  t('the list: a revoked one is not listed', (await renew.passState('au-1')) === null);

  /* ── renew soon, as /health says it ── */
  const member = (role, cert) => {
    sqls.length = 0; process.env.INSTALLATION_KEY = 'au-1'; net._reset(); keys._reset(); renew._reset();
    Object.assign(process.env, { CB_MASTER_DOMAIN: 'master.example.com', CB_MASTER_INSTALLATION: 'master-1', CB_MASTER_KEY: MASTER.public_key });
    answers = (s) => {
      if (/to_jsonb\(i\) ->> 'network_role'/.test(s)) return [{ network_role: role }];
      if (/^SELECT cert FROM membership_certificate/.test(s)) return cert ? [{ cert }] : [];
      return [];
    };
  };
  member('standalone', null);
  t('not a member: nothing said', (await renew.ownRenewSoon()) === null);
  member('member', certWith(25.5));
  delete process.env.CB_MASTER_KEY;
  t('a member with no master pinned: yes, whatever its certificate says', (await renew.ownRenewSoon()) === true);
  member('standalone', null);
  delete process.env.CB_MASTER_KEY;
  t('no member and nothing pinned: nothing said', (await renew.ownRenewSoon()) === null);
  member('member', certWith(25.5));
  t('a member with time left: no', (await renew.ownRenewSoon()) === false);
  t('a suspended or revoked certificate does not count', sqls.some((x) => /serial NOT IN \(SELECT serial FROM network_revoked\)/.test(x.s)));
  member('member', certWith(5));
  t('a quarter of the life or less left: yes', (await renew.ownRenewSoon()) === true);
  member('member', null);
  t('a member with none that counts: yes', (await renew.ownRenewSoon()) === true);
  member('member', certWith(-2));
  t('an ended one: yes', (await renew.ownRenewSoon()) === true);
  member('member', certWith(5));
  await renew.ownRenewSoon();
  const certReads = () => sqls.filter((x) => /^SELECT cert FROM membership_certificate/.test(x.s)).length;
  await renew.ownRenewSoon();
  t('asked again within a minute: read once', certReads() === 1, String(certReads()));

  /* ── /health never waits for it ── */
  const health = h.app('/health', require(path.join(API, 'routes', 'health')));
  const real = renew.ownRenewSoon;
  member('member', certWith(5));
  await h.run(health, { method: 'GET', url: '/health', identity: {}, ctx: {} }); /* warm: the page's first call loads its modules, slow on a small server */
  renew.ownRenewSoon = () => new Promise(() => {});
  member('member', certWith(5));
  const askedAt = Date.now();
  let res2 = await h.run(health, { method: 'GET', url: '/health', identity: {}, ctx: {} });
  t('a read that never answers: 200 with null, inside the limit', res2.status === 200 && res2.body.membership_renew_soon === null && Date.now() - askedAt < 4000, JSON.stringify(res2.body));
  renew.ownRenewSoon = real;
  member('member', certWith(5));
  res2 = await h.run(health, { method: 'GET', url: '/health', identity: {}, ctx: {} });
  t('a read that answers is on the page', res2.body.membership_renew_soon === true, JSON.stringify(res2.body));

  answers = () => { throw new Error('the database went away'); };
  let thrown = null;
  await renew.warnOwn().catch((e) => { thrown = e; });
  t('a fault in the warning never stops the sync', thrown === null, String(thrown));

  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  console.log('  ' + pass + ' checks');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
