'use strict';
/* money-hooks-1218: replay every test that calls books-hooks classify under the recorder, print one short hash per test file and a total.
   Run it on the old code and on the new code: the hashes must be equal (a changed one names the test whose posted event differs). Run it on a SIT box, never the laptop. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawnSync } = require('child_process');
const dir = path.join(__dirname, '..');
const files = fs.readdirSync(dir).filter((name) => /\.test\.cjs$/.test(name) && /\.classify\(|modesOf\(/.test(fs.readFileSync(path.join(dir, name), 'utf8'))).sort();
const tmp = path.join(require('os').tmpdir(), 'classify-rec-' + process.pid);
let all = '', calls = 0;
for (const name of files) {
  fs.writeFileSync(tmp, '');
  const run = spawnSync(process.execPath, ['-r', path.join(__dirname, 'classify-recorder.cjs'), path.join(dir, name)], { env: Object.assign({}, process.env, { CLASSIFY_RECORD: tmp }), encoding: 'utf8', timeout: 240000, windowsHide: true });
  const text = fs.readFileSync(tmp, 'utf8').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'ISO').replace(/\b\d{13}\b/g, 'EPOCH'); /* ids and clocks differ between runs, money does not */
  const count = text ? text.split('\n').length - 1 : 0;
  calls += count; all += text;
  if (process.env.CLASSIFY_SHOW && name.indexOf(process.env.CLASSIFY_SHOW) === 0) console.log(text.slice(0, 6000));
  console.log(crypto.createHash('sha256').update(text).digest('hex').slice(0, 10), String(count).padStart(4), 'exit', run.status, name);
}
fs.rmSync(tmp, { force: true });
console.log('TOTAL', crypto.createHash('sha256').update(all).digest('hex').slice(0, 16), 'calls', calls, 'files', files.length);
process.exitCode = 1; /* a report, not a check: a non-zero exit is what makes tools/sit-api-tests.sh print the table */
