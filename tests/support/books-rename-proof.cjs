#!/usr/bin/env node
/**
 * tests/support/books-rename-proof.cjs — proves the alias renames of routes/books.js are mechanical: apply the rename map to develop's routes/books.js and compare each route chunk with the head's
 *
 * OWNS      RENAMES (the map: the module aliases B S T MI PR RC P FXR and the param h → their readable names) · the scope-aware rename · the per-route comparison
 * CALLED BY a human (cb-api, when re-signing the routes of the readability split) · run this file with node [--base origin/develop]
 * FLOW      git show <base>:routes/books.js ──▶ rename every binding of the mapped names (scope aware, never a comment or a string) ──▶ split both files at each `router.<verb>(` ──▶ equal chunk = a pure rename, so the route's handler text is develop's byte for byte ; unequal = read by hand
 * Prints the map, then the routes whose chunk is equal (a pure rename) and those that differ (the lifted handlers and the helpers placed beside them), and exits 1 if a route chunk is missing.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default || require('@babel/traverse');

const RENAMES = { B: 'BooksLib', S: 'Store', T: 'Terms', MI: 'MoveIn', PR: 'ParallelRun', RC: 'Recurring', P: 'Period', FXR: 'FxRates', h: 'handle' };
const ROUTE_AT = /^router\.(get|post|put|patch|delete)\(\s*'([^']*)'/gm;

/** the source with every binding (any scope) of the mapped names renamed, by position; a name already bound in the scope is left alone */
function renamed(source, map) {
  const ast = parser.parse(source, { sourceType: 'script', errorRecovery: true });
  const edits = new Map();
  traverse(ast, {
    Scope(scopePath) {
      for (const [name, binding] of Object.entries(scopePath.scope.bindings)) {
        if (!map[name] || binding.scope !== scopePath.scope) continue;
        if (scopePath.scope.hasBinding(map[name]) || (scopePath.scope.parent && scopePath.scope.parent.hasBinding(map[name]))) continue;
        const places = [binding.identifier, ...binding.referencePaths.map((ref) => ref.node), ...binding.constantViolations.map((one) => one.node.left || one.node.id || one.node.argument).filter((node) => node && node.type === 'Identifier')];
        for (const node of places) {
          const parent = (binding.referencePaths.find((ref) => ref.node === node) || {}).parent;
          const shorthand = parent && parent.type === 'ObjectProperty' && parent.shorthand;
          edits.set(node.start, [node.start, node.end, shorthand ? name + ': ' + map[name] : map[name]]);
        }
      }
    }
  });
  let out = source;
  for (const edit of [...edits.values()].sort((first, second) => second[0] - first[0])) out = out.slice(0, edit[0]) + edit[2] + out.slice(edit[1]);
  return out;
}

/** the file cut at each route registration → { 'get /path': text } (a text before the first route is under '') */
function chunksOf(source) {
  const marks = [...source.matchAll(ROUTE_AT)].map((one) => ({ key: one[1] + ' ' + one[2], at: one.index }));
  const out = { '': source.slice(0, marks.length ? marks[0].at : source.length) };
  marks.forEach((mark, index) => { out[mark.key] = source.slice(mark.at, index + 1 < marks.length ? marks[index + 1].at : source.length); });
  return out;
}

function main() {
  const base = process.argv.includes('--base') ? process.argv[process.argv.indexOf('--base') + 1] : 'origin/develop';
  const root = path.join(__dirname, '..', '..');
  const before = execFileSync('git', ['show', base + ':routes/books.js'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true });
  const now = fs.readFileSync(path.join(root, 'routes', 'books.js'), 'utf8');
  const was = chunksOf(renamed(before, RENAMES));
  const is = chunksOf(now);
  console.log('rename map: ' + Object.entries(RENAMES).map(([from, to]) => from + ' → ' + to).join(' · '));
  const equal = Object.keys(was).filter((key) => key && is[key] && was[key] === is[key]);
  const differ = Object.keys(was).filter((key) => key && is[key] && was[key] !== is[key]);
  const missing = Object.keys(was).filter((key) => key && !is[key]);
  console.log('pure renames (the handler text is develop\'s with the map applied, byte for byte): ' + equal.length);
  console.log('differ (read by hand: a lifted handler, or a helper placed beside it): ' + differ.length);
  differ.forEach((key) => console.log('  ' + key));
  if (missing.length) console.log('MISSING in the head: ' + missing.join(' · '));
  process.exitCode = missing.length ? 1 : 0;
}
main();
