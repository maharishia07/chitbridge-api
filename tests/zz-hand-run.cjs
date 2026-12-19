'use strict';
/* the hand-computed two-currency run for the 9zz25 PR (deleted before the PR is final: a business run on SIT, not a stored test) */
const U = require('../lib/work-unbilled'), money = require('../lib/money');
const minorOf = (v, c) => (v == null ? null : money.toMinor(Number(v), c));
const o = (id, currency, value) => ({ r: { chit_id: id, currency, value } });
const r = U.sumUnbilled([o('1', 'AUD', 100), o('2', 'AUD', 50), o('3', 'NZD', 80), o('4', null, 20)], minorOf);
console.log(JSON.stringify(r));
const ok = r.n === 4 && r.minor === null && r.currency === null && r.no_currency === 1 && r.by_currency[0].currency === 'AUD' && r.by_currency[0].minor === 15000 && r.by_currency[1].minor === 8000 && r.not_comparable.count === 1;
console.log(ok ? 'HAND RUN OK: AUD 150.00 (15000), NZD 80.00 (8000), scalar null, order 4 listed apart' : 'HAND RUN FAIL');
