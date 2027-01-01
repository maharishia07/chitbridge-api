'use strict';
/* tests/twin-ref-guard.test.cjs — a sibling-repo (twin) checkout falls back to the PR's BASE branch, then main; never to a literal main first.
   (1) behaviour: tools/twin-ref.sh against a local bare "remote" holding main + develop + twin branches;
   (2) lint: no workflow step probes a twin by hand with `git ls-remote --heads` or writes a literal ref=main / ref=develop fallback.
   Undo the fix (put `else echo "ref=main"` back in a workflow) and (2) fails; make the script skip BASE_REF and (1) fails. */
const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');
let bad = 0; const ok = (c, m) => { if (!c) { bad++; console.log('✗ ' + m); } else console.log('✓ ' + m); };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'twinref-'));
const work = path.join(tmp, 'w'); const rem = path.join(tmp, 'chitbridge-sib');
git(tmp, 'init', '-q', '--bare', rem); fs.mkdirSync(work); git(work, 'init', '-q');
git(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x');
for (const b of ['main', 'develop', 'feat/stale']) git(work, 'push', '-q', rem, 'HEAD:refs/heads/' + b);
/* platform 1204: develop moves on; feat/stale (cut from the old develop) no longer contains it. The live twins are cut from the new develop. */
git(work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'develop moved');
for (const b of ['develop', 'feat/has-twin', 'batch/web-1']) git(work, 'push', '-q', rem, 'HEAD:refs/heads/' + b);
let n = 0;
function pick(head, base, ...args) { return pickWith({}, head, base, ...args); }
function pickWith(extra, head, base, ...args) {
  const o = path.join(tmp, 'o' + (n++));
  const r = spawnSync('bash', [path.join(root, 'tools', 'twin-ref.sh'), 'chitbridge-sib', ...args], { encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HEAD_REF: head, BASE_REF: base, TWIN_URL_BASE: tmp.split(path.sep).join('/'), GITHUB_OUTPUT: o, ...extra } });
  return { out: fs.existsSync(o) ? fs.readFileSync(o, 'utf8').trim().split(/\r?\n/).join(' ') : '', log: r.stderr + '' };
}
let r = pick('feat/none', 'develop'); ok(/ref=develop kind=base/.test(r.out) && /-> develop/.test(r.log), 'develop PR, no twin -> develop (log line names the ref)');
r = pick('feat/none', 'main'); ok(/ref=main kind=base/.test(r.out), 'main PR, no twin -> main');
r = pick('feat/has-twin', 'develop'); ok(/ref=feat\/has-twin kind=twin/.test(r.out), 'same-named twin wins over base');
r = pick('batch/api-1', 'develop', 'batch/api-', 'batch/web-'); ok(/ref=batch\/web-1 kind=twin/.test(r.out), 'prefix rename finds batch/web-1');
r = pick('batch/api-2', 'develop', 'batch/api-', 'batch/web-'); ok(/ref=develop kind=base/.test(r.out), 'renamed twin missing -> base');
r = pick('feat/none', 'area/bank-api-1201'); ok(/ref=develop kind=develop/.test(r.out) && !/ref=main/.test(r.out), 'PR stacked on a non-develop base with no twin there -> develop, never main (api #1618)');
r = pick('feat/none', 'release/x'); ok(/ref=develop kind=develop/.test(r.out), 'any base not on the remote -> develop line');
r = pick('feat/none', 'area/x', 'feat/', 'area/'); ok(/ref=develop kind=develop/.test(r.out), 'stacked base with a prefix rename, no twin -> develop');
/* guard: the script itself must name develop as the fallback before main */
const src = fs.readFileSync(path.join(root, 'tools', 'twin-ref.sh'), 'utf8');
ok(/elif exists develop; then ref=develop/.test(src), 'twin-ref.sh falls back to develop before main (undo it and the stacked-base cases fail)');
/* 1 Jan: inside a checkout git sent the stored sign-in of THIS repo, so the private engines read as "no branch" and the run took their old main; the read must drop it */
ok(/NOHEAD="http\.https:\/\/github\.com\/\.extraheader="/.test(src) && /exists\(\) \{[^\n]*git -c "\$NOHEAD" ls-remote/.test(src), 'twin-ref.sh asks for a branch without the sign-in the checkout stored (a private twin is found from inside a checkout)');
r = pick('feat/none', ''); ok(/ref=develop kind=base/.test(r.out), 'push run on a feature branch -> develop');
/* platform 1202: a twin branch whose PR is merged (not in the open list) is stale: fall to the base; an open one still wins */
r = pickWith({ TWIN_OPEN_LIST: '' }, 'feat/has-twin', 'develop'); ok(/ref=develop kind=base/.test(r.out), 'a same-named branch with no OPEN PR (merged twin) -> base, not the stale twin');
r = pickWith({ TWIN_OPEN_LIST: 'feat/has-twin' }, 'feat/has-twin', 'develop'); ok(/ref=feat\/has-twin kind=twin/.test(r.out), 'a same-named branch whose PR is open -> the twin');
r = pickWith({ TWIN_OPEN_LIST: 'batch/web-1' }, 'batch/api-1', 'develop', 'batch/api-', 'batch/web-'); ok(/ref=batch\/web-1 kind=twin/.test(r.out), 'the prefix-renamed twin counts while its PR is open');
/* platform 1204: a same-named OPEN twin that lacks the twin repo's develop is stale -> base, with one log line saying why (undo the fix and these fail) */
r = pickWith({ TWIN_OPEN_LIST: 'feat/stale' }, 'feat/stale', 'develop'); ok(/ref=develop kind=base/.test(r.out) && /stale/.test(r.log), 'stale twin (open, does not contain develop) -> develop, log says stale');
r = pickWith({ TWIN_OPEN_LIST: 'feat/stale' }, 'feat/stale', 'main'); ok(/ref=main kind=base/.test(r.out), 'stale twin on a main PR -> its base');
r = pickWith({ TWIN_OPEN_LIST: 'feat/has-twin' }, 'feat/has-twin', 'develop'); ok(/ref=feat\/has-twin kind=twin/.test(r.out) && !/stale/.test(r.log), 'twin that contains develop still wins (a real pair tests together)');
r = pickWith({ TWIN_OPEN_LIST: 'feat/stale', TWIN_FRESH_CHECK: '0' }, 'feat/stale', 'develop'); ok(/ref=feat\/stale kind=twin/.test(r.out), 'TWIN_FRESH_CHECK=0 switches the check off');
fs.rmSync(tmp, { recursive: true, force: true });
/* (2) lint */
const wfDir = path.join(root, '.github', 'workflows');
let probes = 0;
for (const f of fs.readdirSync(wfDir).filter((x) => /\.ya?ml$/.test(x))) {
  fs.readFileSync(path.join(wfDir, f), 'utf8').split('\n').forEach((l, i) => {
    if (/^\s*#/.test(l)) return;
    if (/ls-remote[^|]*--heads/.test(l)) { bad++; console.log(`✗ ${f}:${i + 1} probes a twin by hand; call tools/twin-ref.sh`); }
    if (/ref=(main|develop)"/.test(l) && /GITHUB_OUTPUT/.test(l)) { bad++; console.log(`✗ ${f}:${i + 1} literal ref=main/develop fallback; the base ref comes first (tools/twin-ref.sh)`); }
    if (/^\s*ref:.*github\.(base_ref|ref_name|head_ref)/.test(l)) { bad++; console.log(`✗ ${f}:${i + 1} a checkout ref reads the branch name directly; a twin branch is then missed (tools/twin-ref.sh chooses)`); }
    if (/twin-ref\.sh/.test(l)) probes++;
  });
}
ok(probes > 0, 'workflows use tools/twin-ref.sh (' + probes + ' calls) and none probes or hard-codes a fallback by hand');
process.exitCode = bad ? 1 : 0;
