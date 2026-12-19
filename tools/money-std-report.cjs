#!/usr/bin/env node
'use strict';
/*
 * tools/money-std-report.cjs - REPORT-ONLY money-standard scan of the api: counts the sites that do bare arithmetic on money (CUR-1 + SPEC-FIGURES)
 * ID        none (a tool)
 * OWNER     cb-platform
 * OWNS      the api side of the money-standard count (16 Dec: split like the web scan into own money / NOT money / ADOPTED-vendored COPY): every site under lib/ routes/ middleware/ src/ classed STD-OK, STD-FIX or EXEMPT, and the per-file baseline (tools/money-std.baseline.json) that may only fall
 * FLOW      lib/ routes/ middleware/ src/ files -> acorn parse -> one hit per money site (REDUCE, ROUND, ARITH, CMPMONEY, COUNT, DATEWIN) -> class -> counts -> compare with the baseline -> print, never fail
 * CARD      qa/guards
 * CALLED BY CI job guards (report-only step, continue-on-error) · by hand: node tools/money-std-report.cjs · the docs measure reads --json · tests/money-std-report.test.cjs
 *
 * The owner 11 Dec 2026, ATHI-DECISIONS CUR-1 + SPEC-FIGURES; PM/CODE-STANDARD.md section 8. The same AST rule as the web guard (e2e/guard-browser-sum.cjs): a copy of its scanner core, the api has no shared tools folder with the web repo.
 * STD-OK = the site goes through the engines money operators or figure(); STD-FIX = bare arithmetic on money (+=, reduce, Math.round, toFixed, a bare compare or count); EXEMPT = a `sum-ok: <why>` line.
 * It NEVER fails the build (exit 0): it is a measure; the register PM/MONEY-STD-REGISTER.json (docs) tracks each file to its fix. No money rule is changed here and no site is rewritten.
 *   node tools/money-std-report.cjs            counts + files above their baseline (information only)
 *   node tools/money-std-report.cjs --list     every hit file:line [kind] [class] text
 *   node tools/money-std-report.cjs --write    rewrite the baseline (lowers only; --init writes the first one)
 *   node tools/money-std-report.cjs --json     the counts as one JSON line (the docs measure reads this)
 * Parser: node_modules/acorn when there, else the web repo's vendored tools/vendor/acorn.cjs (CI checks the web out beside the api; acorn is not in package.json).
 */
const fs = require('fs');
const path = require('path');

const WEB_ACORN = ['chitbridge-web', 'tools', 'vendor', 'acorn.cjs'];
/** the parser: the installed package, else the web repo's vendored copy (beside the api in CI, two levels up from a worktree); null when none loads */
function loadAcorn() {
  const places = [() => require('acorn'), () => require(path.join(__dirname, '..', '..', ...WEB_ACORN)), () => require(path.join(__dirname, '..', '..', '..', ...WEB_ACORN))];
  for (const place of places) {
    try { return place(); } catch (loadError) { if (loadError.code !== 'MODULE_NOT_FOUND') console.log('money-std-report: parser not loaded: ' + loadError.message); }
  }
  return null;
}
const acorn = loadAcorn();
if (!acorn) { console.log('money-std-report: no acorn (node_modules or ../chitbridge-web/tools/vendor/acorn.cjs); nothing measured'); process.exit(0); }

const ROOT = path.join(__dirname, '..');
const BASE = path.join(__dirname, 'money-std.baseline.json');
const DATED = '2026-12-13';
const SUBS = ['lib', 'routes', 'middleware', 'src'];

const MONEY_TOKENS = new Set(['amount', 'amounts', 'total', 'totals', 'dr', 'cr', 'debit', 'debits', 'credit', 'credits', 'balance', 'balances', 'tax', 'taxes', 'gst', 'vat', 'price', 'prices',
  'qty', 'owed', 'owes', 'due', 'paid', 'profit', 'sales', 'cost', 'costs', 'discount', 'rate', 'net', 'gross', 'outstanding', 'minor', 'receivable', 'payable', 'overdue', 'unallocated', 'shortfall']);
