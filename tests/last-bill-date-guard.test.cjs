/* P-C guard (CIR-R8-15): a "last bill" / "last paid" date reads the DOCUMENT date (doc_date), never the day the row was recorded (created_at).
 * Fails on any aggregate max(created_at) over party_item in lib/ or routes/, and on the CRM record's ledger-bill reader losing doc_date. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
function walk(dir, out) { for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (fs.statSync(p).isDirectory()) walk(p, out); else if (/\.js$/.test(f)) out.push(p); } return out; }
const files = walk(path.join(root, 'lib'), []).concat(walk(path.join(root, 'routes'), []));
const bad = [];
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  text.split(/\r?\n/).forEach((line, i) => { if (/max\s*\(\s*(\w+\.)?created_at\s*\)/i.test(line) && /party_item/i.test(line)) bad.push(path.relative(root, f) + ':' + (i + 1)); });
}
assert.deepStrictEqual(bad, [], 'a last-bill date read from created_at (the recording day), use doc_date: ' + bad.join(', '));
const crm = fs.readFileSync(path.join(root, 'lib', 'crm-bills.js'), 'utf8'); /* the record's ledger-bill reader (moved out of routes/crm.js with CRM-34's follow-up) */
assert.ok(/max\(COALESCE\(doc_date, created_at::date\)\)[^`]*party_item/.test(crm), 'billsInLedger must read the newest doc_date');
console.log('last-bill-date-guard: ' + files.length + ' files scanned');
console.log('2 checks');
