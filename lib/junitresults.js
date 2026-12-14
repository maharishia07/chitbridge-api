// OWNS      reading a JUnit XML report into board results (read), folding them to one per case and layer (fold), and writing cases back out as JUnit XML (write)
'use strict';
/**
 * junitresults.js — READ A JUNIT REPORT INTO BOARD RESULTS, AND FOLD THEM TO ONE PER CASE.
 *
 * ⭐ Moved out of routes/testing.js (N01, 2026-10-07) so the reading and the folding can be tested without a
 * database. The route still owns the HTTP and the one recorder; this owns only "what does this report say".
 *
 * ── ⚠️⚠️ WHAT WAS BROKEN (N01) ───────────────────────────────────────────────────────────────────────────────
 *
 * 1 · A Playwright run never reached the board's cases. The board keys a spec by its FILE
 *     (`chitbridge-web/e2e/tests/one-board.spec.js` — 393 of them), and post-results.cjs posted the bracket
 *     tag in the title (`BOARD-01`), which is a case nowhere on the board. The rows were written and nothing
 *     showed them. ⭐ `key_from: 'file'` + `key_prefix` keys a result by the file the board already lists.
 *
 * 2 · A report names one case many times — every test in a spec file, or one test under several projects —
 *     and uq_test_result_once is ONE row per (run, case, layer). ON CONFLICT DO NOTHING kept whichever came
 *     first and dropped the rest without a word, so a fail after a pass was simply lost. ⭐ `fold()` makes one
 *     result per (case, layer) BEFORE the insert: any fail is a fail, and the note says how many.
 
 * CALLED BY routes/testing.js, scripts/governance-report.cjs   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 * FLOW read(xml) → one result per <testcase> ──▶ fold(results) → one per (case, layer) ──▶ the route inserts them; write(suite, cases) goes the other way, cases → JUnit XML
 * CARD 29-qa-test-tooling-ux-locale-and-design-system/test-board
 */

/** the value of one attribute — ⚠️ WITH a boundary, or `name=` matches inside `classname=` (2026-09-11) */
function attr(s, k) {
  const m = String(s || '').match(new RegExp('(?:^|\\s)' + k + '="([^"]*)"'));
  return m ? m[1] : '';
}

const unxml = (s) =>
  String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** a prefix is a repo path, nothing else — it becomes part of a case key */
const PREFIX_RE = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/;

/**
 * every <testcase> of a report as { head, body } in ONE linear pass (P2WAVE-SEC L-sec-platform-04#L62). The old lazy regex scanned to the end of the text for every
 * <testcase> that had no close tag: quadratic on an 8 MB body that POST /results/junit takes from any signed-in caller (200,000 open tags took 56 s). A self-closing
 * case has no body (the old regex let it swallow the next case's body); a case with no close tag after it is skipped, as before; once no close tag is left, no later
 * case searches for one.
 */
function testcasesOf(report) {
  const found = [];
  let at = 0,
    closeLeft = true;
  for (;;) {
    const open = report.indexOf('<testcase', at);
    if (open < 0) break;
    if (/\w/.test(report.charAt(open + 9))) {
      at = open + 9; /* <testcases>, <testcase_x>: not a case */
      continue;
    }
    const openEnd = report.indexOf('>', open);
    if (openEnd < 0) break;
    const head = report.slice(open + 9, openEnd);
    if (head.endsWith('/')) {
      found.push({ head: head.slice(0, -1), body: '' });
      at = openEnd + 1;
      continue;
    }
    const close = closeLeft ? report.indexOf('</testcase>', openEnd + 1) : -1;
    if (close < 0) {
      closeLeft = false;
      at = openEnd + 1;
      continue;
    }
    found.push({ head, body: report.slice(openEnd + 1, close) });
    at = close + 11;
  }
  return found;
}

/**
 * read(xml, opts) →{ results, unmatched }   one entry per <testcase>, NOT yet folded.
 *   opts.keyFrom   'bracket' (default: `[CTR-05] title`) · 'name' (the name IS the key: a guard's path)
 *                  · 'file' (the classname is the spec file; key = key_prefix + '/' + file)
 *   opts.keyPrefix for 'file': e.g. 'chitbridge-web/e2e/tests'
 *   opts.layerOf   (key) → layer or null; opts.layer the fallback; opts.runKind
 */
