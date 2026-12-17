'use strict';
/**
 * lib/books-kept-reads.js — READS A READ-ONLY CALLER KEEPS FOR ITS OWN TRANSACTION (returns-speed-1217; first made for the cash view in books-credit-waits).
 * OWNER     cb-speed
 * RISK      money (a stale read is a wrong figure)
 * OWNS      withKeptReads(handle, work) · of(handle) (the Map while `work` runs, else undefined) · memo(handle, key, read) (the read once while kept, every time otherwise)
 * CALLED BY lib/books-credit-waits.js (linesUpTo · re-exports withKeptReads) · lib/books-store.js (periodFigures) · lib/books-period.js (taxReturn)
 * FLOW      a caller that only READS says so → its reads are kept under their key → the keeping ends with `work`
 * CARD      14-accounting/README
 * ⚠️ WHAT INVALIDATES IT: the end of `work` (the Map is dropped in `finally`), and nothing else. Only a read-only caller may open it: a read after a write in the same handle must see the write, so a caller that posts, closes or locks never calls this.
 */
const KEPT = new WeakMap();
/** the Map of kept reads of a handle whose caller said so; a handle with none keeps nothing */
const of = (handle) => KEPT.get(handle);
/** run `work` while `handle` keeps its reads; the keeping ends with `work` */
async function withKeptReads(handle, work) {
  KEPT.set(handle, new Map());
  try {
    return await work();
  } finally {
    KEPT.delete(handle);
  }
}
/** the read under `key` once while the handle keeps reads (the kept answer is the one returned again); a handle that keeps nothing reads every time */
async function memo(handle, key, read) {
  const reads = KEPT.get(handle);
  if (!reads) return read();
  if (!reads.has(key)) reads.set(key, read());
  return reads.get(key);
}
module.exports = { of, withKeptReads, memo };
