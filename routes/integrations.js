/*
 * OWNS      the connector catalogue and kit downloads.
 * CALLED BY web Settings › Integrations.
 * FLOW      catalogue → download (owner's zip carries a key) → heartbeat
 * CARD      23-connectors-and-integrations/tally-connector
 */
/**
 * /api/integrations — THE HOME OF CONNECTORS (Athi, 2026-09-05: "include the tally connector as a downloadable option in
 * the system itself … all should reside as part of Integrations; if we build more, it should stay there").
 *
 *   GET  /api/integrations/catalogue                 → the connectors that exist: id · name · what it does · adapters · status
 *   GET  /api/integrations/download/:id?adapter=…    → a ZIP of the connector kit, connector.json pre-filled with THIS API's
 *                                                       base and the adapter; the key stays EMPTY (a person pastes the one
 *                                                       they minted — a secret never rides a download link)
 *   POST /api/integrations/heartbeat  (key: connector) { name, adapter, host, version, counters } → recorded on the entity
 *   GET  /api/integrations/status     (session)      → the connectors that have checked in: last seen, counters
 *
 * ⭐ ONE CONNECTOR CONCEPT (Athi, 2026-09-05: "converge"). A downloaded kit IS a co-assist connector: its first heartbeat
 * creates the connector ACTOR (identities row, connector_type 'erp', site = the host, connector_config.kit = true) the
 * co-assist rail already lists with site, health and rights; every later heartbeat writes the actor's last_seen and
 * counters, so the SAME health(last_seen) answers here and there. The API key stays the kit's credential (scoped,
 * revocable); the actor row is its identity. No migration: the columns b62 gave connectors.
 */
const { frag } = require('../lib/sql-frag'); /* a built SQL fragment is marked; a value is a $n parameter */
const taxIdDoor = require('../lib/tax-id-door'); /* CTR-182: only the owner changes the shop's tax number */
const bankFacts = require('../lib/bank-facts'); /* who reads and who changes the bank numbers in the vault */
const { shopCountrySql } = require('../lib/country-setup'); /* GOV-AU1 #164 · STD2: the owning shop's country, one fragment */
const { problem, fromError, uuidParam, textParam } = require('../lib/problem'); // API-STANDARD S1: the one error writer; each answer's old body is frozen in docs/contracts/api-legacy.json
const { schemaValidate } = require('../middleware/validate'); // S9: the request is checked against the route's own schema
/* the contract (each route's OpenAPI operation) and the answers these routes gave before the standard — lib/integrations-contract.js */
const { filterFor, KIT_OPERATION, KIT_FILE_OPERATION, DOCS_OPERATION, CATALOGUE_OPERATION, DOWNLOAD_OPERATION, HEARTBEAT_OPERATION, APPROVE_OPERATION, BOOKS_OPERATION, STATUS_OPERATION, STREAMS_OPERATION, STREAMS_SET_OPERATION, SKIP_OPERATION, RECONCILE_OPERATION, ASK_OPERATION, STOCK_OPERATION, PROFILE_MAP_OPERATION, PROFILE_OPERATION, FAILED_LEGACY, NOT_FOUND_SAID, KIT_REFUSAL, BOOKS_REFUSAL, STREAM_OWNER_SAID, CHIT_SAID, PROFILE_FIELDS_SAID, SAID } = require('../lib/integrations-contract');
const logger = require('../lib/logger');
const express = require('express');
const pageLimit = require('../lib/page-limit'); /* LIM2: the ONE pager; nothing asked = one default page (REQ-1133 H2) */
const PAGE_DEFAULT = 50,
  PAGE_MAX = 200; /* one page of this file's lists */
const fs = require('fs');
const path = require('path');
const { isOwner, OWNER_ONLY_WORDS } = require('../lib/owner');
const router = express.Router();
const auth = require('../middleware/auth');
const { NOT_YET, mayFor } = require('../lib/integrations-fit'); // a connector offered only where the country pack says it works
const { query } = require('../db');
const { zip } = require('../lib/zip-store');
const { v4: uuidv4 } = require('uuid');
const { generateBridgeId } = require('../lib/bridgeid');
const { textOf } = require('../lib/input-hygiene');
const { boundRead } = require('../lib/bound-read'); /* SEC-198: the identities read runs under its own id's binding */

const KIT = path.join(__dirname, '..', 'tools', 'tally-connector');
const CATALOGUE = [
  {
    id: 'tally',
    name: 'Tally connector',
    adapters: ['tally', 'csv'],
    default_adapter: 'tally',
    fits: 'tally',
    runs_on: 'the store PC (node ≥ 18, no dependencies, outbound internet only)',
    does: 'Products up from Tally into the catalogue (matched by code, receipts); offers back at billing time; orders down into Tally as Sales vouchers the moment the bell rings — once, never twice.',
    status:
      'LIVE on TallyPrime (2026-09-05): products, stock and profile up; Sales and Receipt vouchers down; registered buyers with GSTIN; the buyer side books Purchase vouchers with ITC (role both)',
    steps: [
      'In Tally: F1 › Settings › Connectivity › TallyPrime acts as Both · Enable ODBC · port 9000; keep the company open',
      'Download (your key is inside), unzip on the Tally PC, double-click start.cmd — it installs Node.js if needed, asks a few questions, tests Tally, syncs your products and registers itself to run on its own',
      'This row turns live; your items appear under Catalogue'
    ],
    needs: [
      'TallyPrime open on that PC, with the company loaded',
      'The company GSTIN set to the same GSTIN as this account',
      'The PC left on and online — no one has to watch it'
    ],
    watch_out: [
      '"gstin mismatch" — the Tally company carries a different GSTIN. Fix it in Tally, or approve this PC by hand once.',
      'The GSTIN is read off vouchers, so a change shows only after the next voucher is written.',
      'TallyPrime Educational accepts vouchers dated 1st, 2nd or 31st only — the kit snaps to the 2nd.',
      '"Could not connect" — Tally is closed or the port is not 9000. The connector keeps trying and starts by itself.'
    ]
  },
  {
    id: 'gofrugal',
    name: 'GoFrugal connector',
    adapters: ['gofrugal'],
    default_adapter: 'gofrugal',
    fits: 'gstin',
    runs_on: "the store PC or server (node ≥ 18; GoFrugal's WebReporter API with an API key)",
    does: 'Items with sale price, MRP, GST % and stock per location into the catalogue; every order becomes a GoFrugal Sales Order with our reference — your billing raises the invoice. No profile, receipt or purchase API is published, so those steps are skipped and say so.',
    status: "written from GoFrugal's published knowledge base, proven against a stand-in; the API is enabled per retailer by GoFrugal (terms theirs)",
    steps: [
      'Ask GoFrugal to enable the WebReporter API on your server; note the API key',
      'Settings › Integrations › mint a key, scope connector',
      'Download the kit; node setup.js → gofrugal; node index.js watch --stock-minutes 5'
    ],
    needs: [
      'GoFrugal to enable the WebReporter API for your licence (their terms, their price)',
      'The server address and the X-Auth-Token they give you',
      'A location id if you run more than one outlet'
    ],
    watch_out: [
      'No profile, receipt or purchase API is published — those streams stay empty and say so.',
      'An order becomes a Sales Order, not an invoice: your billing raises the invoice against it.',
      'Proven against a stand-in only — the first live run may need a field name corrected.'
    ]
  },
  {
    id: 'zoho',
    name: 'Zoho Books connector',
    adapters: ['zoho'],
    default_adapter: 'zoho',
    fits: 'gstin',
    runs_on: 'any PC with node ≥ 18 (REST, an OAuth token)',
    does: 'Items from Zoho Books into the catalogue; offers back at billing; every ChitBridge order becomes a Zoho invoice the moment it arrives — once, never twice.',
    status:
      'written from the published Zoho Books API, proven against a stand-in; the first live run may need customer_id / item_id corrected in adapters/zoho.js (docs)',
    steps: [
      'Zoho API console › Self Client: copy Client ID + Secret; Generate Code with scope ZohoBooks.fullaccess.all (10 minutes)',
      'Download (your key is inside), unzip, double-click start.cmd — system zoho, region, the id, the secret, the code; it keeps a refresh token, lists your organisations, reads your items',
      'Approve this PC once under Running connectors; this row turns live'
    ],
    needs: [
      "A Zoho Books organisation with GST enabled, and its GSTIN equal to this account's",
      'A Self Client in the Zoho API console (api-console.zoho.in / .com — use the one your console actually opens)',
      'The grant code used within 10 minutes, once — the kit exchanges it for a refresh token and renews itself after that',
      'Nothing open: Zoho is a hosted service, so no app and no browser session is needed once it is set up'
    ],
    watch_out: [
      '"Invalid value passed for organization_id" — the organisation was never chosen. Run start.cmd again and pick it from the list.',
      '"IGST has to be applied" — the buyer is in another state; the connector picks the IGST tax itself since 2026-09-07.',
      '"invalid_client" — the console region and the region you answered differ (.in vs .com).',
      'Free plan: 1,000 API calls a day. Leave the re-read minutes at 30 and 5.'
    ]
  },
  {
    id: 'till',
    name: 'Counter (billing)',
    adapters: ['csv'],
    default_adapter: 'csv',
    runs_on: 'a shop PC (node ≥ 18) — or nothing at all: a phone or tablet opens it in the browser',
    does: 'Bill at the counter from your own catalogue, with your offers and your tax, and print a slip. It holds a copy of the shop so it keeps working when the internet does not, and every sale becomes an ordinary chit the moment the line is back.',
    status: 'LIVE 2026-09-07 — proven end to end by [TILL-01] in a real browser, online and offline; returns and stock counting are version 2',
    steps: [
      'Mint a key here, scope "till"',
      'On a phone or tablet: open /till.html, press ⚙, paste the key — the browser will offer to install it',
      'On a shop PC: download the kit, run start.cmd once, then node till.js — the counter is at http://127.0.0.1:7071'
    ],
    needs: [
      'Your items in the catalogue with their prices — the counter sells what the shop has',
      'A key with scope "till" (it can do four things and nothing else: read the shop, record its own sales, check in, hold the bell)',
      'A thermal printer only if you want a printed slip; the counter works without one'
    ],
    watch_out: [
      '"No copy of the shop yet" — it has never reached ChitBridge; press ↻ once with the internet on.',
      '"prices as at 09:14 · 6 h old" — it has been offline a while. Keep billing; press ↻ when the line is back.',
      '"3 bills waiting to reach ChitBridge" — they are safe on the device and go by themselves, once each.',
      'A slip cut short is a printer setting: paper = the roll (80 mm or 58 mm), margins none, scale 100%.'
    ]
  },
  {
    id: 'csv',
    name: 'File connector (CSV)',
    adapters: ['csv'],
    default_adapter: 'csv',
    runs_on: 'any PC with node ≥ 18',
    does: 'The same connector with files: products.csv in, one CSV per order out. The shape any system that can export a file attaches through today.',
    status: 'proven',
    steps: ['Mint a key, scope connector', 'Download, unzip, paste the key', 'Put products.csv beside it; node index.js sync-products; node index.js watch'],
    needs: ['A products.csv your system can export (a sample ships in the kit)', 'A folder the orders may be written into'],
    watch_out: ['Nothing is read back: a CSV cannot say whether your system accepted the order.', "Columns are matched by name — keep the sample's headers."]
  }
];

