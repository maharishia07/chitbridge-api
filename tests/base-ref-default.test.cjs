'use strict';
// @guard
// @type: unit
/* tests/base-ref-default.test.cjs — the base an api tool diffs against defaults to the PR's base branch, else develop; never a literal main (main is frozen).
   (1) tools/base-ref.cjs: no env -> origin/develop; GITHUB_BASE_REF wins, then CB_BASE_BRANCH.
   (2) generated-guard, touched-routes and guards-select each read their default from it.
   (3) no tools/ or scripts/ .cjs line (outside comments) names origin/main as a ref.
   Undo the fix (put 'origin/main' back as a default, or drop the require) and (2) or (3) fails by file. */
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
let bad = 0; const ok = (c, m) => { if (!c) { bad++; console.log('✗ ' + m); } else console.log('✓ ' + m); };

const { defaultBase, baseBranch } = require('../tools/base-ref.cjs');
ok(defaultBase({}) === 'origin/develop', 'no env: origin/develop');
ok(defaultBase({ CB_BASE_BRANCH: 'batch/x' }) === 'origin/batch/x', 'CB_BASE_BRANCH is used');
ok(defaultBase({ GITHUB_BASE_REF: 'batch/y', CB_BASE_BRANCH: 'batch/x' }) === 'origin/batch/y', 'the PR base (GITHUB_BASE_REF) wins');
ok(baseBranch({}) !== 'main', 'the fallback is never main');

for (const f of ['tools/generated-guard.cjs', 'tools/touched-routes.cjs', 'scripts/guards-select.cjs']) {
  ok(/require\((['"])(\.\/|\.\.\/tools\/)base-ref\.cjs\1\)/.test(fs.readFileSync(path.join(root, f), 'utf8')), f + ' reads its default base from tools/base-ref.cjs');
}

let hits = 0;
for (const dir of ['tools', 'scripts']) {
  for (const name of fs.readdirSync(path.join(root, dir)).filter((n) => /\.cjs$/.test(n))) {
    fs.readFileSync(path.join(root, dir, name), 'utf8').split('\n').forEach((line, at) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      if (/['"`]origin\/main\b/.test(line)) { hits++; console.log('✗ ' + dir + '/' + name + ':' + (at + 1) + ' names origin/main as a ref: use defaultBase() from tools/base-ref.cjs'); }
    });
  }
}
ok(hits === 0, 'no tool names origin/main as a ref (' + hits + ')');
console.log(bad ? '' : '✓ base-ref default holds');
process.exitCode = bad ? 1 : 0;
