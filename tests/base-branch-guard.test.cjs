'use strict';
// @type: unit
/* tests/base-branch-guard.test.cjs — no CI step fetches or diffs a literal `main` (main is frozen; all work lands on develop).
   A step compares a PR with ITS base branch ($CB_BASE_BRANCH, set once at the top of ci.yml from github.base_ref). Undo the fix
   (put `git fetch origin main` or `--base origin/main` back in a workflow) and this fails by file and line. */
const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', '.github', 'workflows');
let bad = 0, seen = 0;
for (const f of fs.readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
  fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((l, i) => {
    if (/^\s*#/.test(l)) return;
    if (/fetch\s+origin\s+main\b|--base\s+"?origin\/main\b|--against\s+"?origin\/main\b/.test(l)) { bad++; console.log(`✗ ${f}:${i + 1} fetches or diffs a literal main: use "$CB_BASE_BRANCH" (origin/$CB_BASE_BRANCH)`); }
    if (/CB_BASE_BRANCH/.test(l)) seen++;
  });
}
const ci = fs.readFileSync(path.join(dir, 'ci.yml'), 'utf8');
if (!/^  CB_BASE_BRANCH: .*github\.base_ref/m.test(ci)) { bad++; console.log('✗ ci.yml top-level env CB_BASE_BRANCH must start from github.base_ref'); }
if (!seen) { bad++; console.log('✗ no workflow step uses CB_BASE_BRANCH'); }
console.log(bad ? '' : '✓ no workflow step fetches or diffs a literal main (' + seen + ' uses of CB_BASE_BRANCH)');
process.exitCode = bad ? 1 : 0;
