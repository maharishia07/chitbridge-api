'use strict';
/* preload for tests/support/replay-classify.cjs: wraps books-hooks classify and modesOf so every call a test makes is recorded as one line (input + output or error), to compare two code versions byte for byte (money-hooks-1218) */
const Module = require('module');
const fs = require('fs');
const out = process.env.CLASSIFY_RECORD;
const seen = new WeakSet();
const safe = (key, value) => (typeof value === 'function' ? '[fn]' : typeof value === 'bigint' ? String(value) : value && typeof value === 'object' ? (seen.has(value) ? '[circ]' : (seen.add(value), value)) : value);
const line = (name, args, run) => {
  let result;
  try { result = { ok: run() }; } catch (error) { result = { err: String(error && (error.code || error.message)) }; }
  const text = (value) => { try { return JSON.stringify(value, safe); } catch (e) { return '[unprintable]'; } };
  if (out) fs.appendFileSync(out, name + ' ' + text(args) + ' => ' + text(result) + '\n');
  return result;
};
const load = Module._load;
Module._load = function (request, parent, isMain) {
  const exported = load.apply(this, arguments);
  if (exported && typeof exported.classify === 'function' && !exported.__recorded && /books-hooks/.test(String(request)) && exported.modesOf) {
    exported.__recorded = true;
    ['classify', 'modesOf'].forEach((name) => {
      const real = exported[name];
      exported[name] = function (...args) {
        const result = line(name, args, () => real.apply(this, args));
        if (result.err !== undefined) return real.apply(this, args);
        return result.ok;
      };
    });
  }
  return exported;
};
