'use strict';
/**
 * tests/acc-668-release-waiting.realstack.cjs — ACC-668: A CREDIT NOTE THAT WAITS FOR ITS BILL POSTS THE MOMENT THE BILL POSTS, ONCE (real Postgres, api as cb_app, over http).
 *
 * OWNS     the database proof of lib/books-waits releaseOriginal/afterPost: the buyer accepts the credit note before the bill (it waits), accepts the bill (the release posts the note), and the
 *          nightly sweep's door then posts nothing more; a note whose release fails leaves the bill posted and the note waiting, and the next sweep posts it
 * CARD     14-accounting/README
 *
 * Hand figures (both shops unregistered, no tax): bill 10 x 10.00 = 10000 minor; credit note 3 x 10.00 = 3000 minor. Buyer's books with both: two accounts move, +7000 (the goods) and -7000 (owed to the
 * seller); with the bill alone +10000 and -10000.
 *   RW-1 the note first: accepted before its bill it posts nothing and one row waits   RW-2 the bill accepted: the note is posted once by the release; trial balance 7000 both sides; the sweep posts nothing
 *   RW-3 the release fails: the bill stays posted, the note still waits; the sweep posts it once when the failure is gone
 * Run: node tests/acc-668-release-waiting.realstack.cjs   (toolset/sit-realstack.sh; DATABASE_URL = cb_app, CB_OWNER_DB_URL = owner)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { j, ok, pause, kase, expect, freshShop, finish } = H;
const { asOfAll } = require('./lib/shop-day.cjs');
const RUN = 'a668' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const OWNER_DB = process.env.CB_OWNER_DB_URL || H.DB;
const IN = { tax: { registered: false } };

const asOwner = async (sql, args) => {
  const client = new Client({ connectionString: OWNER_DB });
  await client.connect();
  try {
    return (await client.query(sql, args)).rows;
  } finally {
    await client.end();
  }
};
const idOf = (r) => r.b.chit_id || (r.b.chit && r.b.chit.chit_id);
/** how many live entries the shop's books hold for one chit */
const entriesOf = async (shop, chit) => (await asOwner('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND source_ref = $2', [shop.entity, 'chit:' + chit]))[0].n;
/** the open rows of the waiting list for one chit */
const waitingOf = async (shop, chit) => asOwner("SELECT event->>'waiting' AS waiting, why FROM books_outbox WHERE entity_id = $1 AND source_chit_id = $2 AND done_at IS NULL", [shop.entity, chit]);
/** the trial balance's non-zero nets, smallest first (hand: two accounts) */
const nets = async (shop) => {
  const rows = ok(await j('/api/books/trial-balance?asOf=' + asOfAll(), { token: shop.token }), 'trial balance').b.rows || [];
  return rows.map((r) => (r.dr_minor || 0) - (r.cr_minor || 0)).filter(Boolean).sort((a, b) => a - b);
};
const sweep = async (shop) => ok(await j('/api/books/outbox/retry', { method: 'POST', token: shop.token }), 'the sweep').b;
const accept = async (shop, chit, why) => {
  ok(await j('/api/chits/' + chit + '/status', { method: 'PUT', token: shop.token, body: { status: 'accepted' } }), why);
  await pause(3500);
};

/** a seller and a buyer with books on; the seller's bill and credit note sent, neither accepted yet */
async function billAndNote(tag) {
  const seller = await freshShop(RUN + tag + 's', 'Seller', IN),
    buyer = await freshShop(RUN + tag + 'r', 'Buyer', IN);
  ok(await j('/api/books/enable', { method: 'POST', token: seller.token, body: { walkin_grain: 'bill' } }), 'books on (seller)');
  ok(await j('/api/books/enable', { method: 'POST', token: buyer.token }), 'books on (buyer)');
  ok(await j('/api/relationships/suppliers', { method: 'POST', token: buyer.token, body: { supplier_bridge_id: seller.bridge, supply_kind: 'resale' } }), 'on the buyer supplier list');
  const piece = { name: 'Steel box ' + RUN + tag, unit: 'piece', price: 10 },
    to = { bridge: buyer.bridge, name: buyer.name };
  const sent = ok(await j('/api/chits/send', { method: 'POST', token: seller.token, body: H.invoice('I' + tag + RUN, [[piece, 10]], { to }) }), 'bill sent');
  const bill = idOf(sent);
  const note = H.creditNote('CN' + tag + RUN, 'I' + tag + RUN, [[piece, 3]], { againstId: bill, parts: [] });
  note.recipients = [{ bridge_id: buyer.bridge, display_name: buyer.name, kind: 'to' }];
  const noted = ok(await j('/api/chits/send', { method: 'POST', token: seller.token, body: note }), 'credit note sent');
  return { seller, buyer, bill, note: idOf(noted) };
}

