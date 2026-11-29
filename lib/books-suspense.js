'use strict';
// books-suspense.js — what is parked in Suspense (2900): the ONE reader of its items, the clearing and park rules, and the caveat words a sign-off carries
// OWNER     cb-finance
// RISK      money
// OWNS      itemsAsAt (open / partly cleared / cleared, aged) · clearCheck · prepareClear · guardPark · caveatOf
// FLOW      journal_line on the suspense ledgers (as at a day) → rowsOf → itemsOf (a clear or a reversal links to its park) → caveatOf | clearCheck
// CALLED BY routes/books.js (GET /suspense/items · POST /entries · POST /bank/statements · GET /bank/log) · lib/books-manual.js (the park guard)
// CARD      16-finance/README
// MR        better: no second ledger and no new table; a park is an ordinary dated entry and a clear an ordinary journal whose source_ref names the park
/**
 * Athi (29 Nov 2026): an unexplained bank line is PARKED in Suspense on its own date (Dr bank / Cr suspense, or the reverse), never guessed into a real account; clearing is an ordinary dated journal.
 * Year close stays blocked by lib/ledger.js (SUSPENSE_NOT_NIL) — the ONE enforcer; each clear is linked to its park, so a nil net with an item still open cannot happen.
 * ⚠️ The server keeps statement FILES, not lines (they are parsed on the device): "park only from a real line" is held by the client_ref form (bank:<fingerprint>-<n>) and the exact amount; a server-side line lookup is a P2 backlog item (same limit as SRC-1).
 */
const ROLE = 'suspense';
const CLEAR_REF = /^(?:manual:)?suspense-clear:([^:]+):(.+)$/;
const { bankLineOf, bankRefIn } = require('./bank-source-ref'); /* the ONE reader of "this came from a bank line" (SRC-1) */
const BLOCKED_TARGET_ROLES = [ROLE, 'bank', 'cash', 'card', 'upi'];
const DAY_MS = 86400000;
const LATEST_DAY = '9999-12-31'; /* "all postings": a clear's room is judged over everything posted, not as at its own date */

/** the source_ref a clearing journal carries → its park's entry_no, or null */
const parkOf = (sourceRef) => {
  const found = CLEAR_REF.exec(String(sourceRef || ''));
  return found ? found[1] : null;
};
/** the client_ref a clearing journal is posted with (the writer prefixes manual:) */
const clearRefOf = (parkNo, ref) => 'suspense-clear:' + parkNo + ':' + String(ref || '1');
/** is this client_ref a statement line's own (bank:<fingerprint>-<n>)? */
const isBankLineRef = (ref) => !!bankLineOf('manual:' + String(ref || ''));

/** the suspense-role ledgers of a chart (a group is no ledger) */
const suspenseLedgers = (chart) => (chart || []).filter((item) => item.role === ROLE && !item.is_group);

/** the day count between two YYYY-MM-DD days */
const daysBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);

/**
 * rows → the items. A row is { entry_no, posting_date, source_ref, reverses_no, signed_minor (credit minus debit on the suspense ledgers), narration }, oldest first.
 * A row is a CLEAR when its source_ref names a park, and a REVERSAL when it reverses another entry; both link to the park they settle (a reversal of a clear links to that clear's park). A link with no park in the rows is an item of its own,
 * so the signed total always equals the ledger's balance (the guard).
 * → { items: [{ ref, entry_no, date, side, amount_minor, cleared_minor, open_minor, state, line, days_open, narration }], count (items with something open), total_minor (credit minus debit, signed), oldest }
 */
