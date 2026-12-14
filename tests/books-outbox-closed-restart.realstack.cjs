'use strict';
/**
 * tests/books-outbox-closed-restart.realstack.cjs - ACC-325 on a REAL Postgres as cb_app (RLS on): "a buyer's received bill stays counted in /health books_unposted for hours after its 'waiting for goods'
 * outbox row is closed" (the sit-au night run of 9 Nov 2026: three AUD bills, each with a row 'Waiting for you to confirm the goods were received', tries 1, CLOSED by done_at, the buyer copy still pending,
 * no journal entry, reconcile's `answered` map empty after a restart). The claim: lib/books-store UNPOSTED_FROM drops only OPEN rows, so the closed one never hides the bill and nothing re-parks it.
 * THE STATE IS SET BY HAND, and why that equals what the box held: a closed row with tries 1 and a pending buyer copy is a database state, not an event; the path that closed it on sit-au is not known
 * (the only closers are books-store outboxClose and outboxDone(ok)), so the row is written as the box held it: done_at set, tries 1, the same sentence. Everything after it runs through the REAL reconcile pass
 * (lib/books-reconcile tick, real store, real postChit, real classify), a "restart" being reset() = the process state at boot (answered empty, no by_shop, no pass).
 * HAND-COMPUTED (AUD, one bill A$110.00 = 100.00 + GST 10.00, bought on credit, buyer copy pending):
 *   R0 the state: 1 chit_header (received invoice, pending), 1 books_outbox row CLOSED (tries 1), 0 journal entries of this chit.
 *   R1 BEFORE any pass the SAME predicate /health uses counts the bill: 1 (the closed row hides nothing; this is the state ACC-325 saw).
 *   R2 after ONE pass on a fresh process: /health books_unposted 0, books_unposted_oldest_s 0; the bill is NOT posted (journal entries of the chit 0: it waits for the goods, never posted early);
 *      the bill is waiting in exactly one way: ONE open books_outbox row (the pass parked it again through postChit) - or, if classify answered none, the pass remembered that. Never two open rows.
 *   R3 a second pass changes nothing: no new row, no entry, tries as after R2.
 *   R4 a second restart, then one pass: the same figures (0 counted, 0 entries, at most one open row): losing `answered` costs one re-read, never a count.
 *   R5 the bill is never counted twice (one row of the count) and never posted twice (0 entries at every step).
 * If R2 fails with books_unposted 1, ACC-325 is real and the fix is in lib/books-reconcile / books-store (the closed row must count as an answer, or the pass must re-park).
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-outbox-closed-restart.realstack.cjs   (a SIT box other than sit-au; booked)
 * CARD      14-accounting/books-health-to-do-outbox
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const FROZEN_HOST = /^sit-au(\.|$)|^129\.225\.90\.80$/; /* sit-au is FROZEN: nothing runs against it */
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (parts && FROZEN_HOST.test(parts[2])) { console.error('REFUSED: sit-au is frozen; run on another box or the local stack'); process.exit(3); }
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'acc325_test_secret_at_least_32_chars_padding';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const RUN = 'ob' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Outbox ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });

/** a fresh reconcile module = a restarted process: answered empty, no by_shop, no pass; the clock is 10 minutes ahead so the bill is past the 120 s grace; ONLY this shop is walked */
function restarted(shop) {
  const file = require.resolve(path.join(API, 'lib', 'books-reconcile'));
  delete require.cache[file];
  const R = require(file);
  R.reset();
  const later = Date.now() + 10 * 60000;
  R._D.now = () => later;
  R._D.shops = async () => [shop];
  R._D.busy = () => false;
  return R;
}

