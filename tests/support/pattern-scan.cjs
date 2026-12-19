'use strict';
/**
 * tests/support/pattern-scan.cjs — the code SHAPES of four root-cause patterns (the owner 29 Nov 2026: fix the pattern, not the symptom).
 * OWNS      the scans: PA one fact written twice · PB a list cut narrower than its headline · PC one function reading two sides at two dates · PD an id inside words a person reads
 * CALLED BY tests/patterns-guard.test.cjs (the guard) · read by hand: node tests/support/pattern-scan.cjs [PA|PB|PC|PD] prints every occurrence
 * CARD      capability/patterns (PM/sim-year/PATTERNS-2026-11-29.md holds the verdict of each occurrence)
 * NOTE      a regex over lines, on purpose: no parser, so a new shape is one more entry in SHAPES. Money-in-words by hand (PA's other face) is lib/money-words + tests/money-words-guard.test.cjs, not here.
 */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');

function filesIn(root, dirs) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.js$/.test(entry.name) && !/browser|\.min\./.test(entry.name)) out.push(full);
    }
  };
  dirs.forEach((dir) => fs.existsSync(path.join(root, dir)) && walk(path.join(root, dir)));
  return out;
}
const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');
const squeeze = (text, n) => text.trim().replace(/\s+/g, ' ').slice(0, n || 110);
const isComment = (line) => /^\s*(\/\/|\*|\/\*)/.test(line);
/** the unit a line belongs to: a function declaration, a const arrow, or a route handler starts a block at column 0 or 2 */
const BLOCK_START = /^(?:  )?(?:async function |function |router\.(?:get|post|put|patch|delete)\(|const \w+ = (?:async )?\(|module\.exports\.\w+ = )/;
function blocks(lines) {
  const out = [];
  let start = 0;
  lines.forEach((line, i) => { if (BLOCK_START.test(line)) { out.push([start, i]); start = i; } });
  out.push([start, lines.length]);
  return out;
}

/* PA: the same response key written with the same non-trivial expression in two places (one fact, two writers).
   The keeper is the place named in the known list; the smallest consolidation is a one-line reader both call. */
const PA_KEY = /\b([a-z][a-z0-9_]*(?:_minor|_words|_no|_state|_by))\s*:\s*((?:[^,{}()\n]|\([^()]*(?:\([^()]*\)[^()]*)*\))+)/g;
function scanPA(root) {
  const by = {};
  for (const file of filesIn(root, ['lib', 'routes'])) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (isComment(line)) return;
      let m; PA_KEY.lastIndex = 0;
      while ((m = PA_KEY.exec(line))) {
        const expr = m[2].trim().replace(/\s+/g, ' ');
        if (expr.length < 22 || !/\(/.test(expr)) continue;
        if (/^(row|r|x|item|line|p|e|d|res|data|body|b|rec|s)\.\w+$/.test(expr)) continue;
        if (new RegExp('^(?:Number|numberOrZero|String)\\(\\s*[\\w.\\[\\]]*\\b' + m[1] + '\\s*\\)$').test(expr)) continue; /* a same-key coercion is a copy, not a calculation */
        (by[m[1] + ': ' + expr] = by[m[1] + ': ' + expr] || []).push({ file: rel(root, file), line: i + 1 });
      }
    });
  }
  const out = [];
  Object.keys(by).forEach((key) => { if (by[key].length > 1) by[key].forEach((hit) => out.push({ shape: 'PA', file: hit.file, line: hit.line, text: squeeze(key, 90) })); });
  return out;
}

/* PB: a list handed out cut to N (slice(0, N)) beside a money figure of the same block, with no remainder key: the headline counts what the list does not show. */
const CUT = /\.slice\(\s*0\s*,\s*[A-Za-z0-9_.]+\s*\)/;
/** the key a cut list is handed out under: the last `name:` or `name =` before the slice */
const keyBefore = (line) => { const head = line.slice(0, line.search(CUT)); let key = null, m; const re = /(\w+)\s*(?::|=)(?![=>])/g; while ((m = re.exec(head))) key = m[1]; return key; };
const LISTKEY = /^(rows|entries|lines|bills|items|list|open_bills|accounts|invoices|parties|clients|recent|top|ledgers|chips)$/;
function scanPB(root) {
  const out = [];
  for (const file of filesIn(root, ['lib', 'routes'])) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (const [a, b] of blocks(lines)) {
      const text = lines.slice(a, b).join('\n');
      if (!/_minor\b/.test(text)) continue;
      if (/more|remainder|rest_|other_|_rest|others/.test(text.replace(/\bhas_more\b|\bnext\b/g, ''))) continue;
      for (let i = a; i < b; i++) {
        const key = !isComment(lines[i]) && CUT.test(lines[i]) && keyBefore(lines[i]);
        if (key && LISTKEY.test(key)) out.push({ shape: 'PB', file: rel(root, file), line: i + 1, text: squeeze(lines[i]) });
      }
    }
  }
  return out;
}