/**
 * ⭐ ONE LIST OF WHAT A KIT IS. The zip is built from it, the update manifest is hashed from it, and a request for a file is checked
 * against it — so a kit can never be sent a file the zip would not have contained, and the three can never drift apart.
 */
/**
 * ⚠️⚠️ EVERY FILE THE KIT'S PROGRAMS NEED, OR THEY DO NOT RUN ([TILL-126]). Two were missing and both were
 * invisible from here, because the files sit in this repo whether or not the zip carries them:
 *   · rollup.js   — till.js has required it since [TILL-122]; a fresh download died with "Cannot find module"
 *   · counter.cmd — [TILL-118]'s double-click launcher, and what its desktop shortcut points AT
 * tests/connector-kit.test.js now holds this list against what the programs actually require.
 */
/* ⭐ signin-ui.js (2026-10-08): the one sign-in window, a byte copy of web public/app/signin-ui.js (scripts/vendor-till.cjs) — the till mounts CBSignin */
const KIT_NAMES = [
  'core.js',
  'index.js',
  'setup.js',
  'start.cmd',
  'counter.cmd',
  'run-hidden.vbs',
  'till.js',
  'till.html',
  'signin-more-ways.js', 'signin-session.js', 'signin-ui.js',
  'their-bill.js',
  'counter-bill.js',
  'tax-slab-ui.js', 'till-dayrep.js', 'cb-words.js', 'strings-hi.js', 'strings-ar.js', 'till-slip.js', 'till-send.js',
  'printer.js',
  'rollup.js',
  'orders.js',
  'orderhub.js',
  'signin.js',
  'money.js',
  'fake-tally.js',
  'fake-zoho.js',
  'fake-gofrugal.js',
  'prove.js',
  'README.md',
  'adapters/tally.js',
  'adapters/csv.js',
  'adapters/zoho.js',
  'adapters/gofrugal.js',
  'docs/tally.md',
  'docs/zoho.md',
  'docs/csv.md',
  'docs/gofrugal.md',
  'samples/products.csv',
  'samples/profile.csv'
];
function kitFiles(adapter) {
  const names = KIT_NAMES;
  const out = [];
  for (const n of names) {
    const p = path.join(KIT, n);
    if (fs.existsSync(p)) out.push({ name: 'chitbridge-connector/' + n, data: fs.readFileSync(p) });
  }
  return out;
}

/**
 * ⭐⭐ THE UPDATE PATH (2026-09-08). A kit asks what it SHOULD be, compares it with what it HAS, and fetches only what differs.
 *
 *   GET /api/integrations/kit          → { version, at, files: [{ name, sha256, bytes }] }
 *   GET /api/integrations/kit/<name>   → that one file, exactly as the zip would have carried it
 *
 * ⚠️ THE PROGRAM DECIDES WHAT TO DO WITH WHAT IT FETCHES, NEVER THIS ROUTE. The page (till.html) is only served, so a kit writes it
 * at once; till.js and core.js are the running program, so a kit stages them and swaps at its next start, after checking they parse.
 * That rule lives in the kit (core.kitUpdate) because only the kit knows what is safe to replace while a shop is billing.
 * ⚠️ Nothing here is entity data: it is the same public kit every shop downloads. It is behind a key so that a kit that lost its
 * approval stops updating too, not because the bytes are secret.
 */
const crypto = require('crypto');
/** the file list of the connector kit with each file's sha256 and size */
function kitManifest() {
  const files = [];
  for (const n of KIT_NAMES) {
    const p = path.join(KIT, n);
    if (!fs.existsSync(p)) continue;
    const buf = fs.readFileSync(p);
    files.push({ name: n, sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length });
  }
  const version = crypto
    .createHash('sha256')
    .update(files.map((item) => item.name + ':' + item.sha256).join('|'))
    .digest('hex')
    .slice(0, 12);
  return { version, at: new Date().toISOString(), files };
}

// @does Signed-in caller -> we read the connector kit manifest -> the kit version, time and file list.
router.get('/kit', auth, ...filterFor('/kit'), (req, res) => {
  try {
    const manifest = kitManifest();
    /* every key of kitManifest is named here: a new key goes here AND into its shape (tools/api-allowlist.cjs --write), or the answer drops it uncounted */
    res.json({ version: manifest.version, at: manifest.at, files: manifest.files });
  } catch (e) {
    fromError(req, res, e); /* no old keys: before slice 1c this 500 was an HTML page */
  }
});
// @does A kit file name in the address (signed-in) -> we serve it only when it is on the kit list -> that kit file, or not found.
router.get('/kit/*', auth, schemaValidate(KIT_FILE_OPERATION), (req, res) => {
  try {
    /* ⚠️ the whitelist IS the path check: a name not on the list is not a file, whatever it looks like */
    const name = String(req.params[0] || '');
    if (KIT_NAMES.indexOf(name) < 0) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not part of the kit' } });
    const p = path.join(KIT, name);
    if (!fs.existsSync(p)) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } });
    const body = fs.readFileSync(p);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(body);
  } catch (e) {
    fromError(req, res, e); /* no old keys: before slice 1c this 500 was an HTML page */
  }
});