function itemsOf(rows, asAt) {
  const byNo = new Map(rows.map((row) => [row.entry_no, row]));
  /** the entry_no of the park a row settles (itself when it settles none) */
  const rootNo = (row, seen) => {
    const via = parkOf(row.source_ref) || row.reverses_no;
    if (!via || seen.has(row.entry_no) || !byNo.has(via)) return row.entry_no;
    return rootNo(byNo.get(via), seen.add(row.entry_no));
  };
  const groups = new Map();
  rows.forEach((row) => {
    const root = rootNo(row, new Set());
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(row);
  });
  const items = [];
  groups.forEach((members, root) => {
    const park = byNo.get(root),
      signed = Number(park.signed_minor),
      netMinor = members.reduce((sum, row) => sum + Number(row.signed_minor), 0),
      cleared = Math.abs(signed) - Math.abs(netMinor);
    const open = Math.abs(netMinor);
    items.push({
      ref: root,
      entry_no: root,
      date: park.posting_date,
      side: signed >= 0 ? 'cr' : 'dr',
      amount_minor: Math.abs(signed),
      cleared_minor: netMinor === 0 ? Math.abs(signed) : Math.max(0, cleared),
      open_minor: open,
      net_minor: netMinor,
      state: netMinor === 0 ? 'cleared' : members.length > 1 ? 'partly_cleared' : 'open',
      line: bankRefIn(park.source_ref) || String(park.source_ref || '').replace(/^(?:manual|ev:[a-z_]+):/, '').replace(/^contra:/, '') || null,
      days_open: netMinor === 0 ? 0 : Math.max(0, daysBetween(park.posting_date, asAt)),
      narration: park.narration || null
    });
  });
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.entry_no < b.entry_no ? -1 : 1));
  const live = items.filter((item) => item.open_minor !== 0);
  return { items, count: live.length, total_minor: items.reduce((sum, item) => sum + item.net_minor, 0), oldest: live.length ? live[0].date : null };
}

/** the posted rows on the suspense ledgers up to a day (the ONE read): [{ entry_no, posting_date, source_ref, reverses_no, narration, signed_minor }] oldest first */
async function rowsOf(handle, entity, chart, asAt) {
  const ids = suspenseLedgers(chart).map((item) => item.account_id);
  if (!ids.length) return [];
  const found = await handle.query(
    `SELECT h.entry_no, h.posting_date::text AS posting_date, h.source_ref, h.narration, r.entry_no AS reverses_no, SUM(l.cr_minor - l.dr_minor)::bigint AS signed_minor
       FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id
       LEFT JOIN journal_entry r ON r.entity_id = h.entity_id AND r.entry_id = h.reverses_entry_id
      WHERE l.entity_id = $1 AND l.account_id = ANY($2::uuid[]) AND h.posting_date <= $3::date
      GROUP BY h.entry_id, h.entry_no, h.posting_date, h.source_ref, h.narration, r.entry_no HAVING SUM(l.cr_minor - l.dr_minor) <> 0
      ORDER BY h.posting_date, h.entry_no`,
    [entity, ids, asAt]
  );
  return found.rows.map((row) => Object.assign({}, row, { signed_minor: Number(row.signed_minor) }));
}

/** the items as at a day, and the 2900 balance read the other way (the sum of the rows) so a caller can see they agree: { ...itemsOf, balance_minor, balanced } */
async function itemsAsAt(handle, entity, chart, asAt) {
  const rows = await rowsOf(handle, entity, chart, asAt),
    out = itemsOf(rows, asAt),
    balance = rows.reduce((sum, row) => sum + row.signed_minor, 0);
  return Object.assign(out, { as_at: asAt, balance_minor: balance, balanced: balance === out.total_minor });
}

/** the caveat a sign-off carries (null when nothing is parked): the items open as at the period end, in the owner's words. `money` is the one api money formatter */
function caveatOf(answer, money) {
  if (!answer || !answer.count) return null;
  const live = answer.items.filter((item) => item.open_minor !== 0);
  const total = Math.abs(answer.total_minor);
  return {
    items: live.map((item) => ({ ref: item.line || item.entry_no, entry_no: item.entry_no, date: item.date, amount_minor: item.open_minor, side: item.side, line: item.line, days_open: item.days_open })),
    count: answer.count,
    total_minor: answer.total_minor,
    oldest: answer.oldest,
    words: 'Includes ' + money(total) + ' of unreconciled items in suspense (2900): ' + answer.count + (answer.count === 1 ? ' item' : ' items') + ', oldest ' + answer.oldest + '. Not yet classified; GST/tax treatment not determined; results may change on classification.'
  };
}

