#!/usr/bin/env node
/**
 * tools/money-std-report.cjs - REPORT-ONLY money-standard scan of the api (Athi 11 Dec 2026, ATHI-DECISIONS CUR-1 + SPEC-FIGURES; PM/CODE-STANDARD.md section 8).
 * The same AST rule as the web guard (web repo, the screen-calculation guard): a copy of its scanner core, because the api has no shared tools folder with the web repo. Over lib/, routes/, middleware/, src/.
 * It classes every site STD-OK (through the engines money operators or figure()), STD-FIX (bare arithmetic on money: +=, reduce, Math.round, toFixed, bare compare or count) or EXEMPT (`sum-ok: <why>`),
 * prints the counts and compares them with tools/money-std.baseline.json (per file). It NEVER fails the build (exit 0): it is a measure; the register PM/MONEY-STD-REGISTER.json (docs) tracks each file to its fix.
 *   node tools/money-std-report.cjs            counts + files above their baseline (information only)
 *   node tools/money-std-report.cjs --list     every hit file:line [kind] [class] text
 *   node tools/money-std-report.cjs --write    rewrite the baseline (lowers only; --init writes the first one)
 *   node tools/money-std-report.cjs --json     the counts as one JSON line (the docs measure reads this)
 * Needs a JS parser: the vendored acorn is not in this repo, so it takes `acorn` from node_modules (eslint depends on it) and says so if it is missing.
 * OWNER cb-platform. CARD qa/guards.
 */
'use strict';
const fs = require('fs'), path = require('path');
let acorn; try { acorn = require('acorn'); } catch (e) { console.log('money-std-report: no acorn in node_modules (run npm ci); nothing measured'); process.exit(0); }
const ROOT = path.join(__dirname, '..');
const BASE = path.join(__dirname, 'money-std.baseline.json');
const DATED = '2026-12-11';
const SUBS = ['lib', 'routes', 'middleware', 'src'];

const MONEY_TOKENS = new Set(['amount', 'amounts', 'total', 'totals', 'dr', 'cr', 'debit', 'debits', 'credit', 'credits', 'balance', 'balances', 'tax', 'taxes', 'gst', 'vat', 'price', 'prices',
  'qty', 'owed', 'owes', 'due', 'paid', 'profit', 'sales', 'cost', 'costs', 'discount', 'rate', 'net', 'gross', 'outstanding', 'minor', 'receivable', 'payable', 'overdue', 'unallocated', 'shortfall']);
const DATE_TOKENS = new Set(['date', 'dates', 'from', 'to', 'period', 'since', 'until', 'today', 'now', 'fy', 'asat']);
const HELPERS = /^(CBMoney|bkMoney|fmtMoney|bkMinorText|money|lineTotal|fmt\w*|format\w*)$/i;
const WORDS = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const isMoneyName = (n) => /_minor$/i.test(n) || WORDS(n).some((w) => MONEY_TOKENS.has(w));
const isDateName = (n) => WORDS(n).some((w) => DATE_TOKENS.has(w));

