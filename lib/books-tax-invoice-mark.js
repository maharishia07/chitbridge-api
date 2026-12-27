'use strict';
/**
 * lib/books-tax-invoice-mark.js — W-42: the owner's word "I hold the supplier's tax invoice" on a posted bank line is KEPT (who, when) as a review_mark of the adopter 'acc.tax_invoice'.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      recordHeld(req, posted) → { recorded: bool, said: string|null }: writes the mark after the entry is posted
 * CALLED BY routes/books.js (POST /events) · routes/books-events-batch.js (POST /events/batch)
 * FLOW      the post answers → the owner's word (tax_invoice 'held') → review-mark.set on the POSTED entry id → later the flag reads it (books-evidence.heldAmong); any other door or a fault → no mark, the line stays flagged, the answer says so
 * CARD      14-accounting/README
 * ⭐ ONE writer (review-mark.set, the policy 'level:owner + answer:accountant' on the self door is checked INSIDE it, and by recordHeld through the same mark-policies.answer). The ctx is door.ctxOf(req): never hand-built, never owner:true. The subject is the POSTED entry's id (never a body field).
 *   FW4-01 + 27 Dec: the owner, the shop's own in-house accountant and a firm's person who posts in these books record it (the SAME policy answer review-mark.set asks: adopter.set; never a second owner test here); their own name, firm and time are kept. A Bookkeeper's held proposal, a proposing or auditor seat and a key post exactly as before (the word is only the gate) and the line stays flagged: it fails closed, and the answer says so.
 *   Marks not switched on, or any fault here → the post stands, the line stays flagged, the answer says the word was not kept. Never a 500. Reading it is lib/books-evidence (heldAmong), one flag for every reader.
 */
const log = require('./logger');
const ADOPTER = 'acc.tax_invoice';
/** FW5-02: the ONE word list for the tax invoice. 'held' = someone SAID they hold it (the only word that writes the mark); 'not_asked' = nobody was asked (a remembered or guessed line: the credit waits, GST Act s.29-10(3), until it is confirmed); 'none' = no invoice. A bank line takes all three; a typed bill's own word is held or none. */
const WORDS = Object.freeze({ held: 'held', notAsked: 'not_asked', none: 'none' });
const BANK_LINE_WORDS = Object.freeze([WORDS.held, WORDS.notAsked, WORDS.none]);
const BILL_WORDS = Object.freeze([WORDS.held, WORDS.none]);

/** the answer door: the one place the accountant's word is admitted (policy form 'answer:accountant'); the generic marks route never calls this */
const atAnswerDoor = (ctx) => Object.assign(ctx, { answerDoor: true });
/** the ctx the writer gets: a firm's person writes the mark from the firm's scope (mark-door.scopeFor) */
const writerCtx = (door, ctx) => atAnswerDoor(ctx.via.kind === 'grant' ? Object.assign(ctx, { scope: door.scopeFor(ctx) }) : ctx);

/** posted = [{ word: the body's tax_invoice, out: the writer's answer }] → { recorded, said } */
async function recordHeld(req, posted) {
  const held = (posted || []).filter((one) => one && one.word === WORDS.held && one.out && one.out.ok !== false && one.out.entry_id && !one.out.held);
  if (!held.length) return { recorded: false, said: null };
  const door = require('./mark-door'), ctx = atAnswerDoor(door.ctxOf(req));
  if (!require('./mark-policies').answer(require('./mark-adopters').adopterOf(ADOPTER).set, ctx).ok) return { recorded: false, said: 'Posted. Your word that the tax invoice is held was not kept here (only the owner, the shop\'s own accountant or an outside accountant who posts in these books can say it), so this line still shows as having no tax invoice.' };
  try {
    const core = require('./review-mark');
    await door.run(req, async (db, scoped) => {
      for (const one of held) await core.set(db, writerCtx(door, scoped), { adopter: ADOPTER, subject_id: String(one.out.entry_id), kind: 'held' });
    });
    return { recorded: true, said: null };
  } catch (err) {
    log.fellBack('tax invoice word not kept: the line stays flagged as having no tax invoice', err);
    return { recorded: false, said: 'Posted. Your word that the tax invoice is held could not be kept just now, so this line still shows as having no tax invoice. Say it again from the entry.' };
  }
}

/** the batch's own door: every posted line (not a replay) that said 'held', by its index in the events the caller sent; a batch that was not taken records nothing */
async function recordHeldBatch(req, batch) {
  if (!batch || batch.refusal) return { recorded: false, said: null };
  const sent = (req.body && req.body.events) || [];
  const posted = (batch.results || []).filter((one) => one && one.ok && !one.duplicate).map((one) => ({ word: (sent[one.index] || {}).tax_invoice, out: one }));
  const kept = await recordHeld(req, posted);
  const notKept = posted.filter((one) => one.word === WORDS.held && !one.out.held).length; /* FIN-206 B12: said once, with the number of lines, never dropped */
  return kept.said ? { recorded: false, said: kept.said + ' Lines this is true of: ' + notKept + '.' } : kept;
}

/**
 * FW5-02: the confirm press on the BAS check — the person says they hold the tax invoice of entries that are STILL flagged (the caller picks them with books-evidence flaggedAmong / flaggedIds, so an entry that is not flagged is never marked).
 * ONE writer: the same recordHeld, so the policy, who and when are the ones a bank line's explicit answer gets. → { confirmed: count, said }
 */
async function confirmHeld(req, entryIds) {
  const posted = (entryIds || []).map((id) => ({ word: WORDS.held, out: { ok: true, entry_id: id } }));
  const kept = await recordHeld(req, posted);
  return { confirmed: kept.recorded ? posted.length : 0, said: kept.said };
}

/** the confirm door's work: pick the entries still flagged (the Day book's own rule), then write through confirmHeld. { refused } for a body that names no row; otherwise { confirmed, skipped, said } */
async function confirmFor(req, entity, body) {
  const Evidence = require('./books-evidence'), BooksLib = require('./books'), period = require('./books-period');
  const ids = Array.isArray(body.entry_ids) ? body.entry_ids.map(String) : [];
  if (ids.length > 200 || (!body.all && !ids.length) || ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) return { refused: require('./knownerr').NOT_A_UUID_WORDS };
  const from = period.dateGiven(body.from, null, require('./shop-clock').today(req.books)), to = period.dateGiven(body.to, null, from), mine = { pack: BooksLib.packOf(req.books), cur: BooksLib.curOf(req.books) };
  const flagged = await require('../db').withEntity(entity, (handle) => (body.all ? Evidence.flaggedIds(handle, entity, mine, from, to) : Evidence.flaggedAmong(handle, entity, mine, ids)));
  const kept = await confirmHeld(req, flagged);
  return { confirmed: kept.confirmed, skipped: body.all ? 0 : ids.length - flagged.length, said: kept.said };
}

module.exports = { recordHeld, recordHeldBatch, confirmHeld, confirmFor, ADOPTER, WORDS, BANK_LINE_WORDS, BILL_WORDS };
