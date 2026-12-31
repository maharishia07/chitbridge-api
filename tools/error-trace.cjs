'use strict';
/*
 * tools/error-trace.cjs — the static call graph behind the error-code register (which codes a route can raise).
 * OWNER     cb-api
 * OWNS      the static call graph that follows a route into the helpers it calls and gives it the error codes those helpers raise (ERR-14 part 1, "trigger known").
 * CALLED BY tools/error-codes.cjs routesOf() · tests/error-trace.test.cjs
 * FLOW      every function in routes/ lib/ middleware/ server.js (name, line range, code literals inside, names it calls)
 *           ──▶ a call resolves ONLY to a function of the same file or of a module the file require()s (alias.fn(), { fn } = require(), fn: alias)
 *           ──▶ the codes of a route = the codes of its body plus those of every function reachable by those calls.
 *           A call that does not resolve is dropped: a code reached only through it stays [] (unknown, never guessed).
 * CARD      28-platform-and-operations/api-standard
 */
const fs = require('fs');
const path = require('path');

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'typeof', 'await', 'new', 'require', 'super', 'else', 'do', 'void', 'delete', 'in', 'of']);
const FN_DEFS = [
  /^(\s*)(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/,
  /^(\s*)(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/,
  /^(\s*)(?:exports\.|module\.exports\.)([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>)/,
  /^(\s*)(?:async\s+)?([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>)/,
  /^(\s*)(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*\{\s*(?:\/[*/].*)?$/,
  /^()module\.exports()\s*=\s*(?:async\s*)?function\b/ /* a module whose export IS the function (name ''): require('./m')(args) */,
  /^()(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/ /* a table at column 0 (a contract of refusals): reached by naming it */,
];

/** the strings and comments of a line blanked, so a word inside a sentence is not a call */
const bare = (line) => line.replace(/\/\*.*?\*\//g, ' ').replace(/\/\/.*$/, ' ').replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");

/** the functions of one file: { name, from, to } (1-based lines; `to` is the line before the next line at the same or a shallower indent) */
function functionsOf(lines) {
  const found = [];
  lines.forEach((line, index) => {
    if (/^\s*(?:if|for|while|switch|catch|else)\b/.test(line)) return;
    const def = definitionOn(line);
    if (!def) return;
    const to = /;\s*(?:\/[*/].*)?$/.test(line.trim()) ? index + 1 : lastLineOfBody(lines, index, def.match[1].length);
    found.push({ name: def.match[2], from: index + 1, to, table: def.shape === FN_DEFS[FN_DEFS.length - 1] });
  });
  return found;
}

/** the first function shape a line opens, with its match, or null (a keyword is not a name: the next shape gets its turn) */
function definitionOn(line) {
  for (const shape of FN_DEFS) {
    const match = shape.exec(line);
    if (match && !KEYWORDS.has(match[2])) return { shape, match };
  }
  return null;
}

/** the last line (1-based) of the body that opens at `index`: every deeper-indented line, plus a closing ) } ] at the opening's own indent */
function lastLineOfBody(lines, index, indent) {
  let to = index + 1;
  for (let at = index + 1; at < lines.length; at++) {
    const text = lines[at];
    if (!text.trim()) continue;
    if (text.length - text.trimStart().length > indent) to = at + 1;
    else return /^\s*[)}\]]/.test(text) ? at + 1 : to;
  }
  return to;
}

/** a relative require() spec as the file it names */
function resolveSpec(file, spec) {
  const base = path.resolve(path.dirname(file), spec);
  for (const candidate of [base, base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  return null;
}

/** the names of a destructuring list '{ a, b: c }' as { member, local } (local = the name it is kept under) */
function namesOfList(list) {
  return list.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
    const [member, local] = part.split(':').map((word) => word.trim());
    return { member, local: local || member };
  });
}

/** the modules a file requires: { alias → absolute path } and { name → { file, member } } for the destructured ones */
function requiresOf(text, file, root) {
  const aliases = {};
  const members = {};
  const resolve = (spec) => (spec.startsWith('.') ? resolveSpec(file, spec) : null);
  bindRequires(text, resolve, aliases, members);
  bindAliasMembers(text, aliases, members);
  bindDestructuredRequires(text, resolve, members);
  return { aliases, members, thunks: thunksOf(text, resolve), exported: exportAliasesOf(text) };
}

/** const x = require('./m') is an alias; const x = require('./m').y is a member */
function bindRequires(text, resolve, aliases, members) {
  for (const hit of text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*'([^']+)'\s*\)(\.[A-Za-z_$][\w$]*)?/g)) {
    const target = resolve(hit[2]);
    if (!target) continue;
    if (hit[3]) members[hit[1]] = { file: target, member: hit[3].slice(1) };
    else aliases[hit[1]] = target;
  }
}

/** const words = contract.words  ·  const { words, failed } = contract (a name taken from an alias already required) */
function bindAliasMembers(text, aliases, members) {
  for (const hit of text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*;/g)) {
    if (aliases[hit[2]] && !members[hit[1]]) members[hit[1]] = { file: aliases[hit[2]], member: hit[3] };
  }
  for (const hit of text.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([A-Za-z_$][\w$]*)\s*;/g)) {
    if (!aliases[hit[2]]) continue;
    namesOfList(hit[1]).forEach(({ member, local }) => {
      if (!members[local]) members[local] = { file: aliases[hit[2]], member };
    });
  }
}

/** const M = () => require('../lib/m')  gives { M: file }: M().fn() reaches fn of that module */
function thunksOf(text, resolve) {
  const thunks = {};
  for (const hit of text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\(\s*\)\s*=>\s*require\(\s*'([^']+)'\s*\)/g)) {
    const target = resolve(hit[2]);
    if (target) thunks[hit[1]] = target;
  }
  return thunks;
}

