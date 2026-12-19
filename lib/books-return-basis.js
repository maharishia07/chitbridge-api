/**
 * books-return-basis.js — which basis each amount box of a return is read on, and why it changed between periods (RW2-04, walk 25 Nov).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      markBasis(pack, periodId, boxes) → { boxes, notes } — the sales-total box says its basis; one note says why the purchase boxes changed basis
 * CALLED BY lib/books-period.taxReturn (after the boxes are built; no figure is read or changed here)
 * FLOW      the pack's dated rows (pack.returns.g10_g11: from / to / basis / cite) ──▶ the pack's own basis words (pack.returns.bas) ──▶ a note per box + one line
 * CARD      14-accounting/README
 *
 * ⭐ WHY. The pack reads its purchase boxes on one basis before a dated change and on another after it (the owner's 22 Nov decision, DECISIONS.md AP-F-09: the dated
 *   rows are the pack's data). Each such box already carried its own basis words; the total-sales box did not say it is read tax-included, and nothing said WHY two
 *   quarters differ. The change itself is not touched here: unifying the basis is held for the owner. Words and dates come from the pack's rows; nothing country-named is typed.
 * ⭐ ONE DEFINITION. The words are asked of the pack's own bas() for a period inside each row, so the screen never holds a second copy of them.
 */
'use strict';
const { dateWords } = require('./books-payment-advice');
const log = require('./logger');

/** the basis words an answer of the pack names (before any bracket: 'X-inclusive (ATO ...)' → 'X-inclusive'), or null */
const headOf = (answer) => (answer && answer.g10_g11_basis ? String(answer.g10_g11_basis).replace(/\s*\(.*$/, '') : null);

/** the basis words of one dated row, read from the pack, or null when the pack refuses the row's month */
function wordsOfRow(pack, row) {
  try {
    return headOf(pack.returns.bas({ period: String(row.from).slice(0, 7) }, []));
  } catch (refused) {
    log.fellBack('a dated basis row was not read — the row says no basis', refused, 'debug');
    return null;
  }
}

/** the basis words in force for a period (the pack answers by the period's first day) */
function wordsForPeriod(pack, periodId) {
  try {
    return headOf(pack.returns.bas({ period: periodId }, []));
  } catch (refused) { /* cb-critic NOPR9: a pack that refuses the period is unavailable, never a thrown return */
    log.fellBack('the basis of the period was not read — no note', refused, 'debug');
    return null;
  }
}

/** why the basis changed, from the pack's own dated row: its cite with the decision references taken out */
const whyOf = (change) =>
  String(change.cite || '').replace(/Athi [^:]*: /, '').replace(/\s*\(DECISIONS[^)]*\)/, '').replace(/\s*NOT re-fetched.*$/, '').replace(/\.$/, '');

/** the row's own status said in words: a row the pack marks unconfirmed says its source was not re-checked (cb-critic NOPR9: the note must not make a decided basis look verified) */
const unchecked = (change) => (change && change.status === 'unconfirmed' ? ' (source not re-checked)' : '');

/** the one sentence that says which boxes read which basis and why the periods differ. NOPR9 R5#9: it names the basis THIS period's figure uses first, and ties the reason to the basis it explains
 *  (a period before the change reads the old basis, so the reason belongs to the later periods; a period from it reads the new one, so the reason belongs to this period). The figure's basis is not touched here. */
const changeNote = (noted, now, change, before, after) => {
  const codes = noted.map((box) => box.code).join(' and '),
    day = dateWords(change.from);
  if (now === before) return codes + ' are read ' + before + ' in this period, as in every period before ' + day + '. Periods from ' + day + ' read ' + after + '; why that change' + unchecked(change) + ': ' + whyOf(change) + '.';
  return codes + ' are read ' + now + ' in this period. The basis changed on ' + day + ': periods before it read ' + before + ', periods from it read ' + after + '. Why' + unchecked(change) + ': ' + whyOf(change) + '.';
};

/** the sales-total box (the first, when it has no note of its own) says its basis is tax-included, when a dated row reads inclusive */
const markInclusive = (boxes, rows, words) => {
  const inclusive = rows.map((row, at) => (row.basis === 'inclusive' ? words[at] : null)).filter(Boolean)[0];
  const first = (boxes || [])[0];
  return (boxes || []).map((box) => (inclusive && box === first && !box.note ? Object.assign({}, box, { note: inclusive + ' (this box includes the tax)' }) : box));
};

/** the pack's dated basis rows when there are two or more and it can answer for a period, else null */
const datedRows = (pack) => {
  const rows = (pack && pack.returns && pack.returns.g10_g11) || [];
  return rows.length >= 2 && typeof pack.returns.bas === 'function' ? rows : null;
};

/** the boxes that already carry their own basis words ('X-inclusive' · 'X-exclusive') */
const notedBoxes = (boxes) => (boxes || []).filter((box) => box.note && /^\S+-(in|ex)clusive/.test(box.note));

/** the return's boxes with the basis said on the sales-total box, and one note on why two periods differ; nothing when the basis never changed */
function markBasis(pack, periodId, boxes) {
  const rows = datedRows(pack),
    noted = rows ? notedBoxes(boxes) : [];
  if (!noted.length) return { boxes, notes: [] };
  const words = rows.map((row) => wordsOfRow(pack, row)),
    now = wordsForPeriod(pack, periodId),
    before = words[rows.length - 2],
    after = words[rows.length - 1];
  if (![now, before, after].every(Boolean) || before === after) return { boxes, notes: [] };
  return { boxes: markInclusive(boxes, rows, words), notes: [changeNote(noted, now, rows[rows.length - 1], before, after)] };
}

module.exports = { markBasis };
