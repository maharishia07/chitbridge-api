/**
 * tests/lib/books-golden.cjs — the golden replay of tests/api-problem-books.test.cjs: what each scenario answered and sent to the database, as digests
 *
 * OWNS      the statement trace of the scenario in flight, the digests (status, bytes, SQL text and parameters, statement count) and their replay against
 *           tests/fixtures/books-routes-golden.json, recorded from the unsplit routes/books.js (readability split, 18 Dec 2026)
 * CALLED BY tests/api-problem-books.test.cjs
 * FLOW      the stand-in db pushes each statement → begin() clears per scenario → fieldsOf() digests it → --golden-write records · the default run replays
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GOLDEN_FILE = path.join(__dirname, '..', 'fixtures', 'books-routes-golden.json');
const trace = [];

/** a scenario starts: forget the statements of the one before */
const begin = () => { trace.length = 0; };
/** the digests one scenario adds to its recording: the statements (text and parameters) and how many */
const fieldsOf = (steady) => ({ statements: trace.length, sql: crypto.createHash('sha256').update(steady(JSON.stringify(trace))).digest('hex') });
const digestsOf = (recording) => Object.fromEntries(Object.keys(recording).sort().map((key) => [key, [recording[key].status, recording[key].sha, recording[key].sql, recording[key].statements]]));

/** --golden-write records the digests (true = the run is over); a plain run replays them through `check` */
function handle(argv, recording, check) {
  if (argv.includes('--golden-write')) {
    fs.mkdirSync(path.dirname(GOLDEN_FILE), { recursive: true });
    fs.writeFileSync(GOLDEN_FILE, JSON.stringify(digestsOf(recording), null, 1) + '\n');
    console.log('golden: ' + Object.keys(recording).length + ' answers written to ' + GOLDEN_FILE);
    return true;
  }
  if (!fs.existsSync(GOLDEN_FILE)) return false;
  const golden = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
  const now = digestsOf(recording);
  const moved = Object.keys(golden).filter((key) => JSON.stringify(golden[key]) !== JSON.stringify(now[key]));
  const named = moved.slice(0, 12).map((key) => key + ' [' + ['status', 'bytes', 'sql', 'statements'].filter((_, at) => golden[key][at] !== now[key][at]).join('+') + ']').join(' · ');
  check('golden replay: ' + Object.keys(golden).length + ' answers and their SQL statements are byte for byte what the unsplit routes gave' + (moved.length ? ' (moved: ' + named + ')' : ''), moved.length === 0, moved.slice(0, 12));
  return false;
}
module.exports = { trace, begin, fieldsOf, handle };