/**
 * the rules of a clear, judged on the journal the person typed → null, or the refusal in words.
 * `answer` the items as at the journal's date · `parkNo` the park it clears · `suspenseNetMinor` the journal's own suspense lines, credit minus debit · `targets` the other ledgers it touches [{ code, role, parent_code }] · `blockedGroups` group codes whose ledgers may not be a target
 */
function clearCheck(answer, parkNo, suspenseNetMinor, targets, blockedGroups) {
  const item = (answer.items || []).find((one) => one.entry_no === parkNo);
  if (!item) return 'There is no item ' + parkNo + ' in suspense to clear.';
  if (item.open_minor === 0) return 'Item ' + parkNo + ' in suspense is already cleared.';
  if (suspenseNetMinor === 0) return 'A clearing journal moves the amount out of suspense: put it on the suspense line.';
  if (Math.sign(suspenseNetMinor) === Math.sign(item.net_minor)) return 'Item ' + parkNo + ' is cleared the other way: the suspense line must be a ' + (item.side === 'cr' ? 'debit' : 'credit') + '.';
  if (Math.abs(suspenseNetMinor) > item.open_minor) return 'This clears more than is left in suspense for item ' + parkNo + ' (' + item.open_minor + ' minor units left).';
  const forbidden = (targets || []).find((one) => BLOCKED_TARGET_ROLES.includes(one.role) || (blockedGroups || []).includes(String(one.parent_code)));
  if (forbidden) return 'Item ' + parkNo + ' cannot be cleared into ' + forbidden.code + ': a suspense item is explained as income, an expense, a payable or a receivable, never as another bank, cash or suspense account.';
  return null;
}

/**
 * POST /entries with clears_suspense: <park entry_no> — stamp the event with its link to the park and answer { before, note }: `before(handle)` is the judgement and runs INSIDE the posting transaction (opts.before of postEntry), after a replay of the same client_ref was answered
 * and under a per-park lock, so two clears at once cannot both pass "at most what is left" and a replay never meets "already cleared". It throws the refusal in words (a 422); `note()` is the BAS line to show after.
 * The remaining amount is read over ALL postings (a clear dated before another clear still sees it): the clear's own date only dates the entry.
 * `event.lines` are the typed lines (books-manual.givenLines: { account, dr, cr } in major units); the rules read them in minor units through the chart.
 */
function clearGuard(entity, setting, body, event) {
  const Books = require('./books'), engines = require('./books-engines'), { refuse } = require('./books-period');
  const parkNo = String(body.clears_suspense).trim().slice(0, 60);
  if (!body.client_ref) throw Object.assign(refuse('Send a client_ref with a clearing journal, so a second tap cannot clear twice.'), { code: 'BOOKS_BAD_REQUEST' });
  event.source_ref = 'manual:' + clearRefOf(parkNo, body.client_ref);
  let taxed = false;
  /** the judgement, run inside the posting transaction under the park's lock */
  const before = async (handle) => {
    await require('./xact-lock').lockKeys(handle, entity, ['suspense|' + parkNo]);
    const chart = await Books.chartOf(handle, entity), answer = await itemsAsAt(handle, entity, chart.chart, LATEST_DAY), pack = Books.packOf(setting);
    const decimals = require('./money').decimals(Books.curOf(setting)), toMinor = (major) => Math.round(Number(major || 0) * Math.pow(10, decimals));
    const blockedGroups = (pack.groups || []).filter((group) => group.line === 'cash' || group.code === ROLE).map((group) => String(engines.groupCode(group)));
    const touched = event.lines.map((line) => ({ line, ledger: chart.byCode.get(String(line.account)) || chart.byRole.get(String(line.account)) }));
    const suspenseIds = new Set(suspenseLedgers(chart.chart).map((item) => String(item.account_id)));
    const onSuspense = (one) => one.ledger && suspenseIds.has(String(one.ledger.account_id));
    const suspenseNetMinor = touched.filter(onSuspense).reduce((sum, one) => sum + toMinor(one.line.cr) - toMinor(one.line.dr), 0);
    const parentOf = (ledger) => (ledger && ledger.parent_id && chart.byId.get(String(ledger.parent_id)) ? chart.byId.get(String(ledger.parent_id)).code : null);
    const targets = touched.filter((one) => !onSuspense(one)).map((one) => ({ code: one.ledger ? one.ledger.code : one.line.account, role: one.ledger && one.ledger.role, parent_code: parentOf(one.ledger), tax: !!(one.ledger && /gst|vat|tax/i.test(String(one.ledger.role || ''))) }));
    const refusal = clearCheck(answer, parkNo, suspenseNetMinor, targets, blockedGroups);
    if (refusal) throw refuse(refusal + ' Nothing was posted.');
    taxed = targets.some((one) => one.tax);
  };
  return { before, note: () => (taxed ? 'BAS to review: this clears a suspense item into a tax ledger; the tax treatment is yours to confirm.' : null) };
}

