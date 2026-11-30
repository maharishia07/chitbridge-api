'use strict';
/**
 * forms-today-shop-day.test.cjs — a form's `today` fill is the SHOP's day (shop-clock.today over the shop's zone), never the server's UTC day.
 * Hand-computed: 2026-03-31T19:00:00Z = 2026-04-01 00:30 IST (Asia/Kolkata UTC+5:30, no DST) -> the form is dated 2026-04-01 (UTC would say 03-31).
 *   2026-03-31T19:00:00Z in Sydney (AEDT UTC+11 until 2026-04-05) = 2026-04-01 06:00 -> 2026-04-01.  2026-03-31T09:00:00Z in Kolkata = 14:30 same day (control).
 * Offline: no DB, no network. The clock is injected with shop-clock.set (the way the repo's shop-day tests do).
 */
process.env.SHOP_CLOCK_ALLOW = '1';
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
const CLOCK = require(path.join(API, 'lib', 'shop-clock'));
const FORMS = require(path.join(API, 'lib', 'forms'));
let fail = 0;
const eq = (name, got, want) => { if (got === want) console.log('  ok   ' + name); else { fail++; console.log('  FAIL ' + name + '  got ' + got + '  want ' + want); } };
const day = (moment, zone) => { CLOCK.set(moment); return FORMS.deriveValue('today', { shop: { zone } }); };
eq('Kolkata shop at 00:30 IST on 1 Apr (19:00Z on 31 Mar) is dated 2026-04-01', day('2026-03-31T19:00:00Z', 'Asia/Kolkata'), '2026-04-01');
eq('the same via the shop country (IN)', day('2026-03-31T19:00:00Z', 'IN'), '2026-04-01');
eq('Sydney shop at 06:00 on 1 Apr is dated 2026-04-01', day('2026-03-31T19:00:00Z', 'Australia/Sydney'), '2026-04-01');
eq('control: Kolkata 14:30 same day', day('2026-03-31T09:00:00Z', 'Asia/Kolkata'), '2026-03-31');
/* the zone must reach the fill: shopOf sets it from the shop's country, the one source resolveForm already reads */
eq('shopOf carries the shop zone', /zone: country \|\| undefined/.test(fs.readFileSync(path.join(API, 'lib', 'forms.js'), 'utf8')), true);
CLOCK.reset();
process.exitCode = fail ? 1 : 0;
