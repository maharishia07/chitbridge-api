'use strict';
/*
 * OWNS      the ENDPOINT CARD facts of one register row (API-12): does · owner_agent · errors · reads / writes · money · actions · callers.
 * CALLED BY tools/api-register.cjs (rowOf, renderMarkdown, --callers) · tests/api-tools.test.cjs
 * FLOW      route file text + handler source ──▶ @does / @actions comment above the route ──▶ tables from the SQL it (and the helpers it calls) holds ──▶ card
 *           web checkout ──▶ --callers ──▶ docs/contracts/api-callers.json ──▶ callers per route (the committed file is what --check reads, so CI needs no web checkout)
 * CARD      28-platform-and-operations/api-standard
 *
 * Written by hand: the `@does` and `@actions` lines in the comment block directly above the route. Everything else is DERIVED and marked so
 * (reads, writes, money, callers are best effort, never a promise). Reuse: callers come from tools/endpoint-usage-callers.cjs, the one scanner.
 *   // @does  Shopkeeper's words: what comes in -> what we do with it -> what goes back.
 *   // @actions  (SEC-117 seed; empty for now) the permission actions the route needs.
 */
const fs = require('fs');
const path = require('path');
const logger = require('../lib/logger');

/** route file (the register's owner_area) -> the cb-* agent that answers for it; one small table, the only one (no earlier map existed) */
const AGENT_OF = {
  actors: 'cb-people', 'books-actions': 'cb-accounting', 'books-correct': 'cb-accounting', 'books-events-batch': 'cb-accounting', 'books-tax-invoice': 'cb-accounting', 'books-evidence': 'cb-accounting', 'books-statement-count': 'cb-finance', 'books-grants': 'cb-accounting', 'books-may': 'cb-accounting', 'books-suspense': 'cb-accounting', 'books-opening': 'cb-accounting', marks: 'cb-accounting', flags: 'cb-accounting', adopt: 'cb-operations', assist: 'cb-ai', attachments: 'cb-rail', books: 'cb-accounting', 'books-money': 'cb-accounting', capture: 'cb-connect',
  catalogue: 'cb-catalogue', 'catalogue-face': 'cb-catalogue', channels: 'cb-connect', chits: 'cb-rail', 'combo-templates': 'cb-catalogue',
  connections: 'cb-network', connectors: 'cb-connect', counters: 'cb-counter', 'csp-report': 'cb-security', health: 'cb-platform', preflight: 'cb-platform', crm: 'cb-crm', ctp: 'cb-rail',
  definitions: 'cb-catalogue', entities: 'cb-network', events: 'cb-rail', facts: 'cb-reports', folders: 'cb-rail', forms: 'cb-compliance',
  governance: 'cb-settings', 'identity-docs': 'cb-compliance', integrations: 'cb-connect', invoice: 'cb-accounting', keys: 'cb-security',
  kyb: 'cb-compliance', marketing: 'cb-marketing', network: 'cb-network', 'network-design': 'cb-network', 'network-offers': 'cb-network',
  notifications: 'cb-rail', offers: 'cb-catalogue', openapi: 'cb-api', people: 'cb-people', 'people-attendance': 'cb-people', pricing: 'cb-catalogue', privacy: 'cb-compliance',
  products: 'cb-catalogue', 'quick-keys': 'cb-counter', relationships: 'cb-crm', 'repeat-supply': 'cb-orders', schemas: 'cb-capability',
  server: 'cb-platform', service: 'cb-rail', signin: 'cb-security', 'screen-lock': 'cb-security', 'signin-provider': 'cb-security', simulator: 'cb-demo', supplies: 'cb-operations', tax: 'cb-accounting',
  test: 'cb-security', 'test-trouble': 'cb-qa', 'books-bank-last4': 'cb-finance', 'books-bank-transfers': 'cb-accounting', testing: 'cb-qa', till: 'cb-counter', work: 'cb-orders'
};
const agentOf = (area) => AGENT_OF[area] || 'unassigned';

