// @stage tested
// @stage-note [BOOKS · MOVE IN · MYOB] MYOB's history on Trade Debtors / Trade Creditors names no customer or supplier: it lands under ONE placeholder party per control, "Moved in from MYOB".
'use strict';
/**
 * lib/move-in-placeholder.js — THE PLACEHOLDER PARTY OF A MYOB MOVE-IN (Athi, 11 Dec 2026: take the recommended option).
 * The books refuse a line on the customers or suppliers control that names no party (ledger.js party_missing), and MYOB's General Ledger [Detail] names none. So every such line
 * (the opening, the journals) posts to our debtors / creditors control under ONE party "Moved in from MYOB" per control; MYOB's Aged Receivables / Aged Payables report at the
 * cut-over date then moves each customer's and supplier's balance OFF the placeholder (one Cr line on it, the same total as the Dr lines on the parties): the control never changes,
 * and the parties add up to it.
 * OWNS      the placeholder's name · whether a source uses it · finding it in the shop's parties · creating it once (at apply) · filling the plan rows that name it
 * CALLED BY lib/move-in.js (trial_balance and open_bills planners, apply) · lib/move-in-ledger.js (a journal line on a control)
 * FLOW      plan: a row carries `placeholder: 'customer' | 'supplier'` (+ the party id when the shop has it) ──▶ apply: resolve() creates the party once per side, fills every row ──▶ the books post as usual
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-connect
 * RISK      money
 * ⭐ NOTHING HERE COMPUTES A BALANCE: the transfer row is the exact opposite of the rows it moves; a total that differs from the placeholder's own balance is said, never fixed.
 */
const NAME = 'Moved in from MYOB';
const SIDE_OF_ROLE = { debtors: 'customer', creditors: 'supplier' };
const USERS = ['myob'];

/** does this source's file name no contact on a control line (so the placeholder is used)? */
const applies = (source) => USERS.includes(source);
const sideOfRole = (role) => SIDE_OF_ROLE[role] || null;

/** the shop's placeholder on one side (customer | supplier), by its name → the party or null */
function findIn(world, side) {
  return ((world && world.parties) || []).find((item) => item[side] && String(item.name || '').trim().toLowerCase() === NAME.toLowerCase()) || null;
}

/** a line's slot for a control role: { placeholder: side, party_id } (the party id is null until the shop has the party) — null when the role is no control */
function slotFor(world, role) {
  const side = sideOfRole(role);
  if (!side) return null;
  const found = findIn(world, side);
  return { placeholder: side, party_id: found ? found.party_id : null };
}

/** a trial-balance row on a control: posted under the placeholder (the opening balance MYOB holds on Trade Debtors / Trade Creditors) */
function openingRow(deps, parsed, what, account, shopWorld, currency) {
  const balance = (parsed.dr || 0) - (parsed.cr || 0),
    slot = slotFor(shopWorld, account.role);
  if (!balance) return deps.row_(parsed.line, what, 'skip', 'Nil.');
  const data = Object.assign({ code: account.code, name: account.name, dr_minor: balance > 0 ? balance : 0, cr_minor: balance < 0 ? -balance : 0, bill_ref: NAME + ' (opening)', due_date: null }, slot);
  return deps.row_(parsed.line, what, 'add', (balance > 0 ? 'Debit ' : 'Credit ') + deps.moneyWords(Math.abs(balance), currency) + ' on ' + account.code + ' ' + account.name + ', under "' + NAME + '".', data);
}

/** the aged file's balancing line: the exact opposite of the lines POSTED (held or skipped rows are not in `rows`), on the placeholder → a posting line, or null when they add up to nothing */
function balancingLine(rows, control, shopWorld, ids) {
  const net = rows.reduce((sum, item) => sum + (item.dr_minor || 0) - (item.cr_minor || 0), 0);
  if (!net) return null;
  return Object.assign({ code: control.code, name: NAME, bill_ref: NAME, due_date: null, dr_minor: net < 0 ? -net : 0, cr_minor: net > 0 ? net : 0 }, slotFor(shopWorld, control.role), ids && ids[sideOfRole(control.role)] ? { party_id: ids[sideOfRole(control.role)] } : {});
}

/** the sentence the dry run and the result carry on an aged file (the first file for a date stands; party month-ends are the cut-over figures) */
const agedNote = () => 'Each balance moves off "' + NAME + '" at the cut-over date, so the control does not change. The parties hold these figures from that date on, not month by month; the first file for a date stands (a held row is added by reversing that opening first).';

/** the objects of a plan row that may name the placeholder: a journal's lines, or the row's own data */
const slotsOf = (row) => (row.data ? (Array.isArray(row.data.lines) ? row.data.lines : [row.data]).filter((item) => item.placeholder) : []);

/** make the placeholder on one side when the shop has none → its party id. `ins` is move-in's list insert (side, party id) → list id */
async function ensure(conn, entity, side, ctx) {
  const local = require('./local-identity');
  if (side === 'customer') {
    const made = await local.addCustomer(conn, entity, { name: NAME, via: ctx.addedVia, number: false });
    if (made.refused) throw new Error('The placeholder customer "' + NAME + '" could not be made: ' + ((made.refused.error && made.refused.error.message) || 'refused'));
    return made.local.identity_id;
  }
  const minted = await local.mint(entity, NAME, { query: conn.query.bind(conn), kind: 'sup' });
  if (minted.error) throw new Error('The placeholder supplier "' + NAME + '" could not be made: ' + ((minted.error && minted.error.message) || 'refused'));
  await ctx.ins('supplier', minted.identity_id);
  return minted.identity_id;
}

/** apply, before anything posts: create the placeholder once per side that a plan row names, then give every such row its party id → { customer?, supplier? } */
async function resolve(conn, entity, planned, ctx) {
  const slots = planned.rows.flatMap(slotsOf);
  const ids = {};
  for (const side of ['customer', 'supplier']) {
    const needed = slots.filter((item) => item.placeholder === side);
    if (!needed.length) continue;
    ids[side] = (needed.find((item) => item.party_id) || {}).party_id || (findIn(ctx.world, side) || {}).party_id || (await ensure(conn, entity, side, ctx));
    needed.forEach((item) => {
      item.party_id = ids[side];
    });
  }
  return ids;
}

module.exports = { NAME, applies, sideOfRole, findIn, slotFor, openingRow, balancingLine, agedNote, resolve };
