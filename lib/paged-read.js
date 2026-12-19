'use strict';
/*
 * lib/paged-read.js — column 21 of the API register: what a GET route does about the size of its answer
 * @stage tested
 * OWNER     cb-speed
 * RISK      plain
 * OWNS      column 21 of the API register, paged_read (PERF1 · DISCIPLINES §2: a read answers a handful of records, the rest lazy-loads): what one GET route does about the size of its answer, as pure functions over source text.
 * CALLED BY tools/api-reported.cjs (pagedReadColumn) · tools/paged-reads-report.cjs · tests/paged-read.test.cjs
 * FLOW      a route's handler text + its file + the libs it requires ──▶ factsOf() ──▶ { kind, mode, default, max, unasked, via } ──▶ causesOf() ──▶ [] (holds) or the named causes
 * CARD      28-platform-and-operations/api-standard
 *
 * Reuses, never copies: lib/page-limit.js (the ONE pager: limitOf / pageArgs / pageOut) · lib/resource-cap.js (isListRead: the one "is this a list read" test) · lib/list-allowance.js (the reads that are one record, a summary or a fixed vocabulary, with their reason).
 * What it adds over resource_cap (column 16, "the limit has a cap"): resource_cap only looks at a list that READS a limit. This column asks the question the owner put on 26 Nov 2026: "how many records does a read fetch, and when
 * nothing is asked, is it lazy?" — so it also names the list that reads NO limit at all, and the pager's own "not asked = every row" (page-limit pageArgs, books pageQ).
 *
 *   kind     'list' (a GET that answers rows) · 'single' (one record, a summary, a vocabulary: lib/list-allowance, or a handler that answers no rows) · 'n/a' (not a GET)
 *   mode     'keyset' (?after=) · 'offset' (?page= / ?offset=) · 'none'
 *   default  rows a page answers when asked, no size named: a number, a constant's NAME when it is not a literal, or null
 *   max      the server's own maximum: a number, a constant's NAME, or null (the client's word is the only limit)
 *   unasked  'bounded' (no ?limit= still answers one default page) · 'everything' (no ?limit= answers every matching row: pageArgs / pageQ "null = nothing asked", or no paging at all) · 'unknown' (only the query schema's maximum is visible: the runtime report settles it) · 'n/a'
 *   causes   no_server_max (a list with no maximum) · whole_when_unasked (a list that answers everything when nothing is asked)
 */
const fs = require('fs');
const path = require('path');
const { isListRead } = require('./resource-cap');
const { reasonFor, listBehindLib, boundedBehindLib } = require('./list-allowance');

const CAUSES = ['no_server_max', 'whole_when_unasked', 'unproven_unasked'];

/** a handler that answers rows read off a statement (the same test tests/list-paging-guard.test.cjs always held): `.rows` other than `.rows[0]` / `.rows.length`, with a res.json */
const ANSWERS_ROWS = /\.rows(?!\s*\[\s*0\s*\])(?!\s*\.\s*length)/;
/** a call that names the page size: limitOf(x, DEFAULT, MAX) or pageArgs(x, DEFAULT, MAX) — the two arguments after the first, each a number or a name */
const SIZED_CALL = /\b(limitOf|pageArgs|firstPageOf)\s*\(((?:[^()]|\([^()]*\))*)\)/g;
/** pageArgs handed an object whose `limit` always has a fallback ({ page, limit: x || DEFAULT } or x != null ? x : DEFAULT): asked is then always true, so nothing-asked is one default page */
const ALWAYS_SIZED = /pageArgs\s*\(\s*\{[^}]*\blimit\s*:[^}]*(?:\|\||\?[^}]*:)/;
const NUMBER_OR_NAME = /^(?:\d+|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)$/;

/** the top-level arguments of a call's argument text, split on commas outside brackets */
function topLevelArgs(argText) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of argText) {
    if ('({['.includes(char)) depth++;
    else if (')}]'.includes(char)) depth--;
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += char;
  }
  parts.push(current.trim());
  return parts;
}

/** one size argument: a number, a name (its value when the constants know it), or null */
function sizeToken(token, constants) {
  if (!NUMBER_OR_NAME.test(token)) return null;
  if (/^\d+$/.test(token)) return Number(token);
  const name = token.split('.').pop();
  return Object.prototype.hasOwnProperty.call(constants, name) ? constants[name] : token;
}

/** the last two top-level arguments of a call's argument text, as 'default' and 'max' (each a number, a name, or null) */
function sizeArgs(argText, constants) {
  const parts = topLevelArgs(argText);
  if (parts.length < 3) return null;
  return { default: sizeToken(parts[parts.length - 2], constants), max: sizeToken(parts[parts.length - 1], constants) };
}