/** module.exports = { run: runBackfill } gives { run: 'runBackfill' }: a caller names the export, the code lives in the function */
function exportAliasesOf(text) {
  const exported = {};
  const block = /module\.exports\s*=\s*\{([^}]*)\}/.exec(text);
  if (block) for (const hit of block[1].matchAll(/([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/g)) exported[hit[1]] = hit[2];
  return exported;
}

/** const { a, b: c } = require('./m') */
function bindDestructuredRequires(text, resolve, members) {
  for (const hit of text.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*'([^']+)'\s*\)/g)) {
    const target = resolve(hit[2]);
    if (!target) continue;
    namesOfList(hit[1]).forEach(({ member, local }) => {
      members[local] = { file: target, member };
    });
  }
}

/** the file facts of a repo root, read once per file: its text, lines, functions and requires */
function fileInfoOf(root, sourceFiles) {
  const fileInfo = {};
  const info = (file) => {
    if (fileInfo[file]) return fileInfo[file];
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split('\n');
    const rel = path.relative(root, file).split(path.sep).join('/');
    fileInfo[file] = { file, rel, lines, fns: functionsOf(lines), requires: requiresOf(text, file, root) };
    return fileInfo[file];
  };
  sourceFiles.forEach(info);
  return { fileInfo, info };
}

/** what a name stands for inside a file: its spans, its column-0 tables (naming one is using it), and the route-keyed contract lines */
function namedSpans(fileInfo) {
  const spansOf = (file, name) => fileInfo[file].fns.filter((fn) => fn.name === name).map((fn) => ({ file, from: fn.from, to: fn.to }));
  const spansNamed = (file, name) => {
    if (!fileInfo[file]) return [];
    const direct = spansOf(file, name);
    const alias = fileInfo[file].requires.exported[name];
    return direct.length || !alias ? direct : spansOf(file, alias); /* run: runBackfill */
  };
  const tablesNamed = (file, name) => (fileInfo[file] ? fileInfo[file].fns.filter((fn) => fn.name === name && fn.table).map((fn) => ({ file, from: fn.from, to: fn.to })) : []);
  /** the lines of a file that open a table entry keyed by a route key ('POST /ask': { … refusals: NAME … }): what a route says about itself in its contract */
  const keyedIn = (file, key) => {
    const there = fileInfo[file];
    if (!there) return [];
    const open = "'" + key + "':";
    return there.lines.map((text, index) => (text.trimStart().startsWith(open) ? { file, from: index + 1, to: index + 1 } : null)).filter(Boolean);
  };
  return { spansNamed, tablesNamed, keyedIn };
}

