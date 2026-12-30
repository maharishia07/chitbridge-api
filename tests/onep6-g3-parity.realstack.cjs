'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day (tzsweep) */
/**
 * tests/onep6-g3-parity.realstack.cjs — ONEP-6 G3 (the parity test), PR 1 of the ONEP landing order (critic PM/critic/ONEP-1-6-CRITIC-2026-11-28.md, table row 1, findings 1, 3, 6).
 * TEST ONLY: nothing visible. It is the measuring stick every later ONEP PR is judged by. A real Postgres (cb_app, RLS on), the REAL sign-in: signed tokens through middleware/auth, the real grant front (middleware/books-grant),
 * the real routes/books.js, so the real seat path runs (seatOf, mayReadMoney, the cuts) — nothing is hand-built (the STRICT test of tests/onerule-practice-page.realstack.cjs builds req and seat by hand; critic finding 3).
 * For EVERY route of GRANT_READS and ADVISER_EXTRA_READS (read from middleware/books-grant, so a new route is measured the day it is listed), the SAME query is asked as three seats:
 *   OWNER (the entity's own token) · ADVISER (a firm person, X-Books-For + X-Books-Role adviser) · AUDITOR (a firm person, X-Books-For + role auditor), for three shops: AU (AUD), AE (AED), IN (INR).
 *   The firm is AU / AUD, so the AE and IN shops have a currency DIFFERENT from the caller's: a reader that takes the caller's req.books (finding 3) shows up as AUD figures on an AED or INR shop.
 * PASS TEST (per route, seat, country), after the declared cuts (VOLATILE keys below; DECLARED_CUTS per seat and route, empty today):
 *   1 the status equals the owner's (an AUDITOR on an ADVISER_EXTRA_READS route must be 403: the route is held back from him; a 200 there is MORE).   2 the body equals the owner's.
 *   3 a seat that shows MORE than the owner (a key the owner's answer has not, or a value where the owner has none) fails.   4 a 200 with no rows where the owner has rows fails ("200-empty").
 *   5 every `currency` the seat's answer names is the SHOP's, never the caller's.
 * KNOWN FAILURES (the ratchet): a route that fails parity on develop today is NOT fixed here; it is listed in KNOWN with the critic finding number. The run is green with the list; each later ONEP PR deletes the lines it heals:
 *   a listed pair that now passes FAILS the run ("healed: delete the line"), and the list may not grow (KNOWN_CEILING falls, never rises). A failure NOT in the list fails the run.
 * RICH SEED (follow-up, coordinator 28 Nov): every shop also holds a customer and a supplier, a sales bill in a month that is then locked, an open sales bill and a supplier bill with due dates, a part payment,
 * a cheque held, a debit note, terms, a recurring entry, an asset, a loan, a signed bank statement, a month pack and an opening entry, made through the books' own doors (lib/books.postEntry as books-mis.realstack does, and the
 * owner's routes): no new seeder. The run PRINTS rows per route and shop and FAILS a route whose owner answer holds no rows in any shop unless EMPTY_OK names it with a reason and an owner (a ratchet: it may only shrink).
 * HAND-COMPUTED  each shop holds ONE posted journal: cash Dr 10000 / sales Cr 10000 (the owner accepts what the firm prepared), so the owner's Day book has 1 entry and the Trial balance 20000 of debits = credits.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/onep6-g3-parity.realstack.cjs   (CI: the integration job; set G3_REPORT=1 to print every difference and exit 0)
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'onep6_g3_parity_secret_at_least_32_chars_padding';
const path = require('path');
const express = require('express');
const jsonWebToken = require('jsonwebtoken');
const API = path.join(__dirname, '..');
const net = require(path.join(API, 'src', 'services', 'network'));
const { query, withEntity } = require(path.join(API, 'db'));
const { GRANT_READS, ADVISER_EXTRA_READS } = require(path.join(API, 'middleware', 'books-grant.js'));

const REPORT = process.env.G3_REPORT === '1';
const RUN = 'g3p' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const madeIdentities = [];
const FIRM = { country: 'AU', currency: 'AUD' };
const SHOPS = [
  { code: 'AU', country: 'AU', currency: 'AUD', setup: { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } } },
  { code: 'AE', country: 'AE', currency: 'AED', setup: { country: 'AE', particulars: { period: '4' }, currency: 'AED', fy_start_month: 1, timezone: 'Asia/Dubai', tax: { registered: false } } },
  { code: 'IN', country: 'IN', currency: 'INR', setup: { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, tax: { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular' }, source: { tax: 'typed' } } }
];
const SEATS = ['adviser', 'auditor'];
const NO_ROW = '00000000-0000-4000-8000-000000000000'; /* a path id that names no row: every seat must be answered the same way the owner is */
/** keys that differ run to run, removed from every answer before it is compared */
const VOLATILE = /(^|_)at$|^request_id$|^generated$|^took_ms$/;
/** DECLARED CUTS: keys a seat is meant to see less of, removed from BOTH sides before the compare: DECLARED_CUTS[seat][route] = ['key', ...]. Empty on purpose: a cut is declared by the PR that makes it (ONEP-4). */
const MAY = ['may']; /* the seat's OWN permission words (what it may write, with the reason when it may not): the seat's verdict, not the owner's data; its one home is ONEP-5 / critic F2 (seat-abilities.seatOf), until then each route declares it here */
const SEAT_VERDICTS = {
  '/bank/statement-files': MAY, '/events': MAY, '/fx-rates': MAY, '/cheques': ['remind'], '/terms': ['may_set', 'why_not'], '/periods': ['lock', 'reopen'],
  '/period-end': ['may', 'why', 'blocked_why'] /* the lock step: whether THIS seat may lock, and the reason when it may not; every other field is compared */
};
/* Risk is for the owner and the shop's own accountant with cost rights, so /overview says may_read_risk false to both seats; follow-up (last contact, promise, next step) is the shop's own, never a firm's or the auditor's.
 * Each is cut from the compare AND asserted by value in SEAT_SAYS below. */