const DATE_TOKENS = new Set(['date', 'dates', 'from', 'to', 'period', 'since', 'until', 'today', 'now', 'fy', 'asat']);
const HELPERS = /^(CBMoney|bkMoney|fmtMoney|bkMinorText|money|lineTotal|fmt\w*|format\w*)$/i;
const THROUGH = /(?:CBMoney|[Mm]oney)\.(?:add|subtract|sub|times|split|compare|round|format|sum|lineTotal)\s*\(|figure\s*\(/;
const MONEY_OPERATORS = /^(add|subtract|sub|times|split|compare|round|format|sum|lineTotal)$/;
const STRING_FUNCTIONS = /^(esc|tx|txf|String|fmt\w*|format\w*|money\w*|bkMoney|bkMinorText|cbMoney|escapeHtml|JSON)$/;
const STRING_METHODS = /^(toFixed|join|toLocaleString|toLocaleDateString|toString|slice|replace|trim|padStart|toUpperCase|toLowerCase|toISOString)$/;
const ARITHMETIC = /^[-+*\/%]$/;
const COMPARISON = /^(<|>|<=|>=|===|!==|==|!=)$/;

const wordsOf = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const isMoneyName = (name) => /_minor$/i.test(name) || wordsOf(name).some((word) => MONEY_TOKENS.has(word));
const isDateName = (name) => wordsOf(name).some((word) => DATE_TOKENS.has(word));
const keyName = (key) => (key && (key.name || key.value)) || '';
const isFunctionNode = (node) => !!node && /Function/.test(node.type);
const isLiteral = (node) => node.type === 'Literal';

/** a value that is a string: a literal, a template, a + chain with a string in it, a call to a text / formatter helper, .toFixed / .join / .toLocale* */
function isStr(node) {
  if (!node) return false;
  const rule = STRING_RULES[node.type];
  return rule ? rule(node) : false;
}
const eitherIsStr = (node, left, right) => isStr(node[left]) || isStr(node[right]);
/** a call to a text / formatter helper, or a .toFixed / .join / .toLocale* style method */
function isStringCall(node) {
  const callee = node.callee;
  if (callee.type === 'Identifier') return STRING_FUNCTIONS.test(callee.name);
  return callee.type === 'MemberExpression' && STRING_METHODS.test(callee.property.name || '');
}
const STRING_RULES = {
  Literal: (node) => typeof node.value === 'string',
  TemplateLiteral: () => true,
  BinaryExpression: (node) => node.operator === '+' && eitherIsStr(node, 'left', 'right'),
  ConditionalExpression: (node) => eitherIsStr(node, 'consequent', 'alternate'),
  LogicalExpression: (node) => eitherIsStr(node, 'left', 'right'),
  CallExpression: isStringCall,
};

const eitherIs = (node, left, right, pred) => operandIs(node[left], pred) || operandIs(node[right], pred);
/** Number() / parseFloat() / parseInt() of a money read, or Math.abs/max/min/round... with a money argument */
function callOperand(node, pred) {
  const callee = node.callee;
  if (callee.type === 'Identifier') return /^(Number|parseFloat|parseInt)$/.test(callee.name) && node.arguments.length > 0 && operandIs(node.arguments[0], pred);
  const isMath = callee.type === 'MemberExpression' && callee.object.name === 'Math' && /^(abs|max|min|round|floor|ceil|trunc)$/.test(callee.property.name);
  return isMath && node.arguments.some((arg) => operandIs(arg, pred));
}
const OPERAND_RULES = {
  Identifier: (node, pred) => pred(node.name),
  MemberExpression: (node, pred) => (node.computed ? operandIs(node.object, pred) : (node.property.name !== 'length' && pred(node.property.name))),
  ParenthesizedExpression: (node, pred) => operandIs(node.expression, pred),
  UnaryExpression: (node, pred) => /^[-+]$/.test(node.operator) && operandIs(node.argument, pred),
  LogicalExpression: (node, pred) => eitherIs(node, 'left', 'right', pred),
  ConditionalExpression: (node, pred) => eitherIs(node, 'consequent', 'alternate', pred),
  BinaryExpression: (node, pred) => ARITHMETIC.test(node.operator) && !isStr(node) && eitherIs(node, 'left', 'right', pred),
  CallExpression: callOperand,
};
/** an operand IS money when its value is a money-named read: a name or dotted property (through Number() / parens / unary minus / || default / ?: / nested arithmetic), never a call to some other function, never a .length */
function operandIs(node, pred) {
  const rule = node && OPERAND_RULES[node.type];
  return rule ? rule(node, pred) : false;
}
/** MONEY-STD split (same rule as the web scan, SWAP-PLAN findings 4 + 5): a name is STRICTLY money when it is _minor or a money token other than qty */
const isStrictMoneyName = (name) => /_minor$/i.test(name) || wordsOf(name).some((word) => word !== 'qty' && MONEY_TOKENS.has(word));
/** every name read anywhere under a node, nested functions included (the reduce callback is where the money token sits) */
function deepNames(node, out) {
  out = out || [];
  if (!node || typeof node.type !== 'string') return out;
  if (node.type === 'Identifier') out.push(node.name);
  eachChild(node, (child) => deepNames(child, out));
  return out;
}
/** shape N (NOT money): a shown count, a date window, a sign / zero test, or arithmetic / reduce / compare / round with no strict money name anywhere under it */
/** a sign / zero test (`x_minor > 0`, `=== 0`, `<= 0`): a comparison of a figure with the literal 0 is a judgement of presence or sign, not arithmetic on money */
const isZeroLiteral = (node) => !!node && node.type === 'Literal' && node.value === 0;
const isSignTest = (node, kind) => kind === 'CMPMONEY' && node.type === 'BinaryExpression' && (isZeroLiteral(node.left) || isZeroLiteral(node.right));
const isNotMoney = (node, kind) => kind === 'COUNT' || kind === 'DATEWIN' || isSignTest(node, kind) || !deepNames(node).some(isStrictMoneyName);
/** a file whose first 800 characters say ADOPTED or vendored is a COPY of the engines or the till (checked in its source repo), never our own code */
const COPY_HEAD = /ADOPTED|vendored/;
const isCopyFile = (raw) => COPY_HEAD.test(String(raw).slice(0, 800));
const moneyIn = (node) => operandIs(node, isMoneyName);
const dateIn = (node) => operandIs(node, isDateName) || (!!node && node.type === 'NewExpression' && node.callee.name === 'Date');
const isUnitLit = (node) => !!node && isLiteral(node) && [100, 1000, 0.01, 0.001].includes(node.value);
const isPresence = (node) => !!node && ((isLiteral(node) && (node.value === null || typeof node.value === 'string')) || (node.type === 'Identifier' && node.name === 'undefined')
  || (node.type === 'UnaryExpression' && (node.operator === 'typeof' || node.operator === 'void')));

// ---- which node is a site ------------------------------------------------------------------------------------------------------------------------------
const isMemberCall = (node, method) => node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed
  && node.callee.property.type === 'Identifier' && (method === undefined || node.callee.property.name === method);

/** a call that reduces, or rounds a money value */
function callKind(node) {
  if (!isMemberCall(node)) return null;
  const callee = node.callee, method = callee.property.name;
  if (method === 'reduce' || method === 'reduceRight') return 'REDUCE';
  if (method === 'toFixed' && moneyIn(callee.object)) return 'ROUND';
  const isMath = callee.object.type === 'Identifier' && callee.object.name === 'Math' && /^(round|floor|ceil|trunc)$/.test(method);
  return isMath && node.arguments.some(moneyIn) ? 'ROUND' : null;
}
/** `<list>.filter(...).length` counted as a figure */
function lengthKind(node) {
  const isLength = !node.computed && node.property.name === 'length';
  return isLength && isMemberCall(node.object, 'filter') ? 'COUNT' : null;
}
const bothLiterals = (node) => isLiteral(node.left) && isLiteral(node.right);
const eitherSide = (node, test) => test(node.left) || test(node.right);
/** a * or / with a unit literal (100, 1000) and no nested arithmetic: a scale, not a money sum */
const isUnitScale = (node) => /^[*\/]$/.test(node.operator) && eitherSide(node, isUnitLit) && node.left.type !== 'BinaryExpression' && node.right.type !== 'BinaryExpression';
/** a + - * / % on money is ARITH, unless a string join, two literals, or a scale by 100 / 1000 */
function arithKind(node) {
  if (node.operator === '+' && eitherSide(node, isStr)) return null;
  if (!eitherSide(node, moneyIn) || bothLiterals(node)) return null;
  return isUnitScale(node) ? null : 'ARITH';
}
const isDateWindow = (node) => dateIn(node.left) && dateIn(node.right) && !isLiteral(node.left) && !isLiteral(node.right);
const isMinorRead = (side) => operandIs(side, (name) => /_minor$/.test(name));
/** a comparison: DATEWIN for two dates, CMPMONEY for two money reads or a *_minor read; a presence check is not one */
function compareKind(node) {
  const { operator, left, right } = node;
  if (eitherSide(node, isPresence)) return null; // a presence / type check is not a comparison of money
  if (/[<>]/.test(operator) && isDateWindow(node)) return 'DATEWIN';
  if (moneyIn(left) && moneyIn(right)) return 'CMPMONEY';
  return eitherSide(node, isMinorRead) && !bothLiterals(node) ? 'CMPMONEY' : null;
}
function binaryKind(node) {
  if (ARITHMETIC.test(node.operator)) return arithKind(node);
  return COMPARISON.test(node.operator) ? compareKind(node) : null;
}
/** += -= *= /= %= on money is ARITH, unless a string join or a scale by a unit */
function assignKind(node) {
  const { operator, left, right } = node;
  if (!/^[-+*\/%]=$/.test(operator) || (operator === '+=' && isStr(right))) return null;
  if (!(moneyIn(left) || moneyIn(right))) return null;
  return /^[*\/]=$/.test(operator) && isUnitLit(right) ? null : 'ARITH';
}
const SITE_RULES = { CallExpression: callKind, MemberExpression: lengthKind, BinaryExpression: binaryKind, AssignmentExpression: assignKind };

// ---- what surrounds a node: an allowed helper, a money operator call, a sort comparator ----------------------------------------------------------------
const FUNCTION_NAME_HOLDERS = {
  FunctionDeclaration: (node) => (node.id ? node.id.name : ''),
  VariableDeclarator: (node) => (node.id.type === 'Identifier' && isFunctionNode(node.init) ? node.id.name : ''),
  AssignmentExpression: (node) => (isFunctionNode(node.right) ? (node.left.type === 'MemberExpression' ? keyName(node.left.property) : node.left.name) : ''),
  Property: (node) => (isFunctionNode(node.value) ? keyName(node.key) : ''),
};
/** a function declared under an allowed helper name (fmt*, format*, money...): its inside is not counted */
function declaresHelper(node) {
  const holder = FUNCTION_NAME_HOLDERS[node.type];
  const name = holder ? holder(node) : '';
  return !!name && HELPERS.test(name);
}
/** figure(...) or Money.add / subtract / times / ...(...): a site inside it goes through the engines operators */
function isMoneyOperatorCall(node) {
  if (node.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (callee.type === 'Identifier') return callee.name === 'figure';
  return callee.type === 'MemberExpression' && /^(CBMoney|[Mm]oney)$/.test(callee.object.name || '') && MONEY_OPERATORS.test(callee.property.name || '');
}
/** the context a node adds for what is inside it: an allowed helper, or a money operator call */
function contextFor(node, ctx) {
  let inner = ctx;
  if (declaresHelper(node)) inner = { ...inner, helper: true };
  if (isMoneyOperatorCall(node)) inner = { ...inner, through: true };
  return inner;
}

/** call visitChild for every child node of a node */
function eachChild(node, visitChild) {
  Object.keys(node).forEach((key) => {
    if (key === 'type' || key === 'loc') return;
    const value = node[key];
    if (Array.isArray(value)) value.forEach(visitChild);
    else if (value && typeof value.type === 'string') visitChild(value);
  });
}
/** one pass over the tree; `record(node, kind, ctx)` is told about every site; a .sort(...) call is walked with the sort flag so its comparator is not a figure */
function walk(node, ctx, record) {
  if (!node || typeof node.type !== 'string') return;
  const inner = contextFor(node, ctx);
  if (isMemberCall(node, 'sort')) {
    node.arguments.forEach((arg) => walk(arg, { ...inner, sort: true }, record));
    walk(node.callee.object, inner, record);
    return;
  }
  const rule = SITE_RULES[node.type];
  const kind = rule ? rule(node) : null;
  if (kind) record(node, kind, inner);
  eachChild(node, (child) => walk(child, inner, record));
}

// ---- one script text -----------------------------------------------------------------------------------------------------------------------------------
const newSkipped = () => ({ helper: 0, exempt: 0, sort: 0 });
/** parse as a script, then as a module; { ast, comments } or { error } */
function parseCode(code) {
  const comments = [];
  try {
    return { ast: acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, locations: true, onComment: comments }), comments };
  } catch (scriptError) {
    comments.length = 0;
    try { return { ast: acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true, onComment: comments }), comments }; } catch (moduleError) { return { error: scriptError.message }; }
  }
}
/** the lines a `sum-ok: <why>` note covers: the comment's own lines, the line after it, and any line that carries the note */
function exemptLines(code, comments) {
  const covered = new Set();
  comments.forEach((comment) => {
    if (!/sum-ok\s*:/.test(comment.value)) return;
    for (let line = comment.loc.start.line; line <= comment.loc.end.line; line++) covered.add(line);
    covered.add(comment.loc.end.line + 1);
  });
  code.split('\n').forEach((text, index) => { if (/sum-ok\s*:/.test(text)) covered.add(index + 1); });
  return covered;
}
/** every hit of one script text: { hits: [{ line, kind, std, text }], skipped } (hits null on a parse error) */
function scanJs(code) {
  const parsed = parseCode(code);
  if (parsed.error) return { hits: null, error: parsed.error };
  const lines = code.split('\n'), exempt = exemptLines(code, parsed.comments);
  const hits = [], skipped = newSkipped();
  const record = (node, kind, ctx) => {
    if (ctx.helper) { skipped.helper++; return; }
    if (ctx.sort) { skipped.sort++; return; }
    const line = node.loc.start.line;
    if (exempt.has(line)) { skipped.exempt++; return; }
    const through = ctx.through || THROUGH.test(code.slice(node.start, node.end));
    const notMoney = isNotMoney(node, kind);
    hits.push({ line, kind, cls: notMoney ? 'N' : 'M', std: notMoney ? 'NOT-MONEY' : through ? 'STD-OK' : 'STD-FIX', text: (lines[line - 1] || '').trim().slice(0, 140) });
  };
  walk(parsed.ast, {}, record);
  return { hits, skipped };
}

