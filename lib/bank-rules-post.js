// @stage tested
// CALLED BY lib/bank-rules-post-route.js (post) and lib/bank-rules-save-route.js (switch on / off)
// @stage-note [BOOKS · BANK] A rule a person switched on posts its line while a person has the statement open. Off unless BOOKS_BANK_AUTOPOST=1 and b982 has run.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules-post.js - requirement 7 (FIN-266): rules that post by themselves.
 * OWNS      switchRule(e, asked, req) (post_on / post_off) · saveAndSwitch(e, list, req, deps) · postLines(req, body, deps) · mayPostByRules(req) · stillAllowed(...); which rule may: lib/bank-rules-may-post
 * FLOW      line facts from the page ──▶ the book's own stored rules decide (engine ruled) ──▶ every "leave it for a person" case ──▶ ONE write by the books writer, with
 *           the look "already in the books?" before it and the run record after it, all in the entry's transaction, under one lock per bank account
 * ⭐ THE PAGE SENDS FACTS ONLY. The rule, the account, the tax kind and the narration are the server's. Of the page only the bank line's own words go into an entry, cut as a hand entry cuts them.
 * ⭐ WHO: the person who switched it on is asked again at every posting (grant, seat, firm, client); the person with the statement open must be allowed to post too.
 * ⭐ WHEN IN DOUBT IT WAITS. A wait is an answer, not an error.
 * OWNER     cb-finance
 * RISK      money (an entry nobody pressed for)
 */
const Rows = require('./bank-rules-rows');
const Grants = require('./books-grant');
const Schema = require('./schema');
const Conditions = require('./bank-rule-conditions');
const { heldHere } = require('./books-approval');
const { isTheAccountant } = require('./books-readers');
const Match = require('./bank-recon-match');
const Posting = require('./bank-rule-posting'); /* what holds for posting by itself: the limits, the month's total, the word that took the line */
const { taxFactsOf, taxPlan } = require('./bank-rules-post-tax');
const { ruled } = Match;
const { lineInBooks } = require('./bank-line-in-books');
const { boundRead } = require('./bound-read');
const { notSwitchable, ledgerFor, upperUnder } = require('./bank-rules-may-post');
const { refuse } = require('./bank-rec-log');

const MOST_LINES = 200;
const NARRATION_MOST = 300; /* books-input takes no longer narration */
const MOST_STATEMENT_REFS = 2000;
/** WHY A LINE WAITS: the one list, reason → sentence; the answer carries both (reasons of a 200 answer, not refusals, so not in the error register). No party name, bill number or amount */
const WAITS = {
  RULE_WAIT_TWO_RULES: 'Two rules answer differently: choose.', RULE_WAIT_OVER_LIMIT: 'Over the rule\'s limit: please look.', RULE_WAIT_AMOUNT: 'The amount is outside the rule\'s conditions: please look.', RULE_WAIT_OVER_MONTH: 'Over the rule\'s total for this month: please look.', RULE_WAIT_LIMIT_CURRENCY: 'The rule\'s limit is in another currency: switch it on again.', RULE_WAIT_SWITCHER: 'The person who switched it on no longer has access.',
  RULE_WAIT_CURRENCY: 'The statement is not in the book\'s currency.', RULE_WAIT_ACCOUNT: 'This is not a bank account: add it yourself.', RULE_WAIT_NO_ACCOUNT: 'The rule\'s account needs a person.',
  RULE_WAIT_GST: 'The tax on this needs a person.', RULE_WAIT_NO_TAX_KIND: 'The rule names no tax kind: add it yourself.', RULE_WAIT_TAX_INVOICE: 'The supplier\'s tax invoice is needed: add it yourself.', RULE_WAIT_COUNTRY: 'Posting by rules is not available for this country yet.', RULE_WAIT_TAX_OFFICE: 'Tax office payment: record it yourself.', RULE_WAIT_OWN_TRANSFER: 'Your own transfer: match both sides.',
  RULE_WAIT_OPEN_BILL: 'Fits an open bill: match it.', RULE_WAIT_SIGNED_OFF: 'This month\'s bank statement is signed off.', RULE_WAIT_TAX_CLOSED: 'The tax for this period is closed.', RULE_WAIT_TAX_UNREAD: 'Whether the tax for this period is closed could not be read: add it yourself.',
  RULE_WAIT_OPEN_INVOICE: 'Fits an open invoice: match it.', RULE_WAIT_NOT_INCOME: 'This may not be income: add it yourself.',
  RULE_WAIT_SAME_AMOUNT: 'The same amount is already in your books: check.', RULE_WAIT_POSTED_BEFORE: 'Posted once already: add it yourself.', RULE_WAIT_REFUSED: 'The books did not take it: add it yourself.', RULE_WAIT_RULE_CHANGED: 'The rule was changed or switched off while this ran.'
};
const wait = (ref, reason, took) => Object.assign({ ref, reason, why: WAITS[reason] }, took ? { took } : null); /* took: the rule's own word that took the line */
/** a stop inside the write's transaction: nothing is kept, the line waits */
const stop = (code) => Object.assign(new Error(WAITS[code]), { ruleWait: code });

