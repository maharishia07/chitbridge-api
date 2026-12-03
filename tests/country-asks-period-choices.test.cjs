// @guard
'use strict';
/**
 * tests/country-asks-period-choices.test.cjs — W-43 (Walk 2 Dec 2026): the "Return period" question is the pack's own returns.periodChoices, read as data.
 * NZ once showed two options both "Every three months, from Jan" (the reader guessed the AE stagger shape). Over EVERY pack: the options are the pack's
 * choices (same values, same labels), all labels distinct, and a pack with a stagger table asks the question. AE keeps the words it showed before.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../lib/country-asks');
const regulation = require('../lib/regulation');

const periodOf = (pack) => A.asksOf(pack).find((q) => q.key === 'period');

test('every pack: the period options are its periodChoices, labels distinct; a stagger table means the question is asked', () => {
  for (const pack of regulation.list()) {
    const returns = pack.returns || {};
    const ask = periodOf(pack);
    if (returns.staggers || returns.periodChoices) assert.ok(ask, pack.id + ': a pack with a stagger table asks the return period');
    if (!ask) continue;
    if (returns.periodChoices) assert.deepEqual(ask.options, returns.periodChoices.map((c) => ({ value: String(c.value), label: c.label })), pack.id);
    assert.equal(new Set(ask.options.map((o) => o.label)).size, ask.options.length, pack.id + ': labels distinct: ' + ask.options.map((o) => o.label).join(' | '));
  }
});
test('NZ: Every month · Every two months (A) · Every two months (B) · Every six months; AE: the words it always had; AU offers its frequencies', () => {
  const nz = periodOf(regulation.packFor('NZ')).options;
  assert.deepEqual(nz.map((o) => o.value), ['monthly', '2-monthly-A', '2-monthly-B', '6-monthly']);
  assert.deepEqual(nz.map((o) => o.label.split(' (')[0]), ['Every month', 'Every two months', 'Every two months', 'Every six months']);
  assert.ok(nz[1].label.includes('Jan, Mar') && nz[2].label.includes('Feb, Apr'));
  assert.deepEqual(periodOf(regulation.packFor('AE')).options, [
    { value: '1', label: 'Every three months, from Feb (tax year ends January)' },
    { value: '2', label: 'Every three months, from Mar (tax year ends February)' },
    { value: '3', label: 'Every three months, from Apr (tax year ends March)' },
    { value: '4', label: 'Every month' }
  ]);
  assert.deepEqual(periodOf(regulation.packFor('AU')).options.map((o) => o.value), ['quarterly', 'monthly']); /* W-06: AU has no periodChoices yet; it offers its frequencies */
});
