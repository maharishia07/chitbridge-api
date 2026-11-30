/**
 * tests/crm-no-money-arithmetic.test.cjs — REQ-CRM-PARTY-MONEY rule 9 (docs #183) + design DESIGN-CRM-PARTY-MONEY section 5: CRM does NO money arithmetic. The books' reader (lib/books-dues partyDues,
 * figuresOf, totalsOf) makes every party money figure; CRM passes it through and only RENAMES keys.
 * HOW IT FAILS (exit 1, one line per breach: file:line, rule, text):
 *   R1 an operator (+ - * / += -= *= /=, unary -) next to a money word: a _minor name or the books' words (debit credit dr cr by_party outstanding balance total owed owes amount)
 *   R2 a LOCAL assigned from a money read and then used with an operator (var b = Number(x.balance_minor); get += b) — the web's C4 shape
 *   R3 Math.abs / Math.sign on a money key
 *   R4 SQL SUM( / AVG( over a money column
 *   R5 .reduce( over a money key (a fold)
 *   R6 by-name money sites: outstanding.by_party, (cb || 0) + (
 *   A breach that matches no KNOWN entry (file + a snippet of the line) = NEW = fail; a KNOWN entry whose line is gone = STALE = fail (so the list only shrinks and one fixed line cannot hide another).
 *   ALLOW-LIST (permanent exceptions): EMPTY; only the coordinator adds to it. REVIEWED = lines that touch no money (file + snippet + reason), also coordinator/cb-crm only.
 *   SELF-TEST: every hostile line below must fire, every clean line must not; a pattern weakened by an edit fails with PATTERN WEAKENED.
 * Set (api): lib/crm*.js · lib/party-fields.js · lib/customer-groups.js · lib/dues-view.js · routes/crm.js · routes/relationships.js. Web twin: e2e guard-crm-no-money-arithmetic over public/app/cap-crm*.js.
 * Run: node tests/crm-no-money-arithmetic.test.cjs   (reads source only)
 */
'use strict';
// @guard
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
const ALLOW = []; /* { file, snippet, why } — empty; coordinator only */
const KNOWN = [ /* today's breaches, each with its gap id; a fix removes its row (STALE fails) */
  { gap: 'C7', file: 'lib/crm-timeline-ledger.js', snippet: 'have.debit += Number(line.dr_minor)', note: 'debit sum' },
  { gap: 'C7', file: 'lib/crm-timeline-ledger.js', snippet: 'have.credit += Number(line.cr_minor)', note: 'credit sum' },
  { gap: 'C7', file: 'lib/crm-timeline-ledger.js', snippet: 'amount_minor: debit - credit', note: 'debit less credit' },
  { gap: 'C8', file: 'lib/customer-groups.js', snippet: 'RANK() OVER (ORDER BY SUM(pi.amount_minor) DESC)', note: 'SUM(pi.amount_minor) rank' }
];
const REVIEWED = [ /* lines that carry a money word but make no party money figure; each reviewed by hand (cb-crm, 30 Nov) */
  { file: 'routes/relationships.js', snippet: 'expired_now: b.expired.reduce((total, e) => total + Math.abs(e.points), 0)', why: 'reward POINTS expiring, not money' },
  { file: 'routes/relationships.js', snippet: "moneyWords(Math.round(Number(amount) * Math.pow(10, digits)), currency)", why: 'a typed major-unit credit limit turned into minor units for its sentence (unit conversion, not a party figure); coordinator to confirm' }
];

const MONEY = String.raw`(?:\w*_minor\b|\w*balance\w*|\w*outstanding\w*|by_party|\w*debit\w*|\w*credit(?!_days)\w*|\bdr\b|\bcr\b|\bowed\w*|\w*_owed\b|\bowes\w*|\w*_owes\w*|\w*total\w*|\w*amount\w*)`;
const TOKEN = String.raw`[\w.\])\[(]*` + MONEY + String.raw`[\w.\])\[]*`;
const OP = String.raw`(?:\+=|-=|\*=|\/=|\+|\*|\/|-(?![>\-=]))`;
const R1 = [
  new RegExp(TOKEN + String.raw`\s*` + OP + String.raw`\s*[\w(.\[\-]`), /* money OP x */
  new RegExp(String.raw`[\w)\]]\s*` + OP + String.raw`\s*` + TOKEN), /* y OP money */
  new RegExp(String.raw`(?:^|[=(,:?&|]\s*)-\s*` + TOKEN) /* unary minus on money */
];
const R3 = new RegExp(String.raw`Math\.(?:abs|sign)\s*\([^)]*` + MONEY);
const R4 = /\b(?:SUM|AVG)\s*\(/i;
const R5 = new RegExp(String.raw`\.reduce\s*\(`);
const R6 = [/\boutstanding\.by_party\b/, /\(\s*cb\s*\|\|\s*0\s*\)\s*\+\s*\(/];

/** comments out (keeping line numbers); `blank` also empties the contents of '..' and ".." strings so a sentence is never read as arithmetic (SQL in template literals stays for R4) */
const noComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).split('\n').map((l) => l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')).join('\n');
const blank = (line) => line.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''");
const codeOnly = (line) => blank(line).replace(/`[^`]*`/g, (t) => (R4.test(t) ? t : '``')); /* a template with SQL keeps its text */

/** every rule over an array of lines → [{ line (1-based), rule, text }] */
function detect(lines) {
  const out = [], locals = new Map();
  lines.forEach((raw, i) => {
    const text = codeOnly(raw), mark = (rule) => out.push({ line: i + 1, rule, text: raw.trim().slice(0, 120) });
    const code = text.replace(/`[^`]*`/g, '``');
    if (R1.some((re) => re.test(code))) mark('R1');
    else if (R3.test(code)) mark('R3');
    else if (R4.test(text)) mark('R4');
    else if (R5.test(code) && lines.slice(i, i + 3).some((l) => new RegExp(MONEY).test(blank(l)))) mark('R5');
    else if (R6.some((re) => re.test(code))) mark('R6');
    else {
      const used = [...locals.keys()].find((name) => new RegExp(String.raw`\b` + name + String.raw`\s*` + OP + String.raw`|` + OP + String.raw`\s*` + name + String.raw`\b`).test(code));
      if (used && i - locals.get(used) < 60) mark('R2');
    }
    const assigned = code.match(/\b(?:var|let|const)\s+(\w+)\s*=[^;]*/);
    if (assigned && new RegExp(MONEY).test(assigned[0])) locals.set(assigned[1], i);
  });
  return out;
}