const FOLLOW_UP = ['last_contact', 'promise', 'next_step'];
/* what a person may DO is said per person (8f920baaf): rename a ledger, correct an entry, clear a Suspense item. Owner true, adviser and auditor false, asserted in SEAT_SAYS. */
const RULED = { '/overview': ['may_read_risk'], '/dues': FOLLOW_UP, '/accounts': ['can_rename'], '/daybook': ['can_correct'], '/ledger/:account': ['can_correct'], '/suspense/items': ['may_clear'] };
const ownerOnly = (key) => (owner, seat) => [[key + ' is true for the owner, false for the seat', owner.body[key] === true && seat.body[key] === false]];
const DECLARED_CUTS = {
  adviser: Object.assign({}, SEAT_VERDICTS, RULED),
  auditor: Object.assign({}, SEAT_VERDICTS, RULED, { '/daybook': ['can_correct', 'mark_actions'], '/ledger/:account': ['can_correct', 'mark_actions'] }) /* the auditor MAY mark an entry, the owner may not: the marks bar is the seat's own tool (critic F5) */
};
/** what a declared cut must be, asked of the route itself: → [what, is it so] for the owner's answer and one seat's */
const SEAT_SAYS = {
  '/overview': { query: '', says: (owner, seat) => [['may_read_risk is true for the owner, false for the seat', owner.body.may_read_risk === true && seat.body.may_read_risk === false], ['no follow-up key', noFollowUp(seat)]] },
  /* the list the seats can open: they answer 200 with the parties, and not one follow-up key */
  '/dues': {
    query: '?list=1&side=customer',
    says: (owner, seat) => {
      const told = (res) => (res.body.parties || []).filter((party) => FOLLOW_UP.some((key) => key in party)).length;
      return [['the owner is told contact, promise and next step, the seat no such key', told(owner) > 0 && seat.status === 200 && (seat.body.parties || []).length > 0 && told(seat) === 0]];
    }
  },
  /* finance=1 is the collections view: the seats are refused it outright, so nothing is sent */
  '/dues?list=1&finance=1&side=customer': { query: '', says: (owner, seat) => [['the owner has it, the seat is refused with no row and no follow-up key', owner.status === 200 && seat.status === 403 && noFollowUp(seat) && !seat.body.parties]] },
  '/dues/ids': { query: '?list=1&side=customer', says: (owner, seat) => [['no follow-up key', noFollowUp(seat)]] },
  '/todo': { query: '', says: (owner, seat) => [['no follow-up key', noFollowUp(seat)]] },
  '/risk': { query: '', says: (owner, seat) => [['no follow-up key', noFollowUp(seat)]] },
  '/accounts': { query: '', says: ownerOnly('can_rename') },
  '/daybook': { query: '', says: ownerOnly('can_correct') },
  '/suspense/items': { query: '', says: (owner, seat, who) => [['may_clear is true for the owner and the adviser, false for the auditor', owner.body.may_clear === true && seat.body.may_clear === (who === 'adviser')]] }
};
/** not one of the follow-up keys anywhere in the answer, however deep */
const noFollowUp = (res) => FOLLOW_UP.every((key) => !JSON.stringify(res.body || {}).includes('"' + key + '":'));
/**
 * KNOWN FAILURES, each with its critic finding (PM/critic/ONEP-1-6-CRITIC-2026-11-28.md). Key: '<route>|<seat>' (every country) or '<route>|<seat>|<AU|AE|IN>'. The list may only shrink.
 */
const KNOWN = {};
/**
 * ROUTES WHOSE OWNER ANSWER STAYS EMPTY after the rich seed, each with why and who owns the seed. A route listed here that now holds rows in a shop FAILS ("delete the line"). The list may only shrink.
 */