/** the one refusal of a seat that may not have rules post: 403 at both doors */
const mayNot = (words) => Object.assign(new Error(words), { code: 'RULES_MAY_NOT_POST' });
const notMigrated = (done) => Object.assign(new Error('Posting by rules is not switched on for this book yet. ' + done), { code: 'BOOKS_NOT_MIGRATED' });

/** is posting by rules switched on for this server and this database? */
async function isOn() {
  if (process.env.BOOKS_BANK_AUTOPOST !== '1') return false;
  return (await Rows.postingColumns()) && (await Schema.hasTable('bank_rule_run'));
}
/** who is asking: the real person, and the grant when the request acts under one */
function personOf(req) {
  const real = req.realIdentity || req.identity || {};
  return { id: real.identity_id || null, name: real.display_name || null, grant: req.acting_for_grant || null };
}
/** THE seat question of posting by rules: requirement 21's "is this the accountant" (owner · the shop's whole-business accountant · an adviser firm that can edit), and for a firm a live right to post */
function mayPostByRules(req) {
  return !!req && !!req.identity && isTheAccountant(req) && (!req.acting_for_grant || req.acting_bank_write === true); /* acting_bank_write: set by the grant front only for adviser_posts with no cap */
}
/** THE ONE GATE, at the switch and at every run: the seat above, and the same "does this wait for the owner" POST /events asks (lib/books-approval), so a hold added there holds here */
async function mayNow(req, entity) {
  return mayPostByRules(req) && !(await heldHere(req, entity, 'event', {}));
}

/** the person as the database has them now, or null when gone, removed or deactivated */
async function personNow(personId) {
  const person = (await boundRead(require('../db').query, personId, 'SELECT identity_id::text AS identity_id, parent_entity_id::text AS parent_entity_id, identity_type, hat, access_level, whole_entity, can_see_costs, break_status FROM identities WHERE identity_id = $1::uuid', [personId])).rows[0];
  if (require('./owner').asksNoBranch(person)) person.no_branch = await require('./owner').noBranch(person.parent_entity_id, require('../db').query, boundRead);
  return person && !['removed', 'deactivated'].includes(person.break_status) ? person : null;
}
/** switched on by the owner or a person of the shop: still of this shop, still through the gate, still sees costs */
async function shopSeatAllows(handle, entity, person) {
  if (person.identity_id !== entity && person.parent_entity_id !== entity) return false;
  const seat = { identity: person };
  return (await mayNow(seat, entity)) && !(await require('./cost').isCostBlind(seat, entity));
}
/** a live grant of this book's owner that lets a firm post without approval and without a limit */
async function grantThatPosts(handle, entity, grantId) {
  if (!(await Grants.liveById(handle, entity, grantId))) return null;
  const grant = await Grants.postingTermsOf(handle, entity, grantId);
  if (!grant || grant.posting !== 'adviser_posts') return null;
  if (!(await Grants.seesCosts(handle, entity, grantId))) return null; /* the owner took cost sight away: the firm's switch waits */
  return grant.posting_cap_minor == null ? grant : null;
}
/** a staff member of the firm counts only with the whole business, the right to change and sight of costs */
function isFullStaffOf(person, firm) {
  if (person.parent_entity_id !== firm || person.whole_entity !== true) return false;
  return require('./access').canEdit(person) && person.can_see_costs !== false;
}
/** switched on under a grant: the grant still posts, the person is the firm or its full staff, and no outcome holds them */
async function firmSeatAllows(handle, entity, grantId, person) {
  const grant = await grantThatPosts(handle, entity, grantId);
  if (!grant) return false;
  const lead = person.identity_id === grant.grantee_entity;
  if (!lead && !isFullStaffOf(person, grant.grantee_entity)) return false;
  return !(await Grants.holdsOutcome(handle, grant, { owner: lead, manager: person.hat === 'manager', actor: person.identity_id }));
}
/** the person who switched it on, asked again from the seat AS IT IS NOW */
async function stillAllowed(handle, entity, rule) {
  const person = await personNow(rule.auto_by);
  if (!person) return false;
  return rule.auto_grant_id ? firmSeatAllows(handle, entity, rule.auto_grant_id, person) : shopSeatAllows(handle, entity, person);
}