/* SELF-TEST: the critic's hostile lines (design section 5) must each fire; the clean ones must not */
const HOSTILE = [
  ['amount_minor: debit - credit'], ['get += b', 'var b = Number(item.balance_minor);'].reverse(), ['(x.balance_minor)+ y'], ['Math.abs(x.balance_minor) - 5'], ['-row.balance_minor'], ['a.cr - a.dr'],
  ['SUM(cr)-SUM(dr)'], ['Number(x.total) + Number(y.total)'], ['out.by_party[pid] * -1'], ['have.debit += Number(line.dr_minor) || 0;'], ['total.minor = rows.reduce((s, r) => s + r.owes_us_minor, 0)'], ['x = (cb || 0) + (sb || 0)']
];
const CLEAN = ['count + 1', 'const next = page * limit;', 'const credit_days = row.credit_days + 1;', "throw bad('This party is on a list.', 409);", 'return a.localeCompare(b);'];
const weak = [];
HOSTILE.forEach((lines) => { if (!detect(lines.length === 1 ? lines : lines).length) weak.push(lines.join(' / ')); });
CLEAN.forEach((line) => { if (detect([line]).length) weak.push('clean line fired: ' + line); });
if (weak.length) { weak.forEach((w) => console.log('  PATTERN WEAKENED  ' + w)); console.log('  FAIL  the guard self-test'); process.exit(1); }

const files = [...fs.readdirSync(path.join(API, 'lib')).filter((f) => /^crm.*\.js$/.test(f)).map((f) => 'lib/' + f), 'lib/party-fields.js', 'lib/customer-groups.js', 'lib/dues-view.js', 'routes/crm.js', 'routes/relationships.js'];
const found = [];
files.forEach((file) => detect(noComments(fs.readFileSync(path.join(API, file), 'utf8')).split('\n')).forEach((b) => found.push(Object.assign({ file }, b))));
const matches = (list, b) => list.find((k) => k.file === b.file && b.text.includes(k.snippet));
const live = found.filter((b) => !matches(ALLOW, b) && !matches(REVIEWED, b));
const known = (b) => matches(KNOWN, b);
console.log('  CRM money-arithmetic breaches found: ' + live.length + ' in ' + new Set(live.map((b) => b.file)).size + ' files (self-test: ' + HOSTILE.length + ' hostile, ' + CLEAN.length + ' clean lines)');
live.forEach((b) => console.log('   ' + (known(b) ? known(b).gap : 'NEW') + '  ' + b.file + ':' + b.line + '  ' + b.rule + '  ' + b.text));
const fresh = live.filter((b) => !known(b)), stale = KNOWN.filter((k) => !k.optional && !live.some((b) => b.file === k.file && b.text.includes(k.snippet)));
if (fresh.length) console.log('  FAIL ' + fresh.length + ' NEW breach(es) not in the known list (a new breach is never accepted)');
if (stale.length) console.log('  FAIL STALE known entries (the line is gone: remove the row): ' + stale.map((k) => k.gap + ' ' + k.snippet).join(' | '));
const bad = fresh.length + stale.length; /* the KNOWN breaches are printed, not failed: each leaves with its own fix PR (C7, C8) */
console.log('  ' + (bad ? 'FAIL' : 'ok') + '  CRM files do no money arithmetic (allow-list ' + ALLOW.length + ', known ' + KNOWN.length + ', reviewed ' + REVIEWED.length + ')');
console.log((files.length + HOSTILE.length + CLEAN.length) + ' checks');
process.exitCode = bad ? 1 : 0;
