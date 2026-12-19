#!/usr/bin/env node
// scripts/dep-method-backfill.cjs — turns a READ-ONLY export of assets with posted depreciation into the SQL file the owner runs (REQ-DEPRECIATION-METHOD rule 13, amended 3 Dec 2026)
// OWNER     cb-accounting
// OWNS      the one-off, logged backfill of fixed_asset.dep_method: the method is READ FROM THE POSTED FIGURES (lib/dep-method-backfill), never from the shop setting or the pack's old fallback
// FLOW      export.json (the read-only query below) ──▶ lib/dep-method-backfill per shop ──▶ docs/backfill/dep-method-<day>.sql: one UPDATE per asset set, a comment per asset left NULL, a log SELECT
// CARD      14-accounting/month-and-year-end
// RISK      money
// CALLED BY the owner's land order: b923 (the column) → this file's SQL → the api deploy. This script only WRITES A FILE; it never connects to a database and never runs SQL.
'use strict';
/*
 * 1) the owner runs this READ-ONLY query (Supabase SQL editor, as postgres) AFTER b923 and saves the one-cell JSON result as export.json.
 *    The books setting lives in books_setting (one row per shop: entity_id, country, functional_currency, pack_version, pack_history; baseline 000 + b914).
 *    There is NO entity_basis column anywhere today (lib/books.js entityBasisOf: "Nothing holds it today"), so the api reads every shop under the pack's default
 *    one-owner basis and this script does the same; the export carries no entity_basis. pack_version/pack_history are exported so a shop pinned to an older pack is read under it.
 *      SELECT coalesce(jsonb_agg(s), '[]'::jsonb) FROM (
 *        SELECT e.entity_id, e.country, e.functional_currency AS currency, e.pack_version, e.pack_history,
 *               (SELECT jsonb_agg(jsonb_build_object('asset_id', a.asset_id, 'asset_class', a.asset_class, 'cost_minor', a.cost_minor, 'currency', a.currency,
 *                       'put_to_use', a.put_to_use, 'dep_method', a.dep_method, 'dep_log', a.dep_log))
 *                  FROM fixed_asset a WHERE a.entity_id = e.entity_id AND jsonb_array_length(a.dep_log) > 0) AS assets
 *          FROM books_setting e) s WHERE s.assets IS NOT NULL;
 *    (fixed_asset.dep_log is jsonb NOT NULL DEFAULT '[]' (b891). The script reads { entity_id, country, currency, pack_version, pack_history, assets: [...] }.
 *     Each posted year is read under the pack version in force on its last day (the export's pack_version and pack_history); a version this build does not hold stops the run with BOOKS_PACK_VERSION_UNKNOWN.)
 * 2) node scripts/dep-method-backfill.cjs export.json > dep-method-backfill.sql
 * 3) the owner reads the file (every asset set says why; every asset left NULL says why) and runs it. The UPDATEs only touch rows whose dep_method is still NULL, so it is safe to repeat.
 */
const fs = require('fs');
const Backfill = require('../lib/dep-method-backfill');
const packPin = require('../lib/books-pack-pin');

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/dep-method-backfill.cjs export.json > dep-method-backfill.sql'); process.exit(2); }
const shops = JSON.parse(fs.readFileSync(file, 'utf8'));
/** the shop's entity basis as the api reads it (books-period.basisFor): the setting's own when the pack lists it, else the pack's first non-company basis */
const basisOf = (shop, pack) => {
  const bases = pack.entity_bases || {};
  return shop.entity_basis && bases[shop.entity_basis] ? shop.entity_basis : Object.keys(bases).find((name) => name !== 'company') || Object.keys(bases)[0] || 'proprietor';
};
const quote = (text) => "'" + String(text).replace(/'/g, "''") + "'";
const out = ['-- dep_method backfill (REQ-DEPRECIATION-METHOD rule 13): set ONLY where exactly one pack method reproduces the posted dep_log figures to the cent.', '-- Run AFTER b923 (the column) and BEFORE the api deploy. Safe to repeat. Production SQL is Athi\'s.', 'BEGIN;', "SET LOCAL lock_timeout = '5s';"];
const log = [];
shops.forEach((shop) => {
  const setting = { country: shop.country, pack_version: shop.pack_version, pack_history: shop.pack_history },
    pack = packPin.packAt(setting),
    plan = Backfill.backfillPlan(shop.assets || [], { pack, packOn: (day) => packPin.packAt(setting, day), entity: basisOf(shop, pack), currency: shop.currency });
  plan.set.forEach((item) => {
    out.push('UPDATE fixed_asset SET dep_method = ' + quote(item.to) + ' WHERE entity_id = ' + quote(shop.entity_id) + ' AND asset_id = ' + quote(item.asset_id) + ' AND dep_method IS NULL; -- ' + item.source.replace(/\n/g, ' '));
    log.push([shop.entity_id, item.asset_id, 'NULL', item.to, item.source]);
  });
  plan.listed.forEach((item) => {
    out.push('-- LEFT NULL (a person chooses): entity ' + shop.entity_id + ' asset ' + item.asset_id + ' — ' + item.why.replace(/\n/g, ' '));
    log.push([shop.entity_id, item.asset_id, 'NULL', 'NULL', 'left: ' + item.why]);
  });
});
out.push('-- read-back: a role without BYPASSRLS would update 0 rows without an error; this must equal ' + log.filter((row) => row[3] !== 'NULL').length + ':', "SELECT count(*) AS now_set FROM fixed_asset WHERE dep_method IS NOT NULL AND asset_id IN (" + (log.filter((row) => row[3] !== 'NULL').map((row) => quote(row[1])).join(', ') || 'NULL') + ');', 'COMMIT;', '-- the log (asset, from, to, source), one row each:');
log.forEach((row) => out.push('--   ' + row.join(' | ')));
out.push('-- After it runs, the b923 CHECK row "no row back-filled" reads false for the assets set above: that is expected.');
process.stdout.write(out.join('\n') + '\n');
