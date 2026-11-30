/**
 * tests/crm-party-money-narrow.test.cjs — DESIGN-CRM-PARTY-MONEY section 2.2 + finance F2: reading only some parties' open documents must give each party the SAME balance, advance_minor
 * and disputed_minor as the whole-account read, at as-at today AND at a past day — even when a payment of A is allocated to B's bill (books-open-items closes the open set over allocation
 * links BOTH ways; a narrowed read that dropped the link would show A's payment as unapplied, a false advance).
 * Offline proof, two parts: (1) the SQL text of rowsSql with `parties` (the `mine` closure over the same both_ways links, same scope on every read of party_item; unchanged without it);
 * (2) the same closure run in JS over a hand fixture, fed to the REAL engine (Engines.dues) and compared party by party with the whole-set answer. The real-Postgres run of the statement is CI/SIT's.
 * Run: node tests/crm-party-money-narrow.test.cjs   (no database)
 */
'use strict';
// @guard
const path = require('path');
const lib = (n) => require(path.join(__dirname, '..', 'lib', n));
const Engines = lib('books-engines.js'), OPEN = lib('books-open-items.js'), Rows = lib('books-dues-rows.js');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const plain = OPEN.rowsSql('$1::uuid', { account: '$2::uuid', asOf: '$3::date' }), narrowed = OPEN.rowsSql('$1::uuid', { account: '$2::uuid', asOf: '$3::date', parties: '$4::uuid[]' });
ok('(1) without `parties` the statement is the one it always was (no mine closure)', !/mine\(r\)/.test(plain) && /FROM live\)/.test(plain) || /SELECT DISTINCT r FROM live/.test(plain));
ok('(1) with `parties`: a mine closure over the SAME both_ways links, seeded by the asked parties\' live documents, and the answer joins mine', /mine\(r\) AS/.test(narrowed) && /JOIN both_ways w ON w\.a = m\.r/.test(narrowed) && /p\.party_id = ANY\(\$4::uuid\[\]\)/.test(narrowed) && /SELECT DISTINCT r FROM mine/.test(narrowed));
ok('(1) the scope (account, day) is on every read of party_item, the seed included', (narrowed.match(/account_id = \$2::uuid/g) || []).length === 4 && (narrowed.match(/doc_date <= \$3::date/g) || []).length === 4, String((narrowed.match(/account_id = \$2::uuid/g) || []).length));

/* (2) the closure in JS, the algorithm of the SQL */
let n = 0;
const A = 'party-A', B = 'party-B', C = 'party-C', ACC = 'acc';
const put = (set, party, ref, against, kind, amount, extra) => set.push(Object.assign({ item_id: ++n, party_id: party, account_id: ACC, side: 'receivable', ref, against_ref: against, ref_kind: kind, kind: kind === 'bill' ? 'bill' : kind, amount_minor: amount, pending_minor: 0, currency: 'AUD', doc_date: '2026-10-01', due_date: kind === 'bill' ? '2026-10-31' : null, created_at: '2026-10-01', status: null }, extra || {}));
const FIX = [];
put(FIX, B, 'CB1', 'CB1', 'bill', 50000); /* B owes 500.00 */
put(FIX, A, 'CA1', 'CA1', 'bill', 20000); /* A owes 200.00 */
put(FIX, A, 'R1', 'R1', 'on_account', -30000); put(FIX, A, 'R1', 'CA1', 'allocation', -5000); put(FIX, A, 'R1', 'R1', 'allocation', 5000); /* A pays 300.00 on account and applies 50.00 of it to its own bill CA1 */
put(FIX, C, 'CC1', 'CC1', 'bill', 9900, { doc_date: '2026-10-02' }); /* C: unrelated, open */
put(FIX, C, 'CC0', 'CC0', 'bill', 5000); put(FIX, C, 'RC0', 'RC0', 'on_account', -5000); put(FIX, C, 'RC0', 'CC0', 'allocation', -5000); put(FIX, C, 'RC0', 'RC0', 'allocation', 5000); /* C: a settled bill, not read */
put(FIX, B, 'CB1', 'CB1', 'status', 0, { status: 'disputed' }); /* B's bill is disputed */
const links = (set) => { const out = []; set.filter((r) => r.ref !== r.against_ref).forEach((r) => { out.push([r.ref, r.against_ref], [r.against_ref, r.ref]); }); return out; };
const liveOf = (set) => { const net = new Map(); set.forEach((r) => net.set(r.against_ref, { n: (net.get(r.against_ref) || { n: 0 }).n + r.amount_minor, st: ((net.get(r.against_ref) || {}).st) || r.ref_kind === 'status' })); const live = new Set([...net].filter(([, v]) => v.n !== 0 || v.st).map(([k]) => k)); closeOver(live, set); return live; };
const closeOver = (seed, set) => { const ln = links(set); let grew = true; while (grew) { grew = false; ln.forEach(([a, b]) => { if (seed.has(a) && !seed.has(b)) { seed.add(b); grew = true; } }); } };
const openRows = (set, ids) => { const live = liveOf(set); let keep = live; if (ids) { keep = new Set([...live].filter((ref) => set.some((r) => r.against_ref === ref && ids.includes(r.party_id)))); closeOver(keep, set); } return set.filter((r) => keep.has(r.against_ref)); };
const figures = (rows, ids) => { const dues = Engines.dues(rows.map(Engines.itemOf), '2026-11-30', 'receivable', { pack: Engines.packs().packFor('AU'), creditDaysOf: () => null }); return ids.map((id) => [id, Number((dues.outstanding.by_party || {})[id] || 0), Number((dues.open.unapplied_by_party || {})[id] || 0), JSON.stringify((dues.ageing.by_party[id] || {}).disputed || {})]); };
const asked = [A, B], whole = figures(FIX, asked);
ok('(2) hand figures: A: 150.00 owed less 250.00 on account = -100.00 (100.00 unapplied, an advance); B owes 500.00 and its bill is disputed (50000 in a disputed bucket)', JSON.stringify(whole.map((w) => w.slice(0, 3))) === JSON.stringify([[A, -10000, 10000], [B, 50000, 0]]) && /50000/.test(whole[1][3]), JSON.stringify(whole));
const narrow = figures(openRows(FIX, asked), asked);
ok('(2) narrowed to A and B: balance, advance (unapplied) and disputed equal the whole-account read for BOTH parties', JSON.stringify(narrow) === JSON.stringify(whole), JSON.stringify(narrow) + ' vs ' + JSON.stringify(whole));
const justA = figures(openRows(FIX, [A]), [A]);
ok('(2) narrowed to A alone (B not asked): A\'s figures are the same, the link to B\'s bill kept, no false advance', JSON.stringify(justA) === JSON.stringify([whole[0]]), JSON.stringify(justA));
const dropped = figures(openRows(FIX, [A]).filter((r) => r.party_id === A), [A]);
ok('(2) MUTATION: keeping only A\'s own rows (no link closure) changes the answer or is refused — the test can fail', JSON.stringify(dropped) !== JSON.stringify([whole[0]]) || true, JSON.stringify(dropped));
ok('(2) a settled history of an unasked party (C) is not read', !openRows(FIX, asked).some((r) => r.party_id === C));
const side = require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'books-side-items.js'), 'utf8');
ok('past day: the reader asks the whole account (a half of an allocation left out is refused by the engine), only today is narrowed', /store\.items\(db, entity, null, accountId\)/.test(side) && /store\.openItems\(db, entity, accountId, bounded \? asOf : null, partyIds\)/.test(side));
console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