/** POST /entries: the options the one writer takes and the note to show — a clearing journal brings its judgement (clearGuard), any other journal may not name Suspense (refuseFreehand) → { opts, note() } */
function doorFor(entity, setting, body, event, guardOpts) {
  if (!body.clears_suspense) { refuseFreehand(setting, event.lines); return { opts: guardOpts, note: () => null }; }
  const clearing = clearGuard(entity, setting, body, event);
  return { opts: Object.assign({}, guardOpts, { before: clearing.before }), note: clearing.note };
}

/** a typed journal that names the suspense ledger (its code or its role) without clears_suspense is refused: Suspense is entered by parking a statement line and left by a clearing journal, never keyed free-hand. Judged on the pack's own names, no read. */
function refuseFreehand(setting, lines) {
  const { refuse } = require('./books-period'), account = (require('./books').packOf(setting).ledgers || []).find((item) => item.role === ROLE);
  const names = [ROLE].concat(account ? [String(account.code)] : []);
  if ((lines || []).some((line) => names.includes(String(line.account)))) throw refuse('Suspense is not keyed by hand: park a bank line from its statement line, or clear an item with clears_suspense (the item\'s entry number). Nothing was posted.');
}

/** the caveat of a sign-off, read from the ledger as at the period end (never stored): null when the date is no date or nothing is parked. `money` is the ONE api money formatter */
async function caveatAsAt(handle, entity, asAt, money) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(asAt || ''))) return null;
  const chart = (await require('./books').chartOf(handle, entity)).chart;
  return caveatOf(await itemsAsAt(handle, entity, chart, asAt), money);
}

/**
 * the PARK door's guard (POST /events · /preview, kind contra, one side a suspense ledger): only from a statement line (client_ref bank:<fingerprint>-<n>) and never into a month the bank was signed off for.
 * The caller dates the entry on the statement line's own date. A contra between the usual four (cash · bank · upi · card) costs no read.
 */
async function guardPark(entity, contra, clientRef) {
  const usual = ['cash', 'bank', 'upi', 'card'];
  if (usual.includes(contra.from) && usual.includes(contra.to)) return;
  const Books = require('./books'), { withEntity } = require('../db'), { refuse } = require('./books-period');
  await withEntity(entity, async (handle) => {
    const chart = await Books.chartOf(handle, entity), find = (key) => chart.byCode.get(String(key)) || chart.byRole.get(String(key));
    const from = find(contra.from), to = find(contra.to), parked = [from, to].find((item) => item && item.role === ROLE);
    if (!parked) return;
    if (!isBankLineRef(clientRef)) throw refuse('Park a bank line from the statement line itself (send its client_ref, bank:<statement>-<line>); a free-hand entry into Suspense is not allowed. Nothing was posted.');
    const bank = [from, to].find((item) => item && item.role !== ROLE);
    const over = bank ? await require('./bank-rec-log').signedOver(handle, entity, [bank.account_id], contra.date) : [];
    if (over.length) throw refuse('The bank was signed off for ' + over[0].period_from + ' to ' + over[0].period_to + ' and this line is dated ' + contra.date + ' inside it. Re-open that sign-off first. Nothing was posted.');
  });
}

module.exports = { doorFor, caveatAsAt, guardPark, clearGuard, refuseFreehand, ROLE, parkOf, clearRefOf, isBankLineRef, suspenseLedgers, itemsOf, rowsOf, itemsAsAt, caveatOf, clearCheck, BLOCKED_TARGET_ROLES };
