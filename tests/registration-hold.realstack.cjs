'use strict';
/**
 * registration-hold on REAL POSTGRES through the real routes: register (claim at proof) - the code - finish.
 * R-1 a right code gives no session, only a ticket; the shop stays pending, holds no User ID, and name search does not find it
 * R-2 a mistyped address tried first holds no name: the corrected address registers the same User ID
 * R-3 a stranger's retype changes only the name shown; the owner's finish gets the owner's choice
 * R-4 two confirmed addresses, one name: one finishes, the other is refused 409 with a suggestion and can still finish
 * R-5 finish twice: 409, no second session. A ticket opens no session door; a session is no ticket
 * R-6 signing in again before finishing comes back to step 3
 * R-7 an old caller (no claim) is signed in by the code as before
 * CARD 18-identity-sign-in-and-access/sign-in
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, ENTITY_OTP, j, ok, kase, finish } = H;
const check = (title, cond, seen) => kase(title.split(' ')[0], title, () => H.expect(cond, seen));

const RUN = 'rh' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 400);
const post = (path, body, token) => j(path, { method: 'POST', body, token });
const register = (email, userId, name) => post('/api/entities/register', { email, user_id: userId, display_name: name, country: 'AU', claim: 'at_proof' });
const verify = (email) => post('/api/entities/verify', { email, otp: ENTITY_OTP });
const done = (ticket, userId) => post('/api/entities/register/finish', { registration_token: ticket, user_id: userId, agreed_at: new Date().toISOString() });
const mail = (tag) => RUN + '-' + tag + '@test.chitbridge';

(async () => {
  console.log('\n== registration hold - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  const row = async (email) => (await pg.query('SELECT status, user_id, policy_flags FROM identities WHERE email = $1', [email])).rows[0];
  try {
    const a = mail('a'), name = RUN + '-harbour';
    ok(await register(a, name, 'Unfinished ' + RUN), 'register');
    const proof = await verify(a);
    await check('R-1 a right code: finish_registration and a ticket', proof.b.finish_registration === true && !!proof.b.registration_token, said(proof));
    await check('R-1 no session in it', proof.b.token === undefined, said(proof));
    const mid = await row(a);
    await check('R-1 the shop is pending, holds no User ID', mid.status === 'pending' && mid.user_id === null, JSON.stringify(mid));

    const again = await verify(a);
    await check('R-6 the spent code does not open it again', again.status >= 400 && again.b.token === undefined, said(again));
    ok(await post('/api/signin/ask', { id: a }), 'sign-in ask');
    const back = await post('/api/signin/verify', { id: a, otp: ENTITY_OTP });
    await check('R-6 signing in before finishing comes back to step 3, no session', back.b.finish_registration === true && back.b.token === undefined && back.b.user_id === name, said(back));

    const typo = mail('typo'), right = mail('right'), corrected = RUN + '-corner';
    ok(await register(typo, corrected, 'Typo ' + RUN), 'mistyped try');
    const second = await register(right, corrected, 'Typo ' + RUN);
    await check('R-2 the corrected address is not refused the same User ID', second.status === 200, said(second));

    const stranger = await register(a, RUN + '-stranger', 'Unfinished ' + RUN);
    await check('R-3 a retype answers as any other ask', stranger.status === 200, said(stranger));

    const session = await done(proof.b.registration_token, name);
    await check('R-3 finish gives the owner the owner\'s choice and a session', session.status === 200 && !!session.b.token && (await row(a)).user_id === name, said(session));
    const after = await row(a);
    await check('R-1 finished: active, no hold', after.status === 'active' && !(after.policy_flags || {}).registration_step, JSON.stringify(after));
    const twice = await done(proof.b.registration_token, name);
    await check('R-5 finish twice: 409 and no token', twice.status === 409 && twice.b.code === 'REGISTRATION_FINISHED' && twice.b.token === undefined, said(twice));

    ok(await register(right, corrected, 'Typo ' + RUN), 'code for the corrected address');
    const proofRight = await verify(right);
    const asDoor = await j('/api/entities/me', { token: proofRight.b.registration_token });
    await check('R-5 a ticket opens no session door', asDoor.status === 401, said(asDoor));
    const asTicket = await done(session.b.token, corrected);
    await check('R-5 a session is no ticket', asTicket.status === 401, said(asTicket));
    const clash = await done(proofRight.b.registration_token, name);
    await check('R-4 a name another shop holds: 409 with a suggestion', clash.status === 409 && clash.b.code === 'USER_ID_TAKEN' && !!clash.b.suggestion, said(clash));
    const own = await done(proofRight.b.registration_token, corrected);
    await check('R-4 the same ticket still finishes with another name', own.status === 200 && !!own.b.token, said(own));

    const hidden = mail('hidden'), hiddenName = 'Zzhidden ' + RUN;
    ok(await register(hidden, RUN + '-hidden', hiddenName), 'one left unfinished');
    await verify(hidden);
    const found = await j('/api/entities/search?q=' + encodeURIComponent(hiddenName), { token: own.b.token });
    await check('R-1 name search does not find an unfinished shop', found.status === 200 && !JSON.stringify(found.b.results || []).includes(hiddenName), said(found));

    /* R-8 a code past its 10 minutes: the row's clock is set back here in the test, the product's rule is untouched */
    const late = mail('late');
    ok(await register(late, RUN + '-late', 'Late ' + RUN), 'register, code left to expire');
    const life = (await pg.query('SELECT extract(epoch FROM (otp_expires_at - NOW())) AS s FROM identities WHERE email = $1', [late])).rows[0];
    await check('R-8 a registration code lives 10 minutes', Number(life.s) > 8 * 60 && Number(life.s) <= 10 * 60, JSON.stringify(life));
    await pg.query("UPDATE identities SET otp_expires_at = NOW() - INTERVAL '1 second' WHERE email = $1", [late]);
    const stale = await verify(late);
    await check('R-8 an expired code is refused and opens nothing', stale.status >= 400 && stale.b.finish_registration === undefined && stale.b.token === undefined, said(stale));

    const old = mail('old');
    ok(await post('/api/entities/register', { email: old, user_id: RUN + '-oldway', display_name: 'Old way ' + RUN }), 'old register');
    const oldIn = await verify(old);
    await check('R-7 without claim the code signs in as before', !!oldIn.b.token && oldIn.b.finish_registration === undefined, said(oldIn));
  } catch (err) {
    await kase('RUN', 'the run itself', () => { throw err; });
  } finally {
    await pg.end();
  }
  finish();
})();
