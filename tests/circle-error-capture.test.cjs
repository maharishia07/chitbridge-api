#!/usr/bin/env node
// @guard
// @type: unit
/**
 * circle-error-capture.test.cjs — the auditor circle's error capture cannot slip (the owner, 6 Dec 2026).
 *
 * OWNS      the pin: every circle route answers through problem() under a registered code (100%), no empty catch sits in a circle route file, and the routes whose
 *           code set the trace cannot read ([]) are no more than the ceiling below — lower it when one is fixed, never raise it.
 * CALLED BY scripts/guards.cjs · CI. No database, no network.
 * FLOW      docs/api-register.json ──▶ tools/circle-error-capture.cjs measure() ──▶ asserts
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const { measure } = require('../tools/circle-error-capture.cjs');

/** routes whose code set neither the register nor the trace can read (the CRM and books mappers are read by the trace since 6 Dec 2026): 100%, never raised */
const UNKNOWN_CEILING = 0;

const capture = measure();
assert.ok(capture.routes >= 130, 'the circle is read from the register: ' + capture.routes + ' routes');
assert.strictEqual(capture.shape, capture.routes, 'every circle route answers a refusal through problem(): ' + capture.routes + ' routes, ' + capture.shape + ' do');
assert.strictEqual(capture.registered, capture.routes, 'every circle route raises registered codes only');
assert.strictEqual(capture.emptyCatches, 0, 'no empty catch in a circle route file');
assert.ok(capture.unknown.length <= UNKNOWN_CEILING, 'circle routes with an unknown code set: ' + capture.unknown.length + ' (ceiling ' + UNKNOWN_CEILING + '): ' + capture.unknown.join(', '));
console.log('circle error capture: ' + capture.routes + ' routes, shape 100%, registered 100%, code set known ' + capture.known + '/' + capture.routes + ' · 4 checks');
