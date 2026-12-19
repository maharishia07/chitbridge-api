// OWNS      what an identity may do: the three levels (viewer · commenter · editor), mayWrite, and writeGate (a refused write is a 403 Problem in the rail's own word).
// FLOW      identity → levelOf → mayWrite → { may, code, why } → writeGate: next() | problem(req, res, 403 + the old keys)
// CARD      18-identity-sign-in-and-access/access-levels
// @stage tested
// CALLED BY lib/identity-auth.js, lib/people.js, lib/rail-actions.js, middleware/hat-gate.js, routes/forms.js (+2 more)   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// @stage-note The ONE place that answers "what may this identity do". Pure; no DB. Self-healing pre-b173.
'use strict';
/**
 * access.js — Viewer · Commenter · Editor, adopted from Google Workspace.
 *
 * The owner, 2026-08-20: *"if at all any standards to follow or how other platform quotes, example servicenow,
 * then follow that, that would be better."*
 *
 *     viewer      reads. Nothing else.
 *     commenter   reads, and may say something INTERNALLY. Cannot answer the other party.
 *     editor      changes records, and messages anyone — inside or outside.
 *
 * ⭐⭐ ATHI DESCRIBED "COMMENTER" WITHOUT HAVING A NAME FOR IT — *"read only is internal messaging only, not
 * external messaging"*. When a description lands on a standard's definition unprompted, the standard is the
 * right one to adopt. Google's three are also pure CAPABILITY words with no job title in them, which is the
 * property that matters: the defect this replaces was five ROLE words masquerading as permissions.
 *
 * ⚠️ ONE PLACE, BECAUSE THERE WERE EIGHTEEN. `'manager'`, `'audit'`, `'mis'`, `'view_only'` appeared as string
 * literals across six files. Any new rule had to be remembered in all of them, and the hat gate already
 * shipped one bug that every unit test passed. A second call site is a helper — this is the eighteenth.
 *
 * ⚠️ SELF-HEALING ACROSS b173. Code deploys before the owner runs migrations, always. So an identity with no
 * `access_level` is derived from its old `hat`, and the answer is identical either side of the migration.
 *
 * ── TIER A · ONE DEPENDENCY: lib/rail.js, the pure rail engine (R01) — no database, no network ─────────────
 */

const seatAbilities = require('./seat-abilities');
const rail = require('./rail'); // R01 — the rail engine (adopted from chitbridge-engines) holds the rail actions' level ladder

const VIEWER = 'viewer',
  COMMENTER = 'commenter',
  EDITOR = 'editor';
const LEVELS = [VIEWER, COMMENTER, EDITOR];

/** How much each level may do. A cap compares these; nothing else should compare the strings. */
const RANK = { [VIEWER]: 0, [COMMENTER]: 1, [EDITOR]: 2 };

/** The old five, and what each really was. Kept only for the pre-b173 fallback. */
const FROM_HAT = {
  act: EDITOR,
  manager: EDITOR,
  audit: COMMENTER,
  mis: COMMENTER,
  view_only: COMMENTER
};

/**
 * levelOf(identity) — the one function that decides.
 *
 * ⚠️ AN ENTITY IS ALWAYS AN EDITOR. It owns its own records; there is no level above it to grant one.
 * ⚠️ AND AN ABSENT LEVEL MEANS EDITOR, not viewer — matching what POST /actors writes when no level is given,
 * so anyone created before the column existed keeps exactly today's access. A hardening that silently demotes
 * existing staff is an outage, not a hardening.
 */
function levelOf(identity) {
  if (!identity) return VIEWER; // no identity at all → the least
  if (identity.identity_type !== 'actor') return EDITOR;
  const level = identity.access_level;
  if (LEVELS.includes(level)) return level;
  const fromHat = FROM_HAT[identity.hat]; // pre-b173
  return fromHat || EDITOR;
}

/** May this identity change records? */
function canEdit(identity) {
  return levelOf(identity) === EDITOR;
}

/**
 * ⚠️⚠️⚠️ [OFFR-04] THERE IS NO canSeeCosts() HERE — ON PURPOSE, AFTER GETTING IT WRONG ONCE. A version of
 * this function briefly lived here, reading a NEW policy_flags.offer_lab_costs_visible_to_staff — one
 * entity-wide switch invented for Offer Lab specifically. lib/cost.js (b145) already answers the identical
 * question — "may this identity see cost/margin" — the RIGHT way: a per-actor identities.can_see_costs
 * column, granted one co-assist at a time through the existing PATCH /api/actors/:id (owner-only, guarded
 * there), with its own audit trail and its own "Sees costs" chip already live in app/cap-admin.js. Two
 * mechanisms answering the same question is exactly what this file's own header warns about — "eighteen
 * places... any new rule had to be remembered in all of them." Reuse lib/cost.js's canRead(req, entity_id)
 * for this; do not rebuild it here or anywhere else. [[feedback-adopt-dont-reinvent]] [[feedback-no-duplicate-functions]]
 */