/** is this a switch request, with no other field? */
function isSwitchRequest(asked) {
  const keys = Object.keys(asked || {});
  if (keys.some((name) => !['act', 'id', 'limit_minor'].includes(name))) return false;
  return ['post_on', 'post_off'].includes((asked || {}).act) && !!asked.id;
}
/** why this stored rule may not post up to this limit, or null */
async function whyNotOn(handle, entity, asked, req) {
  const rule = (await Conditions.read(handle, entity)).conditions.find((one) => one.id === asked.id);
  if (!rule || !rule.on) return 'That rule is not in this book, or it is switched off.';
  const why = upperUnder(rule.when || {}, asked.limit_minor, require('./books').curOf(req.books)) || notSwitchable(rule, asked.limit_minor, await require('./books-store').accounts(handle, entity), require('./books').packOf(req.books));
  if (why) return why;
  const claims = !(rule.answer || {}).tax_kind && require('./tax-facts').taxStandingOn({ answer: await require('./country-setup').registrationOfShop(entity) }).claims === 'yes';
  return claims ? 'Say the tax kind in the rule first: a registered business posts no tax it was not told.' : null;
}
/** after a save: a rule that still posts by itself may not be left with its highest amount under that; thrown inside the save's transaction, so nothing is kept */
async function mustHoldLimits(handle, entity, list, currency) {
  const ids = (Array.isArray(list) ? list : []).filter((one) => one && one.act === 'save').map((one) => String(one.id).toLowerCase());
  if (!ids.length || !(await isOn())) return;
  const held = (await Rows.writtenRows(handle, entity, MOST_LINES)).filter((row) => row.auto_at && ids.includes(row.rule_id));
  const why = held.map((row) => upperUnder(row.when_json, Number(row.auto_max_minor), currency)).find(Boolean);
  if (why) throw refuse(why + ' Nothing was changed.');
}
/** switch one stored rule on, when it is in this book and may post */
async function switchOn(handle, entity, asked, req) {
  const why = await whyNotOn(handle, entity, asked, req);
  if (why) throw refuse(why + ' Nothing was changed.');
  return { written: await Rows.startPosting(handle, entity, asked.id, asked.limit_minor, require('./books').curOf(req.books), personOf(req)) };
}
/** a rule switched on again keeps "post by itself" only after the same checks, in the name of the person pressing "on" now; otherwise it is emptied and said → the sentence, or null */
async function postAgain(handle, entity, id, req) {
  const kept = (await Rows.writtenRows(handle, entity, MOST_LINES)).find((row) => row.rule_id === id && row.auto_at);
  if (!kept) return null;
  const limit = Number(kept.auto_max_minor);
  const why = (await mayNow(req, entity)) ? await whyNotOn(handle, entity, { id, limit_minor: limit }, req) : 'You may not have a rule post by itself.';
  if (!why) return (await switchOn(handle, entity, { id, limit_minor: limit }, req)) && null;
  await Rows.stopPosting(handle, entity, id, personOf(req).id);
  return 'This rule is on and only suggests. ' + why;
}
/** post_on { id, limit_minor } / post_off { id } on the book's own rule → { written } */
async function switchRule(entity, asked, req) {
  if (!(await isOn())) throw notMigrated('Nothing was changed.');
  if (!(await mayNow(req, entity))) throw mayNot('Only the owner, or an accountant whose entries are not held for the owner, can change this. Nothing was changed.');
  if (!isSwitchRequest(asked)) throw refuse('Send { act: post_on, id, limit_minor } or { act: post_off, id }.', 'UNKNOWN_FIELD');
  return require('../db').withEntity(entity, async (handle) => {
    if (asked.act === 'post_off') return { written: (await Rows.stopPosting(handle, entity, asked.id, personOf(req).id)) };
    return switchOn(handle, entity, asked, req);
  });
}

