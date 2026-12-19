// @guard
/**
 * marketing-one-overdue.test.cjs — MK-B (the owner 4 Dec 2026, docs #317): a customer with an overdue bill is left out of offer audiences by default.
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
const SECOND_TEST = /\b(isLate|oldest_due|customer_oldest_due|days_late|credit_days|due_date|billBands|lateByParty)\b/;
MARKETING.forEach((f) => ok(f + ' carries no second overdue test', !SECOND_TEST.test(read(f))));
const groups = read('lib/crm-groups.js');
ok('crm-groups does no date arithmetic of its own (the days come from crm.markLate)', !/\bDate\b/.test(groups));
ok('crm-groups reads the one flag (dues.overdue)', /dues\.overdue/.test(groups));
ok('crm-groups gives the OVERDUE code', /code:\s*'OVERDUE'/.test(groups));
const Crm = fs.readFileSync(path.join(__dirname, '..', 'lib/crm.js'), 'utf8');
ok('the one flag is still set in crm.markLate from the books due day', /item\.dues\.overdue\s*=/.test(Crm));
const G = require('../lib/crm-groups.js');
const may = { party_id: 'A', display_name: 'A', phone: '1', contact_prefs: { may: { whatsapp: { marketing: { may: true, code: 'OK', why: '' } } } } };
const mk = (id, dues, extra) => Object.assign({}, may, { party_id: id, display_name: id, dues }, extra);
const late = mk('L', { overdue: true, owes_us_minor: 5000, overdue_days: 12 }), notLate = mk('N', { overdue: false }), noDues = mk('D', undefined);
const r = G.reach([late, notLate, noDues], 'whatsapp', 'marketing');
ok('reach: the overdue member is not reached (OVERDUE:1), the others are', r.may === 2 && r.not === 1 && r.refused_by.length === 1 && r.refused_by[0].code === 'OVERDUE');
const none = G.splitByConsent([late, notLate], 'whatsapp', 'marketing', new Set());
ok('unchosen overdue: skipped with code OVERDUE, listed with amount, days and chosen false', none.may.length === 1 && none.refused[0].code === 'OVERDUE' && none.overdue.length === 1 && none.overdue[0].owes_minor === 5000 && none.overdue[0].late_days === 12 && none.overdue[0].chosen === false);
const picked = G.splitByConsent([late, notLate], 'whatsapp', 'marketing', new Set(['L']));
ok('chosen overdue: sent (may), still listed with chosen true', picked.may.length === 2 && picked.refused.length === 0 && picked.overdue[0].chosen === true);
const said = mk('S', { overdue: true, owes_us_minor: 100, overdue_days: 3 }, { contact_prefs: { may: { whatsapp: { marketing: { may: false, code: 'SAID_NO', why: 'no' } } } } });
const s2 = G.splitByConsent([said], 'whatsapp', 'marketing', new Set(['S']));
ok('consent first: an unconsented overdue customer is refused SAID_NO even if chosen, and is not offered as a choice', s2.may.length === 0 && s2.refused[0].code === 'SAID_NO' && s2.overdue.length === 0);
const stale = G.splitByConsent([notLate], 'whatsapp', 'marketing', new Set(['N']));
ok('a chosen id that is no longer overdue is just a normal member', stale.may.length === 1 && stale.overdue.length === 0);
console.log('\n' + pass + ' passed' + (fail ? ' · ' + fail + ' FAILED' : ''));