const EMPTY_OK = {
  '/gst/lodged': 'needs a PRIOR financial year closed with returns declared lodged; a throwaway shop has one year of books. Seed: a bill in last year, then POST /year/:fy/close {returns_lodged:true}. Owner: cb-accounting'
};
const EMPTY_CEILING = 1;
/** the query a route needs to answer at all (the same for every seat); a function of the shop's seed */
const QUERY = {
  '/bank/log': (s) => '?account=' + encodeURIComponent(s.bank) + '&from=' + s.from + '&to=' + s.to,
  '/daybook': (s) => '?from=' + s.from + '&to=' + s.to,
  '/ledger/:account': (s) => '?from=' + s.from + '&to=' + s.to,
  '/pl': (s) => '?from=' + s.from + '&to=' + s.to,
  '/attention': (s) => '?from=' + s.from + '&to=' + s.today,
  '/depreciation/schedule': (s) => '?fy=' + encodeURIComponent(s.fy || '') + '&through=' + s.today
};
/** routes whose answer is ONE object (no list): their rows are the non-empty figures it holds */
const SCALAR = new Set(['/status', '/health', '/attention']);
const KNOWN_CEILING = 0;

/** the detector tested on itself (a parity test that cannot see MORE, an empty 200 or the caller's currency would be green for ever): synthetic answers, each must be caught, one equal pair must not */
function selfCheck() {
  const shop = { code: 'IN', currency: 'INR' };
  const own = { status: 200, body: { rows: [{ a: 1 }], currency: 'INR' } };
  const seen = (route, seat, res) => compare({ pattern: route, adviserOnly: false }, seat, shop, own, res).kinds;
  const caught = [
    ['equal answers pass', seen('/pl', 'adviser', { status: 200, body: { rows: [{ a: 1 }], currency: 'INR', generated_at: 'x' } }).length === 0],
    ['a seat showing MORE fails', seen('/pl', 'adviser', { status: 200, body: { rows: [{ a: 1 }], currency: 'INR', secret: 1 } }).includes('more')],
    ['a 200 with no rows where the owner has rows fails', seen('/pl', 'adviser', { status: 200, body: { rows: [], currency: 'INR' } }).includes('empty200')],
    ['the caller currency on the shop fails', seen('/pl', 'adviser', { status: 200, body: { rows: [{ a: 1 }], currency: 'AUD' } }).includes('currency')],
    ['a different status fails', seen('/pl', 'adviser', { status: 403, body: { code: 'X' } }).includes('status')],
    ['an auditor answered 200 on an adviser-only route fails', compare({ pattern: '/todo', adviserOnly: true }, 'auditor', shop, own, { status: 200, body: {} }).kinds.includes('more')]
  ];
  for (const [what, cond] of caught) tally('self-check: ' + what, cond);
}

const code = (r) => r.body && r.body.code;
let pass = 0, fail = 0, known = 0, healed = 0;
const lines = [];
const withRows = new Set(); /* the routes on which the owner's answer held rows in at least one shop: only there can a 200-empty be seen */
const note = (s) => { lines.push(s); console.log(s); };
const tokenFor = (claims) => jsonWebToken.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

