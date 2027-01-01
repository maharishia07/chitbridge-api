/**
 * lib/bank-accounts.js — THE SHOP'S BANK ACCOUNTS, one Bank section of the vault each: the one writer of them while CB_BANK_SETTINGS is on.
 * OWNER     cb-settings
 * RISK      personal-data
 * OWNS      on() · list(entity, seat) · add · change · retire · bringBack · remove · refuseBankEdit (the older vault doors)
 * CALLED BY routes/governance.js · lib/profile.saveVault (the refusal)
 * FLOW      owner's press ──▶ lib/vault-locked (lock, strict read) ──▶ the section and its ledger changed on the same transaction ──▶ history row
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * ⚠️ account_ref comes from the page: the same press twice answers the same account. Retired is only `retired_on`; the ledger follows it.
 * ⚠️ Lengths per country are our working rule, NOT confirmed against an official source (see FORMATS).
 */
'use strict';
const crypto = require('crypto');
const { tailOf, masked, TAGS } = require('./bank-account-held');
const { changeVaultLocked, opened } = require('./vault-locked');

const on = () => process.env.CB_BANK_SETTINGS === 'on';
const KINDS = ['current', 'savings', 'overdraft', 'other'];
const REF = /^[A-Za-z0-9-]{8,40}$/;
const MAX_ROWS = 40, MAX_SECTIONS = 40;
/* what a person may type → the row's name. The number is account_no (iban where the country uses one). */
const FIELDS = { account_no: 'Account no.', iban: 'IBAN', bank_name: 'Bank name', ifsc: 'IFSC', bsb: 'BSB', swift: 'SWIFT / BIC', holder: 'Account holder', kind: 'Kind of account', currency: 'Currency', upi_id: 'UPI id', payid: 'PayID', limit_minor: 'Agreed limit', limit_until: 'Limit ends on' };
const CODES = ['account_no', 'iban', 'ifsc', 'bsb', 'swift'];
const FORMATS = { bsb: [/^\d{6}$/, 'A BSB has 6 digits.'], ifsc: [/^[A-Z]{4}0[A-Z0-9]{6}$/, 'An IFSC has 4 letters, a 0, then 6 letters or digits.'], swift: [/^[A-Z0-9]{8}([A-Z0-9]{3})?$/, 'A SWIFT code has 8 or 11 characters.'], account_no: [/^[A-Z0-9]{4,30}$/, 'An account number has 4 to 30 digits or letters.'], iban: [/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/, 'Check the IBAN: it starts with two letters and two digits.'] };

const refuse = (message, code, status) => Object.assign(new Error(message), { code, status: status || 422 });
const valueOf = (section, tag) => ((section.rows || []).find((row) => row.tag === tag) || {}).value || '';
const isBank = (section) => section.type === 'bank';
const numberOf = (section) => valueOf(section, 'account_no') || valueOf(section, 'iban') || (section.rows || []).filter((row) => TAGS.includes(row.tag)).map((row) => row.value)[0] || '';
/** the account's own id; a section typed on the older card has none yet, so one is read from what it holds */
/** the details an answer shows in full; every other row reaches a reader as its last four at most */
const SEEN = ['bank_name', 'ifsc', 'bsb', 'swift', 'holder', 'kind', 'currency', 'upi_id', 'payid', 'retired_on', 'limit_minor', 'limit_until'];
const asSeen = (row) => [row.tag, row.name, SEEN.includes(row.tag) ? row.value : tailOf(row.value)];
const refOf = (section) => valueOf(section, 'account_ref') || 'held-' + crypto.createHash('sha256').update(JSON.stringify([section.label, (section.rows || []).map(asSeen)])).digest('hex').slice(0, 24);

/** every bank section gets its reference before it is looked up or shown: one typed on the older card has none yet, and two that read
 *  alike are told apart in their order. Kept with the next write of the vault (an id is not a bank number, so no history row). */
