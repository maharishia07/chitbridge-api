'use strict';
/**
 * lib/currency-cells.js — EVERY MONEY CELL NAMES THE CURRENCY OF ITS DOCUMENT, OR NAMES NONE (CUR-1 · ACC-331 · ACC-332).
 *
 * OWNS    which cells of a bill, a journal, a correction or a round can carry a currency (billCellsOf, journalCellsOf, lineCellsOf), the one read of an
 *         order's own currency (currencyOfChit) and the ONE refusal of a cell that names another
 *         currency than the document's (assertSame: lib/money.assertSameCurrency decides, this adds the code CURRENCY_MISMATCH and the sentence).
 * CALLED BY routes/chits.js sendPartCurrency (POST /chits/send), the amend door · lib/books-manual.js givenLines (POST /books/entries, the journal builder)
 *         · lib/chit-proposal.js sellerRound (a priced round) · lib/reprice.js plan (the order's currency).
 * FLOW    cells → assertSame(cell, document currency) → throws { status 409, code CURRENCY_MISMATCH, field } → the door answers the one problem shape.
 * ⚠️ A cell that names NO currency is the document's own money (WX-R2R: a chit that names none is the sender's; the till sends none) — never a guess,
 *    the contract already says so. A cell that names one must equal it: an amount is labelled, never converted, never re-labelled.
 * CARD 14-accounting/README
 */
const Money = require('./money');

/** a currency code as it is compared: upper case, null when none is named */
const naming = (currency) => (currency === undefined || currency === null || currency === '' ? null : String(currency).trim().toUpperCase());

/** the currency a cell carries: its own `currency` key, or the code of a money value in `price` — null when it names none */
function cellCurrency(cell) {
  if (!cell || typeof cell !== 'object') return null;
  const ownCode = naming(cell.currency);
  if (ownCode) return ownCode;
  return cell.price && typeof cell.price === 'object' ? naming(cell.price.currency) : null;
}

/** the money cells of one bill: the payment and its parts, the refund and its parts, each line — { field, currency } for those that name a currency */
function billCellsOf(business, lines) {
  const cells = [];
  const addCell = (field, cell) => cells.push({ field, currency: cellCurrency(cell) });
  for (const slot of ['payment', 'refund']) {
    const part = business && business[slot];
    if (!part || typeof part !== 'object') continue;
    addCell(slot + '.currency', part);
    (Array.isArray(part.parts) ? part.parts : []).forEach((partRow, index) => addCell(slot + '.parts[' + index + '].currency', partRow));
  }
  (Array.isArray(lines) ? lines : []).forEach((line, index) => addCell('line_items[' + index + '].currency', line));
  return cells.filter((cell) => cell.currency);
}

/** the typed lines of one journal: { field, currency } for those that name a currency */
function journalCellsOf(list) {
  const rows = (Array.isArray(list) ? list : []).map((line, index) => ({ field: 'lines[' + index + '].currency', currency: cellCurrency(line) }));
  return rows.filter((cell) => cell.currency);
}

/** the lines of a correction or of a priced round: { field, currency } for those that name a currency, on the line itself or on the replacement it carries (`line`) */
function lineCellsOf(list) {
  const rows = (Array.isArray(list) ? list : []).map((item, index) => ({ field: 'lines[' + index + '].currency', currency: cellCurrency(item && item.line) || cellCurrency(item) }));
  return rows.filter((cell) => cell.currency);
}

