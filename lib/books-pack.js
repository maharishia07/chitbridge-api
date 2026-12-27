// @stage tested
// OWNS  the sealed books pack: its manifest (retention per country pack), its files, the Tally export beside it.
// CALLED BY routes/books.js (GET · POST /pack), lib/books-tally.
// FLOW  build(fy | exit) → entries · balances read → manifest (retention) → files → the sealed hash
// CARD 16-finance/books-pack
// @stage-note [BOOKS v2] The handover pack: month · year · exit — built by CBBookPack from the shop's rows, each file
// @stage-note hashed, the manifest chained to the previous pack, stored via lib/storage-object (Supabase, no SDK), acknowledged.
'use strict';
const CLOCK = require('./shop-clock');
/**
 * lib/books-pack.js — OFFLOAD AND HAND OVER (SPEC-books-v2 §6, RESEARCH-ledger-offload §5).
 *
 * ⭐ THE PACK IS CBBookPack.build's: SAF-T-shaped JSON, Tally XML, the trial balance (opening · movement · closing),
 *   ledgers, day book, ageing, a code book, and a manifest with every file's SHA-256, the control totals and the
 *   PREVIOUS pack's hash (so a missing or altered month breaks the chain where anyone can see it). This file reads the
 *   rows, hands the engine a hash function (node crypto), zips, stores, and records the row.
 * ⭐ Added here beside the engine's files: the change log (Rule 3) and, for a month, GSTR-1 JSON (lib/tax-lines).
 * ⭐ THE TALLY FILES are the connector adapter's (lib/books-tally.js), not the engine's tally.xml — manifest.tally_xml_status
 *   says 'adapter', or 'unverified' when it had to fall back.
 * ⚠️ NOTHING IS DELETED BECAUSE A PACK EXISTS. Only an ACKNOWLEDGED pack may later let detail older than the retention
 *   window be summarised away — and that purge is NOT built (it waits on Athi and a CA, SPEC-books §9).
 * ⚠️ A pack stays inside one financial year (the engine refuses otherwise). An EXIT pack is this year's, from its first
 *   day to today; earlier years are their own year packs — said in the manifest, never silently absent.
 */
const crypto = require('crypto');
const Books = require('./books');
const Engines = require('./books-engines');
const Store = require('./books-store');

