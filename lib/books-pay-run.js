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

/** the pay-run lines of the window, one row per posted line (a pay run has at most five) → [{ role, dr_minor, cr_minor }] (ONE trip); the pack's bas() adds them */
async function payRunLines(handle, entity, start, end, roles, eventType) {
  const result = await handle.query(
    `SELECT a.role, l.dr_minor, l.cr_minor
       FROM journal_entry h
       JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id
       JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = h.entity_id
      WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE
        AND a.role = ANY($4::text[])
        AND (h.event_type = $5 OR EXISTS (SELECT 1 FROM journal_entry o WHERE o.entity_id = h.entity_id AND o.entry_id = h.reverses_entry_id AND o.event_type = $5))
      ORDER BY h.entry_id, l.line_no`,
    [entity, start, end, roles, eventType]
  );
  return result.rows;
}

/** add the pay-run rows to a return's rows when the shop's pack reads W1 / W2 (returns.payg); the other rows are not touched */
async function payRunRows(handle, entity, ctx, start, end, rows) {
  const payg = ctx.pack.returns && ctx.pack.returns.payg;
  if (!payg || !Array.isArray(payg.w1_roles)) return;
  const found = await payRunLines(handle, entity, start, end, payg.w1_roles.concat(payg.w2_roles), payg.tag);
  found.filter((line) => line.role).forEach((line) => rows.push({ role: line.role, for: payg.tag, name: 'Pay run', dr_minor: Number(line.dr_minor), cr_minor: Number(line.cr_minor) }));
}

module.exports = { payRunRows, payRunLines };