/**
 * May this identity send a message on this thread?
 *
 * ⚠️ THE INTERNAL/EXTERNAL LINE CANNOT LIVE IN THE HAT GATE, which is why this takes the thread type. Both go
 * through ONE endpoint distinguished by a BODY field, and a path gate never sees a body. A permission that
 * depends on the CONTENT of a request has to be decided where the content is readable.
 */
function canMessage(identity, threadType) {
  /* ⭐ R01: the ladder itself lives in the rail engine (lib/rail.js byLevel) — viewer nothing, commenter internal, editor
     both. This answers exactly as before; it no longer holds a second copy of the rule. */
  return rail.byLevel(levelOf(identity), threadType === 'external' ? 'message_external' : 'message_internal') === null;
}

/**
 * May this identity raise a dispute?
 *
 * ⚠️ NO, UNLESS THEY EDIT. Athi, 2026-08-20: *"read only cannot raise a dispute as he is auditing, he cannot
 * go and ask questions directly to anyone else. He is internal gate keeper."* An auditor who opens a dispute
 * is not auditing, they are participating.
 */
function canRaiseDispute(identity) {
  return rail.byLevel(levelOf(identity), 'dispute') === null;
} // R01: the engine's ladder — editor only, as before

/** Does this identity's reach ignore its placement node? ENTITY-WIDE ONLY — never across entities (§28). */
function seesWholeEntity(identity) {
  if (!identity) return false;
  if (identity.identity_type !== 'actor') return true; // the entity sees its own whole self
  return identity.whole_entity === true;
}

/**
 * ⭐ mayWrite(req) → { may, code, why } — may this request CHANGE a record (a writing verb)? The owner, or a login at editor level; the rest
 * get the rail's own refusal word (code: read_only | comment_only) and its sentence. ONE answer for every write that is not a rail move —
 * lifted from routes/repeat-supply.js editorMay when the trade writes became the second caller (TRADE-SRV1 G8). A read hands it to the
 * screen as `may` so a refused button is greyed WITH the sentence; the write route refuses with the same answer (403).
 */
function mayWrite(req) {
  if (require('./owner').isOwner(req) || canEdit(req && req.identity)) return { may: true, code: null, why: null };
  const code = levelOf(req && req.identity) === COMMENTER ? 'comment_only' : 'read_only';
  return { may: false, code, why: rail.WHY[code] };
}
/** writeGate — the same answer as Express middleware: a refused write is a 403 Problem whose code is the rail's word, with the old keys beside it { error, message: the sentence, code, why: the code } */
function writeGate(req, res, next) {
  const verdict = mayWrite(req);
  if (verdict.may) return next();
  return require('./problem').problem(req, res, { status: 403, code: verdict.code, detail: verdict.why, legacy: { error: 'Not permitted', message: verdict.why, code: verdict.code, why: verdict.code } });
}
writeGate.roleGate = 'editor'; // tools/api-reported.cjs: a route carrying this gate is role-gated (bfla_role_check)

/**
 * PRESETS — what a person picks on screen. A job title is a COMBINATION of facts, which is exactly why it
 * never belonged in the permission column. Five names could not express "an editor who sees every branch";
 * two flags and three levels can, and needed no new word for it.
 */