const hashText = (text) =>
  crypto
    .createHash('sha256')
    .update(Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8'))
    .digest('hex');
function refuse(why) {
  const e = new Error(why);
  e.refused = true;
  return e;
}
/** CAT-127: a month pack is made from a LOCKED month (soft or hard) — the picker only offers those, and now the server says it too: 409 BOOKS_CONFLICT, in the shop's words */
async function refuseUnlockedMonth(handle, entity, kind, fiscalYear, period) {
  if (kind !== 'month') return;
  const months = await Store.periods(handle, entity, fiscalYear);
  const month = months.find((item) => Number(item.period) === period);
  if (!month || !Books.isLockedStatus(month.status)) throw Books.conflict('That month is not locked yet — lock it first. A month pack is made from a locked month.');
}
const addYears = (day, years) => require('./books-engines').addYears(day, years); /* the one year rule lives beside addDays (books-engines) */
/**
 * W2-BOOKS (2026-10-15): how long this pack may be kept before the law lets it go — the COUNTRY PACK's number (engines v1.48.0: IN 8 financial years,
 * Companies Act s.128(5) · AU 5 · AE 5), counted from the year end (an exit pack: from today). A pack that states no number dates nothing and says so —
 * never another country's figure. The platform's own records floor (policy.RECORDS_FLOOR_YEARS, CO3) sits beside it: nothing is retired inside it.
 */
function retentionOf(pack, from) {
  const years = typeof pack.retentionYears === 'number' && pack.retentionYears > 0 ? pack.retentionYears : null;
  const cite = (pack.records && pack.records.cite) || null,
    floor_years = require('./policy').RECORDS_FLOOR_YEARS;
  if (!years) {
    require('./logger').warn('books-pack: the ' + pack.id + ' pack states no retentionYears — the pack is kept with no delete_after');
    return {
      years: null,
      from,
      delete_after: null,
      cite,
      floor_years,
      why: 'The ' + pack.id + ' pack states no retention period: kept until the owner decides.'
    };
  }
  return { years, from, delete_after: addYears(from, years), cite, floor_years, why: null };
}

/**
 * ACC-225: the month pack's GSTR-1 (an Indian shop) from the ADOPTED engine through tax-lines.gstr1 — the file with its B2CL table, or why it is
 * pending (the engine's refusal in words, or a failure), never a half file. Adds to `files` or `pending`.
 */
async function addGstr1File(files, pending, entity, readings) {
  try {
    const taxCopy = require('./tax-copy');
    const taxLines = require('./tax-lines');
    const taxLedger = await taxCopy.ledgerFor(entity, readings.range.start.slice(0, 7));
    const gstr1 = taxLines.gstr1(taxLedger.ledger, taxLedger.me, taxLedger.bounds.period);
    if (taxLedger.dropped && taxLedger.dropped.length) pending.push('gstr1.json is not built: ' + taxLedger.dropped.length + ' bill(s) of the month could not be read just now (' + taxLedger.dropped.slice(0, 5).join(', ') + '). Build the pack again.');
    else if (gstr1.ok === false) pending.push('gstr1.json could not be built: ' + gstr1.why);
    else files.push({ name: 'gstr1.json', data: JSON.stringify(gstr1, null, 1) + '\n', rows: 1 });
  } catch (e) {
    pending.push('gstr1.json could not be built: ' + String(e && e.message).slice(0, 120));
  }
}
/** the day an exit pack ends on: a given day, else today in the shop's own zone (setting.timezone, else its country) — ONE reader, shop-clock.today */
const shopToday = (opt, setting) => opt.today || CLOCK.today(setting);

/** the day and rows a pack is made from, read inside ONE withEntity: ledger lines, parties, items, balances, change log, the last pack → { c, fy, range, raw, lines, partyRows, parties, items, me, billNos, balances, changes, last } */
async function readPackRows(entity, options, kind) {
  const { withEntity } = require('../db');
  return withEntity(entity, async (handle) => {
    const ledgerCtx = await Books.ledgerCtx(handle, entity);
    const today = shopToday(options, ledgerCtx.s); /* ACC-313: the SHOP's day (its zone), the same reader POST /entries dates by — never the UTC date */
    const enginePacks = Engines.packs();
    const fiscalYear = kind === 'exit' ? enginePacks.fiscalYearOf(today, ledgerCtx.pack) : String(options.fiscal_year || '');
    const range = kind === 'month' ? enginePacks.periodRange(fiscalYear, Number(options.period), ledgerCtx.pack) : enginePacks.fyRange(fiscalYear, ledgerCtx.pack);
    if (!range) throw refuse(kind === 'month' ? 'Which month?' : 'Which year?');
    if (kind === 'exit') range.end = today;
    await refuseUnlockedMonth(handle, entity, kind, fiscalYear, Number(options.period));
    const prev = Books.addDays(range.start, -1);
    const linesFrom = enginePacks.fiscalYearOf(prev, ledgerCtx.pack) === fiscalYear ? Books.monthStart(ledgerCtx.pack, prev) : range.start;
    const list = await require('./books-narration').saidAll(handle, entity, await Store.ledgerLines(handle, entity, linesFrom, range.end, null), 'narration'); /* P-D: the pack an auditor reads says an old stored id as the bill's number */
    const partyRows = await Store.parties(handle, entity);
    const parties = partyRows.map(packPartyOf);
    /* created_at is a MOMENT: its day is the shop's (dayOf), never Engines.ymd — that reads `date` columns */
    const dayOf = require('./books-hooks').dayOf,
      zone = ledgerCtx.s || null; /* the shop's zone (M210) */
    const items = (await Store.items(handle, entity, null, null)).filter((item) => dayOf(item.created_at, zone) <= range.end).map(Engines.itemOf);
    const shopIdentity = (await handle.query(`SELECT display_name, gstn, country FROM identities WHERE identity_id = $1`, [entity])).rows[0] || {};
    const billNos = await Store.billNos(handle, entity, Array.from(new Set(items.map((item) => String(item.against_ref)))));
    return {
      c: ledgerCtx,
      fy: fiscalYear,
      range,
      raw: list,
      lines: list.map(Engines.lineOf),
      partyRows,
      parties,
      items,
      me: shopIdentity,
      billNos,
      balances: await Books.yearBalances(handle, entity, fiscalYear, ledgerCtx),
      changes: await packChanges(handle, entity, range),
      last: await Store.lastPack(handle, entity)
    };
  });
}
/** the change log as the pack carries it (file and count): the shop's own days stay out, their names are the owner's words and whether a firm sees them is not decided; the log keeps them */
const packChanges = async (handle, entity, range) => (await Store.changes(handle, entity, range.start, range.end)).filter((row) => row.table_name !== 'shop_calendar_day');
/** a stored party row → the party the pack's engine reads */
function packPartyOf(item) {
  return {
    party_id: item.party_id,
    party_no: item.party_no,
    name: item.nickname || item.name,
    legal_name: item.legal_name,
    side: item.supplier && !item.customer ? 'supplier' : 'customer',
    state_code: item.state_code,
    tax_ids: item.gstin ? [{ scheme: 'GSTIN', value: item.gstin }] : []
  };
}
/** the journal entries (with their lines) of the pack's range, grouped by entry for the Tally adapter */
function entriesOfRange(readings) {
  const byEntry = new Map();
  readings.raw
    .filter((item) => Engines.ymd(item.posting_date) >= readings.range.start)
    .forEach((item) => {
      let entry = byEntry.get(item.entry_id);
      if (!entry) {
        entry = {
          entry_id: item.entry_id,
          entry_no: item.entry_no,
          posting_date: Engines.ymd(item.posting_date),
          event_type: item.event_type,
          narration: item.narration,
          lines: []
        };
        byEntry.set(item.entry_id, entry);
      }
      entry.lines.push({ code: item.code, party_id: item.party_id, dr_minor: Number(item.dr_minor), cr_minor: Number(item.cr_minor) });
    });
  return Array.from(byEntry.values());
}
/**
 * ⭐ THE TALLY FILES COME FROM THE CONNECTOR'S ADAPTER (critic M7) — the one Tally writer that has met a real TallyPrime —
 * through lib/books-tally.js, and REPLACE the engine's tally.xml. If that cannot be built the engine's file stays and the
 * manifest says 'unverified' with the reason: never a silent swap either way.
 * → { files, tally } — the file list to carry on with, and the manifest's tally status
 */
function tallyFilesFor(readings, files, bookPack) {
  /* ⭐ CX0: Tally XML and GSTR-1 are India's own (reg-in `export` · gst-returns) — another country's pack gets neither, and the manifest SAYS so.
     (accounts-packs v1.20 answers India's chart with `fallback: true` for a country it has no pack for — that is not India either.) */
  if (!isIndiaPack(readings)) return { files: files.filter((item) => item.name !== 'tally.xml'), tally: { status: 'not_for_country', why: "Tally files are India's — not built for this country." } };
  try {
    const currencyDecimals = require('./money').decimals(readings.c.pack.currency);
    const adapter = require('./books-tally').build({
      entries: entriesOfRange(readings),
      accounts: readings.c.chart,
      parties: readings.partyRows,
      items: readings.items,
      bill_nos: readings.billNos,
      company: null,
      dec: (m) => bookPack.dec(m, currencyDecimals)
    });
    return { files: files.filter((item) => item.name !== 'tally.xml').concat(adapter.files), tally: adapter.summary };
  } catch (e) {
    return {
      files,
      tally: {
        status: 'unverified',
        why:
          'The adapter could not build the Tally files (' +
          String(e && e.message).slice(0, 160) +
          ") — tally.xml here is the engine's own, never imported into TallyPrime."
      }
    };
  }
}
/** is this shop's pack India's own (not the fallback an unknown country is answered with) */
const isIndiaPack = (readings) => !readings.c.pack.fallback && String(readings.c.pack.id || readings.c.pack.country || '').toUpperCase() === 'IN';
/** the change log (Rule 3) as CSV text: at, by, table, row, field, old, new — every cell through the ONE spreadsheet guard */
function changeLogCsv(changes) {
  const cell = (v) => require('./csv').cell(v); /* MONEY-01 A2: the ONE spreadsheet guard (lib/csv.js), no local copy */
  return (
    ['at,by,table_name,row_id,field,old,new']
      .concat(
        changes.map((item) =>
          [item.at && item.at.toISOString ? item.at.toISOString() : item.at, item.by, item.table_name, item.row_id, item.field, item.old, item.new]
            .map(cell)
            .join(',')
        )
      )
      .join('\r\n') + '\r\n'
  );
}
/** store the zip in object storage when it is available → its path, or { path: null, error } when storing failed (the pack is still returned as bytes) */
async function storeZip(entity, packId, zipBytes) {
  try {
    const objects = require('./storage-object');
    if (!(await objects.available())) return { path: null };
    const path = String(entity) + '/books/' + packId;
    await objects.put(path, zipBytes, 'application/zip');
    return { path };
  } catch (e) {
    return { path: null, error: String(e && e.message).slice(0, 200) };
  }
}

/** what the pack engine is handed: who, which year/period, the shop's rows, and the previous pack's hash (so the chain shows a missing month) */
function engineInputOf(entity, options, kind, readings) {
  return {
    kind,
    entity: { id: String(entity), name: readings.me.display_name || null, tax_id: readings.me.gstn || null, country: readings.me.country || null },
    fiscal_year: readings.fy,
    period: kind === 'month' ? Number(options.period) : undefined,
    from: kind === 'exit' ? readings.range.start : undefined,
    to: kind === 'exit' ? readings.range.end : undefined,
    created_at: CLOCK.now().toISOString(),
    software: { name: 'ChitBridge', version: 'books-v2' },
    pack: readings.c.pack,
    parties: readings.parties,
    lines: readings.lines,
    balances: readings.balances,
    items: readings.items,
    prev_sha256: readings.last ? readings.last.sha256 : null
  };
}
/**
 * ⭐ ONE manifest, sealed once (CBBookPack.seal): every file in the zip is listed with its size and SHA-256, and the
 * manifest's own hash covers the list, the control totals, the Tally status and the previous pack's hash. → { manifest, retention }
 */
function sealManifest(bookPack, built, files, tally, pending, readings, kind) {
  const hashes = {};
  const fyEnd = (Engines.packs().fyRange(readings.fy, readings.c.pack) || {}).end || readings.range.end,
    retention = retentionOf(readings.c.pack, kind === 'exit' ? readings.range.end : fyEnd); /* W2-BOOKS: the pack's years, never a typed 8 — inside the sealed manifest */
  const open = Object.assign({}, built.manifest, {
    tally_xml_status: tally.status,
    tally,
    pending,
    retention,
    files: files.map((item) => {
      hashes[item.name] = hashText(item.data);
      return { file: item.name, bytes: Buffer.byteLength(item.data, 'utf8'), rows: item.rows == null ? null : item.rows, sha256: null };
    })
  });
  return { manifest: bookPack.seal(open, hashes, hashText), retention };
}

/** the pack's row, written last and in its own withEntity (so a row always has its manifest) */
function recordPack(entity, packRow) {
  const { withEntity } = require('../db');
  return withEntity(entity, (entityDb) => Store.insertPack(entityDb, entity, packRow));
}
/**
 * build(entity, { kind, fiscal_year, period, by, today }) → { pack_id, sha256, stored, manifest, bytes, zip? }
 * Reads inside one withEntity; stores outside it; records the pack row last (so a row always has its manifest).
 */
async function build(entity, opt) {
  const options = opt || {};
  const kind = ['month', 'year', 'exit'].indexOf(options.kind) >= 0 ? options.kind : null;
  if (!kind) throw refuse('A pack is a month, a year, or an exit.');
  const readings = await readPackRows(entity, options, kind);
  const bookPack = Engines.bookpack();
  const input = engineInputOf(entity, options, kind, readings);
  const built = bookPack.build(input, { hash: hashText });
  const engineFiles = built.files.filter((item) => item.name !== 'manifest.json').map((item) => ({ name: item.name, data: item.content, rows: item.rows }));
  const { files, tally } = tallyFilesFor(readings, engineFiles, bookPack);
  const pending = [];
  /* ⭐ beside the engine's files: the change log (Rule 3), and GSTR-1 for a month */
  files.push({ name: 'change_log.csv', data: changeLogCsv(readings.changes), rows: readings.changes.length });
  if (kind === 'month' && isIndiaPack(readings)) await addGstr1File(files, pending, entity, readings); /* readings = what the withEntity read gave */
  if (kind === 'exit') pending.push('Earlier financial years are in their own year packs (a pack stays inside one year).');
  pending.push('Invoice PDFs are not held as files today.');
  const { manifest, retention } = sealManifest(bookPack, built, files, tally, pending, readings, kind);
  const manifestText = JSON.stringify(manifest, null, 1) + '\n';
  const zipBytes = require('./zip-store').zip(files.concat([{ name: 'manifest.json', data: manifestText }]));
  const hash = manifest.sha256;
  const pack_id = crypto.randomUUID();
  const stored = await storeZip(entity, pack_id, zipBytes);
  const storage_path = stored.path;
  if (stored.error) manifest.stored_error = stored.error;
  const row = await recordPack(entity, { pack_id, kind, fiscal_year: readings.fy, period: kind === 'month' ? Number(options.period) : null, by: options.by, sha256: hash, prev_sha256: input.prev_sha256, manifest, storage_path, delete_after: retention.delete_after });
  return { pack_id: row.pack_id, sha256: hash, stored: !!storage_path, manifest, bytes: zipBytes.length, zip: storage_path ? null : zipBytes };
}

/** the stored zip, or { stored: false } when it was never stored */
async function download(entity, pack_id) {
  const { withEntity } = require('../db');
  const p = await withEntity(entity, (h) => Store.pack(h, entity, pack_id));
  if (!p) return { found: false };
  if (!p.storage_path) return { found: true, stored: false, pack: p };
  const bytes = await require('./storage-object').get(p.storage_path, entity); // C4: the pack's bytes are read as the shop's own
  return { found: true, stored: true, pack: p, bytes };
}

module.exports = { build, download, sha: hashText, shopToday, packChanges };