// ---- files ---------------------------------------------------------------------------------------------------------------------------------------------
const unentity = (text) => text.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const SCRIPT_TAG = /<script(?=[\s>])([^>]*)>([\s\S]*?)<\/script>/gi;
/** every <script> without src and with a JS (or no) type, kept at its page line */
function inlineScripts(html) {
  const found = [];
  for (const match of html.matchAll(SCRIPT_TAG)) {
    const attrs = ' ' + match[1];
    if (/\ssrc\s*=/i.test(attrs)) continue;
    if (/\stype\s*=/i.test(attrs) && !/\stype\s*=\s*["']?(?:text\/javascript|module|application\/javascript)/i.test(attrs)) continue;
    const before = html.slice(0, match.index + match[0].indexOf('>') + 1);
    found.push({ code: '\n'.repeat(before.split('\n').length - 1) + match[2] });
  }
  return found;
}
/** the JS of a page: every <script> without src and with a JS (or no) type (kept at its page line), then every inline on...="" handler */
function pageScripts(html) {
  const found = inlineScripts(html);
  const withoutScripts = html.replace(SCRIPT_TAG, (tag) => tag.replace(/[^\n]/g, ' '));
  for (const match of withoutScripts.matchAll(/\son[a-z]+\s*=\s*"([^"]*)"/gi)) {
    found.push({ code: unentity(match[1]), line: withoutScripts.slice(0, match.index).split('\n').length });
  }
  return found;
}
function addSkipped(total, part) {
  Object.keys(total).forEach((key) => { total[key] += part[key]; });
}
/** every hit of one file: a .js file as it is, a .html page through its scripts */
function scanFile(relPath, source) {
  const hits = [], skipped = newSkipped(), zone = isCopyFile(source) ? 'copy' : 'own';
  let errors = 0;
  const feed = (code, fixedLine) => {
    const result = scanJs(code);
    if (!result.hits) { errors++; return; }
    addSkipped(skipped, result.skipped);
    result.hits.forEach((hit) => hits.push(Object.assign(hit, { zone }, fixedLine ? { line: fixedLine } : {})));
  };
  if (/\.html$/.test(relPath)) pageScripts(source).forEach((script) => feed(script.code, script.line)); else feed(source);
  return { hits, errors, skipped };
}
const SKIP_DIR = /^(vendor|node_modules)$/;
const isScannedName = (name, sub) => (sub === 'public' ? /\.(js|html)$/ : /\.(js|cjs|mjs)$/).test(name) && !/\.min\.js$/.test(name);
/** collect the scanned file names under one folder, depth first */
function walkFiles(root, sub, dir, top, found) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const skip = (top && SKIP_DIR.test(entry.name)) || entry.name === 'node_modules' || entry.name === '.git';
      if (!skip) walkFiles(root, sub, full, false, found);
    } else if (isScannedName(entry.name, sub)) found.push(path.relative(root, full).split(path.sep).join('/'));
  });
}
/** the scanned file names under root/<each sub>, sorted, forward slashes */
function files(root, subs) {
  const found = [];
  (subs || ['public']).forEach((sub) => {
    const base = path.join(root, sub);
    if (fs.existsSync(base)) walkFiles(root, sub, base, true, found);
  });
  return found.sort();
}
/** scan every file: all hits, hits per file, parse errors, files parsed, skipped counts */
function scanAll(root, subs) {
  const all = [], perFile = Object.create(null), perNot = Object.create(null), perCopy = Object.create(null), skipped = newSkipped();
  let errors = 0, parsed = 0;
  files(root, subs).forEach((file) => {
    const result = scanFile(file, fs.readFileSync(path.join(root, file), 'utf8'));
    errors += result.errors; parsed++;
    addSkipped(skipped, result.skipped);
    result.hits.forEach((hit) => {
      const bucket = hit.zone === 'copy' ? perCopy : hit.cls === 'N' ? perNot : perFile;
      all.push({ file, ...hit });
      bucket[file] = (bucket[file] || 0) + 1;
    });
  });
  return { all, perFile, perNot, perCopy, errors, parsed, skipped };
}
/** the ratchet: counts per file, may only fall */
function compare(perFile, known) {
  const fresh = [], gone = [];
  Object.keys(perFile).forEach((file) => {
    const allowed = known[file] || 0;
    if (perFile[file] <= allowed) return;
    fresh.push(file + '  (' + (file in known ? 'count ' + allowed + ' -> ' + perFile[file] : 'new file, ' + perFile[file] + ' hit(s)') + ')');
  });
  Object.keys(known).forEach((file) => { if ((perFile[file] || 0) < known[file]) gone.push(file); });
  return { fresh, gone };
}
const sumCounts = (counts) => Object.keys(counts).reduce((sum, file) => sum + counts[file], 0); // sum-ok: a tool total over per-file hit counts