/** NAME = number declarations in a text (const A = 5, B = 7; or A: 5 in an object) */
function constantsIn(text) {
  const found = {};
  for (const match of String(text).matchAll(/(?:^|[\s,{(])([A-Z][A-Z0-9_]*)\s*[=:]\s*(\d+)\b/g)) if (!(match[1] in found)) found[match[1]] = Number(match[2]);
  return found;
}

/** the lib files a routes file requires ('../lib/x'), as { name -> text }, read once */
const LIB_TEXT = new Map();
function libTextOf(root, name) {
  const file = path.join(root, 'lib', name + '.js');
  if (!LIB_TEXT.has(file)) LIB_TEXT.set(file, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  return LIB_TEXT.get(file);
}
const requiredLibs = (fileText) => [...String(fileText).matchAll(/require\(\s*['"]\.\.\/lib\/([\w-]+)['"]\s*\)/g)].map((match) => match[1]);

/** the body of every function in `text` that itself reads the page (calls limitOf / pageArgs / firstPageOf), by name — a "page reader" the handler may call */
function pageReadersIn(text) {
  const readers = {};
  const head = /(?:async\s+)?function\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/g;
  for (const match of String(text).matchAll(head)) if (/\b(?:limitOf|pageArgs|firstPageOf)\s*\(/.test(match[2])) readers[match[1]] = match[0];
  return readers;
}

/**
 * how a routes file names each lib it requires: { libName -> { aliases: ['X' from `X = require('../lib/name')`], bare: ['a', 'b' from `{ a, b } = require('../lib/name')`] } }.
 * A page reader in a lib is called as `X.read(`, `require('../lib/name').read(` or (destructured) `read(`, never by its bare name alone, so two libs that both have a `read` do not cross (REQ-1133, 3 Dec).
 */
function importsOf(fileText) {
  const found = {};
  const entry = (name) => found[name] || (found[name] = { aliases: [], bare: [] });
  const tail = /\(\s*['"]\.\.\/lib\/([\w-]+)['"]\s*\)/.source;
  for (const match of String(fileText).matchAll(new RegExp('(\\w+)\\s*=\\s*require' + tail, 'g'))) entry(match[2]).aliases.push(match[1]);
  for (const match of String(fileText).matchAll(new RegExp('\\{([^}]*)\\}\\s*=\\s*require' + tail, 'g'))) entry(match[2]).bare.push(...match[1].split(',').map((part) => part.split(':')[0].trim()).filter(Boolean));
  for (const name of requiredLibs(fileText)) entry(name);
  /* `const { pageQ } = Daybook` where Daybook is a lib's alias: pageQ is that lib's function */
  for (const match of String(fileText).matchAll(/\{([^}]*)\}\s*=\s*(\w+)\s*[;\n]/g)) {
    const owner = Object.keys(found).find((name) => found[name].aliases.includes(match[2]));
    if (owner) found[owner].bare.push(...match[1].split(',').map((part) => part.split(':')[0].trim()).filter(Boolean));
  }
  return found;
}

/** does the handler call `fn` of the lib `lib`: through an alias, an inline require, or a destructured bare name */
function callsLibReader(treeText, lib, imported, fn) {
  const call = '\\b' + fn + '\\s*\\(';
  if (imported.aliases.some((alias) => new RegExp('\\b' + alias + '\\s*\\.\\s*' + call).test(treeText))) return true;
  if (new RegExp('require\\(\\s*[\'"]\\.\\./lib/' + lib + '[\'"]\\s*\\)\\s*\\.\\s*' + call).test(treeText)) return true;
  return imported.bare.includes(fn) && new RegExp('(?:^|[^.\\w])' + call).test(treeText);
}

/** the handler's text, with the body of every page reader it calls: a same-file function by its bare name, a lib's function only through that lib's own alias (module + name) */
function treeWithReaders(treeText, fileText, root) {
  /* lib/page-limit.js is the pager itself: its own limitOf(v, dflt, max) is not a route's size */
  const imports = importsOf(fileText);
  const libs = Object.keys(imports).filter((name) => name !== 'page-limit');
  const texts = [fileText].concat(libs.map((name) => libTextOf(root, name)));
  const parts = [treeText];
  for (const [name, body] of Object.entries(pageReadersIn(fileText))) if (new RegExp('\\b' + name + '\\s*\\(').test(treeText)) parts.push(body);
  for (const lib of libs) {
    for (const [name, body] of Object.entries(pageReadersIn(libTextOf(root, lib)))) if (callsLibReader(treeText, lib, imports[lib], name)) parts.push(body);
  }
  return { text: parts.join('\n'), constants: Object.assign({}, ...texts.slice().reverse().map(constantsIn)) };
}

/** the declared bounds of the query's limit (middleware/validate urlSchemaOf): { default, max } or null */
function declaredSize(urlSchema) {
  const properties = (urlSchema && urlSchema.properties) || {};
  const fragment = properties.limit || properties.per_page;
  if (!fragment) return null;
  return { default: typeof fragment.default === 'number' ? fragment.default : null, max: typeof fragment.maximum === 'number' ? fragment.maximum : null };
}

/** the facts of a list the scan cannot follow into its lib: proven bounded (lib/list-allowance BOUNDED_BEHIND_A_LIB, its proof text tested) or unproven (cause unproven_unasked); null when the route is neither */
function behindLibFacts(file, routePath, mode, declared) {
  const proven = boundedBehindLib(file, routePath);
  if (proven) return { kind: 'list', mode, default: proven.default, max: proven.max, unasked: 'bounded', via: 'proven behind a lib: ' + proven.why };
  const behind = listBehindLib(file, routePath);
  if (!behind) return null;
  return { kind: 'list', mode, default: declared ? declared.default : null, max: declared ? declared.max : null, unasked: 'unknown', via: 'behind a lib the scan cannot follow: ' + behind };
}

/**
 * the paged-read facts of one route.
 *   { method, file, path, text, treeText, fileText, urlSchema, root }  text = the handler's own source; treeText = the handler plus the same-file functions it calls (tools/api-reported callTreeSource)
 */
function factsOf({ method, file, path: routePath, text, treeText, fileText, urlSchema, root }) {
  if (method !== 'GET') return { kind: 'n/a', mode: 'none', default: null, max: null, unasked: 'n/a', via: null };
  const handler = String(text || '');
  const tree = String(treeText || handler);
  const { text: all, constants } = treeWithReaders(tree, fileText || '', root || path.join(__dirname, '..'));
  const declared = declaredSize(urlSchema);
  const pages = isListRead({ method, urlSchema, text: all });
  const mode = modeOf(all, urlSchema);
  const behindLib = behindLibFacts(file, routePath, mode, declared);
  if (behindLib) return behindLib;
  const singleReason = singleOf(handler, pages, reasonFor(file, routePath));
  if (singleReason) return { kind: 'single', mode, default: null, max: null, unasked: 'n/a', via: singleReason };
  const { size, source } = sizeOf(all, constants, declared);
  return listFactsOf(mode, size, source, unaskedOf(all, source, size), pages);
}

/** the facts of a list read, from its size (or none), where the size came from and what it answers unasked */
function listFactsOf(mode, size, source, unasked, pages) {
  const sized = !!size && size.max !== null;
  return { kind: 'list', mode, default: size ? size.default : null, max: sized ? size.max : null, unasked, via: source || (pages ? 'reads limit/page, names no maximum' : 'rows answered, no paging') };
}

/** why a read is one record, a summary or a vocabulary and not a growing list (no rows answered, or the allowance); null when it is a list. A single that pages anyway is a list. */
function singleOf(handler, pages, reason) {
  if (pages) return null;
  if (!(ANSWERS_ROWS.test(handler) && /res\.json\(/.test(handler))) return 'no rows answered';
  return reason ? 'allowed: ' + reason : null;
}

/** how a read pages: 'keyset' (?after=) · 'offset' (?page= / ?offset=) · 'none' */
function modeOf(all, urlSchema) {
  const properties = (urlSchema && urlSchema.properties) || {};
  const keyset = /\bquery\.after\b|\bpageQ\s*\(|'after'|\bafter\s*:/.test(all) || !!properties.after;
  const offset = /\bquery\.(?:page|offset)\b|\b(?:pageArgs|pageOf|offsetOf)\s*\(/.test(all) || !!(properties.page || properties.offset);
  return keyset ? 'keyset' : offset ? 'offset' : 'none';
}

/** the size: the first call that names a maximum (the handler's own comes before the readers appended after it), else the declared query schema → { size, source } */
function sizeOf(all, constants, declared) {
  for (const match of all.matchAll(SIZED_CALL)) {
    const args = sizeArgs(match[2], constants);
    if (args && args.max !== null) return { size: args, source: match[1] };
  }
  if (declared && (declared.max !== null || declared.default !== null)) return { size: declared, source: 'schema' };
  return { size: null, source: null };
}

/** what a read answers when nothing is asked: limitOf always answers [1, max] (bounded); pageArgs answers every row unless it is handed a limit with a fallback; pageQ answers null = every row; the schema's default bounds it */
function unaskedOf(all, source, size) {
  if (/limit\s*==\s*null[^\n]*return null/.test(all)) return 'everything'; /* a page reader that answers null when nothing is asked (books pageQ) */
  if (source === 'limitOf' || source === 'firstPageOf') return 'bounded'; /* firstPageOf: lib/page-limit, a limit with a fallback */
  if (source === 'schema') return size.default !== null ? 'bounded' : 'unknown'; /* with no default the handler's own answer to "nothing asked" is in a lib the scan cannot follow: the runtime report (tools/paged-reads-report.cjs) settles it */
  if (source === 'pageArgs') return ALWAYS_SIZED.test(all) ? 'bounded' : 'everything';
  return 'everything';
}

/** the causes the column fails on (empty = holds) — a single read holds */
function causesOf(facts) {
  if (!facts || facts.kind !== 'list') return [];
  const causes = [];
  if (facts.max === null) causes.push('no_server_max');
  if (facts.unasked === 'everything') causes.push('whole_when_unasked');
  if (/^behind a lib/.test(facts.via || '')) causes.push('unproven_unasked');
  return causes;
}

module.exports = { importsOf, CAUSES, factsOf, causesOf, sizeArgs, constantsIn };