/* PC: one function reads an as-at figure twice with DIFFERENT date arguments (two sides of a comparison, two dates);
   and booksBalanceAt (the bank's books-side reader) is called with anything but the statement's own end. */
const READER = /\b(trialBalance|balanceSheet|profitAndLoss|booksBalanceAt|partyStatement|balanceAsAt|duesAsAt|cashPosition|ledgerClosing)\s*\(\s*([^()]*?(?:\([^()]*\))?[^()]*?)\)/g;
const DATE_ARG = /^(asOf|asAt|as_of|day|to|date|dayText|prev|end|period_to|statement_end|from|today|opening|eve|stamp|upTo|cutoff|fyStart|fyEnd)\w*$|\.(asOf|to|day|date|period_to|end)$/;
function scanPC(root) {
  const out = [];
  for (const file of filesIn(root, ['lib', 'routes'])) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (const [a, b] of blocks(lines)) {
      const seen = [];
      for (let i = a; i < b; i++) {
        if (isComment(lines[i])) continue;
        let m; READER.lastIndex = 0;
        if (/function\s+booksBalanceAt\(/.test(lines[i])) continue; /* the declaration, not a call */
        while ((m = READER.exec(lines[i]))) {
          const dateArg = m[2].split(',').map((s) => s.trim()).find((s) => DATE_ARG.test(s));
          if (dateArg) seen.push({ i, name: m[1], date: dateArg });
        }
      }
      if (seen.length >= 2 && new Set(seen.map((s) => s.date)).size >= 2) out.push({ shape: 'PC', file: rel(root, file), line: seen[0].i + 1, text: squeeze(seen.map((s) => s.name + '@' + s.date).join(' ')) });
      seen.filter((s) => s.name === 'booksBalanceAt' && !/^(to|line\.period_to|period_to|statement_end|end)$/.test(s.date)).forEach((s) => out.push({ shape: 'PC', file: rel(root, file), line: s.i + 1, text: squeeze('booksBalanceAt@' + s.date) }));
    }
  }
  return out;
}

/* PD: words a person reads (a narration, note, reason, why, message...) built with an id-shaped value spliced in. The reader says a number or a name, never the id. */
const PD_KEY = /\b(narration|note|why|detail|message|reason|gist|summary|label|words|subject|title|text|hint|caption)\b\s*[:=]/;
const PD_ID = /\b[A-Za-z_.]*(?:_id|Id|uuid|against_ref|item_id|ref_id|\.id)\b(?!\s*:)/;
const PD_LIT = /'[^'\n]{2,}'|`[^`\n]{2,}`/;
function scanPD(root) {
  const out = [];
  for (const file of filesIn(root, ['lib', 'routes'])) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (isComment(line)) return;
      const k = PD_KEY.exec(line); if (!k) return;
      const rest = line.slice(k.index + k[0].length);
      if (!PD_LIT.test(rest) || !/(\+|\$\{)/.test(rest) || !PD_ID.test(rest)) return;
      if (/SELECT|FROM |console|require\(|\.query\(|client_ref|source_ref|key:|status:/.test(line)) return;
      out.push({ shape: 'PD', file: rel(root, file), line: i + 1, text: squeeze(line) });
    });
  }
  return out;
}

const SHAPES = { PA: scanPA, PB: scanPB, PC: scanPC, PD: scanPD };
/** the fingerprint a known-list entry carries: shape, file and the line's own text (not its number: an edit above does not move it) */
const fingerprint = (hit) => hit.shape + ' ' + hit.file + ' :: ' + hit.text;
function scanAll(root, only) {
  return Object.keys(SHAPES).filter((k) => !only || only === k).flatMap((k) => SHAPES[k](root || ROOT));
}
module.exports = { SHAPES, scanAll, fingerprint, scanPA, scanPB, scanPC, scanPD, ROOT };

if (require.main === module) {
  const hits = scanAll(ROOT, process.argv[2]);
  hits.forEach((hit) => console.log(hit.file + ':' + hit.line + '  [' + hit.shape + '] ' + hit.text));
  console.error('count', hits.length);
}
