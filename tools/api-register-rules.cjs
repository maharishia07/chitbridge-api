#!/usr/bin/env node
'use strict';
/*
 * tools/api-register-rules.cjs — the API register's two judgements that need more than one route file.
 * OWNER     cb-api
 * OWNS      two judgements of the API register (tools/api-register.cjs): the money write done in a lib a route calls (S36), and whose old answer keys a route owes a frozen entry for (S2).
 * CALLED BY tools/api-register.cjs (the rows and --check) and tools/api-contract-tests.cjs (which routes get the idempotent_money_write case).
 * FLOW      a route's handlers and its declaration ──▶ the calls followed file by file ──▶ a posting found: the route joins scope.money, unless the scope file says otherwise
 * CARD      28-platform-and-operations/api-standard
 */
const fs = require('fs');
const path = require('path');
const logger = require('../lib/logger');
const { functionText, requiresOf, callsIn, blankLiterals, sqlStrings, NOT_HELPERS } = require('./api-card.cjs');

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
      logger.debug('api-register-rules: a require that does not resolve', { from: file, to: match[1] });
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

/** the app's routes, one per method and path */
function uniqueLeaves(loader, app) {
  const seen = new Set();
  return loader.leavesOf(app, true).filter((leaf) => !seen.has(leaf.method + ' ' + leaf.path) && seen.add(leaf.method + ' ' + leaf.path));
}

/**
 * THE POSTING IS A MONEY WRITE, WHEREVER IT IS WRITTEN (S36, cb-api 29 Dec). A mutating route whose calls reach a posting (moneyWriteReached: an INSERT into the journal or the
 * payments, however many libs deep) is added to scope.money by what it does, so no name has to be added by hand. Two ways out, both written down with the file:
 * money_reviewed_not (it writes no money: a preview, a prepare) and money_posting_to_judge (there before this rule, to be classified: the list only shrinks).
 * `register` is tools/api-register.cjs: its walk of a route file is used, not a second one. → { key: 'lib file and function' } of every posting route, classified or not.
 */
function addPostingRoutes(register, scope, leaves, routerFiles, app) {
  const shared = register.sharedFunctions(), texts = new Map(), posting = {};
  const textOf = (file) => (texts.has(file) ? texts.get(file) : (texts.set(file, fs.readFileSync(path.join(register.ROOT, file), 'utf8')), texts.get(file)));
  for (const leaf of leaves) {
    const file = (routerFiles.get(leaf.router) || { file: leaf.router === app ? 'server.js' : '' }).file;
    if (leaf.method === 'GET' || !file) continue;
    const fileText = textOf(file), key = leaf.method + ' ' + leaf.path;
    const handlers = register.ownFunctions(leaf.fns, fileText, shared, register.otherRouteTexts(file)).map((fn) => fn.toString()).join('\n');
    const reached = moneyWriteReached(handlers + '\n' + statementAt(fileText, register.lineOf(fileText, leaf)), fileText, path.join(register.ROOT, file));
    if (!reached) continue;
    posting[key] = reached;
    if (!scope.notMoney.has(key) && !scope.toJudge.has(key)) scope.money.add(key);
  }
  return posting;
}

/** the sentences for money_posting_to_judge: each a route that still posts, in no other list, and no more of them than the ceiling */
function toJudgeProblems(file, posting) {
  const list = file.money_posting_to_judge || [];
  const found = list.flatMap((key) => [posting[key] ? '' : 'money_posting_to_judge: "' + key + '" is not a route that posts: take it off', (file.money_writes || []).includes(key) || (file.money_reviewed_not || []).includes(key) ? 'money_posting_to_judge: "' + key + '" is already classified: take it off' : ''].filter(Boolean));
  if (!(list.length <= file.money_posting_to_judge_ceiling)) found.push('money_posting_to_judge has ' + list.length + ' doors, above its ceiling ' + file.money_posting_to_judge_ceiling + ' (the list only shrinks)');
  return found.map((sentence) => 'docs/contracts/api-hardening-scope.json ' + sentence);
}

/** the text api-legacy.json is owed for: a route's own gates and its answering handler. A gate borrowed from another route file keeps its old keys for the routes that file had before the standard, frozen there: a route that only borrows the gate froze nothing. */
const legacySource = (ownHandlers, leaf, fileText) => ownHandlers.filter((fn) => fn === leaf.fns[leaf.fns.length - 1] || fileText.includes(fn.toString())).map((fn) => fn.toString()).join('\n');

/** what the generated hardening cases are chosen by: the routes, and the scope with the posting ones already in scope.money → { scope, leaves } */
function scopedLeaves(register, app) {
  const scope = register.hardeningScope();
  const leaves = uniqueLeaves(require('./load-app.cjs'), app);
  addPostingRoutes(register, scope, leaves, register.routerFilesOf(), app);
  return { scope, leaves };
}

module.exports = { moneyWriteReached, uniqueLeaves, addPostingRoutes, toJudgeProblems, legacySource, scopedLeaves };
