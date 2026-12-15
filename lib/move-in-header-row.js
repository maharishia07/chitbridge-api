// @stage tested
'use strict';
/**
 * lib/move-in-header-row.js — THE PURE HALVES OF A "MY HEADINGS ARE ON ROW N" READ (split out of lib/move-in.js, file-size ratchet).
 * OWNS      headingsOf (row N's cells → unique, lettered headings) · rowsUnder (the rows below the headings → objects keyed by heading, empty rows dropped)
 * CALLED BY lib/move-in.js readFromHeaderRow (the one caller); no database, no clock
 * FLOW      parseCSV with a synthetic wide header ──▶ headingsOf(row N) ──▶ rowsUnder(rows after N)
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-connect
 * RISK      plain
 */

/** the headings of a positional read: row N's cells, trailing blanks dropped, blank names lettered and repeated names numbered */
function headingsOf(cells) {
  const heads = cells.slice();
  while (heads.length && !heads[heads.length - 1]) heads.pop();
  const seen = new Map();
  return heads.map((item, index) => {
    let colName = item || 'Column ' + String.fromCharCode(65 + (index % 26));
    if (seen.has(colName)) {
      const key = seen.get(colName) + 1;
      seen.set(colName, key);
      colName = colName + ' (' + key + ')';
    } else seen.set(colName, 1);
    return colName;
  });
}

/** the rows under the headings as objects keyed by heading (`cols` = the synthetic column keys); a row with every cell blank is dropped */
function rowsUnder(parsedRows, headers, cols) {
  return parsedRows
    .map((item) => {
      const target = {};
      headers.forEach((header, index) => {
        target[header] = item[cols[index]] == null ? '' : item[cols[index]];
      });
      return target;
    })
    .filter((item) => headers.some((header) => String(item[header]).trim() !== ''));
}

module.exports = { headingsOf, rowsUnder };
