/**
 * tests/books-missed-years.test.cjs — "Post missed years" (REQ-DEPRECIATION-METHOD rule 16, the owner 3 Dec 2026): ONE explicit action per asset, previewed, oldest year first, diminishing value chained.
 * Hand figures (AUD, AU company, class "office", cost 10,000.00 = 1000000 minor, life 5 years, put to use 1 Jul 2024; today 1 Feb 2027, so 2024-25 and 2025-26 are missed and 2026-27 is the current year):
 *   · prime cost:          2,000.00 + 2,000.00 = 4,000.00        (200000 + 200000 = 400000)
 *   · diminishing value:   year 1 40% of 10,000.00 = 4,000.00; year 2 40% of the 6,000.00 left = 2,400.00; total 6,400.00 (400000 + 240000 = 640000), closing 3,600.00
 * Rules, each both ways: the preview posts nothing · posting needs EXACTLY the previewed years · each year is its own entry with its own ref · a year already posted is skipped (never twice)
 * · no method chosen refuses · a gap BETWEEN two posted years refuses · nothing missed says so · the register is moved by addMissedDepreciation only (never the current year's count).
 */
// @guard
'use strict';
const books = require('../lib/books');
const Assets = require('../lib/books-assets');
const store = require('../lib/books-store');
const Missed = require('../lib/books-missed-years');
const Cash = require('../lib/books-cashflow');
const Period = require('../lib/books-period');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = { country: 'AU' }, ENTITY = 'E1', ASSET = 'A1';
const asset = { asset_id: ASSET, name: 'Desk', asset_class: 'office', cost_minor: 1000000, currency: 'AUD', put_to_use: '2024-07-01', accumulated_minor: 0, disposed_on: null };
let events = [], moved = [], log = [], method = 'prime_cost', already = [];
const realDate = books.postingDateFor, realEntries = store.entriesBySourceBase;
books.postingDateFor = async () => ({ date: '2027-02-01' });
store.entriesBySourceBase = async () => already;
const deps = {
  withEntity: (entity, fn) => fn({ query: async () => ({ rows: [] }) }),
  postOwn: async (handle, entity, event) => { events.push(event); return { ok: true, entry_no: 'JV/' + events.length }; },
  basisFor: () => ({ basis: 'company' }),
  today: () => '2027-02-01',
  refuse: Period.refuse,
  toRupees: (minor) => Cash.fromMinor(minor, 'AUD'),
  toMinor: (amount) => Cash.toMinor(amount, 'AUD')
};
const reset = (chosen, lines, taken) => { events = []; moved = []; log = lines || []; method = chosen; already = taken || []; };
Assets.use({
  exists: async () => true,
  get: async (h, e, id) => (id === ASSET ? Object.assign({}, asset) : null),
  methods: async () => new Map(method ? [[ASSET, method]] : []),
  depLog: async () => log,
  addMissedDepreciation: async (h, e, id, minor, fy, ref) => { moved.push({ id, minor, fy, ref }); }
});
const run = async (fn) => { try { return { done: await fn() }; } catch (err) { return { err }; } };

(async () => {
  try {
    reset('prime_cost');
    const prime = (await run(() => Missed.preview(ENTITY, SHOP, ASSET, deps))).done;
    ok('prime cost: 2024-25 and 2025-26 at 2,000.00 each, 4,000.00 in all, from the first open day', prime && prime.years.map((line) => line.fy + ':' + line.charge_minor).join() === '2024-25:200000,2025-26:200000' && prime.total_minor === 400000 && prime.dated === '2027-02-01', JSON.stringify(prime));
    ok('the preview posts nothing and touches no register row', events.length === 0 && moved.length === 0);
    reset('diminishing_value');
    const dim = (await run(() => Missed.preview(ENTITY, SHOP, ASSET, deps))).done;
    ok('diminishing value is CHAINED: 4,000.00 then 40% of the 6,000.00 left = 2,400.00; closing 3,600.00', dim && dim.years.map((line) => line.charge_minor).join() === '400000,240000' && dim.years[1].opening_wdv_minor === 600000 && dim.years[1].closing_wdv_minor === 360000 && dim.total_minor === 640000, JSON.stringify(dim));
    reset('prime_cost');
    const wrong = await run(() => Missed.post(ENTITY, SHOP, ASSET, { years: ['2025-26'] }, 'by', deps));
    ok('posting needs EXACTLY the previewed years: a shorter list is refused and nothing is posted', wrong.err && wrong.err.refused === true && /2024-25, 2025-26/.test(wrong.err.message) && events.length === 0 && moved.length === 0, wrong.err && wrong.err.message);
    const none = await run(() => Missed.post(ENTITY, SHOP, ASSET, {}, 'by', deps));
    ok('posting with no list at all is refused too: nothing posts without the preview', none.err && none.err.refused === true && events.length === 0);
    const posted = (await run(() => Missed.post(ENTITY, SHOP, ASSET, { years: ['2024-25', '2025-26'] }, 'by', deps))).done;
    ok('the previewed years post as TWO entries, oldest first, each its own ref, dated in the first open day', posted && events.length === 2 && events[0].source_ref === 'depreciation:2024-25:missed:A1' && events[1].source_ref === 'depreciation:2025-26:missed:A1' && events.every((event) => event.date === '2027-02-01' && event.type === 'depreciation'), JSON.stringify(events));
    ok('each charge reaches the register through addMissedDepreciation only (200000 for 2024-25 then 200000 for 2025-26)', moved.length === 2 && moved[0].fy === '2024-25' && moved[0].minor === 200000 && moved[1].fy === '2025-26' && moved[1].minor === 200000, JSON.stringify(moved));
    reset('prime_cost', [], [{ entry_id: 'X', reversed: false }]);
    const twice = (await run(() => Missed.post(ENTITY, SHOP, ASSET, { years: ['2024-25', '2025-26'] }, 'by', deps))).done;
    ok('a year whose entry already exists is skipped, never posted twice', twice && twice.years.every((line) => line.skipped === 'already posted') && events.length === 0 && moved.length === 0, JSON.stringify(twice));
    reset(null);
    const unchosen = await run(() => Missed.preview(ENTITY, SHOP, ASSET, deps));
    ok('no method chosen: refused in words, nothing worked', unchosen.err && unchosen.err.refused === true && /Choose how/.test(unchosen.err.message), unchosen.err && unchosen.err.message);
    reset('prime_cost', [{ ref: 'depreciation:2025-26', fy: '2025-26', minor: 200000 }]);
    const gap = await run(() => Missed.preview(ENTITY, SHOP, ASSET, deps));
    ok('a year with none BETWEEN posted years (2024-25 missing, 2025-26 posted) is refused for the accountant', gap.err && gap.err.refused === true && /between two years/.test(gap.err.message), gap.err && gap.err.message);
    reset('prime_cost', [{ ref: 'depreciation:2024-25', fy: '2024-25', minor: 200000 }, { ref: 'depreciation:2025-26', fy: '2025-26', minor: 200000 }]);
    const complete = (await run(() => Missed.post(ENTITY, SHOP, ASSET, { years: [] }, 'by', deps))).done;
    ok('nothing missed: it says so and posts nothing', complete && complete.nothing_to_post === true && events.length === 0);
  } finally { books.postingDateFor = realDate; store.entriesBySourceBase = realEntries; Assets.use(null); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
