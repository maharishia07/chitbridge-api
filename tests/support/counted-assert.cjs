/**
 * tests/support/counted-assert.cjs - node:assert that prints one "ok" line for each check that held, so the guards runner can count what a unit file proved (scripts/guards-run.cjs countChecks).
 */
'use strict';
const assert = require('node:assert');

let checks = 0;
const held = (value) => {
  checks += 1;
  console.log('  ok   check ' + checks);
  return value;
};
/** run one assertion, then say it held; an assertion that returns a promise is said when it settles well */
const counted = (check) => (...args) => {
  const result = check(...args);
  return result && typeof result.then === 'function' ? result.then(held) : held(result);
};

module.exports = new Proxy(assert, {
  get: (target, name) => (typeof target[name] === 'function' ? counted(target[name]) : target[name]),
  apply: (target, self, args) => counted(target)(...args)
});