/** UX-222: the Bookkeeper's abilities BY NAME (lib/seat-abilities.js); its sentence is written from them and the guard asks the gates */
const BOOKKEEPER_DOES = ['post_entries', 'match_bank', 'month_pack', 'fx_rates', 'read_reports', 'collections'];
const BOOKKEEPER_STAYS = ['pay_out', 'lock_month', 'close_year'];
const PRESETS = [
  {
    key: 'auditor',
    label: 'Auditor',
    level: COMMENTER,
    whole_entity: true,
    can_see_costs: true,
    can: ['read_all', 'read_money', 'comment'], cannot: ['change', 'write_out'], why: seatAbilities.canOf(['read_all', 'read_money', 'comment'], ['change', 'write_out']).text
  },
  {
    key: 'reports',
    label: 'Reports / MIS',
    level: COMMENTER,
    whole_entity: true,
    can_see_costs: false,
    can: ['read_all', 'comment'], cannot: ['costs', 'change', 'write_out'], why: seatAbilities.canOf(['read_all', 'comment'], ['costs', 'change', 'write_out']).text
  },
  { key: 'view_only', label: 'View-only', level: VIEWER, whole_entity: false, can_see_costs: false, can: ['read_own'], cannot: ['change', 'others_work', 'write_out'], why: seatAbilities.canOf(['read_own'], ['change', 'others_work', 'write_out']).text },
  {
    key: 'counter',
    label: 'Counter staff',
    level: EDITOR,
    whole_entity: false,
    can_see_costs: false,
    can: ['sell', 'records'], cannot: ['books', 'costs'], why: seatAbilities.canOf(['sell', 'records'], ['books', 'costs']).text
  },
  {
    key: 'bookkeeper',
    label: 'Bookkeeper',
    level: EDITOR,
    whole_entity: true,
    can_see_costs: true,
    hat: 'manager',
    sells: false, /* UX-226 A5: keeps the books, does not ring sales (lib/seat-abilities maySell reads this) */
    does: BOOKKEEPER_DOES,
    stays: BOOKKEEPER_STAYS,
    why: seatAbilities.whyOf(BOOKKEEPER_DOES, BOOKKEEPER_STAYS) /* UX-222: written from the ability names; tests/seat-grant-text.test.cjs asks the gates */
  },
  {
    key: 'regional',
    label: 'Regional manager',
    level: EDITOR,
    whole_entity: true,
    can_see_costs: true,
    can: ['records_all', 'read_money'], cannot: ['books'], why: seatAbilities.canOf(['records_all', 'read_money'], ['books']).text
  }
];

/**
 * PRACTICE_PRESETS (walk 19 Nov, W6): the SAME three facts (level, reach, cost sight) as the shop presets, said in a practice's words. A firm's staff do the clients' books ("Bookkeeper")
 * or read and review them ("Reviewer"); no new level exists. Offered instead of PRESETS on a firm's Add a person (lib/people.js); View-only stays: a firm too has people who only look.
 */
const PRACTICE_PRESETS = [
  { key: 'bookkeeper', label: 'Accountant / Bookkeeper — does the work', level: EDITOR, whole_entity: true, can_see_costs: true, why: 'Does the clients’ books: posts, matches and prepares. Sees every client the practice holds, with money.' },
  { key: 'reviewer', label: 'Reviewer / Auditor', level: COMMENTER, whole_entity: true, can_see_costs: true, can: ['read_all', 'read_money', 'comment'], cannot: ['change', 'write_out'], why: seatAbilities.canOf(['read_all', 'read_money', 'comment'], ['change', 'write_out']).text },
  PRESETS.find((x) => x.key === 'view_only')
];

/**
 * presetFor(level, whole, costs, firm, hat) → the PRESETS row those facts make, or null — the ONE match (the people screen's words and GET /api/actors' `preset` both read it).
 * A row that carries a `hat` (the shop Bookkeeper: hat 'manager' = the RC-7 in-house accountant, lib/owner.isInHouseAccountant) matches ONLY a person whose hat is that; every other row matches a person whose hat is not
 * a pinned one, so "Regional manager" (same three facts, hat act) is never shown as Bookkeeper and the other way round. No hat given = the pinned rows are not offered (a caller that has no hat cannot claim one).
 */
const presetFor = (level, whole, costs, firm, hat) => {
  const same = (firm ? PRACTICE_PRESETS : PRESETS).filter((x) => x.level === level && x.whole_entity === !!whole && x.can_see_costs === !!costs);
  return same.find((x) => x.hat !== undefined && x.hat === hat) || same.find((x) => x.hat === undefined) || null;
};

/** DECISIONS 22 Nov item 5 (AK): the Bookkeeper or Accountant label on a new editor sets the manager hat, so the label and the access agree (the hat is what lib/owner isInHouseAccountant reads); the caller applies it to a SHOP only (routes/actors.js: a practice, or a read that could not tell, keeps the hat asked for); any other label or level: null */
const labelHat = (label, level) => (level === EDITOR && /^\s*(book-?keeper|accountant)\s*$/i.test(String(label || '')) ? 'manager' : null);

/** RC-3: the Reviewer seat's third fact on a new co-assist — the column, placeholder and param the INSERT adds ONLY when can_see_costs is sent true ($14 after the access_level and whole_entity columns, else $12) */
const seesCostsInsert = (body, hasLevelCol) => (body && body.can_see_costs === true ? { column: ', can_see_costs', placeholder: ',$' + (hasLevelCol ? 14 : 12), params: [true] } : { column: '', placeholder: '', params: [] });

module.exports = {
  seesCostsInsert,
  labelHat,
  VIEWER,
  COMMENTER,
  EDITOR,
  LEVELS,
  RANK,
  FROM_HAT,
  PRESETS,
  PRACTICE_PRESETS,
  presetFor,
  levelOf,
  canEdit,
  canMessage,
  canRaiseDispute,
  seesWholeEntity,
  mayWrite,
  writeGate
};