/** the instruction document of a connector, as markdown — shown on the Integrations screen and shipped in the kit */
// @does A connector id in the address (public) -> we read its instruction document -> the document as markdown, or not found.
router.get('/docs/:id', schemaValidate(DOCS_OPERATION), (req, res) => {
  try {
    const connector = CATALOGUE.find((x) => x.id === req.params.id);
    if (!connector) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } });
    const p = path.join(KIT, 'docs', connector.id + '.md');
    if (!fs.existsSync(p)) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'No document' } });
    const body = fs.readFileSync(p, 'utf8');
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.end(body);
  } catch (e) {
    fromError(req, res, e); /* no old keys: before slice 1c this 500 was an HTML page */
  }
});
function catalogueFor(country) {
  return CATALOGUE.concat(NOT_YET.filter((row) => country && row.for.includes(country)));
}
/** the signed-in shop's country (identities.country) — one read; null when anonymous or unset */
async function countryOf(req) {
  if (!req.identity) return null;
  const r = await query('SELECT country FROM identities WHERE identity_id = $1', [auth.entityOf(req)]).catch(
    logger.orElse('integrations countryOf: the read failed — answered with none', { rows: [] })
  );
  return r.rows[0] && r.rows[0].country ? String(r.rows[0].country).toUpperCase() : null;
}

/* signed in → the zip carries a key; anonymous (a bare link) → the placeholder, as before. auth only runs when credentials are offered. */
const authIfOffered = (req, res, next) => (req.headers.authorization || req.headers['x-api-key'] ? auth(req, res, next) : next());
// @does Optionally signed in, with the shop country -> we list the connectors available for that country with download links -> the connector catalogue.
router.get('/catalogue', authIfOffered, ...filterFor('/catalogue'), async (req, res) => {
  try {
    const country = await countryOf(req);
    const connectors = catalogueFor(country).map((connector) => {
      const row = Object.assign({}, connector, {
        download: '/api/integrations/download/' + connector.id,
        docs: '/api/integrations/docs/' + connector.id,
        may: mayFor(connector, country)
      });
      delete row.fits;
      delete row.for;
      return row;
    });
    res.json({ connectors });
  } catch (e) {
    fromError(req, res, e); /* ⚠️ was outside any try: a failing country pack left the request unanswered — no old keys to keep */
  }
});
// @does A connector id in the address, optionally signed in -> we pack that connector, with the shop key when signed in -> the connector kit file, or a refusal if not allowed here.
router.get('/download/:id', authIfOffered, schemaValidate(DOWNLOAD_OPERATION), async (req, res) => {
  try {
    const c = CATALOGUE.find((x) => x.id === req.params.id);
    if (!c) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } });
    const may = mayFor(c, await countryOf(req));
    if (!may.ok) return problem(req, res, { status: 409, code: may.code, detail: may.why, legacy: { error: may.why, code: may.code, message: may.why } });
    const adapter = c.adapters.includes(textOf(req.query.adapter, { trim: false })) ? String(req.query.adapter) : c.default_adapter;
    const base = require('../lib/public-base').apiBase(req);
    /* HX1: the site the counter's "open ChitBridge" link opens — PUBLIC_WEB_BASE, else the page that asked for the kit (its Origin) */
    const origin = String(req.get('origin') || '');
    const web = require('../lib/public-base').webBase() || (/^https?:\/\/[^/\s]+$/.test(origin) ? origin : null);
    /* ⭐ THE KEY IS INSIDE (Athi, 2026-09-06: "download option should autofill everything"): a session download mints a connector key named
       for this kit and writes it into connector.json — the "shown once" is the zip itself. `configured:false` sends start.cmd through setup
       (Tally port, company, ledgers) before it ever watches. An anonymous download, or the 20-key limit, falls back to the placeholder. */
    let key = 'PASTE THE KEY FROM SETTINGS › INTEGRATIONS (scope: connector)',
      minted = null;
    /* SEC-FIX3 S8: a key writes (products, prices, GSTIN), and hat-gate lets every GET through — so only the OWNER's download carries one;
       a co-assist's zip holds the placeholder (a key's power never exceeds its maker's access) */
    if (req.identity && isOwner(req)) {
      /* ⚠️ THE COUNTER'S KEY IS A TILL KEY. Its four calls (snapshot · engine · chits/send · bills) are behind the 'till' scope, and a
         till key may address nobody but itself — which is the whole point of it. A kit minted with the connector scopes could not read
         the shop it was downloaded for (found 2026-09-08). */
      const scopes = c.id === 'till' ? ['till'] : ['connector', 'services'];
      try {
        minted = await require('../lib/api-keys').mint(auth.entityOf(req), req.identity, {
          name: 'kit ' + c.id + ' · ' + new Date().toISOString().slice(0, 10),
          scopes: scopes
        });
        key = minted.key;
      } catch (e) {
        console.log('kit download: key not minted —', e && e.message);
      }
    }
    const cfg = {
      api: base,
      web,
      key,
      configured: false,
      adapter,
      name: c.name,
      tally: { url: 'http://localhost:9000', company: null, partyLedger: 'Cash', salesLedger: 'Sales', voucherType: 'Sales' },
      csv: { products: 'products.csv', orders: 'orders' },
      zoho: {
        base: 'https://www.zohoapis.in',
        org: '',
        token: '',
        customer_name: 'Walk-in'
      } /* blank, never a placeholder: setup fills these and a placeholder would pass for an answer */
    };
    const files = kitFiles(adapter).concat([
      { name: 'chitbridge-connector/connector.json', data: JSON.stringify(cfg, null, 2) + '\n' },
      {
        name: 'chitbridge-connector/START.txt',
        data:
          'ChitBridge connector — ' +
          c.name +
          '\n\n1. On the Tally PC: F1 › Settings › Connectivity › TallyPrime acts as Both · Enable ODBC: Yes · port 9000. Keep the company open.\n2. Double-click start.cmd in this folder. That is all.\n   It installs Node.js if the PC has none, asks a few questions (where Tally listens, company, ledgers, Educational edition), tests both ends,\n   syncs your products, registers itself to run on its own (Windows restarts it after a crash or reboot) and starts watching for orders.\n\nYour key is already inside connector.json' +
          (minted
            ? ' (Settings › Integrations › Your keys: "' + minted.name + '", last4 ' + minted.last4 + ')'
            : ' — no: this zip was fetched without signing in; paste a key from Settings › Integrations, scope connector') +
          '. Keep this folder private.\n\n3. Approve this PC once in ChitBridge › Settings › Integrations › Running connectors (it shows this PC and your Tally company; automatic when the Tally GSTIN equals your profile GSTIN).\n\nHOW YOU KNOW IT WORKED: the window prints Products: read N; ChitBridge › Catalogue shows your Tally items; Settings › Integrations shows this connector as live.\n\nEverything else, with a table of what each failure message means: docs/' +
          c.id +
          '.md\n'
      }
    ]);
    const buf = zip(files);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="chitbridge-connector-' + c.id + '.zip"');
    res.setHeader('Content-Length', String(buf.length));
    res.end(buf);
  } catch (e) {
    fromError(req, res, e); /* ⚠️ was outside any try: a failing country pack left the request unanswered — no old keys to keep */
  }
});