async function main() {
  const BUYER = await business('b'), SELLER = await business('s');
  const shop = BUYER.id;
  await withEntity(shop, (c) => require(path.join(API, 'lib', 'country-setup.js')).save(c, shop, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, shop));
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const on = await (await fetch(base + '/api/books/enable', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(ownerOf(BUYER)) }, body: '{}' })).json();
    ok('setup: the buyer shop switches its ledger on (AU)', !!on && on.ok !== false, JSON.stringify(on));

    /* R0 the state ACC-325 saw: a received invoice, pending on the buyer's side, no entry, and its waiting row CLOSED with tries 1 */
    const chit = crypto.randomUUID();
    /* the shape the engine freezes for an AU bill (the same as acc-263-credit-refund.test.cjs:23, an offline file; no real-Postgres file carries an AU line with TaxAmt): the one head is the line's TaxAmt and
       _cb.scheme names it (books-hooks byRateOf :249, addLineToRow_ :224), so the lines add to 100.00 + 10.00 = 110.00 and carriedRoundOff (:1215) finds a gap of 0 */
    const invoice = { currency: 'AUD', _cb: { scheme: 'GST' }, DocDtls: { Typ: 'INV', No: 'ACC325-1', Dt: '2026-11-09' }, ValDtls: { TotInvVal: 110 }, ItemList: [{ PrdDesc: 'Goods', Qty: 1, UnitPrice: 100, GstRt: 10, AssAmt: 100, CgstAmt: 0, SgstAmt: 0, IgstAmt: 0, TaxAmt: 10, CesAmt: 0, TotItemVal: 110 }] };
    await withEntity(shop, async (c) => {
      await c.query("INSERT INTO chit_header (chit_id, entity_id, direction, sender_entity_id, sender_entity_bridge_id, sender_entity_display_name, purpose, business_json, summary_json) VALUES ($1, $2, 'received', $3, $4, $5, 'invoice', $6::jsonb, $7::jsonb)", [chit, shop, SELLER.id, SELLER.bridgeId, SELLER.name, JSON.stringify({ invoice_no: 'ACC325-1', invoice }), JSON.stringify({ money: { total: 110, currency: 'AUD' } })]);
      await c.query("INSERT INTO chit_detail (chit_id, entity_id, direction, total_value, currency_code) VALUES ($1, $2, 'received', 110, 'AUD')", [chit, shop]);
      await c.query("INSERT INTO chit_status (chit_id, entity_id, current_status) VALUES ($1, $2, 'pending')", [chit, shop]);
      await c.query("INSERT INTO books_outbox (entity_id, source_chit_id, source_ref, event, why, tries, done_at) VALUES ($1, $2, $3, $4::jsonb, $5, 1, now())", [shop, chit, 'chit:' + chit, JSON.stringify({ job: 'chit', chit_id: chit, waiting: 'acceptance', todo: 'accept' }), 'Waiting for you to confirm the goods were received (bill ACC325-1 from ' + SELLER.name + ')']); /* the sentence buyerGate writes (books-hooks :523-531, :535): the gate is reached because the bill adds up, a supplier is on the copy and the status is pending */
    });
    const facts = () => withEntity(shop, async (c) => ({
      entries: Number((await c.query("SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND (source_ref LIKE '%' || $2 || '%' OR source_chit_ids @> ARRAY[$2::uuid])", [shop, chit])).rows[0].n),
      open: Number((await c.query('SELECT count(*)::int AS n FROM books_outbox WHERE entity_id = $1 AND source_chit_id = $2 AND done_at IS NULL', [shop, chit])).rows[0].n),
      rows: Number((await c.query('SELECT count(*)::int AS n FROM books_outbox WHERE entity_id = $1 AND source_chit_id = $2', [shop, chit])).rows[0].n),
      tries: (await c.query('SELECT COALESCE(sum(tries), 0)::int AS n FROM books_outbox WHERE entity_id = $1 AND source_chit_id = $2', [shop, chit])).rows[0].n
    }));
    const s0 = await facts();
    ok('R0 the state: 0 entries, 0 open rows, 1 closed row (tries 1)', s0.entries === 0 && s0.open === 0 && s0.rows === 1 && s0.tries === 1, JSON.stringify(s0));

    /* R1 the same predicate /health uses, before any pass */
    let R = restarted(shop);
    const counted = await withEntity(shop, async (c) => R.unpostedOf(c, shop, await R._D.settingOf(c, shop)));
    ok('R1 before any pass the bill IS counted (the closed row hides nothing): 1', counted === 1, 'counted ' + counted);

    /* R2 one pass on a restarted process */
    const out1 = await R.tick();
    const h1 = R.health(), s1 = await facts();
    ok('R2 after one pass /health books_unposted 0 and oldest 0 s (the pass answered it)', h1.books_unposted === 0 && h1.books_unposted_oldest_s === 0, JSON.stringify([h1, out1]));
    ok('R2 the bill is not posted early (0 entries) and waits in exactly one way: at most ONE open row', s1.entries === 0 && s1.open <= 1, JSON.stringify([s1, out1]));
    ok('R2 the pass tried it once: queued + waiting + nothing = 1, posted 0', out1.posted === 0 && out1.queued + out1.waiting + out1.nothing === 1, JSON.stringify(out1));
    const waitWords = await withEntity(shop, async (c) => (await c.query('SELECT why FROM books_outbox WHERE entity_id = $1 AND source_chit_id = $2 AND done_at IS NULL', [shop, chit])).rows.map((x) => x.why));
    ok('R2 the rig is the real state: the bill waits for the goods (outcome queued, ONE open row that says so, so the rig did not drift to a none answer)', out1.queued === 1 && s1.open === 1 && waitWords.length === 1 && /confirm the goods were received/.test(waitWords[0]), JSON.stringify([out1, waitWords]));

    /* R3 a second pass in the same process changes nothing */
    const out2 = await R.tick();
    const s2 = await facts();
    ok('R3 a second pass changes nothing: same rows, same tries, 0 entries, still counted 0', s2.rows === s1.rows && s2.tries === s1.tries && s2.entries === 0 && R.health().books_unposted === 0, JSON.stringify([s1, s2, out2]));

    /* R4 a second restart, then one pass */
    R = restarted(shop);
    const out3 = await R.tick();
    const s3 = await facts(), h3 = R.health();
    ok('R4 after a second restart and one pass: counted 0, 0 entries, at most one open row, never two', h3.books_unposted === 0 && s3.entries === 0 && s3.open <= 1, JSON.stringify([h3, s3, out3]));
    ok('R5 never posted twice, never counted twice: 0 entries at the end, the count was 1 and became 0', s3.entries === 0 && counted === 1 && h3.books_unposted === 0, JSON.stringify([s3, counted, h3]));
    console.log('       note: the bill\'s waiting row after the passes: open ' + s3.open + ', all rows ' + s3.rows + ' (the closed one is kept as the trail)');
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
