/**
 * tests/crm-no-money-arithmetic.test.cjs — REQ-CRM-PARTY-MONEY clause 7 + 9 (docs #183): CRM does NO money arithmetic. The books' reader makes every party money figure; CRM passes it through.
 * Fails if any file of the CRM set adds, subtracts, multiplies or reduces a money key (a name ending _minor, in JS, or SQL SUM/AVG over one). ALLOW-LIST: EMPTY; only the coordinator adds to it.
 * KNOWN breaches (the spec's list) are each printed with their gap id and keep the test RED until their fix lands; the list may only SHRINK (a fix removes its row; a new row is refused).
 * Set (api): lib/crm*.js · lib/party-fields.js · lib/customer-groups.js · routes/crm.js. Web twin: web guard-crm-no-money-arithmetic over public/app/cap-crm*.js.
 * Run: node tests/crm-no-money-arithmetic.test.cjs   (reads source only)
 */
'use strict';
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
const ALLOW = []; /* { file, line, why } — empty; coordinator only */
const KNOWN = [ /* the spec's breaches today, each with its gap id; a fix removes its row */
  { gap: 'C1', file: 'lib/party-fields.js', note: 'outstanding fold and sign (duesOf)' },
  { gap: 'C3', file: 'lib/crm.js', note: 'net() adds the two halves' },
  { gap: 'C7', file: 'lib/crm-timeline-ledger.js', note: 'debit and credit sums, debit less credit' },
  { gap: 'C8', file: 'lib/customer-groups.js', note: 'SUM(pi.amount_minor)' }
  /* C4 and C5 are the WEB breaches (cap-crm.js group head, cap-crm-record.js unbilled +=): the web twin lists them */
];
const files = [...fs.readdirSync(path.join(API, 'lib')).filter((f) => /^crm.*\.js$/.test(f)).map((f) => 'lib/' + f), 'lib/party-fields.js', 'lib/customer-groups.js', 'routes/crm.js'];
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).split('\n').map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
const KEY = String.raw`[A-Za-z_.$\[\]()]*_minor\b`;
/* money by NAME, where the books' words carry no _minor suffix: the outstanding fold (C1) and the net's two halves (C3) */
const BY_NAME = [/\boutstanding\.by_party\b/, /\(\s*cb\s*\|\|\s*0\s*\)\s*\+\s*\(/];
const PATTERNS = [
  ...BY_NAME,
  new RegExp(String.raw`\b` + KEY + String.raw`\s*[-+*]=?\s*[a-zA-Z0-9_(]`), /* x_minor + y, x_minor -= y */
  new RegExp(String.raw`[a-zA-Z0-9_)\]]\s*[-+*]=?\s*` + KEY), /* y + x_minor, total += x_minor */
  /\b(?:SUM|AVG)\s*\([^)]*_minor/i, /* SQL SUM(pi.amount_minor) */
  /_minor.*\.reduce\(|\.reduce\(.*_minor/ /* reduce over a money key */
];
const found = [];
files.forEach((file) => strip(fs.readFileSync(path.join(API, file), 'utf8')).split('\n').forEach((text, i) => {
  if (PATTERNS.some((re) => re.test(text.replace(/'[^'\n]*'|"[^"\n]*"/g, (s) => (/_minor/.test(s) ? s : "''"))))) found.push({ file, line: i + 1, text: text.trim().slice(0, 110) });
}));
const allowed = (b) => ALLOW.some((a) => a.file === b.file && a.line === b.line);
const live = found.filter((b) => !allowed(b));
const known = (b) => KNOWN.find((k) => k.file === b.file);
console.log('  CRM money-arithmetic breaches found: ' + live.length + ' in ' + new Set(live.map((b) => b.file)).size + ' files');
live.forEach((b) => console.log('   ' + (known(b) ? known(b).gap : 'NEW') + '  ' + b.file + ':' + b.line + '  ' + b.text));
const fresh = live.filter((b) => !known(b)), stale = KNOWN.filter((k) => !live.some((b) => b.file === k.file));
if (fresh.length) console.log('  FAIL ' + fresh.length + ' breach(es) NOT in the known list (a new breach is never accepted)');
if (stale.length) console.log('  NOTE fixed, remove from KNOWN: ' + stale.map((k) => k.gap).join(', '));
console.log('  ' + (live.length ? 'FAIL' : 'ok') + '  CRM files do no money arithmetic (allow-list ' + ALLOW.length + ', known ' + KNOWN.length + ')');
process.exitCode = live.length ? 1 : 0;
