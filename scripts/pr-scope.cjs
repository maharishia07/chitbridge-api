/**
 * scripts/pr-scope.cjs — WHICH GUARDS A PULL REQUEST RUNS (Athi 29 Nov 2026: "for a fix why do we need to test all 703 routes … test only those areas").
 * A PR runs (a) the INVARIANTS (cheap whole-repo checks) and (b) the area tests its changed files reach; a push to develop and the nightly run EVERYTHING (ci.yml).
 * The reach of a changed file is the union of two sources, never a hand-kept third list:
 *   1. the ONE test library's change map (toolset/packs.json `owns` → area → its white api tests + the areas it impacts), carried here as the slice scripts/pr-scope-packs.json
 *      (refresh: `node scripts/pr-scope.cjs --sync-packs C:/dev/toolset/packs.json`; cb-qa owns packs.json, this file is derived and says so);
 *   2. the file graph read from the tests themselves: a test reaches every file it requires or names (path text), and every file those require, so a change reaches the tests above it.
 * FAIL SAFE: a changed file that reaches no test and sits in no area is UNMAPPED → the FULL guards run and the log names the file. Shared core (posting/money engines, migrations, db, ci.yml, scripts/guards*, tools/, package files) → FULL.
 * OWNS      the selection (plan), the invariant list, the wide-test rule, the slice sync, the printed table (file → rule → tests), and the CLI that writes test-results/pr-scope.{json,list}.
 * CALLED BY .github/workflows/ci.yml (guards job, pull_request only) · scripts/guards.cjs (--list reads the list this writes) · tests/pr-scope-guard.test.cjs.
 * FLOW      git diff base...HEAD ──▶ plan(changed) ──▶ FULL or { tests } ──▶ printed table ──▶ test-results/pr-scope.list ──▶ guards.cjs --list + the l16 loop
 * OWNER     cb-platform (CI) with cb-qa (the map)
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs'),
  path = require('path'),
  { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');

/** guards whose target is built at run time (lib(name), a folder + a variable, a file in the twin web repo): the graph cannot read it, so they always run; a new one is added HERE by the guard that fails without it */
const DYNAMIC = ['acc336-s1-migrations.test.cjs', 'wages-moved-1126.test.cjs', 'till-shop-zone.test.cjs', 'till-since-word.test.cjs', 'ctr-242-till-shop-day.test.cjs', 'ae-day-report-tax-word.test.cjs', 'bankp2-signoff-evidence.test.cjs', 'json-schema-catalogue.test.cjs', 'till-day-1121.test.cjs', 'till-receive-cost-1121.test.cjs'];
/** whole-repo checks that stay on every PR: seconds each, they catch cross-PR breakage no changed-file graph can see */
const INVARIANTS = [
  'filesize-ratchet.test.cjs', 'readability-guard.test.cjs', 'generated-files.test.cjs', 'every-test-is-enrolled.test.cjs', 'guards-list.test.cjs',
  'engine-boundary.test.js', 'base-branch-guard.test.cjs', 'twin-ref-guard.test.cjs', 'lint-ratchet.test.cjs', 'text-of-ratchet.test.cjs', 'rls-open-ratchet.test.cjs', 'pr-scope-guard.test.cjs'
].concat(DYNAMIC);
/** a test that walks the repo (reads a directory, lists git files, spawns a tool) can break on ANY change: it always runs, so it needs no map */
const WIDE_TEXT = /readdirSync|readdir\(|ls-files|execSync|spawnSync|execFileSync|globSync/;
/** shared core: a change here is full guards, never a guess */
const CORE = [/^lib\/(books|books-engines|books-money-ops|money|money-check|units|posting|posting-voucher|posting-bad-debt|ledger|tax-engine|tax-engine-line)\.js$/, /^lib\/(tax-engine|engine)[^/]*$/, /^migrations\//, /^db\//, /^\.github\//, /^scripts\/guards/, /^scripts\/pr-scope/, /^tools\//, /^package(-lock)?\.json$/, /^server\.js$/, /^src\/app\.js$/];
/** files no test can read as code: notes, design hand-offs, ignore files */
const INERT = [/\.md$/, /^docs\//, /^design-/, /^\.gitignore$/, /^\.gitattributes$/];

const gitOut = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true });
const isTestFile = (relPath) => /^tests\/[^/]+\.test\.(js|cjs)$/.test(relPath);
const globToRe = (glob) => new RegExp('^' + glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');

/** the names every PR guard step can run: scripts/guards-list.cjs plus the loop in ci.yml's "l16 offline tests" step */
function universe() {
  const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const loop = /for t in ([^;]+); do/.exec(yml.slice(yml.indexOf('l16 offline tests')));
  const l16 = loop ? loop[1].trim().split(/\s+/) : [];
  const listed = require('./guards-list.cjs').GUARDS;
  return { guards: listed, l16, all: [...new Set([...listed, ...l16])] };
}

/** every path-looking word in a text, as segments (quotes between segments folded: path.join(root, 'lib', 'x.js') reads lib/x.js) */
const pathMentions = (text) => (text.replace(/['"`]\s*,\s*['"`]/g, '/').match(/[\w.\-@]+(?:\/[\w.\-@]+)+/g) || []).map((hit) => hit.split('/'));
/** the relative specifiers of require('./x') and require('../x') calls */
const requireSpecs = (text) => (text.match(/require\(\s*['"]\.{1,2}\/[^'"]+['"]\s*\)/g) || []).map((hit) => /['"]([^'"]+)['"]/.exec(hit)[1]);

/** what one file's text points at: the tracked files it requires or names */
function referencesOf(relPath, tracked) {
  let text = '';
  try { text = fs.readFileSync(path.join(ROOT, relPath), 'utf8'); } catch (_) { return { refs: new Set(), text }; }
  const refs = new Set();
  const tryHit = (candidate) => {
    for (const ext of ['', '.js', '.cjs', '.json', '/index.js']) if (tracked.has(candidate + ext)) { refs.add(candidate + ext); return true; }
    return false;
  };
  pathMentions(text).forEach((parts) => { for (let from = 0; from < parts.length && from < 6; from++) if (tryHit(parts.slice(from).join('/'))) break; });
  requireSpecs(text).forEach((spec) => tryHit(path.posix.normalize(path.posix.join(path.posix.dirname(relPath), spec))));
  refs.delete(relPath);
  for (const target of [...refs]) if (isTestFile(target)) refs.delete(target); /* a test is never a dependency: a comment naming another test must not chain the graph */
  return { refs, text };
}

/** the graph of the repo: each tracked code file → what it points at; the reverse of it; each test's wide flag */
function buildGraph() {
  const everything = gitOut(['ls-files']).split('\n').filter((item) => item && !/^(node_modules|design-)/.test(item));
  const tracked = new Set(everything); /* every file can be reached (a test may read a .sql, .md or .yml); only code is read for what it points at */
  const files = everything.filter((item) => /\.(js|cjs|json)$/.test(item) && !/^docs\//.test(item));
  const reverse = new Map(),
    wide = new Set();
  for (const relPath of files) {
    const { refs, text } = referencesOf(relPath, tracked);
    if (/\.json$|^scripts\/guards/.test(relPath)) refs.clear(); /* data files and the guard lists NAME files, they do not depend on them */
    if (isTestFile(relPath) && WIDE_TEXT.test(text)) wide.add(relPath.slice('tests/'.length));
    for (const target of refs) { if (!reverse.has(target)) reverse.set(target, new Set()); reverse.get(target).add(relPath); }
  }
  return { tracked, reverse, wide };
}

/** the one-hop rule: how many product-code (non-test) files may sit between a changed file and a test that reaches it; test helpers (tests/support, tests/lib, tests/fixtures) are free.
 * Measured on lib/ + routes/ (29 Nov): the whole graph (no limit) reaches 1419 of 1440 tests from the median file (a hub chain through server.js); 0 hops reaches 3, 1 hop 77, 2 hops 603. */
const HOPS = 1;
const isInfra = (relPath) => /^tests\/(support|lib|fixtures)\//.test(relPath) || (/^tests\/[^/]+\.(c?js|json)$/.test(relPath) && !isTestFile(relPath));

/** every file that reaches `relPath` within HOPS product-code files (a test is the end of a chain) */
function reachedBy(relPath, reverse) {
  const best = new Map([[relPath, 0]]),
    queue = [relPath];
  while (queue.length) {
    const here = queue.shift();
    if (isTestFile(here)) continue;
    for (const up of reverse.get(here) || []) {
      const cost = best.get(here) + (isInfra(up) || isTestFile(up) ? 0 : 1);
      if (cost <= HOPS && (!best.has(up) || best.get(up) > cost)) { best.set(up, cost); queue.push(up); }
    }
  }
  return new Set(best.keys());
}

/** the library's map, api slice: areas whose `owns` globs match a file → that area, its white tests, the areas it impacts (transitively) */
function packsReach(relPath, packs) {
  const areas = packs.areas || {};
  const hit = Object.keys(areas).filter((name) => (areas[name].owns || []).some((glob) => globToRe(glob).test(relPath)));
  const seen = new Set(hit),
    queue = [...hit];
  while (queue.length) for (const next of areas[queue.pop()].impacts || []) if (areas[next] && !seen.has(next)) { seen.add(next); queue.push(next); }
  return { areas: [...seen], tests: [...seen].flatMap((name) => areas[name].white || []) };
}

/** carry the api slice of toolset/packs.json: per area, the api `owns` globs, the api white tests, the impacts */
function syncPacks(packsFile, outFile) {
  const source = JSON.parse(fs.readFileSync(packsFile, 'utf8')).areas;
  const slice = {};
  for (const name of Object.keys(source)) {
    const area = source[name];
    slice[name] = {
      owns: (area.owns || []).filter((item) => item.startsWith('api:')).map((item) => item.slice(4)),
      white: [...(area.white || []), ...(area.black || [])].filter((item) => item.startsWith('api:tests/')).map((item) => item.slice('api:tests/'.length)),
      impacts: area.impacts || []
    };
  }
  const note = 'DERIVED from C:/dev/toolset/packs.json (the one test library map, owner cb-qa) by `node scripts/pr-scope.cjs --sync-packs <packs.json>`. Never edit by hand.';
  fs.writeFileSync(outFile, JSON.stringify({ _about: note, areas: slice }, null, 1) + '\n');
}

const matchesAny = (list, relPath) => list.some((re) => re.test(relPath));

/** the enrolled tests one changed file reaches: itself (a test), the tests above it in the file graph, the tests of the library's areas that own it */
function testsFor(relPath, ctx) {
  const mine = new Set();
  if (isTestFile(relPath)) mine.add(relPath.slice('tests/'.length));
  for (const up of reachedBy(relPath, ctx.graph.reverse)) if (isTestFile(up)) mine.add(up.slice('tests/'.length));
  const mapped = packsReach(relPath, ctx.packs);
  mapped.tests.forEach((name) => mine.add(name));
  return { usable: [...mine].filter((name) => ctx.names.all.includes(name)), areas: mapped.areas };
}

/** the rule line a reviewer reads: why these tests */
const ruleLabel = (relPath, areas) => [isTestFile(relPath) && 'test itself', 'file graph', areas.length && 'area ' + areas.join(',')].filter(Boolean).join(' + ');

/** the plan for a list of changed files → { mode: 'full'|'scoped', tests, rows: [file, rule, tests], unmapped } */
function plan(changed, ctx) {
  const { graph, names } = ctx;
  const chosen = new Map(); // test name -> why
  const rows = [],
    unmapped = [];
  const pick = (name, why) => { if (names.all.includes(name) && !chosen.has(name)) chosen.set(name, why); };
  INVARIANTS.forEach((name) => pick(name, 'invariant'));
  for (const name of names.all) if (graph.wide.has(name)) pick(name, 'wide (walks the repo)');
  for (const relPath of changed) {
    if (matchesAny(CORE, relPath)) return { mode: 'full', tests: names.all, rows: [[relPath, 'shared core', 'ALL']], unmapped: [], why: 'shared core: ' + relPath };
    if (matchesAny(INERT, relPath) && !graph.reverse.has(relPath)) { rows.push([relPath, 'inert (notes / design / ignore file)', '-']); continue; }
    const { usable, areas } = testsFor(relPath, ctx);
    if (!usable.length) { unmapped.push(relPath); continue; }
    usable.forEach((name) => pick(name, relPath));
    rows.push([relPath, ruleLabel(relPath, areas), usable.length + ' tests']);
  }
  if (unmapped.length) return { mode: 'full', tests: names.all, rows, unmapped, why: 'UNMAPPED change reaches no test and no area: ' + unmapped.join(', ') };
  return { mode: 'scoped', tests: names.all.filter((name) => chosen.has(name)), rows, unmapped: [], why: 'scoped' };
}

function loadContext() {
  const packsFile = path.join(__dirname, 'pr-scope-packs.json');
  return { graph: buildGraph(), packs: fs.existsSync(packsFile) ? JSON.parse(fs.readFileSync(packsFile, 'utf8')) : { areas: {} }, names: universe() };
}

/** the reviewer's view: the verdict, then one line per changed file (file → rule → tests), then a CI warning per unmapped file */
function printPlan(result, facts) {
  console.log('PR scope vs ' + facts.base + ': ' + facts.changedCount + ' changed files → ' + result.mode.toUpperCase() + ' (' + result.tests.length + ' of ' + facts.total + ' guard files) — ' + result.why);
  for (const [file, rule, tests] of result.rows) console.log('  ' + file + '  →  ' + rule + '  →  ' + tests);
  for (const file of result.unmapped) console.log('::warning::pr-scope: unmapped change ' + file + ' — running the FULL guards (fail safe)');
}

/** the CLI:`node scripts/pr-scope.cjs --base origin/develop [--out test-results]`, or `--sync-packs <file>` */
function main(argv) {
  const at = (flag) => (argv.indexOf(flag) >= 0 ? argv[argv.indexOf(flag) + 1] : null);
  if (at('--sync-packs')) return syncPacks(at('--sync-packs'), path.join(__dirname, 'pr-scope-packs.json'));
  const base = at('--base') || 'origin/develop',
    outDir = path.resolve(ROOT, at('--out') || 'test-results');
  const changed = gitOut(['diff', '--name-only', base + '...HEAD']).split('\n').filter(Boolean);
  const ctx = loadContext();
  const result = plan(changed, ctx);
  printPlan(result, { base, changedCount: changed.length, total: ctx.names.all.length });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'pr-scope.list'), result.tests.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'pr-scope.json'), JSON.stringify({ mode: result.mode, why: result.why, changed, tests: result.tests }, null, 1));
}
if (require.main === module) main(process.argv.slice(2));
module.exports = { plan, loadContext, buildGraph, reachedBy, packsReach, universe, INVARIANTS, CORE, INERT, isTestFile };