/** the comment block directly above 1-based `line` of the file text (no blank line between), as plain text lines; [] when there is none */
function commentAbove(fileText, line) {
  if (!fileText || !line) return [];
  const lines = fileText.split('\n');
  const out = [];
  for (let at = line - 2; at >= 0 && /^\s*(\/\/|\/\*|\*)/.test(lines[at]); at--) out.unshift(lines[at].replace(/^\s*(\/\/+|\/\*+|\*+\/?)\s?/, '').replace(/\*\/\s*$/, '').trim());
  return out;
}

/** one `@tag text` line of the comment above the route, or '' */
function tagAbove(fileText, line, tag) {
  const found = commentAbove(fileText, line).map((text) => new RegExp('^@' + tag + '\\b\\s*(.*)$').exec(text)).find(Boolean);
  return found ? found[1].trim() : '';
}

/** `@actions a, b` as a list (empty for now: the SEC-117 seed) */
const actionsAbove = (fileText, line) => tagAbove(fileText, line, 'actions').split(/[,\s]+/).filter(Boolean);

/** every table the migrations create (lowercase, schema prefix cut): the only names a SQL scan may report, so a word like "from the till" never reads as a table */
function knownTables(root) {
  const dir = path.join(root, 'migrations');
  const tables = new Set();
  if (!fs.existsSync(dir)) return tables;
  fs.readdirSync(dir).filter((name) => name.endsWith('.sql')).forEach((name) => {
    for (const match of fs.readFileSync(path.join(dir, name), 'utf8').matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:\w+\.)?"?([a-z_][a-z0-9_]*)"?/gi)) tables.add(match[1].toLowerCase());
  });
  return tables;
}

/** where a function declaration's body opens: the first { after its parameter list, whose own braces (a destructured parameter) are not the body */
function bodyAfterParams(text, from) {
  const paren = text.indexOf('(', from);
  let nesting = 0;
  for (let at = paren; paren >= 0 && at < text.length; at++) {
    if (text[at] === '(') nesting++;
    else if (text[at] === ')' && --nesting === 0) return text.indexOf('{', at);
  }
  return text.indexOf('{', from);
}

/** the text of function `name` defined in `text` (function declaration or const/assignment), by balanced braces; '' when not found. Crude on purpose: best effort. */
function functionText(text, name, afterParams) {
  const found = new RegExp('(?:function\\s+' + name + '\\s*\\(|(?:const|let|var)\\s+' + name + '\\s*=|\\b' + name + '\\s*:\\s*(?:async\\s*)?(?:function|\\())').exec(text);
  if (!found) return '';
  const open = afterParams && /^function/.test(found[0]) ? bodyAfterParams(text, found.index) : text.indexOf('{', found.index);
  if (open < 0) return '';
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === '{') depth++;
    else if (text[at] === '}' && --depth === 0) return text.slice(found.index, at + 1);
  }
  return text.slice(found.index, found.index + 6000);
}