async function business(tag, spec) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', $3, $4, $5) RETURNING identity_id, display_name`,
    [bridgeId, 'G3 ' + tag + ' ' + RUN, spec.country, spec.currency, bridgeId.toLowerCase()]);
  madeIdentities.push(identity.identity_id);
  const biz = { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
  biz.token = tokenFor({ identity_id: biz.id, identity_type: 'entity', bridge_id: bridgeId, display_name: biz.name });
  return biz;
}
async function join(parent, member) {
  const asked = await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node);
  await net.approve({ edgeId: asked.id }, member.node);
}
/** a person of the firm: the adviser seat (editor, acts) or the auditor seat (commenter, whole shop, costs shared) */
async function person(biz, tag, kind) {
  const bridge = biz.bridgeId + tag;
  const cols = kind === 'auditor'
    ? ['commenter', "'act'"] : ['editor', "'act'"];
  const { rows: [row] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, $6, $7, $4, $5, true, true, ${cols[1]}) RETURNING identity_id, display_name`,
    [bridge, 'Person ' + tag + ' ' + RUN, biz.id, bridge.toLowerCase(), cols[0], FIRM.country, FIRM.currency]);
  madeIdentities.push(row.identity_id);
  return { id: row.identity_id, token: tokenFor({ identity_id: row.identity_id, identity_type: 'actor', bridge_id: biz.bridgeId, display_name: row.display_name, parent_entity_id: biz.id }) };
}

let base = '';
async function call(token, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  if (o.member) headers['x-books-for'] = o.member;
  if (o.role) headers['x-books-role'] = o.role;
  if (/\/accept$/.test(route) || (method === 'POST' && /\/payments$/.test(route))) headers['idempotency-key'] = 'g3p-' + Math.random().toString(36).slice(2) + Date.now();
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}

/* ── the compare ── */
const volatileFree = (value, cuts) => {
  if (Array.isArray(value)) return value.map((x) => volatileFree(x, cuts));
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) if (!VOLATILE.test(key) && !cuts.includes(key)) out[key] = volatileFree(value[key], cuts);
    return out;
  }
  return value;
};
/** every leaf of an answer as 'path' → JSON of the leaf; an array is walked by index */
function leaves(value, at, into) {
  if (Array.isArray(value)) { if (!value.length) into[at + '[]'] = 'empty'; value.forEach((x, i) => leaves(x, at + '[' + i + ']', into)); } else if (value && typeof value === 'object') { const keys = Object.keys(value); if (!keys.length) into[at + '{}'] = 'empty'; keys.forEach((k) => leaves(value[k], at + '.' + k, into)); } else into[at] = JSON.stringify(value);
  return into;
}
const hasRows = (value) => { const l = leaves(value, '', {}); return Object.keys(l).some((p) => /\[\d+\]/.test(p)); };
const nullish = (leaf) => leaf === 'null' || leaf === '""' || leaf === 'empty' || leaf === undefined;
const currenciesOf = (value, into) => {
  if (Array.isArray(value)) value.forEach((x) => currenciesOf(x, into));
  else if (value && typeof value === 'object') for (const k of Object.keys(value)) { if (/currency/i.test(k) && typeof value[k] === 'string' && /^[A-Z]{3}$/.test(value[k])) into.add(value[k]); else currenciesOf(value[k], into); }
  return into;
};

/** what is different, as kinds: status, more (a path the owner does not have, or a value where the owner has none), less, differs, empty200, currency */
function compare(route, seat, shop, owner, seatRes) {
  const kinds = [];
  const detail = [];
  const refusedBy = seat === 'auditor' && ADVISER_EXTRA_READS.has(route.pattern) && !GRANT_READS.has(route.pattern);
  if (refusedBy) {
    if (seatRes.status !== 403) { kinds.push('more'); detail.push('the auditor must be refused (403) on an adviser-only route, got ' + seatRes.status); }
    return { kinds, detail };
  }
  if (seatRes.status !== owner.status) { kinds.push('status'); detail.push('owner ' + owner.status + ' ' + (code(owner) || '') + ' vs ' + seat + ' ' + seatRes.status + ' ' + (code(seatRes) || '')); }
  const cuts = (DECLARED_CUTS[seat][route.pattern] || []);
  const o = leaves(volatileFree(owner.body, cuts), '', {}), s = leaves(volatileFree(seatRes.body, cuts), '', {});
  const more = Object.keys(s).filter((p) => !(p in o) || (nullish(o[p]) && !nullish(s[p])));
  const less = Object.keys(o).filter((p) => !(p in s));
  const differs = Object.keys(o).filter((p) => p in s && o[p] !== s[p] && !(nullish(o[p]) && !nullish(s[p])));
  if (more.length) { kinds.push('more'); detail.push('MORE: ' + more.slice(0, 4).join(', ') + (more.length > 4 ? ' +' + (more.length - 4) : '')); }
  if (less.length) { kinds.push('less'); detail.push('less: ' + less.slice(0, 4).join(', ') + (less.length > 4 ? ' +' + (less.length - 4) : '')); }
  if (differs.length) { kinds.push('differs'); detail.push('differs: ' + differs.slice(0, 4).map((p) => p + ' owner ' + o[p] + ' seat ' + s[p]).join('; ') + (differs.length > 4 ? ' +' + (differs.length - 4) : '')); }
  if (owner.status === 200 && seatRes.status === 200 && hasRows(owner.body) && !hasRows(seatRes.body)) { kinds.push('empty200'); detail.push('200 with no rows where the owner has rows'); }
  const cur = currenciesOf(seatRes.body, new Set());
  const foreign = [...cur].filter((c) => c !== shop.currency);
  if (foreign.length) { kinds.push('currency'); detail.push('names ' + foreign.join(',') + ' on a ' + shop.currency + ' shop (the caller is ' + FIRM.currency + ')'); }
  return { kinds, detail };
}

const fill = (pattern, subst) => (pattern === '/party/:id/statement' && subst.party ? '/party/' + subst.party + '/statement' : pattern === '/packs/:id' && subst.pack ? '/packs/' + subst.pack : pattern).replace(':account', subst.account).replace(':fy', subst.fy).replace(/:[a-z]+/g, NO_ROW);
const routes = () => [...new Set([...GRANT_READS, ...ADVISER_EXTRA_READS])].sort().map((pattern) => ({ pattern, adviserOnly: !GRANT_READS.has(pattern) }));
const knownKey = (route, seat, shop) => [route.pattern + '|' + seat + '|' + shop.code, route.pattern + '|' + seat].find((key) => key in KNOWN);

const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const TAX = { AU: (x) => ({ rate: 10, taxable: x, gst: x / 10 }), AE: (x) => ({ rate: 0, taxable: x }), IN: (x) => ({ rate: 12, taxable: x, cgst: x * 0.06, sgst: x * 0.06, igst: 0 }) };
/** one seed step: tried, its answer printed, never fatal (the empty-route check below is the verdict) */
async function step(shop, name, fn) {
  try {
    const r = await fn();
    const bad = r && (r.refused || r.ok === false || (typeof r.status === 'number' && r.status >= 400));
    console.log('  seed ' + shop.code + ' ' + name + ': ' + (bad ? 'REFUSED ' + JSON.stringify(r.body || r).slice(0, 260) : 'ok'));
    return r;
  } catch (e) { console.log('  seed ' + shop.code + ' ' + name + ': THREW ' + String(e && (e.message || e.code)).slice(0, 260)); return null; }
}
/** the rich seed: both parties, bills with due dates, a payment, a held cheque, a debit note, terms, recurring, asset, loan, signed statement, locked month, pack, opening */
async function richSeed(M, shop, accounts, cash) {
  const B = require(path.join(API, 'lib', 'books'));
  const crypto = require('crypto');
  /* the stranger rule (lib/books.partyOnList): money is recorded only for a party on the shop's customer or supplier list, so both parties are real businesses on those lists */
  const mk = async (tag) => {
    const bridgeId = 'CB' + RUN + shop.code + tag;
    const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', $3, $4, $5) RETURNING identity_id`, [bridgeId, 'G3 ' + tag + ' ' + shop.code + ' ' + RUN, shop.country, shop.currency, bridgeId.toLowerCase()]);
    madeIdentities.push(identity.identity_id);
    return identity.identity_id;
  };
  const C = await mk('cu'), S = await mk('su');
  await withEntity(M.id, async (h) => {
    await h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname) VALUES ($1, $2, 'entity', 'G3 customer')", [M.id, C]);
    await h.query("INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, 'G3 supplier')", [M.id, S]);
  });
  const today = shopToday(), old = addDays(today, -40);
  const bankRow = accounts.find((a) => !a.is_group && a.nature === 'asset' && (a.role === 'bank' || /bank/i.test(a.name || '')));
  const tax = TAX[shop.code], cur = shop.currency;
  const bill = (type, ref, date, due, party, amount, extra) => B.postEntry(null, M.id, Object.assign({ type, ref, date, due_date: due, currency: cur, party, source_ref: 'g3:' + RUN + ref, by_rate: [tax(amount)], paid: {}, round_off: 0 }, extra || {}));
  await step(shop, 'sales bill in the month to be closed (due, overdue)', () => bill('sale_bill', 'SB1', old, addDays(old, 30), C, 1000));
  await step(shop, 'open sales bill (due in 27 days)', () => bill('sale_bill', 'SB2', addDays(today, -3), addDays(today, 27), C, 2000));
  await step(shop, 'supplier bill (due in 26 days)', () => bill('purchase_bill', 'PB1', addDays(today, -4), addDays(today, 26), S, 800));
  await step(shop, 'debit note on the supplier bill', () => B.postEntry(null, M.id, { type: 'purchase_return', ref: 'DN1', date: addDays(today, -2), currency: cur, party: S, against_ref: 'g3:' + RUN + 'PB1', source_ref: 'g3:' + RUN + 'DN1', by_rate: [tax(100)] }));
  await step(shop, 'credit note to the customer (return)', () => B.postEntry(null, M.id, { type: 'return', ref: 'CN1', date: addDays(today, -1), currency: cur, party: C, against_ref: 'g3:' + RUN + 'SB2', source_ref: 'g3:' + RUN + 'CN1', by_rate: [tax(200)] }));
  await step(shop, 'part payment from the customer', () => call(M.token, 'POST', '/api/books/payments', { body: { party_id: C, direction: 'in', amount_minor: 50000, currency: cur, mode: 'bank', allocate: 'oldest_first', received_at: addDays(today, -1), client_ref: 'g3p-' + RUN + shop.code } }));
  await step(shop, 'a cheque held from the customer', () => call(M.token, 'POST', '/api/books/payments', { body: { party_id: C, direction: 'in', amount_minor: 30000, currency: cur, mode: 'cheque', allocate: 'none', received_at: today, client_ref: 'g3c-' + RUN + shop.code, cheque: { number: '100321', bank: 'Test Bank', date: addDays(today, 5) } } }));
  await step(shop, 'shop terms', () => call(M.token, 'POST', '/api/books/terms', { body: { credit_days: 30, credit_limit_minor: 5000000 } }));
  const setting = await withEntity(M.id, (h) => B.settingOf(h, M.id));
  const expenseClass = ((B.packOf(setting) || {}).expense_classes || [])[0] || {};
  await step(shop, 'a recurring entry', () => call(M.token, 'POST', '/api/books/recurring', { body: { name: 'G3 monthly fee', event: { kind: 'expense', class: expenseClass.role || expenseClass.code, amount: 10, paid_from: 'bank' }, frequency: 'monthly', next_on: addDays(today, 20) } }));
  const assetClass = ((B.packOf(setting) || {}).asset_classes || [])[0];
  await step(shop, 'an asset bought', () => call(M.token, 'POST', '/api/books/assets', { body: { name: 'G3 counter ' + RUN, class: assetClass && assetClass.class, cost: 5000, date: addDays(today, -20), how: 'bank', client_ref: 'g3a-' + RUN + shop.code } }));
  await step(shop, 'a loan taken', () => call(M.token, 'POST', '/api/books/loans', { body: { ref: 'G3L' + RUN + shop.code, lender: 'Test Lender', amount: 20000, into: 'bank', rate: 9, date: addDays(today, -10) } }));
  if (bankRow) {
    /* the statement must tie to the books (BOOKS_FIGURE_DIFFERS): the bank account's balance from the trial balance on the two days, in minor units */
    const balanceOn = async (day) => { const rows = ((await call(M.token, 'GET', '/api/books/trial-balance?asOf=' + day)).body || {}).rows || []; const r = rows.find((x) => String(x.code) === String(bankRow.code)) || {}; return Number(r.dr_minor || 0) - Number(r.cr_minor || 0); };
    /* an unexplained statement line PARKED in Suspense (a bank line, money in, parked on its own date): GET /suspense/items has an item to list in the owner's answer (the empty-route check); dated before the sign-off below */
    await step(shop, 'a bank line parked in Suspense', () => call(M.token, 'POST', '/api/books/events', { body: { kind: 'contra', from: 'suspense', to: bankRow.code, amount_minor: 7500, date: addDays(today, -3), narration: 'G3 unexplained line', client_ref: 'bank:' + require('crypto').createHash('sha256').update('g3p' + RUN + shop.code).digest('hex').slice(0, 24) + '-1' } }));
    const day = addDays(today, -1), opening = await balanceOn(addDays(today, -2)), closing = await balanceOn(day);
    await step(shop, 'a signed bank statement', () => call(M.token, 'POST', '/api/books/bank/statements', { body: { account: bankRow.code, currency: cur, file_hash: require('crypto').createHash('sha256').update('g3' + RUN + shop.code).digest('hex'), period_from: day, period_to: day, opening_minor: opening, closing_bank_minor: closing, closing_books_minor: closing, difference_minor: 0, exceptions_minor: 0, unmatched_lines: 0 } }));
  }
  const equity = accounts.find((a) => !a.is_group && a.nature === 'equity');
  if (equity && cash) await step(shop, 'an opening balance', () => call(M.token, 'POST', '/api/books/opening', { body: { date: addDays(today, -60), rows: [{ code: cash, dr_minor: 100000 }, { code: equity.code, cr_minor: 100000 }], client_ref: 'g3o-' + RUN + shop.code } }));
  const periods = (await call(M.token, 'GET', '/api/books/periods')).body || {};
  const list = periods.periods || periods.rows || [];
  const row = list.find((r) => String(r.start_date).slice(0, 10) <= old && String(r.end_date).slice(0, 10) >= old);
  let pack = null;
  if (row) {
    const fy = row.fiscal_year || periods.fiscal_year;
    await step(shop, 'the month of the old bill locked', () => call(M.token, 'POST', '/api/books/periods/' + fy + '/' + Number(row.period) + '/lock', { body: {} }));
    pack = await step(shop, 'a month pack of the locked month', () => call(M.token, 'POST', '/api/books/packs', { body: { kind: 'month', fiscal_year: fy, period: Number(row.period) } }));
  }
  return { today, party: C, bank: bankRow ? bankRow.code : cash, from: addDays(today, -90), to: addDays(today, 30), pack: pack && pack.body && pack.body.pack && pack.body.pack.pack_id, fy: row ? String(row.fiscal_year || periods.fiscal_year) : null };
}
/** the rows of an answer: the distinct array elements met (an array of 12 bars is 12 rows) */
const figureCount = (value) => Object.values(leaves(value, '', {})).filter((v) => !nullish(v) && v !== '0' && v !== 'false').length;
const rowCount = (value, pattern) => SCALAR.has(pattern) ? figureCount(value) : rowCountOf(value);
const rowCountOf = (value) => new Set(Object.keys(leaves(value, '', {})).map((p) => (/^(.*?\[\d+\])/.exec(p) || [])[1]).filter(Boolean)).size;
const rowsByRoute = {};

