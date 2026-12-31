/**
 * tests/bank-seat.realstack.cjs — each seat, through each door that reads or changes the shop's bank numbers, on REAL Postgres with the real sign-in check.
 * CARD 16-finance/bank-reconciliation-and-bank-rail · OWNER cb-people · RISK personal-data
 * HAND (Athi 30 Dec 2026): the owner reads the numbers and is the only one who changes them. The shop's own accountant is shown the last four. Other staff are shown no bank list
 * (the UPI id, printed on the bill, stays). A person of an accounting firm reaches none of the client's numbers through these doors. Everything else in the vault saves as before.
 * Run: DATABASE_URL=postgres://cb_app:...@<sit host> node tests/bank-seat.realstack.cjs
 */
'use strict';
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bank_seat_secret_at_least_32_chars_padding_x';
process.env.VAULT_ENC_KEY = process.env.VAULT_ENC_KEY || Buffer.alloc(32, 7).toString('base64');
const path = require('path');
const express = require('express');
const jsonWebToken = require('jsonwebtoken');
const API = path.join(__dirname, '..');
const net = require(path.join(API, 'src', 'services', 'network'));
const { query, withEntity } = require(path.join(API, 'db'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 400) : '')); } };
const RUN = 'bks' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const made = [];
const tokenFor = (claims) => jsonWebToken.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

const NUMBER = '50100244448291', OTHER = '60200355559402', UNTAGGED = '99887766554433', IFSC = 'HDFC0001234', UPI = 'seats@okbank';
const FULL = [NUMBER, OTHER, UNTAGGED, IFSC, '77778888999900'];

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`,
    [bridgeId, 'Bank seats ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  made.push(identity.identity_id);
  const token = tokenFor({ identity_id: identity.identity_id, identity_type: 'entity', bridge_id: bridgeId, display_name: identity.display_name });
  return { tag, bridgeId, id: identity.identity_id, token, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function person(biz, tag, level, whole, costs, hat) {
  const { rows: [row] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'IN', 'INR', $4, $5, $6, $7, $8) RETURNING identity_id, display_name`,
    [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), level, whole, costs, hat]);
  made.push(row.identity_id);
  return tokenFor({ identity_id: row.identity_id, identity_type: 'actor', bridge_id: biz.bridgeId, display_name: row.display_name, parent_entity_id: biz.id });
}

let base = '';
async function call(token, method, route, body, member) {
  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + token };
  if (member) headers['x-books-for'] = member;
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch (_) { parsed = null; }
  return { status: res.status, body: parsed, text };
}

const PROFILE = '/api/governance/profile', VAULT = '/api/governance/profile/vault', IMPORT = '/api/integrations/profile';
const READS = [PROFILE, '/api/entities/me?include=vault', '/api/governance/profile/readiness', '/api/governance/profile/path', '/api/integrations/profile-map'];
const seen = (answer) => FULL.filter((number) => answer.text.includes(number));

