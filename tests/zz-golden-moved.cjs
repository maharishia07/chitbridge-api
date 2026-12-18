'use strict';
/* TEMPORARY (FW-09): print the golden digests of the scenarios this change moves, one value per line */
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, 'fixtures', 'books-routes-golden.json');
const before = JSON.parse(fs.readFileSync(FILE, 'utf8'));
process.argv.push('--golden-write');
const realExit = process.exit;
process.exit = () => {
  const after = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const moved = Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
  const extra = Object.keys(before).filter((k) => !(k in after));
  console.log('MOVEDCOUNT ' + moved.length + ' GONE ' + extra.length + ' ' + extra.join(' | '));
  moved.forEach((k) => { console.log('KEY ' + k); console.log('VAL ' + JSON.stringify(after[k])); });
  fs.writeFileSync(FILE, JSON.stringify(before, null, 1) + '\n');
  realExit(1);
};
require('./api-problem-books.test.cjs');
