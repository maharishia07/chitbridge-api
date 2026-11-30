// @guard
'use strict';
/**
 * tests/zip-store.test.cjs — pins lib/zip-store.js (the connector kit's dependency-free ZIP writer), read back by a hand-made reader:
 *   · crc32 of the known vector "123456789" is cbf43926 · a two-file zip has both names, sizes and CRCs in the central directory
 *   · a backslash in a name becomes a slash · a null or missing data is an empty file · text is UTF-8 · a Buffer is kept byte for byte
 *   · the end record counts the files and points at the central directory
 */
const assert = require('assert');
const path = require('path');
const { zip, crc32 } = require(path.join(__dirname, '..', 'lib', 'zip-store'));
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  PASS  ' + name); } catch (e) { fail++; console.error('  FAIL  ' + name + '\n        ' + (e && e.message)); } };

/** read the central directory and the stored bytes back: [{ name, crc, size, data }] */
function unzip(buf) {
  const end = buf.length - 22;
  assert.strictEqual(buf.readUInt32LE(end), 0x06054b50, 'end record signature');
  const count = buf.readUInt16LE(end + 10), cdSize = buf.readUInt32LE(end + 12), cdOff = buf.readUInt32LE(end + 16);
  assert.strictEqual(cdOff + cdSize, end, 'the central directory ends where the end record starts');
  const out = [];
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50, 'central header signature');
    const crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 24), nlen = buf.readUInt16LE(p + 28), lo = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    assert.strictEqual(buf.readUInt32LE(lo), 0x04034b50, 'local header signature');
    const ln = buf.readUInt16LE(lo + 26), le = buf.readUInt16LE(lo + 28), start = lo + 30 + ln + le;
    out.push({ name, crc, size, data: buf.slice(start, start + size) });
    p += 46 + nlen;
  }
  return out;
}

t('crc32 of 123456789 is cbf43926', () => assert.strictEqual(crc32(Buffer.from('123456789')).toString(16), 'cbf43926'));
t('crc32 of nothing is 0', () => assert.strictEqual(crc32(Buffer.alloc(0)), 0));
t('two files come back by name, size, crc and bytes', () => {
  const f = unzip(zip([{ name: 'kit/a.txt', data: 'hello' }, { name: 'kit/b.json', data: '{"k":1}' }]));
  assert.deepStrictEqual(f.map((x) => x.name), ['kit/a.txt', 'kit/b.json']);
  assert.strictEqual(f[0].data.toString(), 'hello');
  assert.strictEqual(f[1].crc, crc32(Buffer.from('{"k":1}')));
  assert.strictEqual(f[1].size, 7);
});
t('a backslash in a name becomes a slash', () => assert.strictEqual(unzip(zip([{ name: 'a\\b\\c.txt', data: 'x' }]))[0].name, 'a/b/c.txt'));
t('null and missing data are empty files', () => {
  const f = unzip(zip([{ name: 'n', data: null }, { name: 'u' }]));
  assert.deepStrictEqual(f.map((x) => x.size), [0, 0]);
});
t('text is UTF-8 and a Buffer is kept byte for byte', () => {
  const bytes = Buffer.from([0, 255, 1, 254]);
  const f = unzip(zip([{ name: 'u.txt', data: 'नमस्ते ₹' }, { name: 'raw.bin', data: bytes }]));
  assert.strictEqual(f[0].data.toString('utf8'), 'नमस्ते ₹');
  assert.ok(f[1].data.equals(bytes));
});
t('an empty list is just the end record', () => {
  const b = zip([]);
  assert.strictEqual(b.length, 22);
  assert.strictEqual(b.readUInt16LE(10), 0);
});
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
