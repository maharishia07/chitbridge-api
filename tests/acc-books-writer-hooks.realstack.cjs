'use strict';
/**
 * tests/acc-books-writer-hooks.realstack.cjs — the books writer's two hooks on REAL Postgres.
 * HAND: a door's `after` runs once in the post's own transaction; when it throws there is no entry. A door's `before` may not replace the
 * writer's own check before the write (a refund). With no hooks the post is as before: one entry.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/acc-books-writer-hooks.realstack.cjs   (a named SIT box)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const Books = require('../lib/books');
const Guard = require('../lib/books-event-guard');

const RUN = 'wh' + (Date.now() % 1e9).toString(36).padStart(6, '0');
let serial = 0;
const sale = () => {
  serial += 1;
  return { type: 'sale_bill', ref: RUN + serial, date: '2026-12-01', currency: 'AUD', party: null, source_chit_id: '00000000-0000-4000-8000-' + String(Date.now() % 1e11 + serial).padStart(12, '0'), by_rate: [{ rate: 10, taxable: 200, gst: 20 }], paid: { cash: 220 }, round_off: 0, source_ref: 'chit:' + RUN + ':' + serial };
};
const thrown = async (work) => {
  try {
    await work();
    return '';
  } catch (failure) {
    return String(failure.message);
  }
};

(async () => {
  console.log('\n══ the books writer hooks · real Postgres · ' + RUN + ' ══\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN, 'Hooks Shop', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'accrual', period: 'quarterly' } });
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    const entries = async () => Number((await pg.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [shop.entity])).rows[0].n);

    await kase('WH-1', 'no hooks: one post, one entry', async () => {
      const before = await entries();
      const done = await Books.postEntry(null, shop.entity, sale());
      expect(done && done.ok && (await entries()) === before + 1, 'post ' + JSON.stringify(done).slice(0, 300));
      return done.entry_no;
    });
    await kase('WH-2', 'after runs once with what was written; the entry stands', async () => {
      const before = await entries(), seen = [];
      const done = await Books.postEntry(null, shop.entity, sale(), { after: async (handle, written) => seen.push(written.entry_id) });
      expect(seen.length === 1 && seen[0] === done.entry_id && (await entries()) === before + 1, 'seen ' + JSON.stringify(seen));
      return done.entry_no;
    });
    await kase('WH-3', 'after throws: the post fails and there is no entry', async () => {
      const before = await entries();
      const why = await thrown(() => Books.postEntry(null, shop.entity, sale(), { after: async () => { throw new Error('the record could not be kept'); } }));
      expect(why === 'the record could not be kept', 'thrown: ' + why);
      expect((await entries()) === before, 'entries ' + (await entries()) + ' was ' + before);
      return 'no entry';
    });
    await kase('WH-4', 'a door before beside a refund check throws; nothing is posted', async () => {
      const before = await entries();
      const why = await thrown(() => Guard.posted(shop.entity, { kind: 'journal', refund_of: '00000000-0000-4000-8000-000000000009', ev: Object.assign(sale(), { by: shop.entity }) }, { before: async () => {} }));
      expect(/would replace/.test(why), 'thrown: ' + why);
      expect((await entries()) === before, 'entries moved');
      return why.slice(0, 80);
    });
    await kase('WH-5', 'a door after through posted() runs; a door before with no other check runs', async () => {
      const seen = [];
      const done = await Guard.posted(shop.entity, { kind: 'journal', ev: sale() }, { before: async () => seen.push('before'), after: async () => seen.push('after') });
      expect(done.ok && seen.join() === 'before,after', 'seen ' + seen.join() + ' ' + JSON.stringify(done).slice(0, 200));
      return seen.join();
    });
  } finally {
    await pg.end();
  }
  finish();
})();