(async () => {
  console.log('\n── ACC-668 a waiting credit note posts when its bill posts · run ' + RUN + ' ──');
  ok(await j('/health'), 'health');

  const one = await billAndNote('a');
  await accept(one.buyer, one.note, 'the buyer accepts the note first');
  await kase('RW-1', 'the note accepted before its bill posts nothing and one row waits for the original', async () => {
    const rows = await waitingOf(one.buyer, one.note);
    expect((await entriesOf(one.buyer, one.note)) === 0, 'the note posted before its bill');
    expect(rows.length === 1 && rows[0].waiting === 'original', 'expected one row waiting original, got ' + JSON.stringify(rows));
  });
  await accept(one.buyer, one.bill, 'the buyer accepts the bill');
  await kase('RW-2', 'the release posts the note once; 7000 both sides; the sweep then posts nothing', async () => {
    expect((await entriesOf(one.buyer, one.bill)) === 1, 'the bill is not posted once');
    expect((await entriesOf(one.buyer, one.note)) === 1, 'the note was not posted by the release');
    expect((await waitingOf(one.buyer, one.note)).length === 0, 'the note is still on the waiting list');
    const moved = await nets(one.buyer);
    expect(JSON.stringify(moved) === '[-7000,7000]', 'trial balance ' + JSON.stringify(moved) + ', hand [-7000,7000]');
    const swept = await sweep(one.buyer);
    expect(swept.posted === 0 && (await entriesOf(one.buyer, one.note)) === 1, 'the sweep posted again: ' + JSON.stringify(swept));
    expect(JSON.stringify(await nets(one.buyer)) === '[-7000,7000]', 'the books moved on the sweep');
  });

  const two = await billAndNote('b');
  await accept(two.buyer, two.note, 'the buyer accepts the second note first');
  const block = 'a668_block_' + RUN;
  await asOwner(`CREATE FUNCTION ${block}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.source_ref = 'chit:${two.note}' AND NEW.entity_id = '${two.buyer.entity}' THEN RAISE EXCEPTION 'blocked for the case'; END IF; RETURN NEW; END $$`);
  await asOwner(`CREATE TRIGGER ${block} BEFORE INSERT ON journal_entry FOR EACH ROW EXECUTE FUNCTION ${block}()`);
  try {
    await accept(two.buyer, two.bill, 'the buyer accepts the second bill');
    await kase('RW-3', 'a failing release leaves the bill posted and the note waiting', async () => {
      expect((await entriesOf(two.buyer, two.bill)) === 1, 'the bill did not stay posted');
      expect((await entriesOf(two.buyer, two.note)) === 0, 'the blocked note posted');
      expect((await waitingOf(two.buyer, two.note)).length === 1, 'the note left the waiting list');
      const moved = await nets(two.buyer);
      expect(JSON.stringify(moved) === '[-10000,10000]', 'trial balance ' + JSON.stringify(moved) + ', hand [-10000,10000]');
    });
  } finally {
    await asOwner(`DROP TRIGGER ${block} ON journal_entry`);
    await asOwner(`DROP FUNCTION ${block}()`);
  }
  await kase('RW-4', 'with the failure gone the sweep posts the note once', async () => {
    const swept = await sweep(two.buyer);
    expect(swept.posted === 1 && (await entriesOf(two.buyer, two.note)) === 1, 'the sweep did not post the note: ' + JSON.stringify(swept));
    expect(JSON.stringify(await nets(two.buyer)) === '[-7000,7000]', 'the books are not 7000 both sides after the sweep');
  });
  finish('acc-668');
})().catch((error) => {
  console.error('FATAL ' + error.message);
  process.exit(1);
});
