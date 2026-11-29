'use strict';
/**
 * lib/books-written-off.js — what the books wrote off as a bad debt, per customer (cold walk 29 Nov Q4: the CRM said "Settled" for a party whose A$594 was written off).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      byParty(db, e, partyIds) → Map party → minor units written off (shop currency, the books' own cr_minor)
 * CALLED BY lib/party-fields decorate (customer side) → lib/crm net → dues.written_off_minor
 * FLOW      the party's `debtors` credit in every entry that ALSO debits the `bad_debts` ledger ROLE (a manual journal is stored as kind credit_note, so the kind is never the key; a
 *           code is never the key either: AU 6850 is a role), minus its debits there; a reversed entry and a reversal drop out (the books-store REVERSALS predicate), so a reversed
 *           write-off is not counted. A tax-split write-off credits debtors the FULL amount (posting-bad-debt), so the sum is gross. Recoveries carry no party line today, so they cannot be netted per party.
 * Lifetime figure: the CRM shows it only on a party whose balance is 0 ("Settled · A$594 written off").
 */
async function byParty(db, entity, partyIds) {
  const ids = (partyIds || []).map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id)),
    out = new Map();
  if (!ids.length) return out;
  const result = await db.query(
    `SELECT l.party_id, SUM(l.cr_minor - l.dr_minor) AS written_off
       FROM journal_line l JOIN journal_entry h ON h.entity_id = l.entity_id AND h.entry_id = l.entry_id JOIN ledger_account a ON a.account_id = l.account_id
      WHERE l.entity_id = $1 AND a.role = 'debtors' AND l.party_id = ANY($2::uuid[]) AND h.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = h.entity_id AND r.reverses_entry_id = h.entry_id)
        AND EXISTS (SELECT 1 FROM journal_line b JOIN ledger_account ba ON ba.account_id = b.account_id WHERE b.entity_id = h.entity_id AND b.entry_id = h.entry_id AND ba.role = 'bad_debts' AND b.dr_minor > 0)
      GROUP BY l.party_id`,
    [entity, ids]
  );
  result.rows.forEach((row) => out.set(String(row.party_id), Math.max(0, Number(row.written_off) || 0)));
  return out;
}

module.exports = { byParty };