function withRefs(vault) {
  const banks = vault.sections.filter(isBank), taken = new Set(banks.map((section) => valueOf(section, 'account_ref')).filter(Boolean));
  for (const section of banks.filter((one) => !valueOf(one, 'account_ref'))) {
    const base = refOf(section);
    let ref = base;
    for (let next = 2; taken.has(ref); next += 1) ref = base + '-' + next;
    taken.add(ref);
    section.rows = section.rows.filter((row) => row.tag !== 'account_ref').concat([{ name: 'Account id', value: ref, tag: 'account_ref' }]);
  }
  return vault;
}

/** the mod-97 check of an IBAN */
function ibanChecks(iban) {
  let rest = 0;
  for (const letter of iban.slice(4) + iban.slice(0, 4)) for (const digit of String(parseInt(letter, 36))) rest = (rest * 10 + Number(digit)) % 97;
  return rest === 1;
}

/** a calendar day written YYYY-MM-DD */
const isDay = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);
/** what one detail must also pass, beside its format → [passes, the sentence it is refused with] */
const RULES = {
  iban: [ibanChecks, 'The IBAN check digits do not match. Check the number.'],
  upi_id: [(text) => require('./profile').isUpiId(text), 'A UPI id looks like name@bank.'],
  kind: [(text) => KINDS.includes(text), 'The kind of account is one of: ' + KINDS.join(', ') + '.'],
  limit_minor: [(text) => /^[1-9]\d{0,12}$/.test(text), 'The agreed limit is an amount above zero.'],
  limit_until: [isDay, 'The day the limit ends is a date.'],
  currency: [(text) => /^[A-Z]{3}$/.test(text), 'A currency is three capital letters.']
};
/** the typed value as it is kept; '' = take the row away (a limit of 0 takes the limit away) */
function tidy(tag, typed) {
  const value = String(typed == null ? '' : typed).trim();
  if (!value || (tag === 'limit_minor' && value === '0')) return '';
  return CODES.includes(tag) ? value.replace(/[\s-]/g, '').toUpperCase() : value;
}
/** one typed value, stored clean, or the sentence it is refused with; '' = take the row away */
function clean(tag, typed) {
  const value = tidy(tag, typed);
  if (!value) return '';
  if (value.length > 80) throw refuse(FIELDS[tag] + ' is at most 80 characters.', 'BANK_FIELD_BAD');
  if (FORMATS[tag] && !FORMATS[tag][0].test(value)) throw refuse(FORMATS[tag][1], 'BANK_FIELD_BAD');
  if (RULES[tag] && !RULES[tag][0](value)) throw refuse(RULES[tag][1], 'BANK_FIELD_BAD');
  return value;
}

/** section rows with one tag set ('' removes it) */
function withRow(rows, tag, name, value) {
  const kept = rows.filter((row) => row.tag !== tag);
  return value ? kept.concat([{ name, value, tag }]) : kept;
}

/** a limit belongs to an overdraft: one kept from before the kind was changed stays on record, and is neither shown nor counted */
const inAnswer = (section, tag) => !!valueOf(section, tag) && (!tag.startsWith('limit_') || valueOf(section, 'kind') === 'overdraft');
/** the account as an answer: the number is its last four, except when the owner asked to see it */
function shown(section, ledger, show) {
  const number = numberOf(section);
  const out = { ref: refOf(section), name: section.label || valueOf(section, 'bank_name') || 'Bank account', number: show ? number : masked(tailOf(number)) };
  for (const tag of SEEN) if (inAnswer(section, tag)) out[tag] = valueOf(section, tag);
  if (ledger) Object.assign(out, { ledger_id: ledger.account_id, ledger_name: ledger.name, ledger_code: ledger.code, main: ledger.role === 'bank' });
  return out;
}

/** Accounts on? with the chart, or null when the shop keeps none */
async function books(db, entity) {
  const BooksLib = require('./books');
  const setting = await BooksLib.settingOf(db, entity);
  if (!(setting && setting.enabled)) return null;
  return { BooksLib, setting, chart: await require('./books-store').accounts(db, entity) };
}
const ledgerOfSection = (kept, section) => (kept ? kept.chart.find((item) => String(item.account_id) === valueOf(section, 'ledger_id')) : null) || null;

