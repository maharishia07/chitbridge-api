/**
 * books-pay-run.js — the lines a BAS W1 / W2 reads: the posted lines of the pay runs of a period (and of their reversals), tagged for the pack's bas().
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      payRunRows(handle, entity, ctx, start, end, rows) — appends rows tagged `for: 'pay_run'` (role, dr_minor, cr_minor) to a return's movement rows, and answers the questions about withholding
 *           entries it had to leave out (askWords) · noWagesOf (which entries those are)
 * CALLED BY lib/books-period-taxed.js addTaxedRows (the rows of a return)
 * FLOW      a pay run (POST /events kind pay_run, engine event_type 'pay_run') ──▶ these rows ──▶ the pack's returns.bas (reg-au-v106: W1 / W2) ──▶ gst-returns.fromBas_ (the boxes)
 * CARD      14-accounting/README
 * Nothing is worked out here: each figure is the sum of posted lines by ledger role, carried in the shop's currency. The tag is the entry's stored event type (journal_entry.event_type, text, no
 * column of its own: `for:` on a gst_paid row is read the same way); a reversal is the entry of type 'reversal' whose reverses_entry_id is a pay run, of ANY date, so it nets in the period it is
 * DATED. A remittance of the withholding to the tax office is neither, so it never moves W2. A pack with no `returns.payg` member (IN, AE, NZ, AU before 1.0.6) is read exactly as before: no query.
 */
'use strict';
const moneyOps = require('./books-money-ops');
const MAX_ASKED = 5;

/**
 * the lines W1 / W2 read in a window, one row per posted line → { lines: [{ role, dr_minor, cr_minor, name }], dropped: the withholding lines of entries with no wages line } (ONE trip), by ledger ROLE (the role the ledger holds or, on a retired number, held), never by account name.
 * W1 = the wages ledgers' lines of every entry. W2 = the withholding ledger's lines of a PAYROLL entry only: a pay run (event_type `pay_run`) or any entry that also carries a wages line
 * (a moved-in payroll journal, a typed one). Both sides of such an entry count, so a payroll correction (Dr withholding beside Cr wages) takes W2 back exactly as W1 (real Xero books, Dec 2026:
 * the lodged W2 = credits less those debits to the dollar). An entry with NO wages line never moves W2: a remittance to the tax office (Dr withholding, Cr bank), its reversal, and the tax
 * office's own settlement journals. A reversal of a payroll entry carries the same wages line, so it nets by the same clause. Opening balances are never read.
 */
async function payRunRead(handle, entity, start, end, roles, eventType, withholdRoles) {
  const held = require('./books-moved-role').roleHeldSql('a'); /* ACC-608: a retired ledger that gave its role up still counts */
  const result = await handle.query(
    `SELECT h.entry_id, h.entry_no, h.posting_date::text AS day, h.reverses_entry_id, ${held} AS role, l.dr_minor, l.cr_minor,
            EXISTS (SELECT 1 FROM journal_line x JOIN ledger_account y ON y.account_id = x.account_id AND y.entity_id = x.entity_id
                     WHERE x.entity_id = h.entity_id AND x.entry_id = h.entry_id AND x.dr_minor > 0 AND y.nature = 'expense') AS spent,
            (h.event_type = $5 OR EXISTS (SELECT 1 FROM journal_entry o WHERE o.entity_id = h.entity_id AND o.entry_id = h.reverses_entry_id AND o.event_type = $5)) AS pay_run
       FROM journal_entry h
       JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id
       JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = h.entity_id
      WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE
        AND ${held} = ANY($4::text[])
      ORDER BY h.entry_id, l.line_no`,
    [entity, start, end, roles, eventType]
  );
  const payroll = new Set(result.rows.filter((line) => line.pay_run || withholdRoles.indexOf(line.role) < 0).map((line) => String(line.entry_id)));
  const read = (line) => withholdRoles.indexOf(line.role) < 0 || payroll.has(String(line.entry_id));
  return {
    lines: result.rows.filter(read).map((line) => ({ role: line.role, name: line.pay_run ? 'Pay run' : 'Wages and withholding ledgers', dr_minor: line.dr_minor, cr_minor: line.cr_minor })),
    dropped: result.rows.filter((line) => !read(line))
  };
}