async function oneShop(P, shop, people, results) {
  const M = await business('m' + shop.code.toLowerCase(), shop);
  await join(P, M);
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, shop.setup, M.id));
  const enabled = await call(M.token, 'POST', '/api/books/enable', { body: {} });
  const adviserGrant = await call(M.token, 'POST', '/api/books-grants', { body: { grantee: P.id, preset: 'adviser', posting: 'owner_approves', purpose: 'adviser of the books', consent: true } });
  const auditorGrant = await call(M.token, 'POST', '/api/books-grants', { body: { grantee: P.id, preset: 'auditor', purpose: 'audit of the books', consent: true } });
  const granted = enabled.status === 200 && adviserGrant.status === 201 && auditorGrant.status === 201;
  tally(shop.code + ' setup: books on, adviser grant and auditor grant given (real sign-in)', granted, JSON.stringify([enabled.status, adviserGrant.status, auditorGrant.status, adviserGrant.body, auditorGrant.body]));
  if (!granted) return;
  const accounts = ((await call(M.token, 'GET', '/api/books/accounts')).body || {}).accounts || [];
  const leaf = accounts.filter((a) => !a.is_group);
  const cash = (leaf.find((a) => a.nature === 'asset' && /cash/i.test(a.name || '')) || leaf.find((a) => a.nature === 'asset') || {}).code;
  const sales = (leaf.find((a) => a.nature === 'income' && /sales/i.test(a.name || '')) || leaf.find((a) => a.nature === 'income') || {}).code;
  const day = shopToday();
  const prepare = { store_id: M.id, kind: 'journal', client_ref: RUN + shop.code, body: { narration: 'g3 parity ' + RUN, date: day, lines: [{ code: cash, dr_minor: 10000 }, { code: sales, cr_minor: 10000 }] } };
  const asFirm = (who, method, route, body) => call(who.token, method, '/api/books-actions' + route, { member: M.id, role: 'adviser', body });
  const prepared = await asFirm(people.a, 'POST', '', prepare);
  const reviewed = prepared.status === 201 ? await asFirm(people.b, 'POST', '/' + prepared.body.action_id + '/review', { store_id: M.id, body_hash: prepared.body.body_hash }) : prepared;
  const accepted = reviewed.status === 200 ? await call(M.token, 'POST', '/api/books-actions/' + prepared.body.action_id + '/accept', { body: { store_id: M.id, body_hash: prepared.body.body_hash, total_minor: 10000, currency: shop.currency } }) : reviewed;
  tally(shop.code + ' seed: one journal posted (cash Dr / sales Cr 10000)', accepted.status === 200, JSON.stringify([prepared.status, reviewed.status, accepted.status, accepted.body]));
  if (accepted.status !== 200) return;
  const rich = await richSeed(M, shop, accounts, cash);
  const subst = { account: cash, fy: rich.fy || String(new Date().getUTCFullYear()), party: rich.party, pack: rich.pack };
  for (const [ruled, rule] of Object.entries(SEAT_SAYS)) {
    const target = '/api/books' + ruled + rule.query;
    const owner = await call(M.token, 'GET', target);
    for (const seat of SEATS) {
      const seatRes = await call((seat === 'auditor' ? people.u : people.a).token, 'GET', target, { member: M.id, role: seat });
      for (const [what, so] of rule.says(owner, seatRes, seat)) tally(shop.code + ' ' + ruled + ' · ' + seat + ': ' + what, so, JSON.stringify([owner.status, seatRes.status, seatRes.body]));
    }
  }
  for (const route of routes()) {
    const target ='/api/books' + fill(route.pattern, subst) + (QUERY[route.pattern] ? QUERY[route.pattern](rich) : '');
    const owner = await call(M.token, 'GET', target);
    for (const seat of SEATS) {
      const who = seat === 'auditor' ? people.u : people.a;
      const seatRes = await call(who.token, 'GET', target, { member: M.id, role: seat });
      const { kinds, detail } = compare(route, seat, shop, owner, seatRes);
      if (hasRows(owner.body)) withRows.add(route.pattern);
      if (seat === SEATS[0] && owner.status === 200 && !hasRows(owner.body)) console.log('  empty ' + shop.code + ' ' + route.pattern + ': ' + JSON.stringify(owner.body).slice(0, 300));
      if (seat === SEATS[0]) (rowsByRoute[route.pattern] = rowsByRoute[route.pattern] || {})[shop.code] = owner.status === 200 ? rowCount(owner.body, route.pattern) : 'HTTP ' + owner.status;
      results.push({ route: route.pattern, seat, shop: shop.code, ownerStatus: owner.status, seatStatus: seatRes.status, kinds, detail, key: knownKey(route, seat, shop) });
    }
  }
}