/** what has happened on each of these ledgers, one read → Map(ledger id → the word for it) */
async function usedOf(db, entity, ledgerIds) {
  const ids = ledgerIds.filter(Boolean);
  if (!ids.length) return new Map();
  const found = await db.query(
    `SELECT id, CASE WHEN EXISTS (SELECT 1 FROM journal_line WHERE entity_id = $1 AND account_id = id) THEN 'entries'
       WHEN EXISTS (SELECT 1 FROM bank_statement_file WHERE entity_id = $1 AND account_id = id) THEN 'a statement file' ELSE '' END AS used
     FROM unnest($2::uuid[]) AS id`, [entity, ids]);
  const marked = await require('./bank-rec-log').accountsMarked(db, entity, ids);
  return new Map(found.rows.map((row) => [String(row.id), row.used || (marked.has(String(row.id)) ? 'a bank matching or sign-off' : '')]));
}
const usedBy = async (db, entity, ledgerId) => (await usedOf(db, entity, [ledgerId])).get(String(ledgerId)) || '';

/** each account with an agreed limit gets what is drawn, left and past, from its own ledger; a balance on the country's overdraft ledger is named beside it, never added */
async function addLimits(db, entity, kept, accounts) {
  const limited = accounts.filter((one) => one.limit_minor && one.ledger_id);
  if (!limited.length) return;
  const overdraft = kept.chart.find((item) => item.role === 'bank_od');
  const ids = limited.map((one) => one.ledger_id).concat(overdraft ? [overdraft.account_id] : []);
  const standing = await require('./books-store-sql').accountNets(db, entity, ids); /* each ledger's standing balance, the books' own read */
  const today = require('./shop-clock').today(kept.setting);
  for (const one of limited) {
    one.limit = require('./bank-limit').state({ limit_minor: Number(one.limit_minor), limit_until: one.limit_until, balance_minor: standing.get(String(one.ledger_id)) || 0, today });
    const apart = overdraft ? standing.get(String(overdraft.account_id)) || 0 : 0;
    if (apart) one.overdraft_ledger = { name: overdraft.name, code: overdraft.code, owed_minor: -apart };
  }
}

/** the ledgers the Bank page offers and asks a statement of: a bank ledger in use, never cash; a clearing channel only once a statement file or a sign-off is held (cash-roles.isAskedForStatement) */
async function offeredLedgers(db, entity, chart) {
  const signing = await require('./bank-rec-log').ready();
  const found = await db.query(`SELECT a.account_id, ${require('./bank-statement-file').statementHeldSql('a', '$1', signing)} AS held FROM ledger_account a WHERE a.entity_id = $1`, [entity]);
  const held = new Set(found.rows.filter((row) => row.held).map((row) => String(row.account_id)));
  const { isAskedForStatement } = require('./cash-roles');
  return chart.filter((item) => item.active !== false && item.role !== 'cash' && isAskedForStatement(chart, item, held.has(String(item.account_id))));
}

/** the offered ledgers that no Bank section is linked to, each as a line of the list: its name, the last four kept on it, and that it has no details yet */
async function bareLedgers(db, entity, kept, vault) {
  if (!kept) return [];
  const taken = new Set(vault.sections.filter(isBank).map((section) => valueOf(section, 'ledger_id')));
  const bare = (await offeredLedgers(db, entity, kept.chart)).filter((item) => !taken.has(String(item.account_id)));
  if (!bare.length) return [];
  const digits = await require('./bank-last4').readLast4(db, entity);
  return bare.map((item) => ({ ref: 'ledger-' + item.account_id, name: item.name, number: masked(digits.get(item.account_id) || ''), no_details: true, ledger_id: item.account_id, ledger_name: item.name, ledger_code: String(item.code), main: item.role === 'bank' }));
}
/** in the order of the books; an account with no ledger stands last */
const inBookOrder = (one, two) => String(one.ledger_code || '~').localeCompare(String(two.ledger_code || '~'));

