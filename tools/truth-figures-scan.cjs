'use strict';
/**
 * tools/truth-figures-scan.cjs — WHICH FUNCTIONS OF lib/ routes/ middleware/ CARRY A FIGURE'S COMPUTING SIGNATURE (reconciliation layer 1, REQ-TRUTH-CHIP step 2).
 * OWNER     cb-accounting (the register) · cb-capability (the census it is generated from)
 * OWNS      functionsMatching(signature, files, read) -> Map "file:function" -> first line; functionNamed(ref, files, read) -> does the registered file:function still exist.
 * CALLED BY tests/readers-one-rule.test.cjs (the FIGURES table) · the docs generator toolset/figure-trace/make-register.cjs (it requires THIS file from an api checkout: one scanner, no copy)
 * FLOW      a function = the nearest top-level declaration above a match (function, const f = (…) =>, a method line at two spaces) ──▶ "file:name" ──▶ the register decides
 * CARD      qa/offline-guards
 * LIMIT     a regex over source, not a parse tree: a match inside a template string is attributed to the function that holds the string; an anonymous route handler is "(top)".
 *           It sees WHERE a signature appears, not whether the function computes: the census says computes or reuses. It does not enforce the register's sign or as-at words.
 */
const DECL = /^(?:async\s+)?function\s+(\w+)|^(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>|\w+\s*=>)|^ {2}(?:async\s+)?(\w+)\s*\([^)]*\)\s*\{\s*$/;

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return']);

/** the declarations of one file as [offset, name], in order */
function declarationsOf(text) {
  const out = []; let offset = 0;
  for (const line of text.split('\n')) {
    const found = DECL.exec(line);
    const name = found && (found[1] || found[2] || found[3]);
    if (name && !KEYWORDS.has(name)) out.push([offset, name]); /* "  if (x) {" at two spaces is a statement, never a method */
    offset += line.length + 1;
  }
  return out;
}

/** a match on a comment line (// … or * … or /* …) is a word about the figure, not a reader of it */
function inComment(text, index) {
  const start = text.lastIndexOf('\n', index) + 1, end = text.indexOf('\n', index), line = text.slice(start, end < 0 ? text.length : end).trimStart();
  return /^(\/\/|\*|\/\*)/.test(line);
}

/** the function a match at `offset` sits in: the last declaration at or above it */
function holderAt(decls, offset) {
  let name = '(top)';
  for (const [declaredAt, declared] of decls) { if (declaredAt > offset) break; name = declared; }
  return name;
}

/** every function whose file text carries the signature: Map "file:function" -> line of the first match */
function functionsMatching(signature, files, read) {
  const found = new Map();
  for (const file of files) {
    const text = read(file), decls = declarationsOf(text), pattern = new RegExp(signature, 'g');
    for (const match of text.matchAll(pattern)) {
      if (inComment(text, match.index)) continue;
      const ref = file + ':' + holderAt(decls, match.index);
      if (!found.has(ref)) found.set(ref, text.slice(0, match.index).split('\n').length);
    }
  }
  return found;
}

/** a registered "file:name": the file is there and the name is written in it (a rename turns the guard red, never quiet) */
function functionNamed(ref, files, read) {
  const at = ref.indexOf(':'), file = ref.slice(0, at), name = ref.slice(at + 1);
  if (name === '(top)') return files.includes(file);
  return files.includes(file) && new RegExp('\\b' + name.replace(/[^\w$]/g, '') + '\\b').test(read(file));
}

module.exports = { functionsMatching, functionNamed, declarationsOf };