/**
 * a save that carries "post by itself, up to" (post_limit_minor), or switches a rule on again: written and checked in ONE transaction, in the name of the person asking, with every check of the switch.
 * A limit that is refused takes the save back with it, so a rule is never left saved with posting quietly off; a rule switched on that may no longer post says so (note) → what the save answers
 */
async function saveAndSwitch(entity, list, req, deps) {
  const limits = list.filter((one) => one && one.post_limit_minor !== undefined);
  if (limits.length && !(await isOn())) throw notMigrated('Nothing was changed.');
  if (limits.length && !(await mayNow(req, entity))) throw mayNot('Only the owner, or an accountant whose entries are not held for the owner, can have a rule post by itself. Nothing was changed.');
  const Rules = require('./bank-rules');
  return require('../db').withEntity(entity, async (handle) => {
    const saved = await Rules.write(handle, entity, req.body, deps.byOf(req), deps.actingOf(req));
    for (const item of limits) await switchOn(handle, entity, { id: String(item.id).toLowerCase(), limit_minor: item.post_limit_minor }, req);
    const again = (await isOn()) ? list.filter((one) => one && one.act === 'on') : [], notes = [];
    for (const item of again) notes.push(await postAgain(handle, entity, String(item.id).toLowerCase(), req));
    await mustHoldLimits(handle, entity, list, require('./books').curOf(req.books));
    const note = notes.filter(Boolean).join(' ');
    return Object.assign({}, saved, { conditions: (await Conditions.read(handle, entity)).conditions }, note ? { note } : null);
  });
}

