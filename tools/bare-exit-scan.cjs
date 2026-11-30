#!/usr/bin/env node
/**
 * tools/bare-exit-scan.cjs — FINDS (and, with --fix, mends) THE TEST THAT ENDS IN A BARE process.exit() (30 Nov 2026, greenkeeper's engine-boundary find, d7adef3df).
 * A bare process.exit() right after a long printout cuts the last lines when stdout is a pipe (CI read "0 checks" with exit 0). The mend is process.exitCode = code.
 * OWNER     cb-qa
 * OWNS      violates(src) (strip comments + strings, then: an exit call in any shape without a process.exitCode assignment), lastExitFix(src) (the trailing statement only).
 * CALLED BY tests/no-bare-exit.test.cjs (the guard) · node tools/bare-exit-scan.cjs --fix <files> (the codemod; prints what it left)
 * FLOW      source ──▶ code-only text ──▶ exit shapes (process.exit( · process['exit'] · bare process.exit passed on · const {exit}=process · alias.exit() ) ──▶ violates unless process.exitCode = is set
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs');

/** the source with comments removed (block comments, whole-line // and trailing " // " ones), so an exit named in a comment is not a call; strings stay, on purpose: a regex literal holding a quote must never blind the scan */
function codeOnly(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/[ \t]\/\/ .*$/gm, '');
}

/** every shape of "stop the process now": direct, bracket, passed on bare, destructured, aliased */
function exitShapes(code) {
  const shapes = [];
  if (/\bprocess\s*\.\s*(?:exit|reallyExit)\b/.test(code)) shapes.push('process.exit');
  if (/\bprocess\s*\[\s*(?:'|")\s*exit/.test(code)) shapes.push("process['exit']");
  if (/\{[^}]*\bexit\b[^}]*\}\s*=\s*process\b/.test(code)) shapes.push('destructured exit');
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*process\s*(?:[;,\n)]|$)/g)) {
    const called = new Set([...code.matchAll(/([A-Za-z_$][\w$]*)\s*\.\s*exit\b/g)].map((x) => x[1]));
    if (called.has(m[1])) shapes.push('alias ' + m[1] + '.exit');
  }
  return shapes;
}

const setsExitCode = (code) => /\bprocess\s*\.\s*exitCode\s*=[^=]/.test(code) || /\bprocess\s*\[\s*(?:'|")exitCode(?:'|")\s*\]\s*=[^=]/.test(code);

/** the reasons a test ends in a bare exit ([] = fine) */
function violates(src) {
  const code = codeOnly(src);
  const shapes = exitShapes(code);
  return shapes.length && !setsExitCode(code) ? shapes : [];
}

/** the codemod: ONLY when the file's last statement is process.exit(expr); (nothing after it); returns {src, changed} */
function lastExitFix(src) {
  const m = src.match(/(^|\n)([ \t]*)process\.exit\(([^;\n]*)\);?([ \t]*(?:\/\/[^\n]*)?)\s*$/);
  if (!m || /[;{}]/.test(m[3])) return { src, changed: false };
  const idx = m.index + m[1].length;
  return { src: src.slice(0, idx) + m[2] + 'process.exitCode = ' + m[3].trim() + ';' + m[4] + '\n', changed: true };
}

module.exports = { codeOnly, violates, lastExitFix };

if (require.main === module) {
  const args = process.argv.slice(2), writeBack = args[0] === '--fix', files = writeBack ? args.slice(1) : args;
  const left = [];
  let done = 0;
  for (const f of files) {
    const source = fs.readFileSync(f, 'utf8');
    if (!violates(source).length) continue;
    const result = lastExitFix(source);
    if (result.changed && !violates(result.src).length) { if (writeBack) fs.writeFileSync(f, result.src); done++; console.log('fixed  ' + f); } else left.push(f);
  }
  left.forEach((f) => console.log('left   ' + f));
  console.log(done + ' fixed, ' + left.length + ' left');
}