/** every account the shop keeps; `ref` + show: that one number in full (the route lets only the owner ask) */
async function list(entity, asked) {
  const { withEntity } = require('../db');
  return withEntity(entity, async (db) => {
    const held = await db.query('SELECT vault FROM entity_profile WHERE entity_id = $1', [entity]);
    const vault = withRefs(opened(held.rows[0] && held.rows[0].vault));
    const kept = await books(db, entity);
    const accounts = [];
    for (const section of vault.sections.filter(isBank)) accounts.push(shown(section, ledgerOfSection(kept, section), !!(asked && asked.show === refOf(section))));
    accounts.push(...(await bareLedgers(db, entity, kept, vault)));
    accounts.sort(inBookOrder);
    const used = await usedOf(db, entity, accounts.map((one) => one.ledger_id));
    for (const one of accounts) one.used = used.get(String(one.ledger_id)) || '';
    if (kept) await addLimits(db, entity, kept, accounts);
    const numbers = new Map(vault.sections.filter(isBank).map((section) => [refOf(section), numberOf(section)]));
    const checks = await require('./bank-checks').read(db, entity, kept, accounts, numbers);
    const posting = kept ? { transfer_days: require('./own-transfer').WINDOW_DAYS } : null; /* shown on the page, set where each lives */
    return { accounts, books: !!kept, checks, posting };
  });
}

/** another account already holding this number: refused by its name */
function refuseTwin(vault, section, number) {
  const twin = number && vault.sections.find((other) => other !== section && isBank(other) && numberOf(other) === number && valueOf(other, 'bank_name') === valueOf(section, 'bank_name'));
  if (twin) throw refuse('This number is already kept as ' + (twin.label || 'another account') + '. Change that one instead.', 'BANK_ACCOUNT_TWICE', 409);
}

/** the ledger's last four follows the number (only a four-digit tail is kept there) */
async function writeLast4(db, entity, ledgerId, number, by) {
  const last4 = tailOf(number);
  if (ledgerId && /^\d{4}$/.test(last4)) await require('./bank-last4').setLast4((e, fn) => fn(db), entity, { account_id: ledgerId, last4, by });
}

/** which ledger a new account is: one the owner picked, the main one while it is free, else a new one beside it */
async function ledgerFor(db, entity, vault, name, asked, by) {
  const kept = await books(db, entity);
  if (!kept) return '';
  const taken = new Set(vault.sections.map((section) => valueOf(section, 'ledger_id')).filter(Boolean));
  const main = kept.chart.find((item) => item.role === 'bank' && item.active !== false);
  if (!main) throw refuse('Accounts has no main bank account yet. Nothing was saved.', 'BANK_NO_MAIN', 409);
  if (asked && asked !== 'new') {
    const picked = kept.chart.find((item) => String(item.account_id) === String(asked) || String(item.code) === String(asked)); /* its id, or its code as the Bank page holds it */
    if (!picked || !require('./cash-roles').isBankLedger(kept.chart, picked)) throw refuse('That is not a bank account in Accounts.', 'BANK_LEDGER_BAD');
    if (taken.has(String(picked.account_id))) throw refuse('That account in Accounts is already used by another bank account.', 'BANK_LEDGER_TAKEN', 409);
    return String(picked.account_id);
  }
  if (!asked && !taken.has(String(main.account_id))) return String(main.account_id);
  const added = await kept.BooksLib.addAccount(db, entity, { name, parent_id: main.parent_id, by });
  return String(added.account_id);
}

const findSection = (vault, ref) => {
  const section = withRefs(vault).sections.find((one) => isBank(one) && refOf(one) === ref);
  if (!section) throw refuse('That bank account is not here. Open the page again.', 'BANK_ACCOUNT_GONE', 404);
  return section;
};
const room = (section) => { if (section.rows.length > MAX_ROWS) throw refuse('This account holds as many details as it can. Nothing was saved.', 'BANK_ACCOUNT_FULL', 409); };
const nameOf = (typed) => {
  const name = String(typed || '').trim();
  if (!name) throw refuse('Give the account a name.', 'BANK_FIELD_BAD');
  if (name.length > 80) throw refuse('The name is at most 80 characters.', 'BANK_FIELD_BAD');
  return name;
};
/** the typed fields onto the section; answers what the number was before */
function setFields(section, body) {
  const before = numberOf(section);
  for (const tag of Object.keys(FIELDS)) if (body[tag] !== undefined) section.rows = withRow(section.rows, tag, FIELDS[tag], clean(tag, body[tag]));
  return before;
}