/* the checked-in connectors: ONE statement and row shape — lib/connector-rows.js (SET-35: the Home card reads it too); health stays routes/connectors' */
const { KIT_ROWS, rowOut, connectorsOf, unknownKits } = require('../lib/connector-rows');
// @does A connector's name, host and state sent with its key -> we record that this connector is alive -> the saved status.
router.post('/heartbeat', auth, auth.requireScope('connector'), schemaValidate(HEARTBEAT_OPERATION, KIT_REFUSAL()), async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const b = req.body || {};
    const kit_id = String(b.id || (b.name || 'connector') + '@' + (b.host || 'unknown')).slice(0, 120);
    const name = String(b.name || 'connector').slice(0, 80),
      host = String(b.host || '').slice(0, 80);
    /* ⭐ THE HANDSHAKE (Athi, 2026-09-06: "if I sign into my account on another store's PC and run the installer… there should be an
       authentication process — how does the handshake happen that this is the right store and the right installation?"). Decided here,
       enforced in middleware/auth.js. A connector key is approved for ONE PC (host). In order:
         1. the owner already approved THIS PC by hand → approved (their decision stands, whatever the GSTINs say);
         2. the Tally company's GSTIN equals the account's → approved (the strongest proof of the right store, nobody clicks);
         3. both have a GSTIN and they differ → pending, and the reason says so loudly (wrong store, or wrong account);
         4. approved earlier on THIS PC → still approved;  5. approved earlier on ANOTHER PC → pending again ("new PC");
         6. nothing known → pending: Settings › Integrations › Running connectors › Approve this PC (host · Tally company). */
    const keysMod = require('../lib/api-keys');
    const jti = req.api_key && req.api_key.jti;
    let enrol = null;
    if (jti) {
      const list = await keysMod.listOf(entity_id);
      const rec = list.find((item) => item && String(item.jti) === String(jti)) || null;
      const prior = (rec && rec.enrol) || null;
      const t = b.tally && typeof b.tally === 'object' ? b.tally : {};
      const norm = (g) =>
        String(g || '')
          .replace(/\s/g, '')
          .toUpperCase();
      const me = await boundRead(query, entity_id, 'SELECT gstn FROM identities WHERE identity_id = $1', [entity_id]).catch(
        logger.orElse('integrations POST /heartbeat: the read failed — answered with none', { rows: [] })
      );
      const myG = norm(me.rows[0] && me.rows[0].gstn),
        theirG = norm(t.gstin);
      const sameHost = !!(prior && prior.host && host && prior.host === host);
      let approved, reason;
      /* ⚠️ the owner's approval is FOR ONE HOST (found by INT-01, run 30: the click on STORE-PC rode along to THIRD-PC and let a wrong GSTIN through) */
      const ownerHere = !!(prior && prior.approved_by && prior.approved_host && host && prior.approved_host === host);
      if (ownerHere) {
        approved = true;
        reason = 'approved by the owner';
      } else if (myG && theirG && myG === theirG) {
        approved = true;
        reason = 'gstin match';
      } else if (myG && theirG) {
        approved = false;
        reason = 'gstin mismatch — Tally company says ' + theirG + ', this account says ' + myG + ' (wrong store, or wrong account)';
      } else if (prior && prior.approved === true && (sameHost || !prior.host || !host)) {
        approved = true;
        reason = prior.reason || 'approved';
      } else if (prior && prior.approved === true) {
        approved = false;
        reason = 'new PC ' + host + ' — the approved PC was ' + prior.host;
      } else {
        approved = false;
        reason = 'awaiting approval';
      }
      enrol = {
        approved,
        reason,
        host: host || null,
        company: String(t.company || '').slice(0, 120) || null,
        gstin: theirG || null,
        at: new Date().toISOString(),
        approved_by: ownerHere ? prior.approved_by : null,
        approved_at: ownerHere ? prior.approved_at : null,
        approved_host: ownerHere ? prior.approved_host : null
      };
      if (rec) await keysMod.setEnrol(entity_id, jti, enrol);
    }
    /* ⭐ did the OTHER system answer this run? A connector checks in whether or not Tally is open, so "live" was never the same
       question as "reachable" (Athi, 2026-09-07: "does the system automatically know when Tally is up and running?"). */
    const src =
      b.source && typeof b.source === 'object'
        ? {
            ok: b.source.ok === true ? true : b.source.ok === false ? false : null,
            at: String(b.source.at || new Date().toISOString()).slice(0, 40),
            why: b.source.why ? String(b.source.why).slice(0, 160) : null
          }
        : null;
    const patchCfg = {
      kit: true,
      kit_id,
      adapter: String(b.adapter || '').slice(0, 40),
      version: String(b.version || '').slice(0, 20),
      key_jti: (req.api_key && req.api_key.jti) || null,
      counters: b.counters && typeof b.counters === 'object' ? b.counters : {},
      note: String(b.note || '').slice(0, 200),
      enrol
    };
    if (src) patchCfg.source = src;
    const have = await boundRead(query, entity_id,
      `SELECT identity_id FROM identities WHERE parent_entity_id = $1 AND identity_type = 'actor' AND connector_type IS NOT NULL AND connector_config->>'kit_id' = $2`,
      [entity_id, kit_id]
    );
    let actor_id = have.rows[0] && have.rows[0].identity_id,
      created = false;
    if (!actor_id) {
      /* the kit's first heartbeat: the connector ACTOR the co-assist rail lists — same row shape routes/connectors.js creates */
      actor_id = uuidv4();
      created = true;
      await query(
        `INSERT INTO identities (identity_id, bridge_id, display_name, actor_key, actor_type, parent_entity_id, actor_role, phone, max_tasks, identity_type, status, break_status, hat, connector_type, site, connector_config, last_seen, entity_kind, country)
                   /* ⚠️ WAS 'human' with 10 tasks (Athi, 2026-09-06, the co-assist card: "the type says human? and the hat says editor"). A kit is a
                      CONNECTOR: it takes no tasks (0), it has no login, and the hat stays 'act' — it writes products and stock. */
                   VALUES ($1,$2,$3,$4,'connector',$5,NULL,NULL,0,'actor','active','active','act','erp',$6,$7,NOW(),'actor',
                           ${frag(shopCountrySql(5))})` /* GOV-AU1: the shop's country, never a default */,
        [actor_id, generateBridgeId(), name, uuidv4(), entity_id, host || null, JSON.stringify(patchCfg)]
      );
    } else {
      /* self-healing: a kit actor minted as 'human · 10 tasks' before 2026-09-06 becomes a connector on its next heartbeat — no migration to run */
      await query(
        `UPDATE identities SET last_seen = NOW(), display_name = $2, site = COALESCE($3, site), connector_config = COALESCE(connector_config,'{}'::jsonb) || $4::jsonb,
                     actor_type = 'connector', max_tasks = 0 WHERE identity_id = $1`,
        [actor_id, name, host || null, JSON.stringify(patchCfg)]
      );
    }
    /* ⭐ the trigger the kit obeys (Athi, 2026-09-06: "there must be some trigger to be allowed to go to Tally") — Settings › Governance › Orders go to the books */
    let books_at = 'accepted',
      overdue_hours = 12;
    let owner = {};
    try {
      const pf = await boundRead(query, entity_id, 'SELECT policy_flags FROM identities WHERE identity_id = $1', [entity_id]);
      const f = (pf.rows[0] && pf.rows[0].policy_flags) || {};
      if (/^(received|accepted|completed|manual)$/.test(String(f.books_at || ''))) books_at = String(f.books_at);
      if (Number(f.books_overdue_hours) > 0) overdue_hours = Number(f.books_overdue_hours);
      if (f.stream_owner && typeof f.stream_owner === 'object') owner = f.stream_owner;
    } catch (e) {
      logger.fellBack('integrations POST /heartbeat: the read failed — carried on without it', e);
    }
    /**
     * ⭐⭐ THE CLAIM (2026-09-07). A connector says which streams it can carry; an unowned stream becomes its, an owned one stays where
     * it is, and the answer tells it what it may do. First come, because the common account has ONE system and must never be asked a
     * question about ownership; Settings is where a second system takes a stream over.
     * ⚠️ ONLY AN APPROVED CONNECTOR CLAIMS — otherwise a kit that is still waiting for the owner's click could take a stream from the
     * connector that is actually running.
     */
    const STREAMS = ['products', 'stock', 'profile', 'order', 'purchase', 'receipt', 'party'];
    let owns = [];
    const mine = Array.isArray(b.streams) ? b.streams.map((x) => String(x)).filter((x) => STREAMS.includes(x)) : [];
    if (mine.length && (!enrol || enrol.approved)) {
      const claims = {};
      let changed = false;
      for (const st of mine) {
        if (!owner[st]) {
          claims[st] = kit_id;
          changed = true;
        }
      }
      if (changed) {
        owner = Object.assign({}, owner, claims);
        try {
          await require('../lib/policy').set(entity_id, { stream_owner: owner });
        } catch (e) {
          console.log('stream claim:', e && e.message);
        }
      }
      owns = mine.filter((item) => owner[item] === kit_id);
    }
    res.json({
      ok: true,
      id: kit_id,
      actor_id,
      created,
      seen: new Date().toISOString(),
      approved: enrol ? enrol.approved : true,
      reason: enrol ? enrol.reason : null,
      policy: { books_at, books_overdue_hours: overdue_hours },
      owns: mine.length ? owns : null,
      stream_owner: owner
    });
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});
/* K-1 (API-10): a connector id that is not a uuid names no connector — the unknown-connector 404, before the database answers in a 500 */
router.param('actor_id', uuidParam({ detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } }));
/** the owner approves a PC (session only): the key behind that connector row may now do its work; a later heartbeat from the same host stays approved */
/** R2-05: the record says "approved by the owner", so only the owner writes it: a co-assist of any hat is refused here (the one owner test, lib/owner.js); a key goes on and is answered KEY_CANNOT_DECIDE */
const approverIsOwner = (req, res, next) =>
  req.api_key || isOwner(req)
    ? next()
    : problem(req, res, { status: 403, code: 'OWNER_ONLY', detail: OWNER_ONLY_WORDS, legacy: { error: 'Forbidden', code: 'OWNER_ONLY', may: false, why: OWNER_ONLY_WORDS, message: OWNER_ONLY_WORDS } });
