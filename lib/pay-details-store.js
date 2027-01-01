'use strict';
/**
 * lib/pay-details-store.js — the database side of a person's pay details and the shop's pay items (PPL-51). Every statement runs inside the shop's own binding (RLS).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      PERSON the one proof a person is the shop's (also read by lib/pay-calc-store.js) · ready() · read(entity, identity, personId) · save(entity, identity, personId, value) · items(entity, identity) · saveItem(entity, identity, key, change)
 * CALLED BY routes/people.js (GET and PUT /:id/pay, GET /pay-items, PUT /pay-items/:key)
 * FLOW      route ──▶ ready (schema.hasTables: before b957/b958 run, a sentence, never a 500) ──▶ one read or one transaction ──▶ lib/pay-details shape
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * The person is proved to belong to the shop (lib/people.peopleSql) in the SAME statement that reads or writes, so another shop's person id answers like an unknown one.
 */
const { readBatch, withEntity } = require('../db');
const schema = require('./schema');
const people = require('./people');
const details = require('./pay-details');
const payItems = require('./pay-items');
const facts = require('./pay-facts-store');

/** are the two tables there? (b957, b958) → { pay, items } */
async function ready() {
  const found = await schema.hasTables(['employee_pay', 'pay_item']);
  return { pay: !!found.employee_pay, items: !!found.pay_item };
}

const COLUMNS = 'p.person_id, p.pay_basis, p.rate_minor, p.rate_currency, p.frequency, p.start_date::text AS start_date, p.end_date::text AS end_date, p.bank_enc, p.fund_name, p.fund_ref, p.pack_json, p.updated_at';
/** the shop's own stated money (its currency, else its country pack's; null when neither): country-setup's ONE reader */
const shopMoney = (person) => require('./country-setup').shopMoney(person.currency_code, person.country);
const PERSON = `SELECT i.identity_id, i.display_name, e.country, e.currency_code FROM identities e JOIN identities i ON i.parent_entity_id = e.identity_id AND ${people.peopleSql('i')} WHERE e.identity_id = $1 AND i.identity_id = ANY($2::uuid[])`; /* the ONE "is this the shop's person" statement: one person ([id]) for a read or a save, the people of a run for the calculation preview (lib/pay-calc-store.js) */

const UPSERT = `INSERT INTO employee_pay AS p (entity_id, person_id, pay_basis, rate_minor, rate_currency, frequency, start_date, end_date, bank_enc, fund_name, fund_ref, pack_json, retain_until, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (entity_id, person_id) DO UPDATE SET pay_basis = EXCLUDED.pay_basis, rate_minor = EXCLUDED.rate_minor, rate_currency = EXCLUDED.rate_currency, frequency = EXCLUDED.frequency, start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date,
         bank_enc = EXCLUDED.bank_enc, fund_name = EXCLUDED.fund_name, fund_ref = EXCLUDED.fund_ref, pack_json = EXCLUDED.pack_json, retain_until = EXCLUDED.retain_until, updated_at = now(), updated_by = EXCLUDED.updated_by
       RETURNING ${COLUMNS.replace(/p\./g, '')}`;

/** the fourteen values of the upsert, in order; empty text and dates become null, the bank and pack go in as JSON */
const upsertParams = (entity, identity, personId, next, bank) => [entity, personId, next.pay_basis, next.rate_minor, next.rate_currency, next.frequency, next.start_date, next.end_date || null, bank ? JSON.stringify(bank) : null, next.fund_name || null, next.fund_ref || null, JSON.stringify(next.pack || {}), details.retainUntil(next.end_date), identity];

/** the person's stored row: { known: false } when the person is not this shop's; { known: true, country, row } (row null before a first save) */
async function read(entity, identity, personId) {
  const [person, pay] = await readBatch(entity, identity, [
    { text: PERSON, params: [entity, [personId]] },
    { text: `SELECT ${COLUMNS} FROM employee_pay p WHERE p.entity_id = $1 AND p.person_id = $2`, params: [entity, personId] }
  ]);
  if (!person.rows[0]) return { known: false };
  return { known: true, country: person.rows[0].country, row: pay.rows[0] ? { ...pay.rows[0], ...(await facts.readOf(entity, identity, personId)) } : null };
}

