/*
 * OWNS      the contract of routes/books-grants.js: each route's OpenAPI operation (S9), the words of the consent screen, and the refusals the member's grant routes answer in.
 * CALLED BY routes/books-grants.js (schemaValidate, router.openapi) · tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json.
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi → the contract cases run from the same schemas
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * Every route here is the MEMBER's (the owner of the books), never the auditor's: the auditor reads through GET /api/books/* with the X-Books-For header (middleware/books-grant.js), not through this file.
 */
'use strict';
const { contractOf, object, array, text } = require('./contract-kit');
const { SEATS } = require('./role-matrix'); /* the role matrix: what each seat is answered (register column 14) */
const bounds = require('./bounds'); /* the one set of input bounds: a list's page size is bounds.limit() (column 16, resource_cap) */
const { UUID_TEXT } = require('./chits-input');
const { GRANT_READS, FILE_READS } = require('../middleware/books-grant');

const IDS = { id: UUID_TEXT };
/** what an auditor can read, in plain words, named from the allow-list itself (the consent screen cannot say more or less than the guard allows) */
const READS_IN_WORDS = {
  '/accounts': 'your chart of accounts', '/daybook': 'your day book', '/ledger/:account': 'each ledger', '/trial-balance': 'your trial balance', '/pl': 'your profit and loss',
  '/bs': 'your balance sheet', '/dues': 'who owes you and whom you owe, by name', '/party/:id/statement': 'the balance and entries of each customer or supplier', '/cashflow': 'your cash flow', '/periods': 'your closed months', '/period-end': 'what is still open before a month or a period is finished','/year/:fy/status': 'the state of each year',
  '/terms': 'your payment terms', '/fx-rates': 'your exchange rates', '/health': 'the health check of your books', '/cheques': 'your cheques',
  '/overview': 'your business at a glance: sales against last year, profit by month, what you are owed and owe, and cash for the next 30 days',
  '/returns': 'your tax return figures',
  '/opening': 'your opening balances, line by line, with who entered them and when', '/opening/years': 'the opening and the carry-forward of each year',
  '/bank/log': 'your bank reconciliation record: who matched each line, and the months signed off',
  '/loans': 'what you owe on each loan: the lender, the amount taken and what is still outstanding', '/gst/lodged': 'the tax years you have declared lodged',
  '/bank/statement-files': 'the list of bank statements you keep in your Statements box',
  '/suspense/items': 'what is parked in Suspense until it is explained, how long it has been there, and the note (narration) written on each line'
};
/** the words of the ADVISER grant (ACC-176b): a separate role from the auditor's, in the owner's plain words: it can change the books, so the screen says so first */
const ADVISER_WORDS = {
  headline: 'Let your adviser firm act in your books',
  can_read: ['everything you can see in your books'],
  can_do: ['post and reverse entries', 'lock and unlock a month, and close the year', 'do the owner steps of your books, the same as you'],
  posting_choices: [
    { value: 'adviser_posts', words: 'Your adviser posts for you. Nobody else checks an entry before it is posted; every post is recorded in your audit log and shown in your weekly summary; an unlock or a year close is listed there at once.' },
    { value: 'owner_approves', words: 'You approve each post. Your adviser prepares it and nothing counts until you accept it. A colleague at the firm may check it first.' }
  ],
  cannot: ['act outside your books', 'be used by anyone outside that firm', 'hide what it did: every step is recorded with the name of the person and the firm'],
  rights: 'You can end this at any time, on its own, apart from any auditor access. It ends by itself on the date you pick, 12 months from today unless you choose another.'
};
/* what a firm can do when the owner approves each post: it only prepares (held together with the doors in tests/adviser-words-doors.test.cjs) */
const PREPARED = ['bank lines', 'journals', 'reversals', 'month locks', 'the year close'];
const PREPARE_CAN_DO = ['prepare ' + PREPARED.slice(0, -1).join(', ') + ' and ' + PREPARED[PREPARED.length - 1] + '; nothing counts until you say yes', 'keep statement files and receipts with your books, and ask you questions on an entry'];
/** adviserWords(posting) → the consent words of the ticked choice; with none named, the words as they were */
const adviserWords = (posting) => (posting === 'owner_approves' ? Object.assign({}, ADVISER_WORDS, { can_do: PREPARE_CAN_DO }) : ADVISER_WORDS);
/** CON-165 (DECISIONS.md 27 Nov, firm seats never see client phone/e-mail): the party reads a firm seat makes, said in the consent: the list (lib/party-grant-view) is the same cut */
const PARTIES_IN_WORDS = 'your customers and suppliers: names, party numbers, tax numbers (customers and suppliers), terms, balances, and how often and how recently each trades (never their phone numbers, e-mail or bank details)';
const consentWords = (canSeeCosts, preset, posting) => preset === 'adviser' ? Object.assign({ costs: canSeeCosts === false ? 'It will not see your costs and margins.' : 'It will see your costs and margins.' }, adviserWords(posting)) : ({
  headline: 'Let your auditor read your books', /* W-21 (walk 5 Dec): this is the read-only auditor role; a firm is not a "network parent" to the owner who connected it */
  can_read: [...[...GRANT_READS].map((route) => READS_IN_WORDS[route]).filter(Boolean), PARTIES_IN_WORDS],
  cannot: ['change or add anything', 'see customer or supplier phone numbers or bank details', 'copy or export your books', ...(FILE_READS.size ? ['download your bank statement files or the evidence kept with an entry'] : [])],
  costs: canSeeCosts === false ? 'It will not see your costs and margins.' : 'It will see your costs and margins.',
  rights: 'You can end this at any time. Every look is recorded and you can read the list. It ends by itself on the date you pick, 12 months from today unless you choose another.'
});