// @does A connector id in the address (signed-in owner, never a key) -> we approve its enrolment so it may connect -> the enrolment now approved.
router.post('/:actor_id/approve', auth, schemaValidate(APPROVE_OPERATION), approverIsOwner, async (req, res) => {
  try {
    if (req.api_key) return problem(req, res, { status: 403, code: 'KEY_CANNOT_DECIDE', detail: SAID.approveKey, legacy: { error: 'Forbidden', message: SAID.approveKey } });
    const entity_id = auth.entityOf(req);
    const r = await query(
      `SELECT identity_id, site, connector_config FROM identities WHERE identity_id = $1 AND parent_entity_id = $2 AND identity_type = 'actor' AND connector_type IS NOT NULL`,
      [req.params.actor_id, entity_id]
    );
    const a = r.rows[0];
    if (!a) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } });
    const c = a.connector_config || {};
    if (!c.key_jti) return problem(req, res, { status: 400, code: 'CONNECTOR_HAS_NO_KEY', detail: SAID.noKey, legacy: { error: 'No key', message: SAID.noKey } });
    const hostNow = (c.enrol && c.enrol.host) || a.site || null;
    const patch = {
      approved: true,
      reason: 'approved by the owner',
      host: hostNow,
      approved_host: hostNow,
      approved_by: req.identity.identity_id,
      approved_at: new Date().toISOString()
    };
    const enrol = await require('../lib/api-keys').setEnrol(entity_id, c.key_jti, patch);
    await query(`UPDATE identities SET connector_config = COALESCE(connector_config,'{}'::jsonb) || $2::jsonb WHERE identity_id = $1`, [
      a.identity_id,
      JSON.stringify({ enrol: Object.assign({}, c.enrol || {}, patch) })
    ]);
    res.json({ ok: true, enrol });
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});
/**
 * ⭐ THE BOOKS SAY SO ON THE TASK (Athi, 2026-09-06: "there must be a detail somewhere in the task that it has been written to Tally").
 * POST /api/integrations/books { chit_id, kind: order|receipt|purchase, system, ref, outcome: ok|failed|dry|skipped, why?, at? }
 * — the kit's write-back after every push, onto MY copy of the chit (business_json.books[kind]); never a second voucher, only the record
 * of the one that went (or did not). A connector key with scope connector; the bell rings for the entity so an open Task repaints.
 */
const REF_MAX = 120; /* the longest voucher reference kept; a longer one is cut and logged */
/** the ref the record keeps: at most REF_MAX characters; a longer one is cut and the log says so (the kit swallows a refusal, so the shop would never learn it) */
function refKept(body) {
  if (body.ref == null) return null;
  const ref = String(body.ref);
  if (ref.length > REF_MAX) logger.warn('integrations POST /books: the kit sent a ref of ' + ref.length + ' characters; kept the first ' + REF_MAX, { chit_id: body.chit_id });
  return ref.slice(0, REF_MAX);
}
// @does A chit id with kind, system, reference and outcome from a connector key -> we note on our copy of the chit what the books system did with it -> the saved record.
router.post('/books', auth, auth.requireScope('connector'), schemaValidate(BOOKS_OPERATION, BOOKS_REFUSAL), async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const b = req.body || {};
    const kind = /^(order|receipt|purchase)$/.test(String(b.kind || '')) ? String(b.kind) : 'order';
    const rec = {
      system: String(b.system || 'books').slice(0, 40),
      ref: refKept(b),
      outcome: /^(ok|failed|dry|skipped)$/.test(String(b.outcome || '')) ? String(b.outcome) : 'ok',
      why: b.why ? String(b.why).slice(0, 300) : null,
      at: b.at ? String(b.at).slice(0, 40) : new Date().toISOString(),
      host: String(b.host || '').slice(0, 80) || null,
      actor_id: req.identity.identity_id
    };
    const r = await require('../db').withEntity(entity_id, (db) =>
      db.query(
        `UPDATE chit_header SET business_json = COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('books', COALESCE(business_json->'books', '{}'::jsonb) || jsonb_build_object($1::text, $2::jsonb))
        WHERE chit_id = $3 AND entity_id = $4 RETURNING chit_id`,
        [kind, JSON.stringify(rec), b.chit_id, entity_id]
      )
    );
    if (!r.rows.length) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } });
    /* ⭐ every answer is kept, not just the last one (2026-09-07): books[kind] is what the Task shows, books_log is what reconciliation
       reads when two systems answered for one order — a duplicate then SHOWS instead of hiding behind the newer row. */
    try {
      await require('../db').withEntity(entity_id, (db) =>
        db.query(
          `UPDATE chit_header SET business_json = COALESCE(business_json,'{}'::jsonb) || jsonb_build_object('books_log',
         (COALESCE(business_json->'books_log','[]'::jsonb) || jsonb_build_array($1::jsonb)))
        WHERE chit_id = $2 AND entity_id = $3`,
          [JSON.stringify(Object.assign({ kind }, rec)), b.chit_id, entity_id]
        )
      );
    } catch (e) {
      logger.fellBack('Tally books: the answer is on the Task but was not added to books_log — reconciliation will not see this one', e);
    }
    try {
      require('../lib/events').emit([entity_id], { kind: 'chit', id: b.chit_id, note: 'books' });
    } catch (e) {
      logger.fellBack('Tally books: the bell did not ring — an open Task shows the books answer on its next refresh', e);
    }
    res.json({ ok: true, kind, books: rec });
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});
// @does Signed-in shop with an optional page -> we read its connectors and when each was last seen -> a page of connector status.
router.get('/status', auth, schemaValidate(STATUS_OPERATION), ...filterFor('/status'), async (req, res) => {
  try {
    const r = await query(KIT_ROWS + ' ORDER BY last_seen DESC NULLS LAST', [auth.entityOf(req)]);
    const page = pageLimit.pageOut('connectors', r.rows.map(rowOut), pageLimit.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX));
    /* every key of pageLimit.pageOut is named here: a new key goes here AND into its shape (tools/api-allowlist.cjs --write), or the answer drops it uncounted */
    res.json({ connectors: page.connectors, total: page.total, page: page.page, limit: page.limit, capped: page.capped, cap_note: page.cap_note, outside: require('../lib/connector-state').statesOf() /* ERR-8: AI · e-mail · WhatsApp · speech, each connected / not_set_up / down with the register's code, sentence and hint */ });
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});
const SQL_RECONCILE = `SELECT ch.chit_id, ch.direction, ch.purpose, ch.auto_subject, ch.manual_subject, ch.created_at, ch.all_recipients,
              ch.business_json->'books' AS books, (ch.business_json ? 'books_request') AS asked, ch.business_json->'books_skip' AS skip,
              cs.current_status, cs.updated_at AS status_at
         FROM chit_header ch
         JOIN chit_status cs ON cs.chit_id = ch.chit_id AND cs.entity_id = ch.entity_id AND cs.direction = ch.direction
        WHERE ch.entity_id = $1 AND ch.purpose IN ('order','offer') AND cs.deleted_at IS NULL
          AND ch.created_at > NOW() - ($2 || ' days')::interval
        ORDER BY ch.created_at DESC LIMIT 500`;