/** the names an operand reads (identifiers + dotted properties), not looking into nested functions */
function names(node, out) {
  out = out || [];
  if (!node || typeof node.type !== 'string') return out;
  if (node.type === 'Identifier') out.push(node.name);
  else if (node.type === 'MemberExpression') { names(node.object, out); if (!node.computed && node.property.type === 'Identifier') out.push(node.property.name); else names(node.property, out); }
  else if (/Function/.test(node.type)) return out;
  else Object.keys(node).forEach((k) => { if (k === 'type' || k === 'loc' || k === 'start' || k === 'end') return; const v = node[k]; if (Array.isArray(v)) v.forEach((c) => names(c, out)); else if (v && typeof v.type === 'string') names(v, out); });
  return out;
}
/** an operand IS money when its value is a money-named read: a name or dotted property (through Number() / parens / unary minus / || default / ?: / nested arithmetic), never a call to some other function, never a .length */
function operandIs(n, pred) {
  if (!n) return false;
  switch (n.type) {
    case 'Identifier': return pred(n.name);
    case 'MemberExpression': return n.computed ? operandIs(n.object, pred) : (n.property.name !== 'length' && pred(n.property.name));
    case 'ParenthesizedExpression': return operandIs(n.expression, pred);
    case 'UnaryExpression': return /^[-+]$/.test(n.operator) && operandIs(n.argument, pred);
    case 'LogicalExpression': return operandIs(n.left, pred) || operandIs(n.right, pred);
    case 'ConditionalExpression': return operandIs(n.consequent, pred) || operandIs(n.alternate, pred);
    case 'BinaryExpression': return /^[-+*\/%]$/.test(n.operator) && !isStr(n) && (operandIs(n.left, pred) || operandIs(n.right, pred));
    case 'CallExpression': return (n.callee.type === 'Identifier' && /^(Number|parseFloat|parseInt)$/.test(n.callee.name) && n.arguments.length > 0 && operandIs(n.arguments[0], pred)) ||
      (n.callee.type === 'MemberExpression' && n.callee.object.name === 'Math' && /^(abs|max|min|round|floor|ceil|trunc)$/.test(n.callee.property.name) && n.arguments.some((a) => operandIs(a, pred)));
    default: return false;
  }
}
const moneyIn = (n) => operandIs(n, isMoneyName);
const dateIn = (n) => operandIs(n, isDateName) || (n && n.type === 'NewExpression' && n.callee.name === 'Date');
const isUnitLit = (n) => n && n.type === 'Literal' && (n.value === 100 || n.value === 1000 || n.value === 0.01 || n.value === 0.001);
const STRFN = /^(esc|tx|txf|String|fmt\w*|format\w*|money\w*|bkMoney|bkMinorText|cbMoney|escapeHtml|JSON)$/;
/** a value that is a string: a literal, a template, a + chain with a string in it, a call to a text / formatter helper, .toFixed / .join / .toLocale* */
const isStr = (n) => !!n && ((n.type === 'Literal' && typeof n.value === 'string') || n.type === 'TemplateLiteral' || (n.type === 'BinaryExpression' && n.operator === '+' && (isStr(n.left) || isStr(n.right))) ||
  (n.type === 'ConditionalExpression' && (isStr(n.consequent) || isStr(n.alternate))) || (n.type === 'LogicalExpression' && (isStr(n.left) || isStr(n.right))) ||
  (n.type === 'CallExpression' && ((n.callee.type === 'Identifier' && STRFN.test(n.callee.name)) || (n.callee.type === 'MemberExpression' && /^(toFixed|join|toLocaleString|toLocaleDateString|toString|slice|replace|trim|padStart|toUpperCase|toLowerCase|toISOString)$/.test(n.callee.property.name || '')))));
const keyName = (k) => (k && (k.name || k.value)) || '';
const isPresence = (n) => n && ((n.type === 'Literal' && (n.value === null || typeof n.value === 'string')) || (n.type === 'Identifier' && n.name === 'undefined') || (n.type === 'UnaryExpression' && (n.operator === 'typeof' || n.operator === 'void')));

