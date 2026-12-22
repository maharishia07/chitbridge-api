/**
 * scripts/tax-truth-breaks.cjs: break each guard of one invoice, everywhere once; every break must turn its guard test red; every file is restored from a COPY (never git).
 * OWNS       the list of deliberate breaks of these guards (each names the test it must turn red).
 * CALLED BY  by hand (node scripts/tax-truth-breaks.cjs [repo root]); never by CI. A break aimed at routes/chits.js finds its anchor through tools/chits-files.cjs.
 * FLOW       for each break: find the file holding the anchor, copy it, apply the break, run the guard test, expect red, restore the copy.
 * CARD       15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
const fs = require('fs'),
  path = require('path'),
  { spawnSync } = require('child_process');
const repoRoot = process.argv[2] || path.join(__dirname, '..');
const CHITS = require('../tools/chits-files.cjs'); /* the ONE list of chits files: a break finds its anchor wherever the code lives now */
const BREAKS = [
  /* (A) billing computes once — CBTax.determine() in the counter's billMoney(); the bill reads its answer */
  [
    'tax-truth',
    'tools/tally-connector/till.html',
    '  return { gross:e.gross, save:e.savings, net:e.total, base:e.taxable, tax:e.tax, round:e.round_off, byRate:byRate,',
    '  return { gross:e.gross, save:e.savings, net:r2(CART.reduce(function(a, c){ return a + (c.net || 0); }, 0)), base:e.taxable, tax:e.tax, round:e.round_off, byRate:byRate,',
    'the bill sums its own line nets as the total'
  ],
  [
    'tax-truth',
    'tools/tally-connector/till.html',
    '             Pos: CBTax.placeOfSupply({ delivery: BILL_DELIVERY, buyer: { tax_id: g },',
    '             Pos: g ? g.slice(0, 2) : sc, PosEngine: CBTax.placeOfSupply({ delivery: BILL_DELIVERY, buyer: { tax_id: g },',
    "the counter takes the buyer's GSTIN state as place of supply"
  ],
  ['tax-truth', 'tools/tally-connector/till.html', '    invoice: m.invoice,', '    invoice: undefined,', "the bill leaves determine()'s invoice behind"],
  /* (A2) no invoice, no sale — with the engine missing finish() refuses rather than saving a ₹0 bill */
  [
    'tax-truth',
    'tools/tally-connector/till.html',
    '  if (!m.invoice) { saleStop(saleStopWords(m)); return { ok: false }; }',
    '',
    'the counter sells at ₹0 with the tax engine missing'
  ],
  /* (B) chitOf carries the result unchanged, on both hosts */
  ['tax-truth', 'tools/tally-connector/till.html', '      invoice: bill.invoice || undefined,', '', 'chitOf drops the invoice'],
  ['tax-truth', 'tools/tally-connector/till.js', '      invoice: bill.invoice || undefined,', '', 'the shop-PC program drops the invoice'],
  /* (C) the server only reads — stores, maps, posts; a recompute only checks */
  [
    'tax-truth',
    'routes/chits.js',
    'moneyBlock: mapped ? moneyOfInvoice(carried, currency_code) : sendState.moneyBlock,',
    'moneyBlock: sendState.moneyBlock,',
    'summary_json.money is not mapped off the stored invoice'
  ],
  [
    'tax-truth',
    'routes/chits.js',
    '      total: money.total,\n      round_off: money.round_off,',
    '      total: money.net,\n      round_off: money.round_off,',
    "the header's total is taken from a field the engine did not name total"
  ],
  [
    'tax-truth',
    'routes/chits.js',
    '  summary.total_value = moneyBlock && Number.isFinite(Number(moneyBlock.total)) ? moneyBlock.total : null;',
    '  summary.total_value = moneyBlock && Number.isFinite(Number(moneyBlock.total)) ? moneyBlock.net : null;',
    'the stored total is the sum of line nets'
  ],
  [
    'tax-truth',
    'lib/tax-copy.js',
    '  const invoice = frozen\n',
    '  const invoice = (frozen && !issued)\n',
    'the server posts its recompute instead of the stored invoice'
  ],
  [
    'tax-truth',
    'lib/tax-copy.js',
    '    const server = taxLines.invoiceFor(asked).invoice;',
    '    const server = taxLines.invoiceFor(asked).invoice; Object.assign(frozen, server);',
    'the check writes its recompute over the stored invoice'
  ],
  [
    'tax-truth',
    'lib/issued-invoice.js',
    "  return { ok: differences.length === 0, differences, says: differences.map((item) => item.what + ': issued ' + item.issued + ', server ' + item.server).join(' · ') };",
    "  return { ok: true, differences: [], says: '' };",
    'a difference is silently swallowed'
  ],
  /* place of supply — the engine's one rule (the server's check uses it) */
  [
    'tax-truth',
    'lib/tax-copy.js',
    '  if (counterIssued(business)) buyerBlock.Pos = placeOfSupply(business, meParty.State);',
    '  if (false) buyerBlock.Pos = placeOfSupply(business, meParty.State);',
    "the seller's copy checks against the buyer's state as place of supply"
  ],
  [
    'tax-truth',
    'lib/tax-copy.js',
    '  if (boughtCounterBill(sent, header, buyer, seller)) buyer.Pos = placeOfSupply(header.business_json, seller.State);',
    '',
    "the buyer's copy checks against the buyer's own state as place of supply"
  ],
  [
    'tax-truth',
    'lib/tax-copy.js',
    "const { placeOfSupply } = require('./tax');",
    'const placeOfSupply = (rec, shopState) => shopState;',
    'the server keeps a rule of its own that ignores a recorded delivery'
  ],
  /* the reprint reads the stored invoice (routes/till.js /bills · till.html reprintOld · slipOfRow · slipHTML) */
  [
    'tax-truth',
    'routes/till.js',
    "invoice: business.invoice && typeof business.invoice === 'object' && business.invoice.ValDtls ? business.invoice : null",
    'invoice: null',
    'the earlier-bills row leaves the stored invoice behind'
  ],
  ['tax-truth', 'tools/tally-connector/till.html', '  b = slipOfRow(b);', '', 'the reprint ignores the stored invoice'],
  [
    'tax-truth',
    'tools/tally-connector/till.html',
    '                                lines: (b.lines || []).map(function(l, n){ return Object.assign({}, l, m.lines[n] || {}); }) });',
    '                                lines: b.lines });',
    "the reprint's lines do not read their ItemList (Gross ₹0.00)"
  ],
  [
    'tax-truth',
    'tools/tally-connector/till-slip.js',
    "(bill.tax_lost ? row('Tax detail not kept for this bill', '') : taxSummaryHTML(bill, row, dash))",
    'taxSummaryHTML(bill, row, dash)',
    'a reprint with no stored invoice prints GST 0.00'
  ]
];
let caught = 0;
const missed = [];
for (const [test, file, from, to, what] of BREAKS) {
  const sourcePath = path.join(repoRoot, CHITS.anchorFile(repoRoot, file, from)),
    copy = sourcePath + '.breakcopy';
  const orig = fs.readFileSync(sourcePath, 'utf8');
  fs.writeFileSync(copy, orig);
  const crlf = orig.includes('\r\n');
  let text = crlf ? orig.replace(/\r\n/g, '\n') : orig;
  if (text.split(from).length !== 2) {
    console.log('  ??   ' + test + ' — anchor not found once: ' + what);
    fs.unlinkSync(copy);
    missed.push(what + ' (no anchor)');
    continue;
  }
  text = text.replace(from, () => to);
  fs.writeFileSync(sourcePath, crlf ? text.replace(/\n/g, '\r\n') : text);
  const list = ['.test.cjs', '.test.js'].map((x) => path.join(repoRoot, 'tests', test + x)).find((item) => fs.existsSync(item));
  const testRun = spawnSync(process.execPath, [list], { encoding: 'utf8', timeout: 120000, env: process.env });
  fs.writeFileSync(sourcePath, fs.readFileSync(copy, 'utf8'));
  fs.unlinkSync(copy);
  const wentRed = testRun.status !== 0;
  if (wentRed) caught++;
  else missed.push(test + ': ' + what);
  console.log('  ' + (wentRed ? 'caught' : 'MISSED') + '  ' + test.padEnd(12) + what);
  if (wentRed) console.log('          red because: ' + (String(testRun.stdout + testRun.stderr).split('\n').find((row) => /FAIL|Error/.test(row)) || '(no FAIL line)').trim().slice(0, 150)); /* the break turned the guard red for ITS reason, not a crash: the first FAIL line of the guard's own output */
}
console.log('\n' + caught + '/' + BREAKS.length + ' caught' + (missed.length ? ' · MISSED: ' + missed.join(' | ') : ''));
process.exit(missed.length ? 1 : 0);