/**
 * ⭐⭐ WHO OWNS WHICH STREAM — read it, and hand one over (2026-09-07).
 * GET  /api/integrations/streams  → the map, and the connectors that could carry each.
 * PUT  /api/integrations/streams  { stream: kit_id | null } → give a stream to a connector, or leave it unowned.
 * The claim itself is automatic (heartbeat); this is for the day a migration ends and Tally takes the books over from the POS.
 */
const STREAM_LIST = [
  { id: 'products', label: 'Products', dir: 'in', what: 'the item list this account sells from' },
  { id: 'stock', label: 'Stock', dir: 'in', what: 'counted quantities, stamped with when they were read' },
  { id: 'profile', label: 'Profile', dir: 'in', what: 'the business name, address and GSTIN as the books hold them' },
  { id: 'order', label: 'Sales voucher', dir: 'out', what: 'an order you received becomes a sales invoice' },
  { id: 'purchase', label: 'Purchase voucher', dir: 'out', what: 'an order you placed becomes a purchase bill' },
  { id: 'receipt', label: 'Receipt', dir: 'out', what: 'a payment you marked becomes a receipt against the invoice' },
  { id: 'party', label: 'Parties', dir: 'out', what: 'a counterparty becomes a customer or supplier record' }
];
// @does Signed-in shop -> we read which data streams exist, which system owns each, and its connectors -> the streams, their owners and connectors.
router.get('/streams', auth, ...filterFor('/streams'), async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const flags = await require('../lib/policy').get(entity_id);
    res.json({ streams: STREAM_LIST, owner: flags.stream_owner || {}, connectors: await connectorsOf(entity_id) });
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});
/** a value that leaves a stream unowned (null, '' or false) */
const leavesUnowned = (value) => value === null || value === '' || value === false;
/** the owners a PUT /streams body hands streams to: every named stream's value except the ones that leave it unowned */
const namedOwners = (body) => STREAM_LIST.map((stream) => body[stream.id]).filter((owner) => owner !== undefined && !leavesUnowned(owner));
/** the owner map after a PUT /streams body: the streams it names (an unowned value clears one), and how many it named */
function ownersAfter(current, body) {
  const next = Object.assign({}, current);
  let touched = 0;
  for (const stream of STREAM_LIST.map((item) => item.id)) {
    if (!(stream in body)) continue;
    touched++;
    if (leavesUnowned(body[stream])) delete next[stream];
    else next[stream] = String(body[stream]).slice(0, 120);
  }
  return { next, touched };
}
// @does Which system owns each data stream (signed-in person, never a key) -> we save those owners for the shop -> the streams as saved.
router.put('/streams', auth, schemaValidate(STREAMS_SET_OPERATION), async (req, res) => {
  try {
    if (!req.identity || req.api_key) return problem(req, res, { status: 403, code: 'KEY_CANNOT_DECIDE', detail: SAID.streamsKey, legacy: { error: 'Forbidden', message: SAID.streamsKey } });
    const entity_id = auth.entityOf(req);
    const b = req.body || {};
    const policy = require('../lib/policy');
    const strangers = await unknownKits(entity_id, namedOwners(b));
    if (strangers.length) return problem(req, res, { status: 422, code: 'STREAM_OWNER_UNKNOWN', detail: STREAM_OWNER_SAID, legacy: { error: 'Not a connector', message: STREAM_OWNER_SAID } });
    const flags = await policy.get(entity_id);
    const { next, touched } = ownersAfter(flags.stream_owner || {}, b);
    if (!touched) return problem(req, res, { status: 400, code: 'NO_STREAM_NAMED', detail: SAID.noStream, legacy: { error: 'validation', message: SAID.noStream } });
    const after = await policy.set(entity_id, { stream_owner: next });
    res.json({ ok: true, owner: after.stream_owner || {} });
  } catch (e) {
    /* a map the policy refuses (its only refusal is a 400) says why; anything else is a fault of ours and says nothing of its cause — it sent the raw error text before slice 1c */
    if (e && e.status === 400)
      return problem(req, res, { status: 400, code: 'INTEGRATION_BAD_REQUEST', detail: String(e.message), legacy: { error: 'Failed', message: String(e.message) } });
    fromError(req, res, e, FAILED_LEGACY);
  }
});

/**
 * ⭐⭐ RECONCILIATION — did what left this account actually land in the books? (2026-09-07)
 * GET /api/integrations/reconcile?days=30 → one row per order, its state, and the counts.
 *   booked   the books answered with a reference        refused  the books refused, with the reason (retried every 5 min)
 *   waiting  the trigger has not released it yet        due      released, no answer yet
 *   overdue  due for longer than books_overdue_hours — the answer to "is it posted before the next day?"
 * ⚠️ THIS RECONCILES DISPATCH, NOT BALANCES. It proves every order reached the other system once; comparing our sales total against
 * theirs for a period needs a read back per system (only Tally has one today) and is deliberately not claimed here.
 */
/**
 * ⭐ NOT FOR THE BOOKS (2026-09-07). Some orders are simply not meant to become a voucher — a test, a duplicate, something settled
 * outside. The flag is on the chit, so the connector obeys it (core.booksGate) and stops retrying, and reconciliation stops asking for
 * a person. Reversible: sending false lifts it. Recorded with who and when — a row that vanishes with no trace is worse than a row.
 */
// @does A chit id and on or off (signed-in person, never a key) -> we mark that order as not meant for the books, or lift it, with who and when -> a skipped true or false.
router.post('/books/skip', auth, schemaValidate(SKIP_OPERATION, KIT_REFUSAL(CHIT_SAID)), async (req, res) => {
  try {
    if (req.api_key) return problem(req, res, { status: 403, code: 'KEY_CANNOT_DECIDE', detail: SAID.skipKey, legacy: { error: 'Forbidden', message: SAID.skipKey } });
    const entity_id = auth.entityOf(req);
    const b = req.body || {};
    const on = b.on !== false;
    const rec = on ? { at: new Date().toISOString(), by: req.identity.identity_id, why: String(b.why || '').slice(0, 200) || null } : null;
    const r = await require('../db').withEntity(entity_id, (db) =>
      db.query(
        on
          ? `UPDATE chit_header SET business_json = COALESCE(business_json,'{}'::jsonb) || jsonb_build_object('books_skip', $1::jsonb)
              WHERE chit_id = $2 AND entity_id = $3 RETURNING chit_id`
          : `UPDATE chit_header SET business_json = (COALESCE(business_json,'{}'::jsonb) - 'books_skip')
              WHERE chit_id = $2 AND entity_id = $3 RETURNING chit_id`,
        [JSON.stringify(rec), b.chit_id, entity_id]
      )
    );
    if (!r.rows.length) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } });
    res.json({ ok: true, skipped: on });
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});