/** the call patterns of one line, each a small collector that pushes the spans it finds: (named, here, span, text, out) */
const LINE_COLLECTORS = [
  (named, here, span, text, out) => {
    for (const hit of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
      const target = here.requires.aliases[hit[1]];
      if (target) out.push(...named.spansNamed(target, hit[2]));
      const member = here.requires.members[hit[1]];
      if (member && named.tablesNamed(member.file, member.member).length) out.push(...named.spansNamed(member.file, hit[2])); /* words.said(): a method of an object a module exports */
      if (named.tablesNamed(span.file, hit[1]).length) out.push(...named.spansNamed(span.file, hit[2])); /* a method of an object written in this file */
    }
  },
  (named, here, span, text, out) => {
    for (const hit of text.matchAll(/(?<![\w$])(?<!(?<!\.\.)\.)([A-Za-z_$][\w$]*)\s*\(/g)) { /* a method's name is not a call of its own; a spread (...fn()) is */
      if (KEYWORDS.has(hit[1])) continue;
      out.push(...named.spansNamed(span.file, hit[1]));
      const member = here.requires.members[hit[1]];
      if (member) out.push(...named.spansNamed(member.file, member.member));
    }
  },
  (named, here, span, text, out) => {
    for (const hit of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) {
      const target = here.requires.aliases[hit[1]];
      if (target) out.push(...named.spansNamed(target, hit[2])); /* a helper handed over by name: router.get('/x', alias.handler) */
    }
  },
  (named, here, span, text, out) => {
    for (const hit of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\(\)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
      if (here.requires.thunks[hit[1]]) out.push(...named.spansNamed(here.requires.thunks[hit[1]], hit[2])); /* M().preview(): M = () => require('../lib/x') */
    }
  },
  (named, here, span, text, out, raw) => {
    for (const hit of raw.matchAll(/require\(\s*'(\.[^']+)'\s*\)\s*\(/g)) {
      const target = resolveSpec(here.file, hit[1]);
      if (target) out.push(...named.spansNamed(target, '')); /* require('./mount')(router, deps): a module whose export is one function */
    }
  },
  (named, here, span, text, out, raw) => {
    for (const hit of raw.matchAll(/require\(\s*'(\.[^']+)'\s*\)\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
      const target = resolveSpec(here.file, hit[1]);
      if (target) out.push(...named.spansNamed(target, hit[2])); /* require('../lib/x').fn( written in place */
    }
  },
  (named, here, span, text, out) => {
    for (const hit of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?!\s*[(\w$])/g)) {
      out.push(...named.tablesNamed(span.file, hit[1])); /* a contract table named in the body */
      const member = here.requires.members[hit[1]];
      if (member) out.push(...named.tablesNamed(member.file, member.member));
    }
  },
  (named, here, span, text, out) => {
    for (const hit of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)(?!\s*[(\w$])/g)) {
      const target = here.requires.aliases[hit[1]];
      if (target) out.push(...named.tablesNamed(target, hit[2]));
    }
  },
  (named, here, span, text, out) => {
    for (const hit of text.matchAll(/(?:^|[(,[:])\s*([A-Za-z_$][\w$]*)\s*(?=[,)\]}]|$)/g)) {
      out.push(...named.spansNamed(span.file, hit[1])); /* a handler or helper handed over by name: router.post('/x', auth, handler) · padded(junk(verify, typed)) */
      const member = here.requires.members[hit[1]];
      if (member) out.push(...named.spansNamed(member.file, member.member));
    }
  },
  (named, here, span, text, out, raw) => {
    for (const hit of raw.matchAll(/'((?:GET|POST|PUT|PATCH|DELETE) \/[^']*)'/g)) {
      Object.values(here.requires.aliases).forEach((target) => out.push(...named.keyedIn(target, hit[1]))); /* contract.checked('POST /ask'): the contract line of that route */
      Object.values(here.requires.members).forEach((member) => out.push(...named.keyedIn(member.file, hit[1])));
    }
  },
  (named, here, span, text, out) => {
    for (const hit of text.matchAll(/\bnew\s+([A-Za-z_$][\w$]*)/g)) out.push(...named.spansNamed(span.file, hit[1]));
  }
];

/** the spans a span calls: every line of it read by each collector */
function callsOfSpan(fileInfo, named, span) {
  const here = fileInfo[span.file];
  const out = [];
  for (let at = span.from - 1; at < span.to && at < here.lines.length; at++) {
    const raw = here.lines[at];
    const text = bare(raw);
    LINE_COLLECTORS.forEach((collect) => collect(named, here, span, text, out, raw));
  }
  return out;
}

/** the call graph of a repo root: graph.codesIn(file, from, to) and graph.reach(file, from, to) → the codes raised by that span and everything it calls */
function buildGraph(root, scanned, sourceFiles) {
  const { fileInfo, info } = fileInfoOf(root, sourceFiles);
  const codesAt = {};
  Object.keys(scanned).forEach((code) => scanned[code].at.forEach(([rel, line]) => ((codesAt[rel] = codesAt[rel] || []).push([line, code]))));
  const named = namedSpans(fileInfo);
  const callsOf = (span) => callsOfSpan(fileInfo, named, span);

  /** the codes written between two lines of a file */
  const codesIn = (file, from, to) => {
    const rel = fileInfo[file] ? fileInfo[file].rel : path.relative(root, file).split(path.sep).join('/');
    return (codesAt[rel] || []).filter(([line]) => line >= from && line <= to).map(([, code]) => code);
  };

  /** every code a span can raise: its own and those of every span it reaches */
  const reach = (file, from, to) => {
    const seen = new Set();
    const codes = new Set();
    const walk = (span) => {
      const id = span.file + ':' + span.from + ':' + span.to;
      if (seen.has(id)) return;
      seen.add(id);
      codesIn(span.file, span.from, span.to).forEach((code) => codes.add(code));
      callsOf(span).forEach(walk);
    };
    if (fileInfo[file]) walk({ file, from, to });
    return codes;
  };
  return { reach, info };
}

module.exports = { buildGraph, functionsOf, requiresOf };