/** the total of rows of one book: the books' split total, which has one bucket here since a book has one currency (a journal line is never blank) */
function totalOf(rows, currency, value) {
  const [bucket] = moneyOps.totalsByCurrency(rows, value, () => currency).by_currency;
  return bucket ? bucket.minor : 0;
}

/**
 * ACC-607: the entries whose withholding W1 / W2 left out and that RAISED what is owed → [{ entry_no, day, minor }]. Netted entry by entry with its own reversal, never over the period (a payment
 * to the tax office would hide a real one). Only an entry that also SPENT money (a debit on an expense ledger) is asked about: the tax office's own settlement journals raise what is owed against the
 * office's account, not against a cost. A payment and its reversal net to nothing; a reversal whose entry is not in the window is left alone.
 */
function noWagesOf(dropped, currency) {
  const byEntry = new Map();
  for (const line of dropped) {
    const key = String(line.reverses_entry_id || line.entry_id);
    byEntry.set(key, (byEntry.get(key) || []).concat(line));
  }
  return Array.from(byEntry, ([key, lines]) => {
    const own = lines.find((line) => String(line.entry_id) === key);
    const raised = totalOf(lines, currency, (line) => moneyOps.diffMinor(Number(line.cr_minor), Number(line.dr_minor), currency));
    return own && own.spent && moneyOps.signMinor(raised) > 0 ? { entry_no: own.entry_no, day: own.day, minor: raised } : null;
  }).filter(Boolean);
}

/** the questions the return asks about them: a sentence each (the first MAX_ASKED, then one that counts the rest). A question, never a fault: a supplier with no ABN or an earlier period's correction looks the same in the books */
function askWords(found, currency, numberName) {
  const money = (minor) => require('./bill-privacy').money(minor, currency);
  const asked = found.slice(0, MAX_ASKED).map(
    (entry) =>
      'PAYG withholding of ' + money(entry.minor) + ' on ' + require('./books-lock-note').shortDay(entry.day) + ' (' + entry.entry_no + ') has no wages beside it, so W1 and W2 leave it out. ' +
      'If it was wages, reverse this entry and enter it again on the standard Wages ledger. If it was withheld from a supplier with no ' + numberName + ', this return does not work that label out: add it yourself.'
  );
  const rest = found.slice(MAX_ASKED);
  if (rest.length) asked.push(rest.length + (rest.length === 1 ? ' more entry' : ' more entries') + ' with PAYG withholding and no wages (' + money(totalOf(rest, currency, (entry) => entry.minor)) + (rest.length === 1 ? ') is' : ') are') + ' left out of W1 and W2 as well.');
  return asked;
}

/** the lines alone: what W1 / W2 read */
const payRunLines = async (...asked) => (await payRunRead(...asked)).lines;

/** the month a quarterly return holds for a business that reports PAYG withholding MONTHLY: the LAST month of the period (a period of one month, or a PAYG frequency not 'monthly', is read whole) → { start, end } */
function windowOf(start, end, frequency) {
  if (frequency !== 'monthly' || String(start).slice(0, 7) === String(end).slice(0, 7)) return { start, end };
  return { start: String(end).slice(0, 7) + '-01', end };
}

/** add the W1 / W2 rows to a return's rows when the shop's pack reads them (returns.payg); the other rows are not touched. `frequency` = the shop's PAYG reporting frequency (the held 'payg_period' answer) */
async function payRunRows(handle, entity, ctx, start, end, rows, frequency) {
  const payg = ctx.pack.returns && ctx.pack.returns.payg;
  if (!payg || !Array.isArray(payg.w1_roles)) return [];
  const span = windowOf(start, end, frequency);
  const found = await payRunRead(handle, entity, span.start, span.end, payg.w1_roles.concat(payg.w2_roles), payg.tag, payg.w2_roles);
  found.lines.filter((line) => line.role).forEach((line) => rows.push({ role: line.role, for: payg.tag, name: line.name, dr_minor: Number(line.dr_minor), cr_minor: Number(line.cr_minor) }));
  const spent = found.dropped.filter((line) => line.spent || line.reverses_entry_id); /* nothing else can be asked about */
  if (!spent.length) return [];
  const currency = require('./books').curOf(ctx.s);
  return askWords(noWagesOf(spent, currency), currency, (ctx.pack.taxId && ctx.pack.taxId.name) || 'tax number'); /* the pack's own name for the business number */
}