/** a readable counterparty from all_recipients: the first entry that is not the sender, by whatever name it carries */
function nameOfParty(list) {
  const rows = Array.isArray(list) ? list : [];
  const pick = rows.filter((x) => x && typeof x === 'object' && String(x.role || '').toLowerCase() !== 'sender')[0] || rows[0] || null;
  if (!pick) return null;
  if (typeof pick === 'string') return pick;
  return pick.display_name || pick.name || pick.user_id || pick.handle || null;
}
// @does Signed-in shop with an optional number of days -> we check each order for an answer from the books system -> one row per order with its state and the counts.
router.get('/reconcile', auth, schemaValidate(RECONCILE_OPERATION), ...filterFor('/reconcile'), async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const days = Math.min(Math.max(parseInt(req.query.days || '30', 10) || 30, 1), 365);
    const flags = await require('../lib/policy').get(entity_id);
    const at = String(flags.books_at || 'accepted'),
      hrs = Number(flags.books_overdue_hours) || 12;
    const { withEntity } = require('../db');
    const rows = await withEntity(entity_id, (db) => db.query(SQL_RECONCILE, [entity_id, String(days)]));
    const released = (r) => {
      const st = String(r.current_status || '');
      if (r.asked) return r.status_at || r.created_at;
      if (at === 'received') return r.created_at;
      if (at === 'accepted') return /^(accepted|in_progress|partial|completed)$/.test(st) ? r.status_at || r.created_at : null;
      if (at === 'completed') return st === 'completed' ? r.status_at || r.created_at : null;
      return null; /* manual: only "Send to books" releases it */
    };
    /* ⭐ when did a connector first arrive? Nothing released before that could have been booked, so it is not late (2026-09-07). */
    let since = null;
    try {
      const c = await boundRead(query, entity_id,
        "SELECT MIN(created_at) AS t FROM identities WHERE parent_entity_id = $1 AND identity_type = 'actor' AND connector_type IS NOT NULL",
        [entity_id]
      );
      since = c.rows[0] && c.rows[0].t ? new Date(c.rows[0].t).getTime() : null;
    } catch (e) {
      logger.fellBack('integrations GET /reconcile: the read failed — carried on without it', e);
    }
    const now = Date.now();
    const out = rows.rows.map((item) => {
      const kind = item.direction === 'sent' ? 'purchase' : 'order';
      const b = (item.books && item.books[kind]) || null;
      const rel = released(item);
      const cancelled = /^(cancelled|rejected)$/.test(String(item.current_status || ''));
      let state = 'waiting';
      if (b && b.outcome === 'ok') state = 'booked';
      else if (item.skip) state = 'set_aside'; /* somebody said this one is not for the books */
      else if (b && b.outcome === 'failed') state = 'refused';
      else if (cancelled) state = 'skipped';
      else if (rel && since != null && new Date(rel).getTime() < since) state = 'before_connector'; /* nothing was listening yet */
      else if (rel) state = now - new Date(rel).getTime() > hrs * 3600 * 1000 ? 'overdue' : 'due';
      return {
        chit_id: item.chit_id,
        side: item.direction === 'sent' ? 'purchase' : 'sales',
        kind,
        set_aside: item.skip || null,
        subject:
          item.manual_subject ||
          item.auto_subject ||
          null /* the counterparty by NAME — all_recipients holds objects, and printing one gave the screen "[object Object]" (2026-09-07) */,
        party: nameOfParty(item.all_recipients),
        status: item.current_status,
        created_at: item.created_at,
        released_at: rel,
        state,
        system: b ? b.system : null,
        ref: b ? b.ref : null,
        why: b ? b.why : null,
        at: b ? b.at : null,
        host: b ? b.host : null
      };
    });
    const counts = out.reduce(
      (a, item) => {
        a[item.state] = (a[item.state] || 0) + 1;
        a.total++;
        return a;
      },
      { total: 0 }
    );
    const by_system = out
      .filter((item) => item.state === 'booked')
      .reduce((total, item) => {
        const k = item.system || 'books';
        total[k] = (total[k] || 0) + 1;
        return total;
      }, {});
    res.json({ days, books_at: at, overdue_hours: hrs, connector_since: since ? new Date(since).toISOString() : null, counts, by_system, rows: out });
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});

/* ── ON DEMAND (Athi: "does it read on demand, for example availability?"): the storefront asks, the bell carries the
      ask to the connector that holds it, the connector reads the source and writes the stamped figures; the storefront
      re-reads them a few seconds later. Public, per handle, rate-limited by the service limiter. ── */
async function entityOfHandle(h) {
  const r = await query(
    `SELECT identity_id FROM identities WHERE (user_id = $1 OR bridge_id = $1) AND identity_type = 'entity' AND status = 'active' LIMIT 1`,
    [String(h || '')]
  );
  return r.rows[0] ? r.rows[0].identity_id : null;
}
/**
 * ⭐ TOP-CORRECT (2026-10-14): the shop behind a PUBLIC handle, or null — null alike for "no such shop" and "its storefront is not open to
 * an anonymous caller", so a private shop is indistinguishable from none. The rule is the storefront's own reader, lib/catalogue-view
 * catalogueVisibility (viewer null = the anonymous storefront; `network` resolves to private for it; closed overrides; the operator's cap
 * binds) — routes/network-design.js reads stock by the same rule. These two doors answered any active shop, whatever it had chosen.
 */