/** a number whose last four a ledger without details already keeps belongs to that ledger: refused by its name, so one account never gets two ledgers */
async function refuseSecondLedger(db, entity, vault, number, asked) {
  if (asked && asked !== 'new') return;
  const tail = masked(tailOf(number));
  const held = tail && (await bareLedgers(db, entity, await books(db, entity), vault)).find((one) => !one.main && one.number === tail);
  if (held) throw refuse('This number is already on ' + held.name + ' in Accounts. Add the bank details there.', 'BANK_ACCOUNT_TWICE', 409);
}

/** add → { account } (the same ref twice answers the first one) */
async function addAccount(entity, body, by) {
  const ref = String(body.ref || '');
  if (!REF.test(ref) || ref.startsWith('held-')) throw refuse('The request has no id of its own. Open the page again.', 'BANK_REF_NEEDED', 422);
  return changeVaultLocked(entity, by, async (vault, db) => {
    const again = vault.sections.find((one) => isBank(one) && valueOf(one, 'account_ref') === ref);
    if (again) return { answer: { account: shown(again, ledgerOfSection(await books(db, entity), again)), again: true } };
    if (vault.sections.length >= MAX_SECTIONS) throw refuse('No more sections can be kept. Nothing was saved.', 'BANK_ACCOUNT_FULL', 409);
    const section = { type: 'bank', label: nameOf(body.name), rows: [{ name: 'Account id', value: ref, tag: 'account_ref' }] };
    setFields(section, body);
    if (!numberOf(section) && !valueOf(section, 'upi_id')) throw refuse('Give the account number, or a UPI id.', 'BANK_FIELD_BAD');
    refuseTwin(vault, section, numberOf(section));
    await refuseSecondLedger(db, entity, vault, numberOf(section), body.ledger);
    const ledgerId = await ledgerFor(db, entity, vault, section.label, body.ledger, by);
    section.rows = withRow(section.rows, 'ledger_id', 'Ledger in Accounts', ledgerId);
    await writeLast4(db, entity, ledgerId, numberOf(section), by);
    vault.sections.push(section);
    return { vault, answer: { account: shown(section, ledgerOfSection(await books(db, entity), section)) } };
  });
}

/** today where the shop is (its zone from its own row, books kept or not; books-hooks.dayOf decides the day) */
const shopDay = async (db, entity) => require('./shop-clock').today(await require('./crm-followups').zoneOfShop(db, entity));

/** a name typed for the account: the section takes it, and its ledger too unless it is the main one */
async function takeName(db, entity, { section, ledger, typed, by }) {
  if (typed === undefined || nameOf(typed) === section.label) return;
  section.label = nameOf(typed);
  if (ledger && ledger.role !== 'bank') await require('./books-account-rename').rename(db, entity, { accountId: ledger.account_id, name: section.label, by });
}

/** change the name or the details; a changed number keeps the old one in the account's history */
async function change(entity, ref, body, by) {
  return changeVaultLocked(entity, by, async (vault, db) => {
    const section = findSection(vault, ref);
    if (valueOf(section, 'retired_on')) throw refuse('This account is retired. Bring it back first.', 'BANK_ACCOUNT_RETIRED', 409);
    const kept = await books(db, entity), ledger = ledgerOfSection(kept, section);
    const before = setFields(section, body), after = numberOf(section);
    if (before && !after) throw refuse('A number can be changed, not emptied. Retire the account instead.', 'BANK_FIELD_BAD');
    if (before && before !== after) section.rows = section.rows.concat([{ name: 'Number until ' + (await shopDay(db, entity)), value: before, tag: 'account_was' }]);
    refuseTwin(vault, section, after);
    await takeName(db, entity, { section, ledger, typed: body.name, by });
    room(section);
    if (before !== after) await writeLast4(db, entity, ledger && ledger.account_id, after, by);
    return { vault, answer: { account: shown(section, ledger) } };
  });
}

const setActive = (db, entity, ledger, active, by) => db.query('UPDATE ledger_account SET active = $3 WHERE entity_id = $1 AND account_id = $2', [entity, ledger.account_id, active])
  .then(() => require('./books-store').logChange(db, entity, { by, table_name: 'ledger_account', row_id: ledger.account_id, field: 'active', old: String(!active), new: String(active) }));