/** every hit of one script text: { hits: [{ line, kind, text }] } (hits null on a parse error) */
function scanJs(code) {
  const comments = [], hits = [];
  let ast;
  try { ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, locations: true, onComment: comments }); }
  catch (e) {
    try { comments.length = 0; ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true, onComment: comments }); } catch (e2) { return { hits: null, error: e.message }; }
  }
  const lines = code.split('\n'), ok = new Set();
  comments.forEach((c) => { if (/sum-ok\s*:/.test(c.value)) { for (let l = c.loc.start.line; l <= c.loc.end.line; l++) ok.add(l); ok.add(c.loc.end.line + 1); } });
  lines.forEach((l, i) => { if (/sum-ok\s*:/.test(l)) ok.add(i + 1); });
  /* MONEY STANDARD classification (CUR-1 + SPEC-FIGURES, Athi 11 Dec; PM/CODE-STANDARD.md section 8): STD-OK = the site goes through the engines money operators or a figure() helper;
   * STD-FIX = bare arithmetic on money (+=, reduce, Math.round, toFixed, a bare compare or count); EXEMPT = a `sum-ok: <why>` line. A hit inside an allowed helper is counted as helper. */
  const THROUGH = /(?:CBMoney|[Mm]oney)\.(?:add|subtract|sub|times|split|compare|round|format|sum|lineTotal)\s*\(|figure\s*\(/;
  const skipped = { helper: 0, exempt: 0, sort: 0 };
  const add = (node, kind, ctx) => {
    if (ctx.helper) { skipped.helper++; return; }
    if (ctx.sort) { skipped.sort++; return; }
    const line = node.loc.start.line;
    if (ok.has(line)) { skipped.exempt++; return; }
    hits.push({ line, kind, std: (ctx.through || THROUGH.test(code.slice(node.start, node.end))) ? 'STD-OK' : 'STD-FIX', text: (lines[line - 1] || '').trim().slice(0, 140) });
  };
  const inHelper = (c) => Object.assign({}, c, { helper: true });
  (function visit(node, ctx) {
    if (!node || typeof node.type !== 'string') return;
    let c = ctx;
    if (node.type === 'FunctionDeclaration' && node.id && HELPERS.test(node.id.name)) c = inHelper(c);
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init && /Function/.test(node.init.type) && HELPERS.test(node.id.name)) c = inHelper(c);
    if (node.type === 'AssignmentExpression' && /Function/.test(node.right.type)) { const t = node.left, nm = t.type === 'MemberExpression' ? keyName(t.property) : t.name; if (nm && HELPERS.test(nm)) c = inHelper(c); }
    if (node.type === 'Property' && /Function/.test(node.value.type) && HELPERS.test(keyName(node.key))) c = inHelper(c);
    if (node.type === 'CallExpression') {
      const cal = node.callee;
      if ((cal.type === 'Identifier' && cal.name === 'figure') || (cal.type === 'MemberExpression' && /^(CBMoney|[Mm]oney)$/.test(cal.object.name || '') && /^(add|subtract|sub|times|split|compare|round|format|sum|lineTotal)$/.test(cal.property.name || ''))) c = Object.assign({}, c, { through: true });
      if (cal.type === 'MemberExpression' && !cal.computed && cal.property.type === 'Identifier') {
        const m = cal.property.name;
        if (m === 'sort') { node.arguments.forEach((a) => visit(a, Object.assign({}, c, { sort: true }))); visit(cal.object, c); return; }
        if (m === 'reduce' || m === 'reduceRight') add(node, 'REDUCE', c);
        else if (m === 'toFixed' && moneyIn(cal.object)) add(node, 'ROUND', c);
        else if (cal.object.type === 'Identifier' && cal.object.name === 'Math' && /^(round|floor|ceil|trunc)$/.test(m) && node.arguments.some(moneyIn)) add(node, 'ROUND', c);
      }
    }
    if (node.type === 'MemberExpression' && !node.computed && node.property.name === 'length' && node.object.type === 'CallExpression' && node.object.callee.type === 'MemberExpression' && node.object.callee.property.name === 'filter') add(node, 'COUNT', c);
    if (node.type === 'BinaryExpression') {
      const op = node.operator, L = node.left, R = node.right;
      if (/^[-+*\/%]$/.test(op)) { if (!(op === '+' && (isStr(L) || isStr(R))) && (moneyIn(L) || moneyIn(R)) && !(L.type === 'Literal' && R.type === 'Literal') && !(/^[*\/]$/.test(op) && (isUnitLit(L) || isUnitLit(R)) && (L.type !== 'BinaryExpression' && R.type !== 'BinaryExpression'))) add(node, 'ARITH', c); }
      else if (/^(<|>|<=|>=|===|!==|==|!=)$/.test(op)) {
        const rel = /[<>]/.test(op);
        if (isPresence(L) || isPresence(R)) { /* a presence / type check is not a comparison of money */ }
        else if (rel && dateIn(L) && dateIn(R) && L.type !== 'Literal' && R.type !== 'Literal') add(node, 'DATEWIN', c);
        else if (moneyIn(L) && moneyIn(R)) add(node, 'CMPMONEY', c);
        else if ([L, R].some((s) => operandIs(s, (n) => /_minor$/.test(n))) && !(L.type === 'Literal' && R.type === 'Literal')) add(node, 'CMPMONEY', c);
      }
    }
    if (node.type === 'AssignmentExpression' && /^[-+*\/%]=$/.test(node.operator) && !(node.operator === '+=' && isStr(node.right)) && (moneyIn(node.left) || moneyIn(node.right)) && !(/^[*\/]=$/.test(node.operator) && isUnitLit(node.right))) add(node, 'ARITH', c);
    Object.keys(node).forEach((k) => { if (k === 'type' || k === 'loc') return; const v = node[k]; if (Array.isArray(v)) v.forEach((ch) => visit(ch, c)); else if (v && typeof v.type === 'string') visit(v, c); });
  })(ast, {});
  return { hits, skipped };
}
const unent = (s) => s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** the JS of a page: every <script> without src and with a JS (or no) type (kept at its page line), then every inline on...="" handler (parsed when cheap) */
function pageScripts(html) {
  const out = [], re = /<script(?=[\s>])([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const A = ' ' + m[1];
    if (/\ssrc\s*=/i.test(A)) continue;
    if (/\stype\s*=/i.test(A) && !/\stype\s*=\s*["']?(?:text\/javascript|module|application\/javascript)/i.test(A)) continue;
    const before = html.slice(0, m.index + m[0].indexOf('>') + 1);
    out.push({ code: '\n'.repeat(before.split('\n').length - 1) + m[2] });
  }
  const noScripts = html.replace(re, (s) => s.replace(/[^\n]/g, ' ')), hre = /\son[a-z]+\s*=\s*"([^"]*)"/gi;
  while ((m = hre.exec(noScripts))) out.push({ code: unent(m[1]), line: noScripts.slice(0, m.index).split('\n').length });
  return out;
}
function scanFile(rel, raw) {
  const hits = [], skipped = { helper: 0, exempt: 0, sort: 0 }; let errors = 0;
  const feed = (code, fix) => { const r = scanJs(code); if (!r.hits) { errors++; return; } Object.keys(skipped).forEach((k) => { skipped[k] += r.skipped[k]; }); r.hits.forEach((h) => hits.push(fix ? Object.assign(h, { line: fix }) : h)); };
  if (/\.html$/.test(rel)) pageScripts(raw).forEach((s) => feed(s.code, s.line)); else feed(raw);
  return { hits, errors, skipped };
}
const SKIP_DIR = /^(vendor|node_modules)$/;
function files(root, subs) {
  const out = [];
  (subs || ['public']).forEach((sub) => {
    const base = path.join(root, sub);
    if (!fs.existsSync(base)) return;
    (function walk(dir, top) {
      fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
        const p = path.join(dir, d.name);
        if (d.isDirectory()) { if (!(top && SKIP_DIR.test(d.name)) && d.name !== 'node_modules' && d.name !== '.git') walk(p, false); }
        else if ((sub === 'public' ? /\.(js|html)$/ : /\.(js|cjs|mjs)$/).test(d.name) && !/\.min\.js$/.test(d.name)) out.push(path.relative(root, p).split(path.sep).join('/'));
      });
    })(base, true);
  });
  return out.sort();
}
function scanAll(root, subs) {
  const all = [], perFile = Object.create(null), skipped = { helper: 0, exempt: 0, sort: 0 }; let errors = 0, parsed = 0;
  files(root, subs).forEach((f) => {
    const r = scanFile(f, fs.readFileSync(path.join(root, f), 'utf8'));
    errors += r.errors; parsed++; Object.keys(skipped).forEach((k) => { skipped[k] += r.skipped[k]; });
    r.hits.forEach((h) => { all.push(Object.assign({ file: f }, h)); perFile[f] = (perFile[f] || 0) + 1; });
  });
  return { all, perFile, errors, parsed, skipped };
}
/** the ratchet: counts per file, may only fall */
function compare(perFile, known) {
  const fresh = [], gone = [];
  Object.keys(perFile).forEach((f) => { const k = known[f] || 0; if (perFile[f] > k) fresh.push(f + '  (' + (f in known ? 'count ' + k + ' -> ' + perFile[f] : 'new file, ' + perFile[f] + ' hit(s)') + ')'); });
  Object.keys(known).forEach((f) => { if ((perFile[f] || 0) < known[f]) gone.push(f); });
  return { fresh, gone };
}
const sumCounts = (m) => Object.keys(m).reduce((a, f) => a + m[f], 0); // sum-ok: a tool total over per-file hit counts


