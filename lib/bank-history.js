/**
 * lib/bank-history.js — THE HISTORY OF THE SHOP'S BANK NUMBERS: who changed which, when, from and to which last four (30 Dec 2026, ISO 27001 A.8.15).
 * OWNER     cb-people
 * RISK      personal-data
 * OWNS      changes(before, after) (one entry per changed number, last four only) · forSave(vault, opts, readHeld) · write(client, entity, who, changes) (the access_events rows, inside the caller's transaction)
 * CALLED BY lib/profile.js writeVaultRow / saveVault: the one place a vault is stored, so a patch, a whole save and an import all pass here
 * FLOW      held vault + saved vault → numbers gone / come under each tag (the same number under another tag is still a change of that tag) → paired per tag → one 'bank_changed' row each (b993)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * ⚠️ Never a full number. A row that cannot be written (b993 not run yet) never stops the save: access-events logs it as an error and counts it (GET /health audit_lost).
 */
'use strict';
const accessEvents = require('./access-events');
const { eachNumber, NUMBERS } = require('./bank-facts');
const { tailOf } = require('./bank-account-held');

/** the numbers of a vault, each once per tag: 'tag=value' → { field, last4, inBank }; a tag that is not one of ours is 'other' (it is the person's own words) */
function held(vault) {
  const numbers = new Map();
  for (const one of eachNumber(vault)) {
    if (one.tag === 'account_was') continue; /* the old number kept beside the account: the change is logged on the account_no row */
    const key = one.tag + one.line.slice(one.line.indexOf('='));
    const inBank = one.section === 'bank' || !!(numbers.get(key) && numbers.get(key).inBank);
    numbers.set(key, { field: NUMBERS.includes(one.tag) ? one.tag : 'other', last4: tailOf(one.value), inBank });
  }
  return numbers;
}
const said = (entry) => ({ field: entry.field, last4: entry.last4 });
const onlyIn = (some, others) => [...some].filter(([line]) => !others.has(line)).map(([, entry]) => said(entry));

/** what changed between two vaults → [{ before: { field, last4 } | null, after: … | null }] — a number only copied or re-typed with spaces is no change; one that enters or leaves a bank section is */
function changes(before, after) {
  const earlier = held(before), later = held(after);
  const gone = onlyIn(earlier, later), come = onlyIn(later, earlier);
  const list = come.map((entry) => {
    const at = gone.findIndex((old) => old.field === entry.field);
    return { before: at >= 0 ? gone.splice(at, 1)[0] : null, after: entry };
  });
  /* the same number, moved into or out of a bank section */
  const moved = [...later].filter(([line, entry]) => earlier.has(line) && earlier.get(line).inBank !== entry.inBank).map(([, entry]) => ({ before: said(entry), after: said(entry) }));
  return list.concat(gone.map((entry) => ({ before: entry, after: null })), moved);
}

/** what a save changes, against the vault held before it (read here only when the caller did not hand it in) → { who, list } */
async function forSave(vault, opts, readHeld) {
  const before = (opts && (opts.before || opts.held)) || (await readHeld()).vault;
  return { who: (opts && opts.by) || null, list: changes(before, vault) };
}

/** one row per change, on the transaction that stores the vault (savepoint: a refused row leaves the save standing) */
async function write(client, entity, who, list) {
  const run = (sql, args) => client.query(sql, args);
  for (const change of list)
    await accessEvents.record(run, { entity_id: entity, subject_identity_id: entity, action: 'bank_changed', before: change.before, after: change.after, changed_by: who, inTransaction: true });
}

/** the history rows of one conditional vault write, in its own transaction: a refused save writes none → the write's result */
async function alongside(client, entity, history, expect, written) {
  if (history && !(expect && !written.rowCount)) await write(client, entity, history.who, history.list);
  return written;
}

module.exports = { alongside, changes, forSave, write };
