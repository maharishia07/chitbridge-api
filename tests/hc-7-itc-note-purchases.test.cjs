// @guard
/**
 * tests/hc-7-itc-note-purchases.test.cjs — HC-7: no words on the GST return screens say a purchase typed into the books is missing from the input tax; since api #1827 it is added.
 * OWNS      the two notes (lib/tax-lines.js GSTR-3B note, lib/parallel-run.js "Ours" note) name the typed purchase as counted, and neither says "off the rail ... not in it / not here"
 * CALLED BY npm test (pure node, source read)   FLOW  lib source -> the note strings
 * CARD      15-tax/returns
 */
'use strict';
const fs = require('fs'), path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8');
let pass = 0, fail = 0;
const t = (label, ok) => { ok ? pass++ : fail++; console.log('  ' + (ok ? 'ok  ' : 'FAIL') + '  ' + label); };
const lines = read('tax-lines.js'), parallel = read('parallel-run.js');
const noteOf = (src, key) => { const at = src.indexOf(key); return at < 0 ? '' : src.slice(at, src.indexOf("'", at + key.length)); };

const ours = noteOf(parallel, "note: 'Ours is read from the frozen invoices on the rail");
t('parallel run: the "Ours" note exists', ours.length > 0);
t('parallel run: it says a purchase typed into the books is added, not that it is missing', /typed into the books is added/.test(ours) && !/not in it/.test(ours));
const gstr3b = noteOf(lines, "note: 'Built by the same engine as GSTR-1");
t('tax lines: the GSTR-3B note says typed purchases are added from the books', /purchases typed into the books is added/.test(gstr3b));
t('neither file carries a sentence saying an off-rail purchase is not counted', !/off the rail is not in it|off-rail purchases are not/i.test(lines + parallel));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