/** names the source calls: plain `name(` and `module.name(`; a module is returned as [module, name] */
function callsIn(source) {
  const plain = new Set();
  const member = [];
  for (const match of source.matchAll(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) plain.add(match[1]);
  for (const match of source.matchAll(/\b([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/g)) member.push([match[1], match[2]]);
  return { plain, member };
}

/** local requires of a file: name -> absolute module path (const x = require('./y') and const { a, b } = require('./y')) */
function requiresOf(fileText, fileAbs) {
  const out = new Map();
  for (const match of fileText.matchAll(/(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
    let target;
    try {
      target = require.resolve(path.resolve(path.dirname(fileAbs), match[2]));
    } catch (failure) {
      continue;
    }
    const names = match[1].startsWith('{') ? match[1].slice(1, -1).split(',').map((item) => item.split(':').pop().trim()) : [match[1]];
    names.filter(Boolean).forEach((name) => out.set(name, target));
  }
  return out;
}

/** words that look like calls but are never helpers */
const NOT_HELPERS = ['if', 'for', 'while', 'switch', 'catch', 'function', 'require', 'query', 'json', 'status', 'send'];

/** where the literal that starts at `at` ends (a quote closes at the same quote, a regex at its slash), or `at` when none starts there */
function closingQuote(text, at, quote) {
  let end = at + 1;
  while (end < text.length && text[end] !== quote) end += text[end] === '\\' ? 2 : 1;
  return end + 1;
}

/** where the comment, string, template or regex literal starting at `at` ends; `at` itself when no literal starts there */
function literalEnd(text, at) {
  const lineEnd = text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at);
  const blockEnd = text.indexOf('*/', at + 2) < 0 ? text.length : text.indexOf('*/', at + 2) + 2;
  if (text.startsWith('//', at)) return lineEnd;
  if (text.startsWith('/*', at)) return blockEnd;
  if ("'\"`".includes(text[at])) return closingQuote(text, at, text[at]);
  const prior = text.slice(0, at).trimEnd().slice(-1);
  const startsRegex = text[at] === '/' && (prior === '' || '(,=:[!&|?{};'.includes(prior));
  return startsRegex ? closingQuote(text, at, '/') : at;
}

const blankCache = new Map();

/** overwrite out[from..to) with spaces, keeping line breaks */
function blankRange(out, from, to) {
  for (let at = from; at < to; at++) if (out[at] !== '\n') out[at] = ' ';
}

/** source with every comment, string, template and regex literal blanked to spaces (same length), so a name inside one is never taken for a call or a definition */
function blankLiterals(text) {
  if (blankCache.has(text)) return blankCache.get(text);
  const out = text.split('');
  for (let at = 0; at < text.length; ) {
    const end = literalEnd(text, at);
    blankRange(out, at, end);
    at = Math.max(end, at + 1);
  }
  const result = out.join('');
  blankCache.set(text, result);
  return result;
}

/** a function of this name is really DEFINED in the (blanked) text: a declaration, or a const/let/var holding a function or an arrow; a value that merely has the name is not */
function definesFunction(blank, name) {
  const declared = new RegExp('function\\s+' + name + '\\s*\\(');
  const held = new RegExp('(?:const|let|var)\\s+' + name + '\\s*=\\s*(?:async\\s+)?(?:function\\b|[\\w$]+\\s*=>|\\((?:[^()]|\\([^()]*\\))*\\)\\s*=>)');
  return declared.test(blank) || held.test(blank);
}

/** a same-file helper that exactly ONE real call site in its file reaches: what a readability split of one function leaves behind. A shared helper (ensureYear, onDb) is not private, so a read-only route never inherits another route's writes */
function privateHelper(text, name) {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return false;
  const blank = blankLiterals(text);
  if (!definesFunction(blank, name)) return false;
  const calls = blank.match(new RegExp('(?<!function\\s+)(?<![.\\w$])' + name + '\\s*\\(', 'g')) || [];
  return calls.length === 1;
}

/** the helpers a piece of source calls, as { name, from, text, level, free, confined }. A piece that came through a free hop is CONFINED: it is read without its comments and strings, and what it calls resolves only in its own file (never against the route file) */
function hopsFrom({ piece, from, text, level, confined, byName, self }, route, modules, textOf) {
  const { plain, member } = callsIn(confined ? blankLiterals(piece) : piece);
  const real = confined ? plain : callsIn(blankLiterals(piece)).plain;
  const free = byName ? [] : [...real].filter((name) => name !== self && privateHelper(text, name)).map((name) => ({ name, from, text, level, free: true, confined: true }));
  /* a confined piece follows private helpers of its own file and  calls through the route's requires, as before; a bare name is NOT looked up in the route file or its modules */
  const tried = (name) => [{ name, from: route.abs, text: route.text, level: level + 1, byName: true }, ...(modules.has(name) ? [{ name, from: modules.get(name), text: textOf(modules.get(name)), level: level + 1, byName: true }] : [])];
  const costly = confined ? [] : [...plain].flatMap(tried);
  const members = member.filter(([owner]) => modules.has(owner)).map(([owner, name]) => ({ name, from: modules.get(owner), text: textOf(modules.get(owner)), level: level + 1, confined, byName }));
  return [...free, ...costly, ...members];
}

/**
 * the handler's source plus the text of the helpers it calls, best effort. A hop into another function costs one of `depth` levels, except a hop to a PRIVATE
 * helper (see privateHelper): splitting one function into same-file helpers (MNT-12 readability work) must not hide its table access.
 */
function reachableText(source, fileText, fileAbs, depth) {
  const parts = [source];
  const seen = new Set();
  const modules = requiresOf(fileText, fileAbs);
  const cache = new Map();
  const textOf = (file) => (cache.has(file) ? cache.get(file) : (cache.set(file, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''), cache.get(file)));
  const queue = [{ piece: source, from: fileAbs, text: fileText, level: 0 }];
  while (queue.length) {
    for (const want of hopsFrom(queue.shift(), { abs: fileAbs, text: fileText }, modules, textOf)) {
      const id = want.from + '#' + want.name + (want.confined ? '!' : '');
      if (want.level > depth || seen.has(id) || !want.text || NOT_HELPERS.includes(want.name)) continue;
      seen.add(id);
      const body = functionText(want.text, want.name, want.free);
      if (body) (parts.push(body), queue.push({ piece: body, from: want.from, text: want.text, level: want.level, confined: want.confined, byName: want.byName, self: want.name }));
    }
  }
  return parts.join('\n');
}

/*
 * THE MONEY WRITE DONE IN A LIB (cb-api 29 Dec): a route is judged by what it CALLS, however deep, not by its path words or the SQL in its own file.
 * A posting is an INSERT into one of MONEY_TABLES; the walk follows function calls (same file, a required module, require('./x').name()) until it finds one.
 */
const MONEY_TABLES = /\bINSERT\s+INTO\s+(?:\w+\.)?"?(journal_entry|books_payment)\b/i;

/** the functions a piece of one file's source calls, as [file, name] */
function calledFrom(piece, file, text) {
  const modules = requiresOf(text, file);
  const { plain, member } = callsIn(blankLiterals(piece));
  const found = [...plain].map((name) => [modules.get(name) || file, name]);
  for (const [owner, name] of member) if (modules.has(owner)) found.push([modules.get(owner), name]);
  for (const match of piece.matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
    try {
      found.push([require.resolve(path.resolve(path.dirname(file), match[1])), match[2]]);
    } catch (failure) {
      logger.debug('api-card: a require that does not resolve', { from: file, to: match[1] });
    }
  }
  for (const match of piece.matchAll(/\b([A-Za-z_$][\w$]*)\(\)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
    const made = new RegExp('(?:const|let|var)\\s+' + match[1] + '\\s*=\\s*\\(\\)\\s*=>\\s*require\\(\\s*[\'"](\\.[^\'"]+)[\'"]').exec(text); /* manualBook().post( : the module a one-line factory hands out */
    if (made) found.push([require.resolve(path.resolve(path.dirname(file), made[1])), match[2]]);
  }
  return found.filter(([, name]) => !NOT_HELPERS.includes(name));
}

/** the whole statement that declares a route, from its line: a handler handed to a wrapper (route('post', path, fn)) is read here, since the wrapper is what express holds */
function statementAt(text, line) {
  const from = text.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
  const blank = blankLiterals(text);
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    if (blank[at] === '(') depth++;
    else if (blank[at] === ')' && --depth === 0) return text.slice(from, at + 1);
  }
  return '';
}

/** the first posting a handler reaches: 'lib/file.js name' or '' */
function moneyWriteReached(source, fileText, fileAbs) {
  const texts = new Map([[fileAbs, fileText]]);
  const textOf = (file) => (texts.has(file) ? texts.get(file) : (texts.set(file, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''), texts.get(file)));
  const queue = calledFrom(source, fileAbs, fileText);
  const seen = new Set();
  while (queue.length) {
    const [file, name] = queue.shift();
    if (seen.has(file + '#' + name)) continue;
    seen.add(file + '#' + name);
    const text = textOf(file);
    const body = functionText(text, name, true);
    if (!body) continue;
    if (sqlStrings(body).some((sql) => MONEY_TABLES.test(sql))) return path.basename(file) + ' ' + name;
    queue.push(...calledFrom(body, file, text));
  }
  return '';
}

/** string literals that hold SQL: a quote, apostrophe or template holding an upper-case SQL verb */
const sqlStrings = (text) => (text.match(/`[^`]*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g) || []).filter((literal) => /\b(SELECT|INSERT|UPDATE|DELETE|WITH)\b/.test(literal));

/** { reads, writes } table names from the SQL in `text`, only names the migrations create (marked "derived" wherever shown) */
function tablesOf(text, known) {
  const reads = new Set();
  const writes = new Set();
  const take = (set, name) => known.has(name.toLowerCase()) && set.add(name.toLowerCase());
  sqlStrings(text).forEach((sql) => {
    for (const match of sql.matchAll(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:ONLY\s+)?(?:\w+\.)?"?([a-z_][a-z0-9_]*)"?/gi)) take(writes, match[1]);
    for (const match of sql.matchAll(/\b(?:FROM|JOIN)\s+(?:\w+\.)?"?([a-z_][a-z0-9_]*)"?/gi)) take(reads, match[1]);
  });
  return { reads: [...reads].sort(), writes: [...writes].sort() };
}

/** a money column named in the SQL (a due DATE is not one, nor is a bare `total`, which is as often a count as a sum: total_value and total_minor are), or the route is on the curated money-write list */
const MONEY_COLUMN = /\b(amount|price|cost|total(?=_)|balance|fee|mrp|discount|paid|credit|debit)[a-z_]*\b|_minor\b/i;
const moneyOf = (text, curated) => !!curated || sqlStrings(text).some((sql) => MONEY_COLUMN.test(sql));

/** the codes and statuses a route can answer: declared statuses plus the codes its handler writes that the register knows */
function errorsOf(declaredStatuses, codes, registeredCodes) {
  const listed = [...new Set(codes)].filter((code) => !registeredCodes || registeredCodes.has(code)).sort();
  return { count: listed.length, statuses: declaredStatuses.slice().sort((left, right) => left - right), codes: listed };
}

/** the card facts of one route, given what api-register.cjs already knows (handler source, file text, declared statuses, codes) */
function cardOf({ root, area, source, fileText, fileAbs, line, declared, codes, registeredCodes, curatedMoney, known }) {
  const text = fileAbs ? reachableText(source, fileText, fileAbs, 2) : source;
  const tables = tablesOf(text, known);
  return {
    does: tagAbove(fileText, line, 'does'),
    owner_agent: agentOf(area),
    errors: errorsOf(declared, codes, registeredCodes),
    reads: tables.reads,
    writes: tables.writes,
    money: moneyOf(text, curatedMoney),
    actions: actionsAbove(fileText, line),
    derived: ['reads', 'writes', 'money']
  };
}

/* ── callers: the web screens that call a route (docs/contracts/api-callers.json, written by --callers, read by every other run) ── */
const CALLERS_FILE = 'docs/contracts/api-callers.json';
const readCallersFile = (root) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, CALLERS_FILE), 'utf8'));
  } catch (failure) {
    logger.warn("api-card: " + CALLERS_FILE + " not read, so callers and offline read empty: " + failure.message);
    return {};
  }
};
const readCallers = (root) => readCallersFile(root).routes || {};
/** route keys the web client's outbox queues and replays offline (core.js OUTBOX_KEYS, mapped through the api registry) */
const readQueueable = (root) => new Set(readCallersFile(root).queueable || []);