async function main() {
  const shop = await business('s'), firm = await business('f');
  await query("INSERT INTO cb_entity (bridge_id, name, mode, owner_scope, path, claimed) SELECT $2, 'A Branch', 'b2b', 'entity', path || 'br'::ltree, true FROM cb_entity WHERE upper(bridge_id) = upper($1)", [shop.bridgeId, 'BR' + RUN]);
  const app = express();
  app.use(express.json());
  app.use(require(path.join(API, 'middleware', 'books-grant.js')).refuseElsewhere);
  app.use('/api/governance', require(path.join(API, 'routes', 'governance.js')));
  app.use('/api/integrations', require(path.join(API, 'routes', 'integrations.js')));
  app.use('/api/entities', require(path.join(API, 'routes', 'entities.js')));
  app.use('/api/actors', require(path.join(API, 'routes', 'actors.js')));
  /* the history row of a bank change (b993), written as the other rows of that table are */
  const history = (row) => withEntity(shop.id, (db) => db.query(
    'INSERT INTO access_events (entity_id, subject_identity_id, action, before_value, after_value, changed_by) VALUES ($1, $1, $2, $3, $4, $5)',
    [shop.id, 'bank_changed', row.before, row.after, row.by]));
  const refusedByDb = async (row) => { try { await history(row); return false; } catch (e) { return e.code === '23514'; } };
  await history({ before: { field: 'account_no', last4: '8291' }, after: { field: 'account_no', last4: '4417' }, by: shop.id });
  ok('history · the database refuses a full number', await refusedByDb({ before: null, after: { field: 'account_no', last4: '123456789' }, by: shop.id }));
  ok('history · the database refuses a number written with spaces', await refusedByDb({ before: null, after: { field: 'account_no', last4: '123 456-789' }, by: shop.id }));
  ok('history · the database refuses a row that names nobody', await refusedByDb({ before: null, after: { field: 'account_no', last4: '4417' }, by: null }));
  const EVENTS = '/api/actors/access-events';
  /* the row written by hand above is the one account-number row with an old AND a new side while the staff seats read */
  const bankRow = (answer) => ((answer.body && answer.body.events) || []).find((one) => one.action === 'bank_changed' && one.before_value && one.after_value && one.after_value.field === 'account_no');
  const digits = (row) => /8291|4417/.test(JSON.stringify([row.before_value, row.after_value, row.reason]));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const rows = {
      't:account_no': { name: 'Account number', value: NUMBER, tag: 'account_no' },
      't:ifsc': { name: 'IFSC', value: IFSC, tag: 'ifsc' },
      't:upi_id': { name: 'UPI id', value: UPI, tag: 'upi_id' },
      'n:Old account': { name: 'Old account', value: UNTAGGED },
      't:bank_name': { name: 'Bank', value: 'Example Bank', tag: 'bank_name' }
    };
    const filled = await call(shop.token, 'PUT', VAULT, { vault: { sections: [{ type: 'bank', label: 'Domestic', rows: Object.values(rows) }] } });
    ok('0 the owner fills the bank section', filled.status === 200, filled.status + ' ' + filled.text);
    const sameImport = await call(shop.token, 'POST', IMPORT, { source: 'csv', fields: { bank_account: NUMBER, city: 'Pune' } });
    ok('0 the owner imports the same number', sameImport.status === 200, sameImport.status + ' ' + sameImport.text);

    const version = async () => (await call(shop.token, 'GET', PROFILE)).body.vault_version;
    /* what the shop holds, as the owner reads it: every bank row's tag and value */
    const stored = async () => {
      const vault = (await call(shop.token, 'GET', PROFILE)).body.vault;
      const lines = [];
      for (const section of vault.sections) for (const row of section.rows) if (FULL.concat([UPI, '11112222333344']).includes(row.value)) lines.push((row.tag || row.name) + '=' + row.value);
      return lines.sort().join(' ');
    };
    const rowPatch = async (key, row, section) => ({ version: await version(), patch: { sections: { [section || 'bank|Domestic']: { type: section ? section.split('|')[0] : 'bank', label: section ? section.split('|')[1] : 'Domestic', rows: { [key]: row } } } } });
    /* the ways of writing: [what, method, door, body] */
    const writes = async () => [
      ['changes the number', 'PUT', VAULT, await rowPatch('t:account_no', { name: 'Account number', value: OTHER, tag: 'account_no' })],
      ['changes the UPI id', 'PUT', VAULT, await rowPatch('t:upi_id', { name: 'UPI id', value: 'other@okbank', tag: 'upi_id' })],
      ['changes the untagged row', 'PUT', VAULT, await rowPatch('n:Old account', { name: 'Old account', value: '11112222333344' })],
      ['removes the number', 'PUT', VAULT, await rowPatch('t:account_no', null)],
      ['adds a number by tag in another section', 'PUT', VAULT, await rowPatch('t:account_no', { name: 'Account number', value: OTHER, tag: 'account_no' }, 'identity|Business identity')],
      ['imports another number', 'POST', IMPORT, { source: 'csv', fields: { bank_account: '77778888999900' } }]
    ];

    const owner = [];
    for (const door of READS) owner.push(await call(shop.token, 'GET', door));
    ok('owner reads the number on the profile, the me include, readiness, path and the map', owner.every((answer) => answer.status === 200 && answer.text.includes(NUMBER)), owner.map((answer) => answer.status + ' ' + answer.text.includes(NUMBER)).join(' | '));
    const ownTrail = await call(shop.token, 'GET', EVENTS);
    ok('owner · the history shows the last four', !!bankRow(ownTrail) && digits(bankRow(ownTrail)), ownTrail.status + ' ' + ownTrail.text.slice(0, 300));

    /* [who, level, whole, costs, hat, shown: 'last four' | 'no list'] */
    const SEATS = [
      ['own accountant', 'editor', true, true, 'manager', 'last four'],
      ['manager of a part', 'editor', false, true, 'manager', 'no list'],
      ['staff editor without cost sight', 'editor', false, false, 'act', 'no list'],
      ['staff comment-only', 'commenter', true, false, 'mis', 'no list'],
      ['staff view-only', 'viewer', false, false, 'act', 'no list']
    ];
    let n = 0;
    for (const [who, level, whole, costs, hat, shown] of SEATS) {
      const token = await person(shop, 'p' + ++n, level, whole, costs, hat);
      for (const door of READS) {
        const answer = await call(token, 'GET', door);
        const name = who + ' · ' + door.split('?')[0].replace('/api/', '');
        if (answer.status !== 200) { ok(name + ' answers', false, answer.status + ' ' + answer.text); continue; }
        ok(name + ' carries no full number', !seen(answer).length, seen(answer).join(' '));
        if (door === PROFILE) {
          const vault = answer.body.vault, all = vault.sections.flatMap((section) => section.rows);
          const account = all.find((row) => row.tag === 'account_no');
          if (shown === 'last four') ok(who + ' is shown the last four and the UPI id', account && account.value === '****8291' && all.some((row) => row.value === UPI), JSON.stringify(vault));
          else ok(who + ' is shown no bank list, the UPI id stays', !account && !all.some((row) => row.tag === 'ifsc' || row.tag === 'bank_account' || row.name === 'Old account') && answer.body.invoice_party.upi_id === UPI, JSON.stringify(vault));
        }
      }
      const trail = await call(token, 'GET', EVENTS), row = bankRow(trail);
      ok(who + ' · the history says a bank detail changed, by whom and when', !!(row && row.changed_by === shop.id && row.at), trail.status + ' ' + trail.text.slice(0, 300));
      ok(who + (shown === 'last four' ? ' · the history shows the last four' : ' · the history shows no digits'), !!row && digits(row) === (shown === 'last four'), JSON.stringify(row));
      for (const [what, method, door, body] of await writes()) {
        const before = await stored();
        const answer = await call(token, method, door, body);
        const after = await stored();
        ok(who + ' ' + what + ': refused, nothing changed', answer.status === 403 && before === after, answer.status + ' ' + answer.text.slice(0, 160) + ' | ' + before + ' -> ' + after);
        ok(who + ' ' + what + ': the refusal carries no full number', !seen(answer).length, answer.text);
      }
      if (level === 'editor') {
        const before = await stored();
        const city = await call(token, 'PUT', VAULT, await rowPatch('t:city', { name: 'City', value: 'Nashik ' + n, tag: 'city' }, 'identity|Business identity'));
        ok(who + ' saves a detail that is no bank number, as before', city.status === 200 && (await stored()) === before, city.status + ' ' + city.text.slice(0, 160));
        ok(who + ' · the save answer carries no full number', !seen(city).length, seen(city).join(' '));
        const saved = await call(token, 'PUT', PROFILE, { trade_mode: 'domestic', markets: [], sectors: [], adopted: [] });
        ok(who + ' · the trade profile save answers without a full number', saved.status === 200 && !seen(saved).length, saved.status + ' ' + seen(saved).join(' '));
        const imported = await call(token, 'POST', IMPORT, { source: 'csv', fields: { city: 'Pune ' + n } });
        ok(who + ' · an import with no bank field passes and answers without a full number', imported.status === 200 && !seen(imported).length, imported.status + ' ' + imported.text.slice(0, 160));
      }
    }

    /* [who, level, whole, costs, hat] */
    const FIRM = [['firm owner', null], ['firm adviser person', ['editor', true, true, 'act']], ['firm auditor person', ['commenter', true, true, 'audit']]];
    for (const [who, seat] of FIRM) {
      const token = seat ? await person(firm, 'q' + ++n, ...seat) : firm.token;
      for (const door of READS) {
        const own = await call(token, 'GET', door), named = await call(token, 'GET', door, undefined, shop.id);
        ok(who + ' · ' + door.split('?')[0].replace('/api/', '') + ' gives nothing of the client', !seen(own).length && !seen(named).length && !own.text.includes('8291') && named.status === 403, own.status + ' / ' + named.status);
      }
      const trail = await call(token, 'GET', EVENTS, undefined, shop.id);
      ok(who + ' · the client history is not handed out', !bankRow(trail), trail.status + ' ' + trail.text.slice(0, 200));
      const before = await stored();
      for (const [, method, door, body] of await writes()) await call(token, method, door, body, shop.id);
      ok(who + ' changes nothing of the client through the client header', (await stored()) === before);
      for (const [, method, door, body] of await writes()) await call(token, method, door, body);
      ok(who + ' changes nothing of the client without it', (await stored()) === before);
    }

    /* a tag with a space or capitals around it is stored as the plain tag, so it is judged as the plain tag */
    const staff = await person(shop, 'pz', 'editor', false, false, 'act');
    for (const [what, tag, value] of [['account number', ' account_no', OTHER], ['UPI id', 'UPI_ID ', 'padded@okbank'], ['tax number', ' gstin', '29AAGCB7383J1Z4']]) {
      const before = await stored();
      const answer = await call(staff, 'PUT', VAULT, await rowPatch('n:Extra', { name: 'Extra', value, tag }, 'identity|Business identity'));
      const heldAfter = (await call(shop.token, 'GET', PROFILE)).text;
      ok('padded tag · staff adding the ' + what + ' is refused, nothing changed', answer.status === 403 && (await stored()) === before && !heldAfter.includes('"Extra"'), answer.status + ' ' + answer.text.slice(0, 160));
    }
    await withEntity(shop.id, (db) => db.query('UPDATE identities SET gstn = $2 WHERE identity_id = $1', [shop.id, '27AAPFU0939F1ZV']));
    const taxRow = async (tag) => call(shop.token, 'PUT', VAULT, await rowPatch('n:Tax', { name: 'Tax', value: '29AAGCB7383J1Z4', tag }, 'identity|Business identity'));
    const paddedTax = await taxRow(' gstin'), plainTax = await taxRow('gstin');
    ok('padded tag · another tax number is asked about the same way with or without the space', plainTax.status >= 400 && paddedTax.status === plainTax.status, 'padded ' + paddedTax.status + ' ' + paddedTax.text.slice(0, 120) + ' | plain ' + plainTax.status + ' ' + plainTax.text.slice(0, 120));

    /* the history: every change the owner makes leaves a row, a refused one leaves none */
    const rowsNow = async () => (((await call(shop.token, 'GET', EVENTS)).body || {}).events || []).filter((one) => one.action === 'bank_changed');
    const newRows = async (act) => { const known = new Set((await rowsNow()).map((one) => one.event_id)); const answer = await act(); return { answer, rows: (await rowsNow()).filter((one) => !known.has(one.event_id)) }; };
    const oneRow = (got, field, was, is) => got.rows.length === 1 && got.rows[0].changed_by === shop.id && !!got.rows[0].at && !!got.rows[0].before_value && got.rows[0].after_value.field === field && got.rows[0].before_value.last4 === was && got.rows[0].after_value.last4 === is;
    const patchNumber = async (token, value) => call(token, 'PUT', VAULT, await rowPatch('t:account_no', { name: 'Account number', value, tag: 'account_no' }));
    const said = (got) => got.answer.status + ' ' + JSON.stringify(got.rows);
    let got = await newRows(() => patchNumber(shop.token, OTHER));
    ok('history · a change writes who, when, field, old and new last four', oneRow(got, 'account_no', '8291', '9402'), said(got));
    got = await newRows(() => patchNumber(shop.token, NUMBER));
    ok('history · the second change writes its own row', oneRow(got, 'account_no', '9402', '8291'), said(got));
    got = await newRows(() => patchNumber(staff, OTHER));
    ok('history · a refused change writes none', got.answer.status === 403 && got.rows.length === 0, said(got));
    got = await newRows(() => call(shop.token, 'PUT', VAULT, { version: '1', patch: { sections: { 'bank|Domestic': { type: 'bank', label: 'Domestic', rows: { 't:account_no': { name: 'Account number', value: OTHER, tag: 'account_no' } } } } } }));
    ok('history · a save over a newer vault is refused and writes none', got.answer.status === 409 && got.rows.length === 0, said(got));
    got = await newRows(async () => {
      const read = (await call(shop.token, 'GET', PROFILE)).body;
      const whole = JSON.parse(JSON.stringify(read.vault));
      for (const section of whole.sections) for (const row of section.rows) if (row.tag === 'account_no') row.value = OTHER;
      return call(shop.token, 'PUT', VAULT, { version: read.vault_version, vault: whole });
    });
    ok('history · a whole-vault save writes the row', oneRow(got, 'account_no', '8291', '9402'), said(got));
    got = await newRows(() => call(shop.token, 'POST', IMPORT, { source: 'csv', fields: { bank_account: '77778888999900' } }));
    ok('history · an import by the owner that changes a number writes a row', got.answer.status === 200 && (await stored()).includes('bank_account=77778888999900') && got.rows.length === 1 && got.rows[0].after_value.field === 'bank_account' && got.rows[0].after_value.last4 === '9900', said(got));
    const trailText = JSON.stringify(await rowsNow());
    ok('history · no row holds a full number', !FULL.some((number) => trailText.includes(number)), trailText.slice(0, 300));
    await patchNumber(shop.token, NUMBER);

    /* where an account row stands is part of it: the statement check reads bank sections, the bill and the public page read the order */
    const version2 = async () => (await call(shop.token, 'GET', PROFILE)).body.vault_version;
    const sectionType = async (token, key, type) => call(token, 'PUT', VAULT, { version: await version2(), patch: { sections: { [key]: { type } } } });
    const shape = async () => (await call(shop.token, 'GET', PROFILE)).body.vault.sections.map((section) => section.type + '|' + section.label).join(' ');
    /* the untagged row counts only inside a bank section, so it would refuse a change of kind by itself: the owner takes it out first */
    await call(shop.token, 'PUT', VAULT, await rowPatch('n:Old account', null));
    let shapeBefore = await shape();
    got = await newRows(() => sectionType(staff, 'bank|Domestic', 'other'));
    ok('section type · staff turning a bank section into another kind is refused', got.answer.status === 403 && (await shape()) === shapeBefore && got.rows.length === 0, got.answer.status + ' ' + (await shape()));
    got = await newRows(() => sectionType(shop.token, 'bank|Domestic', 'other'));
    ok('section type · the owner may, and the history says so', got.answer.status === 200 && got.rows.some((one) => one.before_value && one.after_value && one.after_value.field === 'account_no'), said(got));
    shapeBefore = await shape();
    got = await newRows(() => sectionType(staff, 'other|Domestic', 'bank'));
    ok('section type · staff turning it back into a bank section is refused', got.answer.status === 403 && (await shape()) === shapeBefore && got.rows.length === 0, got.answer.status + ' ' + (await shape()));
    got = await newRows(() => sectionType(shop.token, 'other|Domestic', 'bank'));
    ok('section type · the owner turns it back, with a history row', got.answer.status === 200 && got.rows.some((one) => one.after_value && one.after_value.field === 'account_no'), said(got));
    const readBefore = (await call(shop.token, 'GET', PROFILE)).body;
    const turned = await call(staff, 'PUT', VAULT, { version: readBefore.vault_version, vault: { sections: readBefore.vault.sections.slice().reverse().map((section) => Object.assign({}, section, { rows: section.rows.map((row) => Object.assign({}, row)) })) } });
    ok('order · staff putting the sections in another order is refused', turned.status === 403 && (await call(shop.token, 'GET', PROFILE)).body.vault_version === readBefore.vault_version, turned.status + ' ' + turned.text.slice(0, 160));

    /* a connector key: a number that differs is left as it is, the rest of the import is taken and the answer says so */
    const jti = 'key-' + RUN;
    await withEntity(shop.id, (db) => db.query("UPDATE identities SET policy_flags = coalesce(policy_flags, '{}'::jsonb) || jsonb_build_object('api_keys', jsonb_build_array(jsonb_build_object('jti', $2::text))) WHERE identity_id = $1", [shop.id, jti]));
    const key = tokenFor({ kind: 'api_key', jti, scopes: ['connector'], identity_id: shop.id, identity_type: 'entity', bridge_id: shop.bridgeId });
    const NOT_CHANGED = 'Bank account number not changed: only the owner can change it.';
    const heldNumbers = await stored();
    got = await newRows(() => call(key, 'POST', IMPORT, { source: 'tally', fields: { bank_account: '60200355551111', city: 'Nagpur' } }));
    ok('key import · another bank number does not refuse the import', got.answer.status === 200, got.answer.status + ' ' + got.answer.text.slice(0, 200));
    ok('key import · the bank number stays, no history row', (await stored()) === heldNumbers && got.rows.length === 0, await stored());
    ok('key import · the rest is taken', (await call(shop.token, 'GET', PROFILE)).text.includes('Nagpur'), got.answer.text.slice(0, 300));
    ok('key import · the answer names what was not changed', got.answer.text.includes(NOT_CHANGED) && !got.answer.text.includes('60200355551111') && !seen(got.answer).length, got.answer.text.slice(0, 300));
    got = await newRows(() => call(key, 'POST', IMPORT, { source: 'tally', fields: { bank_account: '60200355551111' } }));
    ok('key import · a bank number alone is answered, nothing written', got.answer.status === 200 && got.answer.text.includes(NOT_CHANGED) && (await stored()) === heldNumbers && got.rows.length === 0, got.answer.status + ' ' + got.answer.text.slice(0, 300));

    const changed = await call(shop.token, 'PUT', VAULT, await rowPatch('t:account_no', { name: 'Account number', value: OTHER, tag: 'account_no' }));
    ok('the owner changes the number, as before', changed.status === 200 && (await stored()).includes('account_no=' + OTHER), changed.status + ' ' + changed.text.slice(0, 160));
  } finally {
    server.close();
  }
}

async function cleanup() {
  const nodes = (await query(`SELECT e.id FROM cb_entity e JOIN identities i ON upper(i.bridge_id) = upper(e.bridge_id) WHERE i.identity_id = ANY($1::uuid[])`, [made])).rows.map((x) => x.id);
  await query(`DELETE FROM cb_entity WHERE id = ANY($1::uuid[]) OR bridge_id = $2`, [nodes, 'BR' + RUN]);
  await query(`DELETE FROM identities WHERE identity_id = ANY($1::uuid[])`, [made]);
}
(async () => {
  console.log('\n── seats on the shop\'s bank numbers · real sign-in · run ' + RUN + ' ──');
  try { await main(); } catch (e) { ok('the run reached its end', false, e && e.stack); } finally { await cleanup().catch((e) => console.log('  note  the throwaway businesses stay: ' + (e && e.code))); }
  console.log('── ' + (pass + fail) + ' cases · ' + pass + ' pass · ' + fail + ' fail (0 of them known gaps) ──');
  process.exit(fail ? 1 : 0);
})();