/**
 * the Pay run entry (POST /events kind pay_run) → { ev, meta }: the engine's `pay_run` event, keyed from the shop's own payroll tool's pay summary: gross, tax withheld, optional super.
 * Dr wages or salary · Cr PAYG withholding payable · Cr wages payable (the net; its payment settles it). Nothing is worked out here: the withheld figure is the payroll tool's. helpers = { ownerEvent, narr, sourceRef } from books-manual.
 */
async function build(x, body, helpers) {
  const periodLib = require('./books-period'),
    klass = String(body.class || 'wages').trim(),
    staff = await require('./pay-run-staff').staffRun(x, body); /* PPL-52: a run with a line for each person (a list or a pasted table); null for the totals entry below */
  if (staff) require('./pay-run-staff').superGiven(staff.employees); /* a person with no super was a NaN into the database */
  const redo = require('./pay-run-redo').note(x, body, staff && staff.employees); /* b994: a run that replaces one, or takes up a run taken back */
  if (staff) return { ev: helpers.ownerEvent(x, Object.assign({ type: 'pay_run', class: klass, date: periodLib.dateOf(body, 'date', periodLib.today(x.s)), currency: x.cur, narration: helpers.narr(body, 'Pay run'), source_ref: helpers.sourceRef('pay_run', body) }, staff)), meta: {}, pay_run: redo };
  const gross = periodLib.amountOf(body, 'gross', x.cur, { ask: 'What was the gross pay for this pay run?' }),
    withheld = periodLib.amountOf(body, 'withheld', x.cur, { ask: 'How much tax was withheld?', zero: true }),
    pension = periodLib.amountOf(body, 'super', x.cur, { optional: true });
  if (withheld > gross) throw periodLib.refuse('The tax withheld cannot be more than the gross pay. Nothing was posted.');
  const toMajor = (minor) => (minor == null ? undefined : periodLib.toRupees(minor, x.cur));
  return {
    pay_run: redo,
    ev: helpers.ownerEvent(x, {
      type: 'pay_run',
      class: klass,
      gross: toMajor(gross),
      withheld: toMajor(withheld),
      super: toMajor(pension),
      date: periodLib.dateOf(body, 'date', periodLib.today(x.s)),
      currency: x.cur,
      narration: helpers.narr(body, 'Pay run'),
      source_ref: helpers.sourceRef('pay_run', body)
    }),
    meta: {}
  };
}

/** the grid row of the Pay run entry (the totals are asked by build() when no people are pasted, so no total is required here; PPL-52 paste + period): offered only where the shop's pack has the PAYG withholding ledger (the catalogue filters on needs_role); FIELD = books-manual's shared field kinds */
const catalogueRow = (FIELD) => ({
  kind: 'pay_run',
  words: 'Pay run',
  icon: 'person-out',
  band: 'staff',
  voucher: 'Journal',
  ledger_group: null,
  needs_role: 'payg_withholding_payable',
  fields: [{ key: 'class', kind: 'pick', pick: 'pay_class', options: ['wages', 'salary'], required: false }, { key: 'gross', kind: 'amount', required: false }, { key: 'withheld', kind: 'amount', required: false }, { key: 'super', kind: 'amount', required: false }, { key: 'paste', kind: 'paste', required: false, label: 'Or paste one row per person' }, { key: 'period_from', kind: 'day', required: false, label: 'Pay period from' }, { key: 'period_to', kind: 'day', required: false, label: 'Pay period to' }, FIELD.date, FIELD.note]
});

module.exports = { payRunRows, payRunLines, noWagesOf, askWords, windowOf, build, catalogueRow };
