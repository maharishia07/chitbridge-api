#!/usr/bin/env node
// @guard
/* sql-one-statement-guard.test.cjs - no SQL text written in lib/ holds a ';' followed by more outside quotes. readBatch refuses such a statement at run time (lib/sql-one-statement), and an SQL
 * comment counts: on 31 Dec one in lib/books-practice-bank.js refused the whole firm bank read. This reads the SOURCE, so it fails before any database is asked.
 * NOT covered: SQL joined at run time from pieces that are each clean.
 * Run: node tests/sql-one-statement-guard.test.cjs */
'use strict';
const fs = require('fs'), path = require('path');
const { moreThanOneStatement } = require('../lib/sql-one-statement');

const LIB = path.join(__dirname, '..', 'lib');
const SQL_WORDS = /\b(SELECT|INSERT INTO|UPDATE|DELETE FROM|FROM|WHERE|JOIN)\b/;
/* the pieces a JavaScript source is made of, longest meaning first: a comment or a regex literal is skipped, so its quotes open no string */
const PIECES = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|(?<=(?:^|[=(,:;!&|?{}[+\-*<>~%^]|\breturn|=>)\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/[a-z]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`|\$\{|\{|\}/gm;

/** the string and template texts of one source, each with the line it starts on; a ${…} inside a template reads as 0, and what is inside it is read on its own */
function textsOf(source) {
  const texts = [], open = [];
  let at = 0;
  const lineOf = (index) => source.slice(0, index).split('\n').length;
  /* from inside a template: up to its closing backtick (the text is done) or the next ${ (code again, the template stays open) */
  const template = (held) => {
    const part = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(`|\$\{)/y;
    part.lastIndex = at;
    const found = part.exec(source);
    if (!found) throw new Error('a template is not closed, line ' + held.line);
    at = part.lastIndex;
    held.text += found[0].slice(0, -found[1].length);
    if (found[1] === '`') return texts.push(held);
    held.text += '0';
    open.push(held);
  };
  for (;;) {
    PIECES.lastIndex = at;
    const found = PIECES.exec(source);
    if (!found) return texts;
    at = PIECES.lastIndex;
    const piece = found[0];
    if (piece === '`') template({ text: '', line: lineOf(found.index) });
    else if (piece === '{' || piece === '${') open.push(null);
    else if (piece === '}') { const held = open.pop(); if (held) template(held); }
    else if (piece[0] === '\'' || piece[0] === '"') texts.push({ text: piece.slice(1, -1).replace(/\\n/g, '\n').replace(/\\(.)/g, '$1'), line: lineOf(found.index) });
  }
}

const sourcesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? sourcesUnder(path.join(dir, entry.name)) : /\.js$/.test(entry.name) ? [path.join(dir, entry.name)] : []);

let pass = 0, fail = 0;
const ok = (cond, what) => { if (cond) pass++; else fail++; console.log((cond ? '  ok   ' : '  FAIL ') + what); };

/* the reader first, on cases worked by hand */
const worked = textsOf("const r = /'/g; // it's a comment\nq(`SELECT ${a ? `x;y` : 'z'} /* one; two */ FROM t`); const s = 'SELECT \\';\\' FROM t';");
ok(worked.some((one) => one.text === 'SELECT 0 /* one; two */ FROM t' && moreThanOneStatement(one.text)), 'a \';\' in an SQL comment inside a template is found');
ok(worked.some((one) => one.text === 'SELECT \';\' FROM t' && !moreThanOneStatement(one.text)), 'a \';\' inside an SQL literal is not');

const files = sourcesUnder(LIB);
let sql = 0;
const bad = [];
for (const file of files) {
  for (const one of textsOf(fs.readFileSync(file, 'utf8'))) {
    if (!SQL_WORDS.test(one.text)) continue;
    sql++;
    if (moreThanOneStatement(one.text)) bad.push(path.relative(path.join(LIB, '..'), file).replace(/\\/g, '/') + ':' + one.line);
  }
}
ok(files.length > 100 && sql > 500, 'the SQL of lib/ was read (' + sql + ' texts in ' + files.length + ' files)');
/* DEBT, only shrinks: a ';' in an SQL comment written before this check. Each is sent by db.query alone, never by readBatch, so it works today; some of these texts are recorded byte for byte */
const DEBT = ['lib/books-store.js', 'lib/business-search.js', 'lib/entities-me-read.js', 'lib/entities-mis-sql.js', 'lib/readiness-gather.js'];
const fileOf = (place) => place.replace(/:\d+$/, '');
const fresh = bad.filter((place) => !DEBT.includes(fileOf(place))), paid = DEBT.filter((file) => !bad.some((place) => fileOf(place) === file));
ok(fresh.length === 0, 'no SQL text holds a \';\' followed by more outside quotes (' + DEBT.length + ' old files in debt)' + (fresh.length ? ': ' + fresh.join(' · ') : ''));
ok(paid.length === 0, 'a file without one leaves the debt list' + (paid.length ? ': ' + paid.join(' · ') : ''));

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
