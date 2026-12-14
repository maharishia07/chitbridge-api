/**
 * tools/send-adds-up-count.cjs — ITEM 10, stage 1: how many bills sent in the last 90 days would "refuse at sending a bill whose lines do not add up" have refused?
 * OWNER     cb-accounting
 * OWNS      the one READ-ONLY count that comes before the refusal (docs/critique/L1-SEND-ADDS-UP.md section 5). Writes nothing: one READ ONLY transaction, SELECTs only.
 * CALLED BY a person (the coordinator) on a SIT box: node tools/send-adds-up-count.cjs --db <admin postgres url> --country AU [--days 90] [--json]
 * FLOW      chit_header (my sent copies, invoice / credit_note / debit_note, with an invoice) ──▶ door + stated total + lines' total + line count
 *           ──▶ the same verdict the books give (a missing list · a line with no AssAmt · a gap above the cap) ──▶ counts by door and by size of the gap, up to 10 examples
 * CARD      accounting/send-adds-up
 * Output carries chit ids and figures only (minor units and the currency), never a name, a tax number or a line description.
 *
 * ⚠️ The connection must see every shop: chit_header is under FORCE ROW LEVEL SECURITY, so use the box's admin role (a SIT box, never production).
 * ⚠️ INTERIM MIRROR: the lines' total below is the sum byRateOf reads (lib/books-hooks.js: AssAmt + the heads + cess; TaxAmt only when the invoice names one scheme) and the cap is
 *    carriedRoundOff's (max(1, lines, half the pack's cash step)). byRateOf and carriedRoundOff are not exported yet, and stage 1 writes no product code, so this tool holds a labelled
 *    copy of the two rules for the count. Stage 2 moves both into lib/bill-adds-up.js (the one reader the books and the send both call) and this tool then calls it: delete the copy.
 */
'use strict';

const REPLAY_AFTER_MS = 15 * 60 * 1000; /* the same 15 minutes cash-step.replayOf uses: a bill struck longer before it arrives was queued offline */

/** the command line: --db --country --days --json */
function argsOf(argv) {
  const out = { days: 90, json: false };
  for (let at = 0; at < argv.length; at += 1) {
    if (argv[at] === '--db') out.db = argv[++at];
    else if (argv[at] === '--country') out.country = argv[++at];
    else if (argv[at] === '--days') out.days = Number(argv[++at]);
    else if (argv[at] === '--json') out.json = true;
  }
  return out;
}

/* READ ONLY: one statement per bill, the lines' figures summed in the database (numeric, never float) */
const SQL = `
  SELECT h.chit_id, h.purpose, h.sent_at,
         h.business_json -> 'till' IS NOT NULL AND h.business_json ? 'bill_no' AS counter_bill,
         h.business_json ->> 'billed_at' AS billed_at,
         (h.business_json ? 'repeat') AS repeat_run,
         COALESCE(h.business_json #>> '{invoice,currency}', h.summary_json ->> 'currency_code') AS currency,
         h.business_json #>> '{invoice,ValDtls,TotInvVal}' AS stated,
         (h.business_json #>> '{invoice,_cb,scheme}') IS NOT NULL AS one_scheme,
         jsonb_typeof(h.business_json #> '{invoice,ItemList}') AS list_type,
         COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(h.business_json #> '{invoice,ItemList}') = 'array' THEN h.business_json #> '{invoice,ItemList}' END), 0) AS lines,
         (SELECT COUNT(*) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.business_json #> '{invoice,ItemList}') = 'array' THEN h.business_json #> '{invoice,ItemList}' ELSE '[]'::jsonb END) AS item
           WHERE item ->> 'AssAmt' IS NULL OR item ->> 'AssAmt' = '') AS lines_no_amount,
         (SELECT COALESCE(SUM(
              COALESCE(NULLIF(item ->> 'AssAmt', '')::numeric, 0) + COALESCE(NULLIF(item ->> 'CesAmt', '')::numeric, 0)
              + CASE WHEN (h.business_json #>> '{invoice,_cb,scheme}') IS NOT NULL THEN COALESCE(NULLIF(item ->> 'TaxAmt', '')::numeric, 0)
                     ELSE COALESCE(NULLIF(item ->> 'CgstAmt', '')::numeric, 0) + COALESCE(NULLIF(item ->> 'SgstAmt', '')::numeric, 0) + COALESCE(NULLIF(item ->> 'IgstAmt', '')::numeric, 0) END), 0)
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.business_json #> '{invoice,ItemList}') = 'array' THEN h.business_json #> '{invoice,ItemList}' ELSE '[]'::jsonb END) AS item)::text AS lines_total
    FROM chit_header h
   WHERE h.entity_id = h.sender_entity_id
     AND h.sent_at >= now() - ($1::int * interval '1 day')
     AND h.purpose IN ('invoice', 'credit_note', 'debit_note')
     AND jsonb_typeof(h.business_json -> 'invoice') = 'object'
     AND h.business_json #>> '{invoice,ValDtls,TotInvVal}' IS NOT NULL
   ORDER BY h.sent_at DESC`;

