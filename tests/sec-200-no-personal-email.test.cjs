// @guard
// @type: contract
/**
 * tests/sec-200-no-personal-email.test.cjs - SEC-200: no personal mailbox in tracked files. Test seats are @test.chitbridge, examples example.com.
 * Fails when a tracked file holds (a) the owner's personal identity or (b) any address on a personal-mail domain that is not in ALLOWED_EXAMPLES.
 * ALLOWED_EXAMPLES is the list of made-up example addresses already in design/fixture data; it may only shrink, never grow.
 * Run: node tests/sec-200-no-personal-email.test.cjs
 */
'use strict';
const cp = require('child_process'), path = require('path');
const root = path.join(__dirname, '..');
const SELF = 'tests/sec-200-no-personal-email.test.cjs';
const NAME_OK = ['LICENSE', SELF]; /* the licence holder's name is not a mailbox */
const ALLOWED_EXAMPLES = new Set([
  'm@gmail.test', 'meena@gmail.test', 'personal@outlook.test', 'meena.s@outlook.com', 'r.kumar@gmail.com', 'ravi@gmail.com',
  'someone@gmail.com', 'xyz@gmail.com', 'xyz@yahoo.com',
]);
const DOMAINS = 'gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|aol|proton|protonmail|rediffmail|zoho|gmx|yandex';
const ADDR = '[A-Za-z0-9._%+=-]+@(' + DOMAINS + ')[.][A-Za-z]+([.][A-Za-z]+)?';
/* git grep exits 1 when nothing matches: that is the good answer here */
function gitGrep(args) {
  try { return cp.execFileSync('git', ['grep', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true }).split(/\r?\n/).filter(Boolean); }
  catch (e) { if (e.status === 1) return []; throw e; }
}
const bad = [];
for (const f of gitGrep(['-l', '-i', '-E', 'athi[.]narayanan|narayanan[.]74']).filter((x) => !NAME_OK.includes(x))) bad.push(f + ': personal identity');
for (const m of gitGrep(['-h', '-i', '-o', '-E', ADDR, '--', '.', ':!' + SELF])) {
  if (!ALLOWED_EXAMPLES.has(m.toLowerCase())) bad.push('address on a personal-mail domain: ' + m.replace(/^.{3}/, '***'));
}
if (bad.length) { console.log('FAIL SEC-200:\n  ' + [...new Set(bad)].join('\n  ')); process.exitCode = 1; } else
console.log('sec-200: ok, 2 checks (no personal identity; only the ' + ALLOWED_EXAMPLES.size + ' allow-listed example addresses on personal-mail domains)');