/** an object with none but these names */
const hasOnly = (given, names) => !!given && typeof given === 'object' && !Array.isArray(given) && Object.keys(given).every((name) => names.includes(name));
const isAmount = (one) => Number.isSafeInteger(one.amount_minor) && require('./books-money-ops').signMinor(one.amount_minor) === 1 && ['in', 'out'].includes(one.side);
const isShortText = (one) => String(one.description || '').length <= 500 && String(one.reference || '').length <= 140;
/** the facts of one statement line, and nothing else */
function isLineFact(one) {
  if (!hasOnly(one, ['ref', 'date', 'amount_minor', 'side', 'description', 'reference'])) return false;
  if (!/^bank:[0-9a-f]{24}-\d{1,4}$/.test(String(one.ref)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(one.date))) return false;
  return isAmount(one) && isShortText(one);
}
const isLineList = (lines) => Array.isArray(lines) && lines.length > 0 && lines.length <= MOST_LINES && lines.every(isLineFact);
const isStatementRefs = (refs) => refs === undefined || (Array.isArray(refs) && refs.length <= MOST_STATEMENT_REFS && refs.every((ref) => /^bank:/.test(String(ref))));
/** the body of a post, checked: facts of lines only */
function askOf(body) {
  const ok = hasOnly(body, ['account', 'currency', 'lines', 'statement_refs', 'statement_file_id']) && typeof body.account === 'string' && /^[A-Z]{3}$/.test(String(body.currency)) && isLineList(body.lines) && isStatementRefs(body.statement_refs);
  if (!ok) throw refuse('Send { account, currency, lines: [{ ref, date, amount_minor, side, description, reference }], statement_refs, statement_file_id }.', 'UNKNOWN_FIELD');
  require('./bank-statement-undo').fileIdOf(body); /* not an id: refused once, before any line */
  return body;
}
/** a stored row → the rule the engine reads, with what posting needs */
const engineRule = (row) => ({ id: row.rule_id, place: row.place, side: row.side, when: row.when_json, has: '', event: row.answer, source: { at: row.made_at }, row });
const engineLine = (line) => ({ narration: line.description || '', ref: line.reference || '', date: line.date, debit_minor: line.side === 'out' ? line.amount_minor : 0, credit_minor: line.side === 'in' ? line.amount_minor : 0 });
/** the answer for the switched-on rule that fits: over its limit (or the lower one of the group that fits), or a limit given in another money than the book's, it waits */
function withinLimit(line, rule, currency, account) {
  if (currency && rule.auto_max_currency !== currency) return { rule, reason: 'RULE_WAIT_LIMIT_CURRENCY' };
  const most = Posting.postLimit({ when: rule.when_json }, engineLine(line), account, Number(rule.auto_max_minor));
  return Match.overPostLimit(engineLine(line), most) ? { rule, reason: 'RULE_WAIT_OVER_LIMIT' } : { rule };
}
/** would a switched-on rule fit but for its own amount condition? */
function fitsButForAmount(line, posting, account) {
  const open = (set) => Object.assign({}, set, { amount_to: undefined });
  const wide = posting.map((rule) => Object.assign({}, rule, { when: Object.assign(open(rule.when), rule.when.any_of ? { any_of: rule.when.any_of.map(open) } : {}) }));
  const near = ruled(engineLine(line), wide, line.side, account);
  if (!near) return null;
  const overLimit = near.clash || Match.overPostLimit(engineLine(line), Number(near.row.auto_max_minor)); /* under the posting limit: it is a condition of the rule that the amount fails */
  return { reason: overLimit ? 'RULE_WAIT_OVER_LIMIT' : 'RULE_WAIT_AMOUNT' };
}
/** what a rule would write, for comparing two answers */
const entryOf = (answer) => JSON.stringify([answer.type, answer.class, answer.tax_kind || '', answer.party || '']);
/** is the rule that leads among all rules another one, with another entry, than the switched-on one? the person's order put a different answer first */
function isOverruled(leader, won) {
  return !!leader && leader.row.rule_id !== won.row.rule_id && entryOf(leader.row.answer || {}) !== entryOf(won.row.answer || {});
}
/** which switched-on rule takes this line → { rule } | { reason } | null (no rule of these posts it: nothing to say) */
function ruleFor(line, rules, account, currency) {
  const all = ruled(engineLine(line), rules, line.side, account);
  if (all && all.clash) return { reason: all.over ? 'RULE_WAIT_OVER_LIMIT' : 'RULE_WAIT_TWO_RULES' };
  const posting = rules.filter((rule) => rule.row.auto_at);
  const won = ruled(engineLine(line), posting, line.side, account);
  if (!won) return fitsButForAmount(line, posting, account);
  return isOverruled(all, won) ? { rule: won.row, reason: 'RULE_WAIT_TWO_RULES' } : withinLimit(line, won.row, currency, account);
}
/** the statement the entries are to be tied to is one this book keeps, for this account */
async function keptStatement(handle, entity, fileId, ledger) {
  const found = (await require('./schema').hasTable('bank_statement_file')) && (await handle.query('SELECT 1 FROM bank_statement_file WHERE id = $1 AND entity_id = $2 AND account_id = $3', [fileId, entity, ledger.account_id])).rows.length > 0;
  if (!found) throw refuse('That statement is not one kept for this bank account. Nothing was posted.');
}
/** everything the book says once for the whole statement */
async function bookOf(handle, entity, req, asked, deps) {
  const chart = await require('./books-store').accounts(handle, entity);
  const ledger = chart.find((account) => account.code === asked.account);
  if (!ledger) throw refuse('That bank account is not in this book. Nothing was posted.');
  if (asked.statement_file_id) await keptStatement(handle, entity, asked.statement_file_id, ledger);
  const open = (await require('./bank-open').openDocuments(handle, entity, { names: await deps.partyNames(handle, entity), currency: deps.curOf(req) }));
  const tax = await taxFactsOf(handle, entity, require('./books').packOf(req.books), deps.curOf(req));
  return { chart, ledger, bills: open.open_items.filter((doc) => doc.side === 'supplier'), invoices: open.open_items.filter((doc) => doc.side === 'customer'), parties: open.parties, tax, setting: req.books, pack: require('./books').packOf(req.books), taxWords: taxOfficeWords(require('./books').packOf(req.books)), currency: deps.curOf(req), country: String(require('./books').packOf(req.books).country || '').toUpperCase() };
}
/** does the line name, or match the figure of, an open supplier bill (money out) or customer invoice (money in)? */
function fitsOpenBill(line, book) {
  const open = (line.side === 'in' ? book.invoices : book.bills) || [];
  if (open.some((doc) => doc.open_minor === line.amount_minor)) return true;
  const said = ' ' + String(line.description || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ') + ' ';
  const owed = new Set(open.map((doc) => String(doc.party)));
  return book.parties.some((party) => owed.has(party.id) && String(party.name).toUpperCase().split(/[^A-Z0-9]+/).some((word) => word.length >= 4 && said.includes(' ' + word + ' ')));
}
/** words for money moved between the shop's own accounts, the same everywhere */
const OWN_MOVE = /\b(TRANSFER|TFR|XFER|SWEEP)\b/;
/** the words that say a line paid the tax office: the pack's own list and its name for the tax. A pack with no list gives none, and then no rule posts */
function taxOfficeWords(pack) {
  const listed = ((((pack || {}).bank || {}).keywords || {}).default || {}).tax_office || [];
  if (!listed.length) return [];
  const tax = require('./pack-words').wordsFor(pack).taxName;
  return listed.concat(['TAXATION'], tax ? [tax + ' PAYMENT'] : []).map((word) => String(word).toUpperCase());
}
/** money coming in that says it may be something else than income */
const NOT_INCOME = /\b(REVERSAL|REVERSED|REFUND|RETURNED|LOAN)\b/;
/** tax office, own transfer, or money in that may not be income, by what the line says */
function wordsWait(line, taxWords) {
  const said = ' ' + String(line.description || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ') + ' ';
  if (taxWords.some((word) => said.includes(' ' + word + ' '))) return 'RULE_WAIT_TAX_OFFICE';
  if (OWN_MOVE.test(said)) return 'RULE_WAIT_OWN_TRANSFER';
  return line.side === 'in' && NOT_INCOME.test(said) ? 'RULE_WAIT_NOT_INCOME' : null;
}
/** the reasons the rule's answer and the book's set-up give → a reason, or null */
function answerWait(answer, book, currency, line) {
  if (currency !== book.currency) return 'RULE_WAIT_CURRENCY';
  if (!require('./cash-roles').isBankLedger(book.chart, book.ledger) || (book.ledger.currency || book.currency) !== book.currency) return 'RULE_WAIT_ACCOUNT';
  const to = ledgerFor(book.chart, answer, line.side);
  if (!to) return 'RULE_WAIT_NO_ACCOUNT';
  const plan = taxPlan(line, answer, book.tax);
  if (plan.wait) return plan.wait;
  return to.role === 'interest_received' && plan.tax_minor ? 'RULE_WAIT_GST' : null; /* interest carries no tax of its own: a taxed kind on it is a mistake */
}
/** the reasons known before the write → a reason, or null */
async function waitsFirst(handle, entity, line, rule, book, currency) {
  const early = answerWait(rule.answer || {}, book, currency, line) || wordsWait(line, book.taxWords);
  if (early) return early;
  if (fitsOpenBill(line, book)) return line.side === 'in' ? 'RULE_WAIT_OPEN_INVOICE' : 'RULE_WAIT_OPEN_BILL';
  return waitsNow(handle, entity, line, rule, book);
}
/**
 * Is the line's own return period closed? The books' one answer (books-cashflow-return closedReturnsOf), so a close with nothing to set off counts too; what cannot be read waits. → a reason, or null
 */
async function taxWaits(handle, entity, line, book) {
  const Returns = require('./books-cashflow-return'), closed = await Returns.closedReturnsOf(handle, entity, book.setting);
  if (!closed) return 'RULE_WAIT_TAX_UNREAD';
  if (!closed.size) return null;
  const table = Returns.returnPeriodsAround(book.pack, line.date, await Returns.heldQuery(handle, entity, book.pack));
  if (!table.ok) return 'RULE_WAIT_TAX_UNREAD';
  return table.periods.some((item) => item.start <= line.date && line.date <= item.end && closed.has(item.period)) ? 'RULE_WAIT_TAX_CLOSED' : null;
}
/** the reasons that can appear while a run goes on: asked first, and AGAIN inside the transaction of the write → a reason, or null */
async function waitsNow(handle, entity, line, rule, book) {
  if ((await require('./bank-rec-log').signedOver(handle, entity, [book.ledger.account_id], line.date)).length) return 'RULE_WAIT_SIGNED_OFF';
  const taxed = await taxWaits(handle, entity, line, book);
  if (taxed) return taxed;
  return (await stillAllowed(handle, entity, rule)) ? null : 'RULE_WAIT_SWITCHER';
}
/** marks each rule that posts and whose switcher may no longer: it looks switched on and posts nothing, so the list says it */
async function markWaiting(handle, entity, rules) {
  if (!rules.some((rule) => rule.posts)) return rules;
  const rows = new Map((await Rows.writtenRows(handle, entity, MOST_LINES)).map((row) => [row.rule_id, row]));
  const asked = new Map(); /* one question per person and grant, however many rules they switched on */
  for (const rule of rules.filter((one) => one.posts && rows.has(one.id))) {
    const row = rows.get(rule.id), seat = row.auto_by + ' ' + (row.auto_grant_id || '');
    if (!asked.has(seat)) asked.set(seat, await stillAllowed(handle, entity, row));
    if (!asked.get(seat)) rule.posts.waiting = 'Waiting: the person who switched it on has lost access.';
  }
  return rules;
}
const isSameTime = (one, two) => new Date(one).getTime() === new Date(two).getTime();
/** is the stored rule still the one this run read? the row is held until the entry is written, so a switch waits its turn */
async function unchanged(handle, entity, rule) {
  const now = await Rows.lockedRule(handle, entity, rule.rule_id);
  if (!now || !now.is_on || !now.auto_at) return false;
  return isSameTime(now.auto_at, rule.auto_at) && isSameTime(now.made_at, rule.made_at) && Number(now.auto_max_minor) === Number(rule.auto_max_minor);
}
/** does any set of the rule ask for a total for the month? */
const asksMonth = (when) => [when].concat(when.any_of || []).some((set) => set.month_total_to_minor != null);
/**
 * the total for the month: what this rule already posted that month plus this line. Read inside the entry's transaction, under a lock of this rule and month,
 * so two presses at once cannot both pass → a reason, or null
 */
async function monthWaits(handle, entity, line, rule, book, account) {
  const when = rule.when_json || {};
  if (!asksMonth(when)) return null;
  await require('./xact-lock').lockKeys(handle, entity, ['bankrulemonth|' + rule.rule_id + '|' + line.date.slice(0, 7)]);
  const counted = await Rows.monthPosted(handle, entity, rule.rule_id, line.date, book.currency);
  return Posting.overMonth({ when }, engineLine(line), account, counted) ? 'RULE_WAIT_OVER_MONTH' : null;
}
/** the look before and the record after, both inside the entry's transaction */
function doorOf(entity, line, rule, book, asked, person) {
  return {
    before: async (handle) => {
      await require('./xact-lock').lockKeys(handle, entity, ['bankrule|' + book.ledger.account_id]);
      if (!(await unchanged(handle, entity, rule))) throw stop('RULE_WAIT_RULE_CHANGED');
      const late = await waitsNow(handle, entity, line, rule, book);
      if (late) throw stop(late);
      const there = await lineInBooks(handle, entity, { ref: line.ref, account_id: book.ledger.account_id, side: line.side, amount_minor: line.amount_minor, date: line.date, days: { typed: 45, line: 3 }, statement_refs: asked.statement_refs });
      if (there) throw stop(there.why === 'posted_before' ? 'RULE_WAIT_POSTED_BEFORE' : 'RULE_WAIT_SAME_AMOUNT');
      const over = await monthWaits(handle, entity, line, rule, book, asked.account);
      if (over) throw stop(over);
    },
    after: async (handle, written) => {
      if (!written || written.duplicate || !written.entry_id) throw stop('RULE_WAIT_POSTED_BEFORE');
      await Rows.addRun(handle, entity, { entry_id: written.entry_id, line_ref: line.ref, rule, amount_minor: line.amount_minor, currency: book.currency, person });
    }
  };
}
/** the entry a rule writes: the server's words only. Money out is an expense with its input tax; money in is other income with the tax collected on it */
function entryBody(line, rule, book, fileId) {
  const answer = rule.answer || {};
  const bank = book.ledger.role === 'bank' ? 'bank' : book.ledger.code;
  const direction = line.side === 'in' ? { kind: 'other_income', into: bank } : { kind: 'expense', paid_from: bank };
  const words = String(line.description || '').replace(/\s+/g, ' ').trim().slice(0, 120); /* as a hand entry from the statement cuts them (bank-recon) */
  const narration = 'Bank statement ' + line.date + ': ' + (words || require('./books-narration').NO_WORDS); /* as every entry posted from the bank; which rule and which version is kept in bank_rule_run, written in this same transaction */
  const body = Object.assign(direction, { class: answer.class, date: line.date, amount_minor: line.amount_minor, client_ref: line.ref, narration: narration.slice(0, NARRATION_MOST) });
  if (fileId) body.statement_file_id = fileId; /* "Undo this statement" takes the entry back with the rest */
  const taxed = taxPlan(line, answer, book.tax).tax_minor;
  if (!taxed) return body;
  body.amount_minor = require('./money').diffMinor(line.amount_minor, taxed, book.currency);
  return Object.assign(body, line.side === 'in' ? { output_tax_minor: taxed } : { input_tax_minor: taxed, tax_invoice: 'not_asked' }); /* nobody saw the paper: where one is needed the credit stays out of the return until a person confirms */
}
/** what a failed write means for the line → a wait reason; anything that is not the books saying no is thrown on */
function reasonOfFailure(failure, entity) {
  if (failure.ruleWait) return failure.ruleWait;
  if (failure.code === '23505') return 'RULE_WAIT_POSTED_BEFORE';
  if (!(failure.refused || failure.code === 'BOOKS_REFUSED' || failure.code === 'BOOKS_BAD_REQUEST')) throw failure;
  require('./logger').warn('bank rule post refused by the books', { entity, code: failure.code || null, error: failure.message }); /* the answer carries the fixed sentence only */
  return 'RULE_WAIT_REFUSED';
}
/** write the entry for one line that nothing holds: posted, or waiting with a reason */
async function writeLine(req, line, rule, book, asked, deps) {
  const entity = deps.ctx(req);
  try {
    const out = await require('./books-manual').post(entity, req.books, entryBody(line, rule, book, asked.statement_file_id), deps.byOf(req), doorOf(entity, line, rule, book, asked, personOf(req)));
    if (!out.ok || out.duplicate) return wait(line.ref, 'RULE_WAIT_POSTED_BEFORE');
    return { ref: line.ref, posted: true, entry_id: out.entry_id, entry_no: out.entry_no, rule_id: rule.rule_id };
  } catch (failure) {
    return wait(line.ref, reasonOfFailure(failure, entity));
  }
}
/** one line: posted, left waiting with a reason, or not a rule's line (null) */
async function oneLine(req, line, rules, book, asked, deps) {
  const found = ruleFor(line, rules, asked.account, book.currency);
  if (!found) return null;
  const took = found.rule ? Posting.took({ when: found.rule.when_json }, engineLine(line), asked.account) : null;
  if (!book.taxWords.length) return wait(line.ref, 'RULE_WAIT_COUNTRY', took);
  if (found.reason) return wait(line.ref, found.reason, took);
  const entity = deps.ctx(req);
  const first = await require('../db').withEntity(entity, (handle) => waitsFirst(handle, entity, line, found.rule, book, asked.currency));
  return first ? wait(line.ref, first, took) : Object.assign(await writeLine(req, line, found.rule, book, asked, deps), took ? { took } : null);
}
/** → { posted: [...], waits: [...] }; one line after another, each in its own transaction, so a failure halfway leaves whole entries only */
async function postLines(req, body, deps) {
  if (!(await isOn())) throw notMigrated('Nothing was posted.');
  const entity = deps.ctx(req);
  if (!(await mayNow(req, entity))) throw mayNot('Your access does not let rules post. Nothing was posted.');
  const asked = askOf(body);
  const { rules, book } = await require('../db').withEntity(entity, async (handle) => {
    const rows = (await Rows.writtenRows(handle, entity, MOST_LINES)).filter((row) => row.is_on);
    return { rules: rows.map(engineRule), book: rows.some((row) => row.auto_at) ? await bookOf(handle, entity, req, asked, deps) : null };
  });
  const posted = [], waits = [];
  if (!book) return { posted, waits };
  for (const line of asked.lines) {
    const done = await oneLine(req, line, rules, book, asked, deps);
    if (done) (done.posted ? posted : waits).push(done);
  }
  return { posted, waits };
}

module.exports = { taxWaits, markWaiting, mustHoldLimits, saveAndSwitch, switchRule, postLines, stillAllowed, oneLine, mayPostByRules, notSwitchable, ruleFor, taxOfficeWords, wordsWait, fitsOpenBill, askOf, isOn };