async function publicEntityOfHandle(h) {
  const entity_id = await entityOfHandle(h);
  if (!entity_id) return null;
  const vis = await require('../lib/catalogue-view').catalogueVisibility({ entity_id, query, visibilityCap: require('../lib/visibility-cap'), viewer: null });
  return vis === 'private' ? null : entity_id;
}
/* K-1 (API-10): a handle holding a character text cannot store (a NUL) names no shop — the unknown-handle 404 (S41), before the database turns it into a 500 */
router.param('handle', textParam({ status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } }));
// @does A shop handle and optional codes (public) -> we ask any listening connector of that shop to re-read stock -> whether anyone is listening and an ask id.
/* S16: a public door that makes a shop's connector re-read its stock is capped PER SHOP, whatever the callers' addresses: ASK_PER_MINUTE asks a minute; the rest are told one is already on its way and nothing is emitted */
const ASK_PER_MINUTE = 6;
const askWindow = new Map(); /* entity_id → { start, n } */
/** the window map is swept of every shop whose minute has passed, once it grows past 5000 */
const sweepAskWindow = (now) => askWindow.size > 5000 && askWindow.forEach((slot, shop) => { if (now - slot.start >= 60000) askWindow.delete(shop); });
/** S16: true while this shop is under its ASK_PER_MINUTE asks in the current minute (and counts this one) */
function askRoom(entity_id) {
  const now = Date.now(), slot = askWindow.get(entity_id);
  if (!slot || now - slot.start >= 60000) {
    askWindow.set(entity_id, { start: now, n: 1 }); sweepAskWindow(now);
    return true;
  }
  return ++slot.n <= ASK_PER_MINUTE;
}
router.post('/ask/:handle/stock', schemaValidate(ASK_OPERATION), async (req, res) => {
  try {
    const entity_id = await publicEntityOfHandle(req.params.handle);
    if (!entity_id) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } });
    if (!askRoom(entity_id)) return res.json({ asked: false, listeners: 0, ask_id: null, note: 'a re-read of this shop is already on its way — the last stamped figures stand' });
    const ask_id = uuidv4();
    const n = require('../lib/events').emit([entity_id], {
      kind: 'ask',
      what: 'stock',
      ask_id,
      codes: Array.isArray(req.body && req.body.codes) ? req.body.codes.slice(0, 200) : []
    });
    res.json({
      asked: n > 0,
      listeners: n,
      ask_id,
      note: n ? 'a connector is listening — re-read the stock in a few seconds' : 'no connector is listening now — the last stamped figures stand'
    });
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});
// @does A shop handle in the address (public) -> we read the stock figures that shop shows publicly, if it is not private -> the available quantities, or not found.
router.get('/stock/:handle', schemaValidate(STOCK_OPERATION), ...filterFor('/stock/:handle'), async (req, res) => {
  try {
    const entity_id = await publicEntityOfHandle(req.params.handle);
    if (!entity_id) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_FOUND_SAID, legacy: { error: 'Not found' } });
    const stockRead = await require('../db').withEntity(entity_id, (db) =>
      db.query(`SELECT item_id, item_data->'avail' AS avail FROM catalogue_items WHERE entity_id = $1 AND is_active = true AND item_data ? 'avail' ORDER BY item_id`, [
        entity_id
      ])
    );
    const page = pageLimit.pageOut(
      'stock',
      stockRead.rows.map((item) => ({ item_id: item.item_id, avail: item.avail })),
      pageLimit.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX)
    );
    /* every key of pageLimit.pageOut is named here: a new key goes here AND into its shape (tools/api-allowlist.cjs --write), or the answer drops it uncounted */
    res.json({ stock: page.stock, total: page.total, page: page.page, limit: page.limit, capped: page.capped, cap_note: page.cap_note, at: new Date().toISOString() });
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});
/* ── THE PROFILE FROM THEIR SYSTEM (Athi, 2026-09-05): what we look for · where it comes from · how trusted ── */
const PM = require('../lib/profile-map');
// @does Signed-in shop -> we read its profile and show what we look for, where each piece can come from and how far it is trusted -> the profile map.
router.get('/profile-map', auth, ...filterFor('/profile-map'), async (req, res) => {
  try {
    const P = require('../lib/profile');
    const values = await P.profileValues(auth.entityOf(req));
    const out = Object.assign({ engine: 'chitbridge-profile-map', version: 1 }, bankFacts.cutMap(req, PM.assess(values)));
    const tn = values.trade_name,
      norm = (x) =>
        String(x == null ? '' : x)
          .replace(/\s+/g, '')
          .toLowerCase();
    if (tn && tn.other && norm(tn.other.value) !== norm(tn.value)) out.name_mismatch = { profile: tn.value, other: tn.other.value, source: tn.other.source };
    /* every key of PM.assess is named here (the answer is the library's, in its order; name_mismatch only when the trade name differs):
       a new key goes here AND into its shape (tools/api-allowlist.cjs --write), or the answer drops it uncounted */
    /* name_mismatch is absent, not undefined, when both names are the same (tests/shop-name: 'name_mismatch' in answer is false) */
    res.json(Object.assign({
      engine: out.engine,
      version: out.version,
      fields: out.fields,
      order: out.order,
      issues: out.issues,
      filled: out.filled,
      total: out.total,
      rungs: out.rungs,
      state_name: out.state_name
    }, out.name_mismatch ? { name_mismatch: out.name_mismatch } : null));
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});
/** CTR-182: does this connector profile post carry a tax number that differs from the shop's stored one? */
async function sendsOtherTaxId(req) {
  const sent = req.body && req.body.fields && req.body.fields.gstin;
  if (!sent) return false;
  const current = await require('../lib/profile').profileValues(auth.entityOf(req));
  return taxIdDoor.taxIdDiffers(current.gstin && current.gstin.value, sent);
}
// @does Shop profile fields read from their system, sent with a connector key -> we keep them with their source, refusing a different tax number -> the profile now held.
router.post('/profile', auth, auth.requireScope('connector'), schemaValidate(PROFILE_OPERATION, KIT_REFUSAL(PROFILE_FIELDS_SAID())), ...filterFor('/profile', 'POST'), taxIdDoor.gate(sendsOtherTaxId), bankFacts.gate((req) => !req.api_key && bankFacts.importChanges(auth.entityOf(req), req.body && req.body.fields)), taxIdDoor.homeGate((req) => require('../lib/tax-number-home').sendsOtherNumber(auth.entityOf(req), req.body && req.body.fields && req.body.fields.gstin, { fillEmpty: true })) /* ABN-HOME */ /* CTR-182: the tax number is the owner's; a connector key is not a person */, async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const posted = req.body || {};
    const P = require('../lib/profile');
    const source = String(posted.source || 'connector').slice(0, 40),
      as_of = posted.as_of && !isNaN(Date.parse(posted.as_of)) ? new Date(posted.as_of).toISOString() : new Date().toISOString();
    /* a connector key leaves a new bank number out and takes the rest (lib/bank-facts) */
    const held = await bankFacts.keyHeldBack(req, entity_id, posted.fields);
    const incoming = Object.entries(posted.fields || {})
      .filter(([k]) => PM.FIELDS.some((item) => item.key === k) && !held.keys.includes(k))
      .map(([k, val]) => ({ key: k, value: val, source, as_of, rung: 'copied' }));
    if (!incoming.length && !held.keys.length)
      return problem(req, res, { status: 400, code: 'INTEGRATION_BAD_REQUEST', detail: PROFILE_FIELDS_SAID(), legacy: { error: 'validation', message: PROFILE_FIELDS_SAID() } });
    const current = await P.profileValues(entity_id);
    const m = PM.merge(current, incoming);
    /* the checks raise what they can: a GSTIN with a good check digit becomes 'checked', and so on — before it is written */
    const a = PM.assess(m.values);
    for (const k of Object.keys(m.values))
      if (a.fields[k] && a.fields[k].rung && PM.rank(a.fields[k].rung) > PM.rank(m.values[k].rung)) m.values[k].rung = a.fields[k].rung;
    for (const k of Object.keys(a.fields))
      if (a.fields[k].derived && !m.values[k])
        m.values[k] = { value: a.fields[k].value, source: a.fields[k].source, as_of, rung: a.fields[k].rung || 'declared' };
    const w = incoming.length ? await P.applyProfileMap(entity_id, m.values, { source, as_of, who: req.identity && req.identity.identity_id }) : { rows: 0 };
    res.json(
      Object.assign({ message: (incoming.length ? 'Profile updated from ' + source : 'Nothing was updated') + held.words, written: m.written, kept: m.kept, rows: w.rows }, bankFacts.cutMap(req, PM.assess(await P.profileValues(entity_id))))
    );
  } catch (e) {
    fromError(req, res, e, FAILED_LEGACY);
  }
});
router.openapi = {
  paths: {
    '/api/integrations/kit': { get: KIT_OPERATION },
    '/api/integrations/kit/*': { get: KIT_FILE_OPERATION },
    '/api/integrations/docs/{id}': { get: DOCS_OPERATION },
    '/api/integrations/catalogue': { get: CATALOGUE_OPERATION },
    '/api/integrations/download/{id}': { get: DOWNLOAD_OPERATION },
    '/api/integrations/heartbeat': { post: HEARTBEAT_OPERATION },
    '/api/integrations/{actor_id}/approve': { post: APPROVE_OPERATION },
    '/api/integrations/books': { post: BOOKS_OPERATION },
    '/api/integrations/status': { get: STATUS_OPERATION },
    '/api/integrations/streams': { get: STREAMS_OPERATION, put: STREAMS_SET_OPERATION },
    '/api/integrations/books/skip': { post: SKIP_OPERATION },
    '/api/integrations/reconcile': { get: RECONCILE_OPERATION },
    '/api/integrations/ask/{handle}/stock': { post: ASK_OPERATION },
    '/api/integrations/stock/{handle}': { get: STOCK_OPERATION },
    '/api/integrations/profile-map': { get: PROFILE_MAP_OPERATION },
    '/api/integrations/profile': { post: PROFILE_OPERATION }
  },
  schemas: {}
};
module.exports = router;
module.exports.CATALOGUE = CATALOGUE;
/* the update path, reachable by tests/kit-update.test.js without a server: what a kit SHOULD be, and the list that bounds it */
module.exports.kitManifest = kitManifest;
module.exports.KIT_NAMES = KIT_NAMES;