const GRANT = object(['grant_id', 'grantor_entity', 'grantee_entity', 'purpose', 'expires_at']);
const ROUTES = {
  'GET /consent': { seats: SEATS.EVERYONE_SIGNED_IN, summary: 'The plain words a member reads before it lets its network parent see its books', inline: [403], query: ['can_see_costs', 'preset', 'posting'], out: object(['headline', 'can_read', 'cannot', 'costs', 'rights'], { can_read: array() }) },
  'GET /': { seats: SEATS.OWNER_AND_FIRM_SEATS, summary: 'The access this business gave and the access it holds, each with whether it is live now; a person of a firm that holds access sees only the access the firm holds (the owner of the books, or a person who may use a grant)', gates: ['owner'], inline: [503], out: object(['given', 'received', 'seats'], { given: array(), received: array(), parents: array(), seats: array() }) },
  'GET /practice': { seats: SEATS.OWNER_AND_FIRM_SEATS, summary: "A firm's client list in one read, worst first (page and limit ask for a page of the list, at most 200 a page, the contract's own limit maximum; with neither the whole list comes; held (mine, unassigned, all or a colleague), q (a name search), sort (health, name, oldest, due, ends), bank_books=1 (each client's bank against its books on the newest kept statement, and tiles over all clients; the live list, paged by page and limit), the column filters status, stage, advice, role, bank, queries, bas, checked, unlocked and ending (one whitelisted value each, 422 FILTER_VALUE_NOT_ALLOWED otherwise, the tab counts respect them) and cursor (the next of the last answer) ask the stored client health: a page of the whole firm with no ceiling, the tab counts, a total of at most 1000 and each row's as-of; a cursor from another sort, filter or search is refused 400 CURSOR_STALE): per live client the work waiting (queries, return due, months not locked, entries checked, access ending) and the business's health read from the client's own books, with the rule applied; one look is logged per client; the On us today tile to_check carries n (clients behind) and entries (the entries to check, the sum of each client's own count). Figures that read costs are null unless both the client shared them and the person's own seat shows costs; health.withheld.costs says which (costs: the client did not share them; seat: this seat does not show them), and such a person gets the name order in place of worst first", gates: ['grant_user'], inline: [503], query: ['page', 'limit', 'cursor', 'held', 'sort', 'q', 'status', 'stage', 'advice', 'role', 'bank', 'queries', 'bas', 'checked', 'unlocked', 'ending', 'bank_books'], queryBounds: { limit: bounds.limit() }, out: object(['rule', 'today', 'band', 'clients', 'truncated', 'own_trade'], { rule: {}, words: {}, band: {}, clients: array(), total: { type: 'integer' }, total_capped: { type: 'boolean' }, page: { type: 'integer' }, limit: { type: 'integer' }, has_more: { type: 'boolean' }, more: { type: 'boolean' }, next: {}, counts: {}, held: { type: 'string' }, as_of_oldest: {}, stale_n: { type: 'integer' }, may_assign: { type: 'boolean' }, may_take: { type: 'boolean' }, bank_books: object(['as_at', 'months', 'tiles'], { as_at: {}, months: array(), tiles: object(['clients', 'agree', 'differ', 'statement_missing', 'not_checked', 'not_shown', 'difference'], { clients: { type: 'integer' }, agree: { type: 'integer' }, differ: { type: 'integer' }, statement_missing: { type: 'integer' }, not_checked: { type: 'integer' }, not_shown: { type: 'integer' }, difference: array() }, true) }, true) }) },
  'GET /journals': { seats: SEATS.OWNER_AND_FIRM_SEATS, summary: "The manual journals of every client this firm may read, what waits for a person first: waiting, draft, returned, posted or withdrawn (entries of a move-in only with state=moved_in); amounts stay in each client's currency and are never added up (off unless CB_JOURNALS is on)", gates: ['grant_user'], inline: [403, 404, 503], query: ['state', 'page', 'limit'], queryBounds: { limit: bounds.limit(), state: { type: 'string', enum: ['draft', 'waiting', 'returned', 'withdrawn', 'posted', 'moved_in'] } }, out: object(['rows', 'total', 'page', 'limit', 'has_more', 'clients', 'unreadable', 'cut', 'waiting_for_me', 'counts', 'held_back'], { rows: array() }) },
  'POST /practice/baseline': { seats: SEATS.OWNER_AND_FIRM_SEATS, summary: "Mark a client as checked: the person's own check point for the 'changed since' count, the moment the Day book showed (seen_to); a firm seat, never the client's owner, no look is logged and the client never sees it", gates: ['grant_user'], ok: 201, inline: [400, 403, 503], body: { client: UUID_TEXT, seen_to: { type: 'string', examples: ['2026-01-01T00:00:00.000Z'] } }, required: ['client', 'seen_to'], rules: { additionalProperties: false }, out: object(['client', 'seen_to', 'made_at'], { client: text, seen_to: text, made_at: text }, true) },
  'POST /': { seats: SEATS.OWNER_ONLY, summary: 'With ask_id: say yes to a firm that asked, connecting it and giving the access in one step, all or nothing; can_see_costs must then be said outright. Give the network parent access to these books: preset auditor (read only, the default) or adviser (the firm acts for the owner); owner only; purpose in words, an end date, a yes to the consent', gates: ['owner'], ok: 201, inline: [403, 404, 409, 422, 503], body: { ask_id: UUID_TEXT, grantee: UUID_TEXT, preset: { type: 'string', enum: ['auditor', 'adviser'] }, posting: { type: 'string', enum: ['owner_approves', 'adviser_posts'] }, posting_cap_minor: { type: 'integer', minimum: 1 }, posting_cap_currency: text, purpose: text, expires_at: text, can_see_costs: { type: 'boolean' }, consent: { type: 'boolean' } }, required: ['grantee', 'consent'], rules: { additionalProperties: false }, out: GRANT },
  'PATCH /:id': { seats: SEATS.OWNER_ONLY, summary: 'Change an open access: the end date, who posts, and whether the firm sees costs and margins (a rise to yes needs consent: true, checked on the server) (owner only)', gates: ['owner'], inline: [403, 422, 503], params: IDS, body: { expires_at: text, posting: { type: 'string', enum: ['owner_approves', 'adviser_posts'] }, posting_cap_minor: { type: ['integer', 'null'], minimum: 1 }, posting_cap_currency: { type: ['string', 'null'] }, can_see_costs: { type: 'boolean' }, consent: { type: 'boolean' } }, rules: { additionalProperties: false }, out: GRANT },
  'POST /:id/revoke': { seats: SEATS.OWNER_ONLY, summary: 'End an access now: the auditor is refused on its very next request (owner only)', gates: ['owner'], inline: [403, 503], params: IDS, body: {}, rules: { additionalProperties: false }, out: GRANT },
  'GET /log': { seats: SEATS.OWNER_ONLY, summary: 'Who looked at these books, newest first: the route, the shape of the question and what was answered, never the figures', gates: ['owner'], inline: [400, 503], query: ['limit', 'grant_id', 'after'], queryBounds: { limit: Object.assign({}, bounds.limit(), { 'x-words': { type: 'limit must be a string.' } }) } /* the released sentence for a limit sent twice stays */, out: object(['looks', 'visits'], { looks: array(), visits: array(), total: { type: 'integer' }, next: { type: ['string', 'null'] } }) }
};

module.exports = Object.assign({ ROUTES, PREPARED, consentWords, READS_IN_WORDS }, contractOf({ mount: '/api/books-grants', routes: ROUTES, gateStatus: { owner: 403, grant_user: 403 } }));