/** the door a sent bill came through, from what the chit itself says (no name, no guess beyond these markers) */
function doorOf(row) {
  if (row.counter_bill) {
    const struck = Date.parse(row.billed_at) || Number(row.billed_at);
    const late = Number.isFinite(struck) && new Date(row.sent_at).getTime() - struck > REPLAY_AFTER_MS;
    return late ? 'counter_offline_replay' : 'counter_live';
  }
  if (row.purpose === 'credit_note' || row.purpose === 'debit_note') return 'note';
  return row.repeat_run ? 'repeat_supply' : 'rail_send';
}

/** the books' verdict on one bill: null (adds up) | { kind, gap_minor?, cap_minor? } */
function verdictOf(row, toMinor, capStepMinor) {
  if (!row.lines) return { kind: 'no_lines' };
  if (row.lines_no_amount > 0) return { kind: 'line_no_amount' };
  const gap = toMinor(row.stated, row.currency) - toMinor(row.lines_total, row.currency);
  const cap = Math.max(1, row.lines, capStepMinor > 0 ? Math.ceil(capStepMinor / 2) : 0);
  return Math.abs(gap) > cap ? { kind: 'gap', gap_minor: gap, cap_minor: cap } : null;
}

/** the label a gap's size falls under */
const SIZES = [['1-10 minor units', 10], ['11-100', 100], ['101-1000', 1000], ['over 1000', Infinity]];
const sizeOf = (gapMinor) => SIZES.find((entry) => Math.abs(gapMinor) <= entry[1])[0];

/** add one refused bill to the report: its door, its size, and (up to 10) an example */
function tally(report, row, verdict, toMinor) {
  const door = doorOf(row);
  report.would_refuse += 1;
  report.by_door[door] = (report.by_door[door] || 0) + 1;
  if (verdict.kind === 'gap') report.by_gap[sizeOf(verdict.gap_minor)] = (report.by_gap[sizeOf(verdict.gap_minor)] || 0) + 1;
  else report[verdict.kind] += 1;
  if (report.examples.length < 10) report.examples.push({ chit_id: row.chit_id, door, currency: row.currency, kind: verdict.kind, stated_minor: toMinor(row.stated, row.currency), lines_minor: toMinor(row.lines_total, row.currency), gap_minor: verdict.gap_minor, cap_minor: verdict.cap_minor, lines: row.lines });
}

/** the rows of the last N days, read inside one READ ONLY transaction that is always rolled back */
async function readRows(url, days) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const rows = (await client.query(SQL, [days])).rows;
    await client.query('ROLLBACK');
    return rows;
  } finally {
    client.release();
    await pool.end();
  }
}

/** the whole count over rows already read: the report (pure, so a test can feed it rows) */
function countOf(rows, args, toMinor, stepMinor) {
  const report = { days: args.days, country: args.country, checked: rows.length, would_refuse: 0, by_door: {}, by_gap: {}, no_lines: 0, line_no_amount: 0, examples: [] };
  rows.forEach((row) => {
    const verdict = verdictOf(row, toMinor, stepMinor);
    if (verdict) tally(report, row, verdict, toMinor);
  });
  return report;
}

/** read the box, count, print */
async function main() {
  const args = argsOf(process.argv.slice(2));
  if (!args.db || !args.country) {
    console.error('needs --db <admin postgres url of a SIT box> and --country <AU|IN|AE...>; reads only, writes nothing');
    process.exitCode = 2;
    return;
  }
  const toMinor = (amount, currency) => require('../lib/books-cashflow').toMinor(amount, currency);
  const rule = require('../lib/cash-step').ruleOf(args.country);
  const report = countOf(await readRows(args.db, args.days), args, toMinor, rule ? rule.step : 0);
  console.log(args.json ? JSON.stringify(report, null, 2) : textOf(report));
}

/** the report as the lines a person reads */
const textOf = (report) => ['bills sent in the last ' + report.days + ' days with an invoice: ' + report.checked, 'would have been refused: ' + report.would_refuse, 'by door: ' + JSON.stringify(report.by_door), 'gap above the cap, by size: ' + JSON.stringify(report.by_gap), 'no lines: ' + report.no_lines + ' · a line with no AssAmt: ' + report.line_no_amount, 'examples (chit id and figures, minor units):'].concat(report.examples.map((example) => '  ' + JSON.stringify(example))).join('\n');

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { doorOf, verdictOf, sizeOf, countOf, SQL };