// ---- command line --------------------------------------------------------------------------------------------------------------------------------------
/** the three ratchet sections of the baseline: own MONEY (files), NOT money (notmoney_files: counts, date windows, no strict money name), adopted / vendored COPY (copy_files). Each may only fall. */
const SECTIONS = [['files', 'perFile'], ['notmoney_files', 'perNot'], ['copy_files', 'perCopy']];
function readBaselineFile() {
  if (!fs.existsSync(BASE)) return {}; // no baseline yet: every file counts as new
  try { return JSON.parse(fs.readFileSync(BASE, 'utf8')); } catch (readError) { console.log('money-std-report: baseline unreadable (' + readError.message + '), counting every file as new'); return {}; }
}
const readBaseline = () => readBaselineFile().files || {};
/** the per-file counts of one section, from scratch (--init), or keeping the lower count of old and now (--write) */
function nextSection(perFile, known, fromScratch) {
  const next = {};
  Object.keys(perFile).forEach((file) => { next[file] = fromScratch || !(file in known) ? perFile[file] : Math.min(known[file], perFile[file]); });
  return next;
}
function writeBaseline(result, fromScratch) {
  const old = readBaselineFile(), out = { _: 'api money-standard hits per file (report only, tools/money-std-report.cjs). Dated ' + DATED + '. files = own money; notmoney_files = counts, date windows, no strict money name; copy_files = ADOPTED / vendored copies (checked in their source repo). Counts may only fall.', dated: DATED };
  SECTIONS.forEach(([key, from]) => { out[key] = nextSection(result[from], old[key] || {}, fromScratch); });
  out.total = sumCounts(out.files); out.total_notmoney = sumCounts(out.notmoney_files); out.total_copy = sumCounts(out.copy_files);
  fs.writeFileSync(BASE, JSON.stringify(out, null, 1) + '\n');
  console.log('baseline written: own money ' + out.total + ' in ' + Object.keys(out.files).length + ' file(s); not money ' + out.total_notmoney + '; copy ' + out.total_copy);
}
function countByClass(all) {
  const by = {};
  all.forEach((hit) => { if (hit.zone === 'copy') return; const key = hit.std + ' ' + hit.kind; by[key] = (by[key] || 0) + 1; });
  return by;
}
const tagOf = (hit) => (hit.zone === 'copy' ? ' COPY' : hit.cls === 'N' ? ' NOT-MONEY' : '');
/** the command line: list, json, write the baseline, or the default report; always exit 0 */
function main(argv) {
  const result = scanAll(ROOT, SUBS), by = countByClass(result.all);
  const ownHits = result.all.filter((hit) => hit.zone !== 'copy' && hit.cls !== 'N');
  if (argv.includes('--list')) {
    result.all.forEach((hit) => console.log(hit.file + ':' + hit.line + '  [' + hit.kind + '] [' + hit.std + tagOf(hit) + ']  ' + hit.text.slice(0, 110)));
  } else if (argv.includes('--json')) {
    console.log(JSON.stringify({ repo: 'api', hits: result.all.length, bare_money: ownHits.filter((hit) => hit.std === 'STD-FIX').length, through_money: ownHits.filter((hit) => hit.std === 'STD-OK').length, not_money: sumCounts(result.perNot), copy: sumCounts(result.perCopy), files: Object.keys(result.perFile).length, parsed: result.parsed, exempt_sum_ok: result.skipped.exempt, in_helper: result.skipped.helper, in_sort: result.skipped.sort, by }));
  } else if (argv.includes('--write') || argv.includes('--init')) {
    writeBaseline(result, argv.includes('--init'));
  } else {
    const old = readBaselineFile(), fresh = [];
    SECTIONS.forEach(([key, from]) => compare(result[from], old[key] || {}).fresh.forEach((line) => fresh.push('[' + key + '] ' + line)));
    console.log('money-std-report (api, report only): ' + result.all.length + ' site(s) = own money ' + ownHits.length + ' in ' + Object.keys(result.perFile).length + ' of ' + result.parsed + ' files + not money ' + sumCounts(result.perNot) + ' + copy ' + sumCounts(result.perCopy) + '; exempt (sum-ok) ' + result.skipped.exempt + '; ' + JSON.stringify(by));
    fresh.forEach((line) => console.log('  ABOVE BASELINE  ' + line));
  }
  process.exit(0);
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { scanJs, scanAll, compare, isCopyFile };