/** the currency an order states (chit_detail.currency_code on my copy), or null when it names none; chit_header.currency_code is written by no code and is never read */
async function currencyOfChit(entity_id, chit_id) {
  const { withEntity } = require('../db'); /* read here only, so the checks above stay free of the database */
  const found = await withEntity(entity_id, (db) => db.query('SELECT currency_code FROM chit_detail WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit_id, entity_id]));
  return naming(found.rows[0] && found.rows[0].currency_code);
}

/** the lines of my copy as they were sent, [] when there are none */
async function sentLinesOf(entity_id, chit_id) {
  const { withEntity } = require('../db');
  const found = await withEntity(entity_id, (db) => db.query('SELECT line_items FROM chit_detail WHERE entity_id = $1 AND chit_id = $2 LIMIT 1', [entity_id, chit_id]));
  return (found.rows[0] && found.rows[0].line_items) || [];
}

/** the sentence of the refusal, by what the document is: the shop's own bill or journal, an order being corrected, a round being priced */
const SAYS = {
  shop: (cell, own) => cell.field + ' says ' + cell.currency + ', but this shop\u2019s money is ' + own + '. Nothing was saved. Use ' + own + ', or leave the currency out.',
  order: (cell, own) => 'This order is in ' + own + ', and one price says ' + cell.currency + '. A correction cannot change the currency. Leave the currency out, or send a new order.',
  round: (cell, own) => 'These prices are in ' + own + ', and one line says ' + cell.currency + '. Nothing was sent. Price every line in ' + own + ', or leave the currency out.'
};

/**
 * assertSame(cells, currency, what = 'shop') → true, or throws the one refusal for the FIRST cell that names another currency than the document's, in the words of `what` (SAYS).
 * No currency of the document's own (a draft before Country setup): nothing to compare against, nothing is claimed here.
 */
function assertSame(cells, currency, what = 'shop') {
  const shop = naming(currency);
  if (!shop) return true;
  for (const cell of cells) {
    try {
      Money.assertSameCurrency({ amount: 0, currency: cell.currency }, { amount: 0, currency: shop }, cell.field);
    } catch (_refused) {
      const e = new Error(SAYS[what](cell, shop));
      Object.assign(e, { status: 409, code: 'CURRENCY_MISMATCH', field: cell.field, claimed: cell.currency, governed: shop });
      throw e;
    }
  }
  return true;
}

/** a price as a plain figure, whatever its stored shape; null when there is none */
function figureOf(price) {
  const amount = price && typeof price === 'object' ? price.amount : price;
  return amount === null || amount === undefined || amount === '' ? null : Number(amount);
}
/** whether an edit only sends back the currency its sent line already carried: the same code beside the same price (a new price beside an old code is a statement) */
function isEcho(edit, sentLine) {
  if (!sentLine || lineCellsOf([edit])[0].currency !== cellCurrency(sentLine)) return false;
  return figureOf((edit.line || edit).price) === figureOf(sentLine.price);
}

/**
 * refuseOtherMoney(entity_id, chit_id, edits) → a correction that NEWLY names another currency than the order's is refused (409 CURRENCY_MISMATCH), never dropped without a word.
 * The correction card sends the whole stored line back, so a currency the line already carried, beside its unchanged price, is an echo and no statement: it stays without effect, as before.
 * Reads nothing when no edit names a currency, the order when one does, the sent lines only when it differs.
 */
async function refuseOtherMoney(entity_id, chit_id, edits) {
  if (!lineCellsOf(edits).length) return;
  const own = await currencyOfChit(entity_id, chit_id);
  const differs = (edit) => lineCellsOf([edit]).some((cell) => own && cell.currency !== own);
  if (!edits.some(differs)) return;
  const sent = await sentLinesOf(entity_id, chit_id);
  assertSame(lineCellsOf(edits.filter((edit) => differs(edit) && !isEcho(edit, sent[edit.line_index]))), own, 'order');
}

/** a correction's line without the currency it echoes: refuseOtherMoney has judged it, and the round it may become is in the order's own */
function withoutCurrency(line) {
  if (!line || typeof line !== 'object') return line;
  const plain = Object.assign({}, line);
  delete plain.currency;
  return plain;
}

/** the same check over the lines of a priced round; its refusal is one the proposals door says as it is (refused) */
function assertRound(lines, currency) {
  try {
    return assertSame(lineCellsOf(lines), currency, 'round');
  } catch (e) {
    throw Object.assign(e, { refused: true });
  }
}

module.exports = { naming, billCellsOf, journalCellsOf, lineCellsOf, currencyOfChit, refuseOtherMoney, withoutCurrency, assertSame, assertRound };