const refuseMain = (ledger) => {
  if (ledger && ledger.role === 'bank') throw refuse('This is the main bank account: payments marked "by bank" go to it. If your bank changed, change its number.', 'BANK_MAIN_STAYS', 409);
};
/** what the ledger still holds, in minor units */
const balanceOf = async (db, entity, ledgerId) => (await require('./books-store-sql').accountNets(db, entity, [ledgerId])).get(String(ledgerId)) || 0;

/** retire a used account: kept with everything on it, offered no more; the rules naming its ledger are switched off and listed */
async function retire(entity, ref, by) {
  return changeVaultLocked(entity, by, async (vault, db) => {
    const section = findSection(vault, ref);
    const ledger = ledgerOfSection(await books(db, entity), section);
    refuseMain(ledger);
    if (valueOf(section, 'retired_on')) return { answer: { account: shown(section, ledger), rules_off: 0, again: true } };
    if (ledger && (await balanceOf(db, entity, ledger.account_id)) !== 0) throw refuse('This account still has a balance. Move it to another account first.', 'BANK_HAS_BALANCE', 409);
    section.rows = withRow(section.rows, 'retired_on', 'Retired on', await shopDay(db, entity));
    let rules = 0;
    if (ledger) {
      await setActive(db, entity, ledger, false, by);
      rules = await require('./bank-rules-rows').switchOffNaming(db, entity, ledger.account_id);
    }
    return { vault, answer: { account: shown(section, ledger), rules_off: rules } };
  });
}

/** offered again; the switched-off rules stay off until switched on */
async function bringBack(entity, ref, by) {
  return changeVaultLocked(entity, by, async (vault, db) => {
    const section = findSection(vault, ref);
    section.rows = withRow(section.rows, 'retired_on', '', '');
    const kept = await books(db, entity), ledger = ledgerOfSection(kept, section);
    if (ledger) await setActive(db, entity, ledger, true, by);
    return { vault, answer: { account: shown(section, ledger) } };
  });
}

/** delete an account nothing has happened on; its empty ledger is closed (the books never delete a ledger row) */
async function remove(entity, ref, by) {
  return changeVaultLocked(entity, by, async (vault, db) => {
    const section = findSection(vault, ref);
    const ledger = ledgerOfSection(await books(db, entity), section);
    refuseMain(ledger);
    if (ledger) await db.query('SELECT 1 FROM ledger_account WHERE entity_id = $1 AND account_id = $2 FOR UPDATE', [entity, ledger.account_id]);
    const used = await usedBy(db, entity, ledger && ledger.account_id);
    if (used) throw refuse('This account has ' + used + ', so it cannot be deleted. Retire it instead.', 'BANK_ACCOUNT_USED', 409);
    if (ledger) await setActive(db, entity, ledger, false, by);
    vault.sections = vault.sections.filter((one) => one !== section);
    return { vault, answer: { deleted: ref } };
  });
}

/** a save by an older door is refused when it would change a Bank section of the vault held */
async function refuseOlderDoor(entity, next) {
  const { withEntity } = require('../db');
  const held = await withEntity(entity, (db) => db.query('SELECT vault FROM entity_profile WHERE entity_id = $1', [entity]));
  refuseBankEdit(opened(held.rows.map((row) => row.vault)[0]), next);
}

/** the older doors (the vault card, an import) may no longer change a Bank section */
const banks = (vault) => JSON.stringify(((vault && vault.sections) || []).filter(isBank).map((section) => [section.label, section.rows.map((row) => [row.tag || '', row.name, row.value])]));
function refuseBankEdit(held, next) {
  if (banks(held) === banks(next)) return;
  const words = 'Change bank accounts on the Bank settings page.';
  throw Object.assign(new Error(words), { status: 409, code: 'BANK_EDIT_ON_SETTINGS', say: words });
}

module.exports = { on, list, add: addAccount, change, retire, bringBack, remove, refuseBankEdit, refuseOlderDoor, refOf, KINDS, FIELDS };
