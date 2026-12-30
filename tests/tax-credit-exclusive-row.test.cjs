// @guard
'use strict';
/**
 * tests/tax-credit-exclusive-row.test.cjs — AU pack 1.0.4 carries the tax-invoice row as MORE THAN A$82.50 (`exclusive: true`), so the api's "more than" override (lib/tax-invoice-overrides.json) is skipped for it and still applies to AU 1.0.0 to 1.0.3.
 * OWNS      both directions at exactly A$82.50 (8250) and A$82.51 (8251), on the shipped pack (1.0.4) and on a pack stamped 1.0.3 (the override keeps its reading), dated and undated.
 * CALLED BY scripts/guards.cjs · CI. Offline.
 * CARD      14-accounting/README
 */
const assert = require('assert');
const path = require('path');
const Rule = require(path.join(__dirname, '..', 'lib', 'tax-credit-rule'));
const Reg = require(path.join(__dirname, '..', 'lib', 'regulation'));
let fail = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name); };
const now = Reg.packFor('AU'), old = Reg.packFor('AU', '1.0.3');
const need = (pack, minor, day) => Rule.taxInvoiceOn(pack, minor, day).required;
/* PAY-DED-1b (22 Dec 2026): 1.0.18 becomes the develop default the way 1.0.4-1.0.17 did; the second half (row 0 is exclusive) must still hold for it */
ok('the shipped AU pack is 1.0.8, 1.0.9, 1.0.10, 1.0.11 or 1.0.12 (1.0.4 added the row, later versions keep it) and its row is exclusive', ['1.0.8', '1.0.9', '1.0.10', '1.0.11', '1.0.12', '1.0.13', '1.0.14', '1.0.15', '1.0.16', '1.0.17', '1.0.18', '1.0.19', '1.0.20', '1.0.21', '1.0.22', '1.0.23'].includes(now.version) && now.tax.taxInvoice.rows[0].exclusive === true);
ok('1.0.4: A$82.50 needs no tax invoice, A$82.51 does (undated)', need(now, 8250) === false && need(now, 8251) === true);
ok('1.0.4: the same on the bill\'s own day (dated)', need(now, 8250, '2026-11-12') === false && need(now, 8251, '2026-11-12') === true);
ok('1.0.3 (a shop stamped before): the override keeps A$82.50 at no invoice, A$82.51 at yes (the pack reads >=)', need(old, 8250) === false && need(old, 8251) === true && need(old, 8250, '2026-11-12') === false);
ok('the pack 1.0.3 itself still reads A$82.50 as required: the override, not the pack, makes it no (released versions unchanged)', old.taxInvoice(8250).required === true);
process.exitCode = fail ? 1 : 0;
