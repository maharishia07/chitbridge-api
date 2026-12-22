// @guard
'use strict';
/**
 * tests/books-refund-link-form16-pdf-1222.test.cjs — T1: two api modules that no passing run ever executed, now REQUIRED and CALLED (22 Dec 2026, cov-api-circle-1222)
 * OWNS      lib/books-refund-link.js (the keep and read of a refund's named bill, with a stub of the books store) and scripts/lib-make-form16-pdf.js (the sample Form 16 PDF, parsed back by its own xref).
 * CALLED BY scripts/guards.cjs (the // @guard marker above) · the api CI run; the coverage recorder credits the tested column for a module a passing run executed.
 * RULE      no database, no network, no clock: every expected value is a literal worked by hand (the PDF layout from the PDF 1.4 rules: header, five objects, xref of 6 entries, trailer), never what the module printed.
 * MUTANT    (proved on a booked box) FIELD renamed · TABLES gate removed · read's default table changed · esc of "(" removed · xref offset shifted: each turns one case red.
 * CARD      16-finance/month-and-year-end
 */
const path = require('path');
const assert = require('assert');
const ROOT = path.join(__dirname, '..');
const link = require(path.join(ROOT, 'lib', 'books-refund-link.js'));
const pdf = require(path.join(ROOT, 'scripts', 'lib-make-form16-pdf.js'));
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('   ok   ' + name); };

(async () => {
  await ok('books-refund-link: the field and the two kinds of refund are fixed words', async () => {
    assert.strictEqual(link.FIELD, 'against_bill');
    assert.deepStrictEqual(link.TABLES.slice(), ['purchase_return', 'bank_sales_return']);
    assert.ok(Object.isFrozen(link.TABLES), 'the list of kinds cannot be edited at run time');
  });

  await ok('books-refund-link: keep writes ONE change-log row, row id as text, old nothing, new the bill', async () => {
    const seen = [];
    const S = { logChange: async (db, entity, row) => { seen.push([db, entity, row]); } };
    await link.keep(S, 'DB', 'ent-7', { table: 'purchase_return', row_id: 4412, against: 'INV-9', by: 'user-3' });
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0][0], 'DB');
    assert.strictEqual(seen[0][1], 'ent-7');
    assert.deepStrictEqual(seen[0][2], { by: 'user-3', table_name: 'purchase_return', row_id: '4412', field: 'against_bill', old: null, new: 'INV-9' });
  });

  await ok('books-refund-link: a customer refund of a sale keeps its link under its own table', async () => {
    const seen = [];
    const S = { logChange: async (db, entity, row) => { seen.push(row); } };
    await link.keep(S, 'DB', 'ent-7', { table: 'bank_sales_return', row_id: 'r1', against: 77, by: 'u' });
    assert.strictEqual(seen[0].table_name, 'bank_sales_return');
    assert.strictEqual(seen[0].new, '77', 'the bill is kept as text');
  });

  await ok('books-refund-link: any other kind of refund is refused and writes nothing', async () => {
    let writes = 0;
    const S = { logChange: async () => { writes++; } };
    await assert.rejects(() => link.keep(S, 'DB', 'e', { table: 'journal_entry', row_id: 1, against: 'x', by: 'u' }), /journal_entry is not a kind of refund that keeps a link/);
    assert.strictEqual(writes, 0);
  });

  await ok('books-refund-link: read asks the store for the refunds of ONE kind, a supplier return when none is named, and hands the answer back as it is', async () => {
    const asked = [];
    const answer = new Map([['p1', 'BILL-1']]);
    const S = { returnLinks: async (db, entity, refs, table) => { asked.push([db, entity, refs, table]); return answer; } };
    const first = await link.read(S, 'DB', 'ent-7', ['p1', 'p2']);
    assert.strictEqual(first, answer);
    assert.deepStrictEqual(asked[0], ['DB', 'ent-7', ['p1', 'p2'], 'purchase_return']);
    await link.read(S, 'DB', 'ent-7', ['p3'], 'bank_sales_return');
    assert.strictEqual(asked[1][3], 'bank_sales_return');
  });

  /* the sample Form 16 PDF: built from the PDF 1.4 layout, read back by its own xref */
  const text = (buf) => buf.toString('latin1');
  await ok('form16 pdf: two lines with brackets and a backslash are escaped inside one text string each', async () => {
    const out = pdf.makeForm16Pdf(['A (b)', 'C\\d']);
    assert.ok(Buffer.isBuffer(out));
    const s = text(out);
    assert.ok(s.startsWith('%PDF-1.4\n'));
    assert.ok(s.endsWith('%%EOF\n'));
    assert.ok(s.includes('(A \\(b\\)) Tj\nT*\n'), 'brackets are escaped with a backslash');
    assert.ok(s.includes('(C\\\\d) Tj\nT*\n'), 'a backslash is doubled');
    assert.ok(s.includes('BT\n/F1 9 Tf\n1 0 0 1 40 780 Tm\n12 TL\n'), 'the text block opens on the first line position');
    assert.ok(s.includes('ET\nendstream'), 'the text block closes before the stream ends');
  });

  await ok('form16 pdf: five objects, an xref of 6 entries, and every offset points at its own object', async () => {
    const s = text(pdf.makeForm16Pdf(['x']));
    const start = Number(s.match(/startxref\n(\d+)\n%%EOF/)[1]);
    assert.ok(s.slice(start).startsWith('xref\n0 6\n0000000000 65535 f \n'), 'startxref points at the xref table');
    const entries = s.slice(start).split('\n').slice(3, 8);
    assert.strictEqual(entries.length, 5);
    entries.forEach((entry, at) => {
      assert.ok(/^\d{10} 00000 n $/.test(entry), 'entry ' + (at + 1) + ' has the fixed 20-byte shape');
      assert.ok(s.slice(Number(entry.slice(0, 10))).startsWith((at + 1) + ' 0 obj\n'), 'offset of object ' + (at + 1));
    });
    assert.ok(s.includes('trailer\n<< /Size 6 /Root 1 0 R >>'));
  });

  await ok('form16 pdf: the stream length is the byte length of its content (a text of 3 lines is 69 bytes)', async () => {
    const s = text(pdf.makeForm16Pdf(['a', 'b', 'c']));
    const length = Number(s.match(/<< \/Length (\d+) >>\nstream\n/)[1]);
    const content = s.split('\nstream\n')[1].split('endstream')[0];
    assert.strictEqual(content.length, length);
    /* header 'BT\n/F1 9 Tf\n1 0 0 1 40 780 Tm\n12 TL\n' is 36 bytes, each line '(a) Tj\nT*\n' is 10, 'ET\n' is 3 → 36 + 30 + 3 */
    assert.strictEqual(length, 69);
  });

  await ok('form16 pdf: with no lines given it prints the real labels the reader keys off', async () => {
    const s = text(pdf.makeForm16Pdf());
    assert.strictEqual(pdf.FORM16_LINES[0], 'FORM NO. 16');
    assert.ok(s.includes('(FORM NO. 16) Tj'));
    assert.ok(s.includes('(PAN of the Employee: ABCDE1234F) Tj'));
    assert.ok(s.includes('(Total amount of tax deducted at source: 184500.00) Tj'));
  });

  console.log('books-refund-link-form16-pdf-1222: ' + pass + ' cases passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