if (require.main === module) {
  const argv = process.argv.slice(2), res = scanAll(ROOT, SUBS);
  const by = {}; res.all.forEach((h) => { const k = h.std + ' ' + h.kind; by[k] = (by[k] || 0) + 1; });
  if (argv.includes('--list')) { res.all.forEach((h) => console.log(h.file + ':' + h.line + '  [' + h.kind + '] [' + h.std + ']  ' + h.text.slice(0, 110))); process.exit(0); }
  if (argv.includes('--json')) { console.log(JSON.stringify({ repo: 'api', hits: res.all.length, files: Object.keys(res.perFile).length, parsed: res.parsed, exempt_sum_ok: res.skipped.exempt, in_helper: res.skipped.helper, in_sort: res.skipped.sort, by })); process.exit(0); }
  if (argv.includes('--write') || argv.includes('--init')) {
    let known = {}; try { known = JSON.parse(fs.readFileSync(BASE, 'utf8')).files; } catch (e) { /* first write */ }
    const next = {}; Object.keys(res.perFile).forEach((f) => { next[f] = argv.includes('--init') || !(f in known) ? res.perFile[f] : Math.min(known[f], res.perFile[f]); });
    fs.writeFileSync(BASE, JSON.stringify({ _: 'api money-standard hits per file (report only, tools/money-std-report.cjs). Dated ' + DATED + '. Counts may only fall.', dated: DATED, total: sumCounts(next), files: next }, null, 1) + '\n');
    console.log('baseline written: ' + Object.keys(next).length + ' file(s), ' + sumCounts(next) + ' hit(s)'); process.exit(0);
  }
  let known = {}; try { known = JSON.parse(fs.readFileSync(BASE, 'utf8')).files; } catch (e) { /* none yet */ }
  const cmp = compare(res.perFile, known);
  console.log('money-std-report (api, report only): ' + res.all.length + ' site(s) in ' + Object.keys(res.perFile).length + ' of ' + res.parsed + ' files; exempt (sum-ok) ' + res.skipped.exempt + '; ' + JSON.stringify(by));
  cmp.fresh.forEach((k) => console.log('  ABOVE BASELINE  ' + k));
  process.exit(0);
}
module.exports = { scanJs, scanAll, compare };