function tally(what, cond, info) {
  if (cond) { pass++; note('  ok   ' + what); } else { fail++; note('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); }
}

async function main() {
  const P = await business('p', FIRM);
  const people = { a: await person(P, 'a', 'adviser'), b: await person(P, 'b', 'adviser'), u: await person(P, 'u', 'auditor') };
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-opening.js'))); /* the opening balances page's reads (server.js mounts it beside books.js) */
  app.use('/api/books', require(path.join(API, 'routes', 'books-suspense.js'))); /* the parked-items list (server.js mounts it beside books.js): unmounted here GET /suspense/items is a 404 */
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  app.use('/api/books-actions', require(path.join(API, 'routes', 'books-actions.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  selfCheck();
  const results = [];
  try {
    for (const shop of SHOPS) await oneShop(P, shop, people, results);
  } finally {
    server.close();
  }
  const usedKeys = new Set();
  const perCountry = {};
  for (const r of results) {
    const c = perCountry[r.shop] || (perCountry[r.shop] = { pass: 0, known: 0, fail: 0, healed: 0 });
    const label = r.route + ' · ' + r.seat + ' · ' + r.shop;
    if (r.key) usedKeys.add(r.key);
    if (!r.kinds.length) {
      if (r.key) { c.healed++; healed++; note('  HEALED ' + label + ' now passes: delete KNOWN["' + r.key + '"] (the ratchet only shrinks)'); } else { c.pass++; pass++; }
    } else if (r.key) { c.known++; known++; if (REPORT) note('  known ' + label + ' [' + r.kinds.join(',') + '] ' + KNOWN[r.key] + ' :: ' + r.detail.join(' | ')); } else { c.fail++; fail++; note('  FAIL ' + label + ' [' + r.kinds.join(',') + '] owner ' + r.ownerStatus + ' seat ' + r.seatStatus + ' :: ' + r.detail.join(' | ')); }
  }
  for (const key of Object.keys(KNOWN)) if (!usedKeys.has(key)) { fail++; note('  FAIL KNOWN["' + key + '"] matches no route, seat or shop: delete the line'); }
  tally('the known-failure list has not grown (' + Object.keys(KNOWN).length + ' lines, ceiling ' + KNOWN_CEILING + ')', Object.keys(KNOWN).length <= KNOWN_CEILING);
  note('\nroutes covered: ' + routes().length + ' (' + [...GRANT_READS].length + ' GRANT_READS + ' + [...ADVISER_EXTRA_READS].filter((p) => !GRANT_READS.has(p)).length + ' adviser-only) × 2 seats × ' + SHOPS.length + ' shops = ' + results.length + ' comparisons');
  for (const code2 of Object.keys(perCountry)) note('  ' + code2 + ': ' + perCountry[code2].pass + ' pass · ' + perCountry[code2].known + ' known-fail · ' + perCountry[code2].fail + ' FAIL · ' + perCountry[code2].healed + ' healed-not-deleted');
  /* THE EMPTY-ROUTE CHECK: rows per route and shop; a route empty in EVERY shop fails unless EMPTY_OK names it; an EMPTY_OK route that holds rows fails (delete the line) */
  note('\n  rows in the owner answer, per route (AU / AE / IN):');
  for (const r of routes()) note('    ' + r.pattern.padEnd(26) + SHOPS.map((s) => String((rowsByRoute[r.pattern] || {})[s.code])).join(' / '));
  for (const r of routes()) {
    const counts = SHOPS.map((s) => (rowsByRoute[r.pattern] || {})[s.code]);
    const anyRows = counts.some((n) => Number(n) > 0);
    if (!anyRows && !(r.pattern in EMPTY_OK)) tally('rows: ' + r.pattern + ' holds rows in the owner answer of at least one shop', false, 'counts ' + counts.join('/') + ': seed it, or name it in EMPTY_OK with the reason and the owner');
    if (anyRows && (r.pattern in EMPTY_OK)) tally('rows: EMPTY_OK["' + r.pattern + '"] now holds rows: delete the line (the ratchet only shrinks)', false, counts.join('/'));
  }
  tally('the empty-route list has not grown (' + Object.keys(EMPTY_OK).length + ' lines, ceiling ' + EMPTY_CEILING + ')', Object.keys(EMPTY_OK).length <= EMPTY_CEILING);
  note('  owner answers holding rows (where a 200-empty can be seen): ' + withRows.size + ' of ' + routes().length + ': ' + [...withRows].sort().join(' '));
  /* the guard that fails without the enforcer: a run that compared nothing is not green */
  tally('the run compared every listed route for every seat and shop', results.length === routes().length * SEATS.length * SHOPS.length, results.length);
}

async function cleanup() {
  const nodes = (await query(`SELECT e.id FROM cb_entity e JOIN identities i ON upper(i.bridge_id) = upper(e.bridge_id) WHERE i.identity_id = ANY($1::uuid[])`, [madeIdentities])).rows.map((x) => x.id);
  await query(`DELETE FROM cb_edge WHERE parent_id = ANY($1::uuid[]) OR child_id = ANY($1::uuid[])`, [nodes]);
  await query(`DELETE FROM cb_entity WHERE id = ANY($1::uuid[])`, [nodes]);
  await query(`DELETE FROM identities WHERE identity_id = ANY($1::uuid[])`, [madeIdentities]);
}
(async () => {
  console.log('\n── ONEP-6 G3 parity: owner vs adviser vs auditor, AU AE IN, every GRANT_READS and ADVISER_EXTRA_READS route (cb_app, RLS on, real sign-in) · run ' + RUN + ' ──');
  try { await main(); } catch (e) { tally('the run reached its end', false, e && e.stack); } finally { await cleanup().catch((e) => console.log('  note  the throwaway businesses stay (insert-only rows keep them): ' + (e && e.code))); }
  console.log('\n' + pass + ' ok, ' + known + ' known-fail, ' + fail + ' failed' + (REPORT ? ' (G3_REPORT=1: exit 0)' : ''));
  process.exit(fail && !REPORT ? 1 : 0);
})();