function read(xmlText, opts) {
  const options = opts || {};
  const keyFrom = options.keyFrom || 'bracket';
  const prefix = String(options.keyPrefix || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  if (keyFrom === 'file' && (!PREFIX_RE.test(prefix) || prefix.split('/').indexOf('..') >= 0)) {
    throw new Error('key_from "file" needs key_prefix, a repo path such as chitbridge-web/e2e/tests');
  }
  /* ⚠️ a regex, not an XML parser — JUnit is flat, and the unmatched list is what says so if it ever is not */
  const cases = testcasesOf(String(xmlText || ''));
  const results = [],
    unmatched = [];
  for (const c of cases) {
    const head = c.head,
      body = c.body;
    const name = unxml(attr(head, 'name'));
    let key;
    if (keyFrom === 'name') key = name.trim().slice(0, 120);
    else if (keyFrom === 'file') {
      const file = unxml(attr(head, 'classname')).replace(/\\/g, '/').replace(/^\.\//, '');
      key = file && file.split('/').indexOf('..') < 0 ? (prefix + '/' + file).slice(0, 120) : '';
    } else key = (name.match(/\[([A-Z]{2,6}-\d{1,3})\]/) || [])[1];
    if (!key) {
      unmatched.push(name);
      continue;
    }
    const failed = /<failure|<error/.test(body);
    const skipped = /<skipped/.test(body);
    const reason = unxml((body.match(/message="([^"]*)"/) || [])[1] || '');
    results.push({
      case_key: key,
      run_kind: options.runKind,
      layer: (options.layerOf && options.layerOf(key)) || options.layer,
      /* a path-named case groups by its first two directories — where the files already are */
      module_key: keyFrom === 'bracket' ? undefined : String(key).split('/').slice(0, 2).join('/').slice(0, 40),
      status: failed ? 'fail' : skipped ? 'skipped' : 'pass',
      note: failed ? reason.slice(0, 500) : null,
      evidence: name.slice(0, 200)
    });
  }
  return { results, unmatched };
}

/**
 * ⭐⭐ ONE RESULT PER (case, layer) — the ledger's own shape, made BEFORE the insert so nothing is dropped by it.
 *
 * Worst wins: fail › blocked › pass › skipped. A spec with five passes and one skip PASSED; a spec where one of
 * six failed FAILED. ⚠️ A single result passes through untouched — a person's tap keeps its own note.
 */
const RANK = { fail: 4, blocked: 3, pass: 2, skipped: 1 };
function fold(list) {
  const groups = new Map();
  (list || []).forEach((item) => {
    const k = String(item.case_key).trim() + '\u0000' + (item.layer || '');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  });
  const out = [];
  for (const rows of groups.values()) {
    if (rows.length === 1) {
      out.push(rows[0]);
      continue;
    }
    const worst = rows.reduce((total, item) => ((RANK[item.status] || 0) > (RANK[total.status] || 0) ? item : total));
    const countOfStatus = (s) => rows.filter((item) => item.status === s).length;
    const entries = rows.filter((item) => item.status === 'fail' || item.status === 'blocked');
    const tally =
      countOfStatus('pass') +
      ' of ' +
      rows.length +
      ' passed' +
      (countOfStatus('fail') ? ' · ' + countOfStatus('fail') + ' failed' : '') +
      (countOfStatus('blocked') ? ' · ' + countOfStatus('blocked') + ' blocked' : '') +
      (countOfStatus('skipped') ? ' · ' + countOfStatus('skipped') + ' skipped' : '');
    const detail = entries.map((item) => (item.evidence || '') + (item.note ? ': ' + item.note : '')).join(' | ');
    out.push(
      Object.assign({}, worst, {
        note: (tally + (detail ? ' — ' + detail : '')).slice(0, 500),
        evidence:
          (entries.length ? entries : rows)
            .map((item) => item.evidence)
            .filter(Boolean)
            .join(' | ')
            .slice(0, 200) || null
      })
    );
  }
  return out;
}

/**
 * ⭐ AND THE OTHER DIRECTION — WRITE ONE, so a runner of ours speaks the same report the board already reads.
 *
 * scripts/guards.cjs ran 150-odd files and said one number to a terminal; nothing reached the board, so the board
 * read 0 results while the gate went green on every push (2026-10-07). It writes this now and CI posts it with
 * key_from 'name' — the name IS the board's key (`chitbridge-api/tests/x.test.cjs`), the same key read() takes.
 *
 * write(suite, cases) → JUnit XML.  cases: [{ name, classname?, status: 'pass'|'fail'|'skipped', message?, output?, time? }]
 * ⚠️ The failure text goes in message="", because that is the part read() carries onto the board's note. Its lines
 * are joined with ' | ' — an attribute holds one line, and the board's note is one line too.
 */
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
const xmlEsc = (s) =>
  String(s == null ? '' : s)
    /* ⚠ control characters are not legal XML at all — a guard that prints an ANSI colour would break the report */
    .replace(CONTROL_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
function write(suite, cases) {
  const list = cases || [];
  const countOfStatus = (st) => list.filter((item) => item.status === st).length;
  const secs = list.reduce((total, item) => total + (Number(item.time) || 0), 0).toFixed(3);
  const counts = ' tests="' + list.length + '" failures="' + countOfStatus('fail') + '" skipped="' + countOfStatus('skipped') + '" errors="0" time="' + secs + '"';
  const body = list.map((item) => {
    const head =
      '<testcase name="' + xmlEsc(item.name) + '" classname="' + xmlEsc(item.classname || suite) + '" time="' + (Number(item.time) || 0).toFixed(3) + '"';
    if (item.status === 'fail') {
      const msg = String(item.message || 'failed')
        .split(/\r?\n/)
        .map((text) => text.trim())
        .filter(Boolean)
        .join(' | ')
        .slice(0, 480);
      return head + '><failure message="' + xmlEsc(msg) + '">' + xmlEsc(String(item.output || '').slice(0, 4000)) + '</failure></testcase>';
    }
    if (item.status === 'skipped') return head + '><skipped message="' + xmlEsc(item.message || '') + '"/></testcase>';
    /* ⚠️ NOT self-closing: read()'s first pattern takes `<testcase …/>` as an OPEN tag and runs on to the next
       case's </testcase>, so a pass written that way would carry its neighbour's failure. Playwright writes it open too. */
    return head + '></testcase>';
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<testsuites name="' + xmlEsc(suite) + '"' + counts + '>',
    '<testsuite name="' + xmlEsc(suite) + '"' + counts + '>'
  ]
    .concat(body, ['</testsuite>', '</testsuites>', ''])
    .join('\n');
}

module.exports = { read, fold, attr, write };
