'use strict';
/**
 * tests/lib/zero-test-scan.cjs — the ONE list of shapes a bare zero/sign test on a RAW row money field takes (L1-ZG, rule of 13 Dec).
 *
 * OWNS      zeroTestHits() (a bare `x.foo_minor === 0`, `!== 0`, `> 0`, `< 0`, `>= 0`, `<= 0`, `== 0`, `!x.foo_minor`, and the reversed `0 < x.foo_minor`),
 *           blankZeroSites() (each `{ blank: 'zero' }` call and whether a reason comment sits on its line or the line above), codeOnly() (comments and string
 *           text blanked, so SQL words and messages are not counted), sourceFiles() (lib/, routes/, middleware/, ADOPTED engine copies left out), countsOver().
 *           WHY: a zero test on a raw row field reads the field's sign without its currency; the engines helper (signMinor / isZeroMinor) is the one place
 *           that decides. A test on a value that already came out of a money helper (sumMinor, diffMinor, sumWhole ...) is a plain number and may stay bare,
 *           so a name that is not a `.x_minor` property read is never flagged.
 * CALLED BY tests/money-zero-test-ratchet.test.cjs
 * CARD      14-accounting/README
 */
const fs = require('fs');
const path = require('path');

const API = path.join(__dirname, '..', '..');
const DIRS = ['lib', 'routes', 'middleware'];

/** an ADOPTED engine copy is judged at its engines master (same marker the money scan and the filesize ratchet read) */
const isAdopted = (text) => /^\/\* ADOPTED (BUNDLE )?from chitbridge-engines/.test(text.slice(0, 80));

/** the file's code with comments out and the text inside '...', "..." and `...` blanked (a ${ } expression is kept: it is code) */
function codeOnly(source) {
  const text = source.replace(/\r\n/g, '\n');
  let out = '';
  let at = 0;
  const stack = []; // open template literals: the brace depth at which each ${ started
  let depth = 0;
  let inTemplate = false;
  while (at < text.length) {
    const ch = text[at];
    const next = text[at + 1];
    if (inTemplate) {
      if (ch === '\\') { out += '  '; at += 2; continue; }
      if (ch === '`') { inTemplate = false; out += '`'; at++; continue; }
      if (ch === '$' && next === '{') { stack.push(depth); depth++; inTemplate = false; out += '${'; at += 2; continue; }
      out += ch === '\n' ? '\n' : ' ';
      at++;
      continue;
    }
    if (ch === '/' && next === '/') { while (at < text.length && text[at] !== '\n') at++; continue; }
    if (ch === '/' && next === '*') { const end = text.indexOf('*/', at + 2); const cut = end < 0 ? text.length : end + 2; out += text.slice(at, cut).replace(/[^\n]/g, ' '); at = cut; continue; }
    if (ch === "'" || ch === '"') {
      let k = at + 1;
      while (k < text.length && text[k] !== ch && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
      out += ch + ' '.repeat(Math.max(0, k - at - 1)) + ch;
      at = k + 1;
      continue;
    }
    if (ch === '`') { inTemplate = true; out += '`'; at++; continue; }
    if (ch === '{') depth++;
    if (ch === '}') { depth--; if (stack.length && stack[stack.length - 1] === depth) { stack.pop(); inTemplate = true; } }
    out += ch;
    at++;
  }
  return out;
}

const FIELD = String.raw`\.\w*_minor\b`; // a property read ending _minor: x.amount_minor, row.paid_minor
const NOT_MORE = String.raw`(?![\w$(.\[])`; // the read ends there: not x.foo_minor.bar, x.foo_minor(, x.foo_minor[0]
const OP = String.raw`(?:===|!==|==|!=|>=|<=|>|<)`;
const SHAPES = [
  { name: 'field OP 0', re: new RegExp(FIELD + NOT_MORE + String.raw`\)?(?:\s*\|\|\s*0\)?)?\s*` + OP + String.raw`\s*0(?![\w.])`) },
  { name: '0 OP field', re: new RegExp(String.raw`(?<![\w$.])0\s*` + OP + String.raw`\s*(?:Number\()?\(?[\w$.\[\]?]*` + FIELD + NOT_MORE) },
  { name: '!field', re: new RegExp(String.raw`!\s*(?:Number\()?\(?[\w$.\[\]?]*` + FIELD + NOT_MORE) }
];

/** the bare zero/sign tests in a file's code → [{ line, shape, text }] (one per line per shape) */
function zeroTestHits(source) {
  const hits = [];
  codeOnly(source).split('\n').forEach((text, index) => {
    for (const shape of SHAPES) if (shape.re.test(text)) { hits.push({ line: index + 1, shape: shape.name, text: text.trim().slice(0, 140) }); break; }
  });
  return hits;
}

/** each `blank: 'zero'` site → [{ line, reasoned }]; reasoned = a comment with words sits on the same line or the line above */
function blankZeroSites(source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const sites = [];
  lines.forEach((text, index) => {
    if (!/\bblank\s*:\s*['"]zero['"]/.test(text.replace(/\/\/.*$/, (c) => (/\bblank\s*:/.test(c) ? '' : c)))) return;
    if (/^\s*(\/\/|\*|\/\*)/.test(text)) return; // the line is itself a comment
    const here = /\/\/\s*\S.{5,}|\/\*\s*\S.{5,}/.test(text);
    const above = index > 0 && /^\s*(\/\/\s*\S{3,}|\/\*.*\S{3,}|\*\/)/.test(lines[index - 1]);
    sites.push({ line: index + 1, reasoned: here || above });
  });
  return sites;
}

/** lib/, routes/, middleware/ top-level .js files, adopted copies left out → ['lib/x.js'] */
function sourceFiles() {
  return DIRS.flatMap((dir) => {
    const folder = path.join(API, dir);
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder).filter((name) => name.endsWith('.js')).map((name) => dir + '/' + name);
  }).filter((file) => !isAdopted(fs.readFileSync(path.join(API, file), 'utf8')));
}

/** count per file; read(file) is injectable so a test can plant a file that is not on disk → { file: n } (files with 0 left out) */
function countsOver(files, read, counter) {
  const counts = {};
  for (const file of files) {
    const n = counter(read(file)).length;
    if (n) counts[file] = n;
  }
  return counts;
}

const readDisk = (file) => fs.readFileSync(path.join(API, file), 'utf8');

module.exports = { codeOnly, zeroTestHits, blankZeroSites, sourceFiles, countsOver, readDisk, isAdopted };
