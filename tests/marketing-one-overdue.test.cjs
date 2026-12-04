/**
 * marketing-one-overdue.test.cjs — MK-B (Athi 4 Dec 2026, docs #317): a customer with an overdue bill is left out of offer audiences by default.
 * THE PRINCIPLE: "overdue" is decided ONCE, by the books' dues (crm.markLate → party.dues.overdue, M149). Marketing code only READS that flag; it never ages a bill itself.
 * THE GUARD (fails without the enforcer): lib/crm-groups.js must read `dues.overdue` and give the OVERDUE code; no marketing file may carry a second overdue test
 * (a date compare, isLate, oldest_due, days_late, credit_days, due_date) — a second test would make Groups and Collections disagree on who is late.
 * Run: node tests/marketing-one-overdue.test.cjs   (no database)
 */
'use strict';
const fs = require('fs'), path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); process.exitCode = 1; } };
const MARKETING = ['lib/crm-groups.js', 'lib/marketing-results.js', 'lib/customer-groups.js', 'routes/marketing.js'];
const SECOND_TEST = /\b(isLate|oldest_due|customer_oldest_due|days_late|days_overdue|credit_days|due_date|billBands|lateByParty|overdue_days)\b/;
MARKETING.forEach((f) => ok(f + ' carries no second overdue test', !SECOND_TEST.test(read(f))));
const groups = read('lib/crm-groups.js');
ok('crm-groups reads the one flag (dues.overdue)', /dues\.overdue/.test(groups));
ok('crm-groups gives the OVERDUE code', /code:\s*'OVERDUE'/.test(groups));
const Crm = fs.readFileSync(path.join(__dirname, '..', 'lib/crm.js'), 'utf8');
ok('the one flag is still set in crm.markLate from the books due day', /item\.dues\.overdue\s*=/.test(Crm));
const G = require('../lib/crm-groups.js');
const may = { contact_prefs: { may: { whatsapp: { marketing: { may: true, code: 'OK', why: '' } } } } };
const late = Object.assign({ dues: { overdue: true } }, may), notLate = Object.assign({ dues: { overdue: false } }, may);
const r = G.reach([late, notLate, may], 'whatsapp', 'marketing');
ok('reach: the overdue member is not reached (OVERDUE:1), the others are', r.may === 2 && r.not === 1 && r.refused_by.length === 1 && r.refused_by[0].code === 'OVERDUE');
ok('reach with the opt-in: everyone', G.reach([late, notLate, may], 'whatsapp', 'marketing', true).may === 3);
const said = { contact_prefs: { may: { whatsapp: { marketing: { may: false, code: 'SAID_NO', why: 'no' } } } }, dues: { overdue: true } };
ok('consent first: an overdue customer who said no is SAID_NO, with or without the opt-in', G.reach([said], 'whatsapp', 'marketing').refused_by[0].code === 'SAID_NO' && G.reach([said], 'whatsapp', 'marketing', true).refused_by[0].code === 'SAID_NO');
console.log('\n' + pass + ' passed' + (fail ? ' · ' + fail + ' FAILED' : ''));