/** the checks that come before any write → { stop: the answer } (a rate that would change currency, facts not available yet, facts that disagree) or { made: the facts plan } */
async function planned(client, entity, personId, old, next, value) {
  if (old && old.rate_currency && next.rate_currency !== old.rate_currency) return { stop: { known: true, currencyChange: old.rate_currency } };
  const made = await facts.plan(client, entity, personId, value);
  return made.unavailable || made.conflict ? { stop: { known: true, ...made } } : { made };
}

/** write the merged set in one transaction; the person is re-proved inside it → { known, saved: the view } or { known: true, incomplete: true } on a first save missing what a row needs */
async function save(entity, identity, personId, value) {
  return withEntity(entity, async (client) => {
    const person = await client.query(PERSON, [entity, [personId]]);
    if (!person.rows[0]) return { known: false };
    const old = (await client.query(`SELECT ${COLUMNS} FROM employee_pay p WHERE p.entity_id = $1 AND p.person_id = $2 FOR UPDATE`, [entity, personId])).rows[0] || null;
    const next = details.mergeRow(old, value, shopMoney(person.rows[0]));
    if (!next) return { known: true, incomplete: true };
    const plan = await planned(client, entity, personId, old, next, value);
    if (plan.stop) return plan.stop;
    const bank = value.bank === undefined ? (old ? old.bank_enc : null) : details.sealBank(value.bank);
    const saved = await client.query(UPSERT, upsertParams(entity, identity, personId, next, bank));
    const now = await facts.apply(client, { entity, identity, personId, note: value.change_note }, plan.made, old ? details.storedFields(old) : {}, next, value.bank !== undefined);
    return { known: true, saved: { ...details.shape(saved.rows[0]), ...now } };
  });
}

/** the shop's pay items: the pack's list with the shop's changes (before b958 runs: the pack's list alone) */
async function items(entity, identity, hasTable) {
  if (!hasTable) return payItems.merge([]);
  const [rows] = await readBatch(entity, identity, [{ text: 'SELECT item_key, label, enabled FROM pay_item WHERE entity_id = $1', params: [entity] }]);
  return payItems.merge(rows.rows);
}

/** how each person of the shop with pay details is paid, and nothing else: { person id: 'salary' | 'hourly' } (the pay run draws its hours box and says who has no pay details from it) */
async function bases(entity, identity) {
  const [found] = await readBatch(entity, identity, [{ text: 'SELECT person_id::text AS person, pay_basis FROM employee_pay WHERE entity_id = $1', params: [entity] }]);
  return Object.fromEntries(found.rows.map((row) => [row.person, row.pay_basis]));
}

/** change one item's enabled and/or label (kind and ledger role come from the pack's default) → the item */
async function saveItem(entity, identity, key, change) {
  const base = payItems.defaultOf(key);
  await withEntity(entity, (client) =>
    client.query(
      `INSERT INTO pay_item (entity_id, item_key, kind, label, ledger_role, enabled, updated_by) VALUES ($1, $2, $3, COALESCE($4, $5), $6, COALESCE($7, true), $8)
       ON CONFLICT (entity_id, item_key) DO UPDATE SET label = COALESCE($4, pay_item.label), enabled = COALESCE($7, pay_item.enabled), updated_at = now(), updated_by = $8`,
      [entity, key, base.kind, change.label === undefined ? null : change.label, base.label, base.ledger_role, change.enabled === undefined ? null : change.enabled, identity]
    )
  );
  return (await items(entity, identity, true)).find((row) => row.item_key === key);
}

module.exports = { ready, read, save, items, saveItem, bases, PERSON };
