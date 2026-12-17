/**
 * books-pay-run.js — the lines a BAS W1 / W2 reads: the posted lines of the pay runs of a period (and of their reversals), tagged for the pack's bas().
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      payRunRows(handle, entity, ctx, start, end, rows) — appends rows tagged `for: 'pay_run'` (role, dr_minor, cr_minor) to a return's movement rows
 * CALLED BY lib/books-period-taxed.js addTaxedRows (the rows of a return)
 * FLOW      a pay run (POST /events kind pay_run, engine event_type 'pay_run') ──▶ these rows ──▶ the pack's returns.bas (reg-au-v106: W1 / W2) ──▶ gst-returns.fromBas_ (the boxes)
 * CARD      14-accounting/README
 * Nothing is worked out here: each figure is the sum of posted lines by ledger role, carried in the shop's currency. The tag is the entry's stored event type (journal_entry.event_type, text, no
 * column of its own: `for:` on a gst_paid row is read the same way); a reversal is the entry of type 'reversal' whose reverses_entry_id is a pay run, of ANY date, so it nets in the period it is
 * DATED. A remittance of the withholding to the tax office is neither, so it never moves W2. A pack with no `returns.payg` member (IN, AE, NZ, AU before 1.0.6) is read exactly as before: no query.
 */
'use strict';

/**
 * the lines W1 / W2 read in a window, one row per posted line → [{ role, dr_minor, cr_minor, name }] (ONE trip). Two kinds of entry feed them:
 *   · a PAY RUN (event_type `pay_run`) and its reversal: both sides of its wages and withholding lines (a remittance is never one of them);
 *   · any OTHER posted entry that touches a wages ledger or the withholding ledger (a moved-in payroll journal, a typed one, a wage paid from the bank): W1 = the wages ledgers' debit less credit;
 *     W2 = the CREDITS to the withholding ledger only (what was withheld; a debit is a remittance to the tax office, which never moves W2). A REVERSAL of such an entry has its own clause:
 *     it takes back only what the entry added, so on the withholding ledger its DEBITS count (as a deduction) and its credits (the undo of a remittance) never do.
 * Opening balances are never read. Both sides arrive as the ledger holds them; the pack's bas() nets them.
 */
async function payRunLines(handle, entity, start, end, roles, eventType, withholdRoles) {
  const result = await handle.query(
    `SELECT a.role, l.dr_minor, l.cr_minor,
            CASE WHEN h.event_type = $5 OR EXISTS (SELECT 1 FROM journal_entry o WHERE o.entity_id = h.entity_id AND o.entry_id = h.reverses_entry_id AND o.event_type = $5) THEN 'run'
                 WHEN h.reverses_entry_id IS NOT NULL THEN 'reversal' ELSE 'plain' END AS mode
       FROM journal_entry h
       JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id
       JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = h.entity_id
      WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE
        AND a.role = ANY($4::text[])
      ORDER BY h.entry_id, l.line_no`,
    [entity, start, end, roles, eventType]
  );
  return result.rows.map((line) => {
    const withheld = withholdRoles.indexOf(line.role) >= 0;
    const keepDr = !(withheld && line.mode === 'plain'),
      keepCr = !(withheld && line.mode === 'reversal');
    return { role: line.role, name: line.mode === 'run' ? 'Pay run' : 'Wages and withholding ledgers', dr_minor: keepDr ? line.dr_minor : 0, cr_minor: keepCr ? line.cr_minor : 0 };
  });
}

/** the month a quarterly return holds for a business that reports PAYG withholding MONTHLY: the LAST month of the period (a period of one month, or a PAYG frequency not 'monthly', is read whole) → { start, end } */
function windowOf(start, end, frequency) {
  if (frequency !== 'monthly' || String(start).slice(0, 7) === String(end).slice(0, 7)) return { start, end };
  return { start: String(end).slice(0, 7) + '-01', end };
}

/** add the W1 / W2 rows to a return's rows when the shop's pack reads them (returns.payg); the other rows are not touched. `frequency` = the shop's PAYG reporting frequency (the held 'payg_period' answer) */
async function payRunRows(handle, entity, ctx, start, end, rows, frequency) {
  const payg = ctx.pack.returns && ctx.pack.returns.payg;
  if (!payg || !Array.isArray(payg.w1_roles)) return;
  const span = windowOf(start, end, frequency);
  const found = await payRunLines(handle, entity, span.start, span.end, payg.w1_roles.concat(payg.w2_roles), payg.tag, payg.w2_roles);
  found.filter((line) => line.role).forEach((line) => rows.push({ role: line.role, for: payg.tag, name: line.name, dr_minor: Number(line.dr_minor), cr_minor: Number(line.cr_minor) }));
}

/**
 * the Pay run entry (POST /events kind pay_run) → { ev, meta }: the engine's `pay_run` event, keyed from the shop's own payroll tool's pay summary: gross, tax withheld, optional super.
 * Dr wages or salary · Cr PAYG withholding payable · Cr wages payable (the net; its payment settles it). Nothing is worked out here: the withheld figure is the payroll tool's. helpers = { ownerEvent, narr, sourceRef } from books-manual.
 */
async function build(x, body, helpers) {
  const periodLib = require('./books-period'),
    klass = String(body.class || 'wages').trim(),
    staff = await require('./pay-run-staff').staffRun(x, body); /* PPL-52: a run with a line for each person (a list or a pasted table); null for the totals entry below */
  if (staff) return { ev: helpers.ownerEvent(x, Object.assign({ type: 'pay_run', class: klass, date: periodLib.dateOf(body, 'date', periodLib.today(x.s)), currency: x.cur, narration: helpers.narr(body, 'Pay run'), source_ref: helpers.sourceRef('pay_run', body) }, staff)), meta: {} };
  const gross = periodLib.amountOf(body, 'gross', x.cur, { ask: 'What was the gross pay for this pay run?' }),
    withheld = periodLib.amountOf(body, 'withheld', x.cur, { ask: 'How much tax was withheld?', zero: true }),
    pension = periodLib.amountOf(body, 'super', x.cur, { optional: true });
  if (withheld > gross) throw periodLib.refuse('The tax withheld cannot be more than the gross pay. Nothing was posted.');
  const toMajor = (minor) => (minor == null ? undefined : periodLib.toRupees(minor, x.cur));
  return {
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

module.exports = { payRunRows, payRunLines, windowOf, build, catalogueRow };