/** a path with every :param as ':' so a registry path and a route path compare */
const shapeOf = (route) => route.replace(/\{[^}]+\}|:[A-Za-z_]\w*/g, ':');

/** the client's api('key') registry: key -> { method, path } (the same pattern tools/endpoint-usage.cjs reads) */
function webRegistry(webRoot) {
  const registry = {};
  /* the SAME files tools/endpoint-usage.cjs reads its registry from: app.html and shop.html hold registry entries too (52 routes read as 'no caller' while this read public/app/*.js only, W2 30 Oct) */
  const publicDir = path.join(webRoot, 'public');
  const dir = path.join(publicDir, 'app');
  if (!fs.existsSync(dir)) return registry;
  const files = ['app.html', 'shop.html'].map((name) => path.join(publicDir, name)).concat(fs.readdirSync(dir).filter((name) => name.endsWith('.js')).map((name) => path.join(dir, name)));
  files.filter((file) => fs.existsSync(file)).forEach((file) => {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/(\w+):\s*\{\s*m:\s*["'](\w+)["']\s*,\s*p:\s*["']([^"']+)["']/g)) registry[match[1]] = { method: match[2], path: match[3] };
  });
  return registry;
}

/** { 'METHOD /path': ['cap-books.js', ...] } for the screens (class A web files) that call a route, by api('key') and by literal path; the web checkout is a sibling of the api */
function scanCallers(root, rows, webRoot) {
  const callers = require('./endpoint-usage-callers.cjs');
  const registry = webRegistry(webRoot);
  const routes = rows.map((row) => ({ key: row.key, method: row.method, full: row.path }));
  const byShape = new Map(routes.map((route, id) => [route.method + ' ' + shapeOf(route.full), id]));
  const sources = callers.sources(root, webRoot, path.join(root, '..', 'chitbridge-engines-none')).filter((source) => source.repo === 'web' && source.cls === 'A');
  const { hits } = callers.scanAll(sources, routes, Object.keys(registry));
  const out = {};
  const addCaller = (id, source) => id !== undefined && ((out[routes[id].key] = out[routes[id].key] || new Set()).add(path.basename(source.relPath)));
  hits.forEach((found) => {
    if (found.route !== undefined) addCaller(found.route, found.src);
    else if (registry[found.key]) addCaller(byShape.get(registry[found.key].method + ' ' + shapeOf(registry[found.key].path)), found.src);
  });
  return Object.fromEntries(Object.keys(out).sort().map((key) => [key, [...out[key]].sort()]));
}

/** write docs/contracts/api-callers.json from the sibling web checkout (node tools/api-register.cjs --callers) */
function writeCallers(root, rows, webRoot) {
  const routes = scanCallers(root, rows, webRoot);
  const queueable = queueableRoutes(webRoot, rows);
  fs.writeFileSync(path.join(root, CALLERS_FILE), JSON.stringify({ about: 'Web screens that call each route, and the routes the web outbox queues offline, derived from the web checkout by node tools/api-register.cjs --callers (api(key) calls and literal paths, screens only). Read by the register; refresh by hand, never in CI.', routes, queueable }, null, 1) + '\n');
  return Object.keys(routes).length;
}

/** the route keys of the web outbox: the `OUTBOX_KEYS = new Set([...])` list of public/app/core.js, each api key mapped to its route through the registry */
function queueableRoutes(webRoot, rows) {
  const file = path.join(webRoot, 'public', 'app', 'core.js');
  const block = fs.existsSync(file) ? /OUTBOX_KEYS\s*=\s*new Set\(\[([\s\S]*?)\]\)/.exec(fs.readFileSync(file, 'utf8')) : null;
  if (!block) return [];
  const registry = webRegistry(webRoot);
  const byShape = new Map(rows.map((row) => [row.method + ' ' + shapeOf(row.path), row.key]));
  const keys = [...block[1].replace(/\/\/[^\n]*/g, '').matchAll(/['"](\w+)['"]/g)].map((match) => match[1]);
  return [...new Set(keys.filter((key) => registry[key]).map((key) => byShape.get(registry[key].method + ' ' + shapeOf(registry[key].path))).filter(Boolean))].sort();
}

/** offline: queueable (the outbox replays it) · idempotent (a money write that requires Idempotency-Key and passes) · online-only */
function offlineOf(key, queueable, idempotentPasses) {
  return queueable.has(key) ? 'queueable' : idempotentPasses ? 'idempotent' : 'online-only';
}

/** round trips: this route's budget (round-trips.budget.json) and, per calling screen, its share of the trips of every budgeted route that screen calls; trips null when no budget line */
function roundTripsOf(key, budget, callersByRoute) {
  const budgetLine = budget[key];
  if (!budgetLine) return { trips: null, wire: null, screens: [] };
  const screens = (callersByRoute[key] || []).map((screen) => {
    const total = Object.keys(callersByRoute).filter((other) => callersByRoute[other].includes(screen) && budget[other]).reduce((sum, other) => sum + budget[other].trips, 0);
    return screen + " " + budgetLine.trips + '/' + total;
  });
  return { trips: budgetLine.trips, wire: budgetLine.wire, screens };
}

/** the measured fields nobody has measured yet: left empty, never invented (cb-speed SPD-29 fills them) */
const unmeasured = () => ({ server_ms_p50: null, server_ms_p95: null, bytes_out: null, slow_3g: null });

/* ── the markdown card ── */
const list = (items) => (items.length ? items.join(', ') : '-');

/** one compact card per route: three lines under a heading */
function renderCard(row) {
  const errors = row.errors || { count: 0, statuses: [], codes: [] };
  return [
    '**' + row.method + ' ' + row.path + '** · ' + row.owner_area + ' · ' + row.owner_agent + ' · ' + row.status,
    '- does: ' + (row.does || '_not yet written_'),
    '- errors: ' + errors.count + ' code(s) [' + list(errors.codes) + '] · statuses ' + list(errors.statuses) + ' · money ' + (row.money ? 'y' : 'n') + ' (derived)',
    '- effect: offline ' + row.offline + ' · round trips ' + (row.round_trips && row.round_trips.trips !== null ? row.round_trips.trips + ' (wire ' + row.round_trips.wire + (row.round_trips.screens.length ? '; share ' + row.round_trips.screens.slice(0, 3).join(', ') : '') + ')' : '-') + ' · p50/p95 ms, bytes out, slow 3G: not measured (SPD-29)',
    '- reads (derived): ' + list(row.reads) + ' · writes (derived): ' + list(row.writes) + ' · callers: ' + list(row.callers) + ' · actions: ' + list(row.actions),
    ''
  ];
}

/** every card, grouped under one heading per area (system) */
function renderCards(rows) {
  const lines = ['', '## Endpoint cards', '', 'One card per route. `does` is written by hand above the route (`@does`); reads, writes, money and callers are derived best effort; `actions` is the SEC-117 seed (empty for now).', ''];
  const areas = [...new Set(rows.map((row) => row.owner_area))].sort();
  areas.forEach((area) => {
    const inArea = rows.filter((row) => row.owner_area === area);
    lines.push('### ' + area + ' (' + agentOf(area) + ', ' + inArea.filter((row) => row.does).length + ' of ' + inArea.length + ' with a description)', '');
    inArea.forEach((row) => lines.push(...renderCard(row)));
  });
  return lines;
}

/** routes with no @does (the ratchet's count; it may only go down) */
const withoutDoes = (rows) => rows.filter((row) => !row.does).length;

module.exports = { moneyWriteReached, statementAt, reachableText, privateHelper, agentOf, tagAbove, actionsAbove, knownTables, functionText, tablesOf, moneyOf, errorsOf, cardOf, readCallers, readQueueable, offlineOf, roundTripsOf, unmeasured, writeCallers, renderCards, withoutDoes, shapeOf };
