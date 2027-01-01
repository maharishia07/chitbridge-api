'use strict';
/**
 * middleware/books-grant.js — ACTING FOR A MEMBER'S BOOKS, READ ONLY (ACC-176): the router-level middleware of the BOOKS ROUTER ONLY that turns a granted request into a synthetic auditor of the member.
 * OWNS      the allow-list of GET routes an auditor may read (GRANT_READS) and the ones held back (GRANT_HELD_BACK) · unclassifiedGets(router) · frontOf(auth) · the synthetic identity.
 * CALLED BY routes/books.js (one `router.use`, on the router line) · lib/books-grants-contract.js (the consent words) · tests/acc-176-*.
 * FLOW      no X-Books-For header: nothing happens (the request is the books router's own, untouched) → a header names a member: the real sign-in (middleware/auth, which every route re-enters by its DECIDED set) → the caller
 *           must be the parent's owner or an auditor-preset person → ONE look (lib/books-grant.look: the live grant, the live edge, the log row) → refused: 403 in words (the log row says why) → allowed: req.identity becomes
 *           { actor of the member, commenter, whole entity, costs as the grant says }, req.realIdentity keeps the caller, the rest of the request runs BEGIN READ ONLY (lib/reqctx runReadOnly → db beginSql). Nothing else
 *           is added: entityOf, isOwner, levelOf, the hat gate and the books gates read that identity as they read any auditor.
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * ⚠️ auth.entityOf IS NOT CHANGED (267 call sites) and no route's own gate list is touched: the member's id is the synthetic identity's parent_entity_id, taken ONLY from the grant row, never from the header, a query or a body.
 * ACC-176b · A SECOND, SEPARATE ROLE: X-Books-Role: adviser picks the member's ADVISER grant (the auditor's is the default, and can only read). An adviser has NO direct write on the books: it passes only ADVISER_DOORS (the server's own preview and the
 *           maker-checker doors of routes/books-actions.js); the owner accepts through his own door, or, under adviser_posts, the server accepts for the owner in the preparer's own transaction, stamped delegated. The preset, the person's firm and the stamp come from the live grant row; the header only names which row.
 * ⚠️ AN ALLOW-LIST, NOT A DENY-LIST: a GET not in GRANT_READS is refused (a new route is born closed); every other method is refused. tests/acc-176-grant-classification.test.cjs fails a books GET in neither list.
 * ⚠️ FAILS CLOSED: any failure of the look (the log row included) answers 503 in words; it never falls back to the caller's own books or to an open answer.
 */
const reqctx = require('../lib/reqctx');
const grants = require('../lib/books-grant');
const { problem } = require('../lib/problem');
const storeRight = require('../lib/right-store');

const HEADER = 'x-books-for';
/** which of the member's two grants the request asks to work under: it picks the ROW, never what the row allows (that comes from the grant); absent means the auditor's, which can only read */
const ROLE_HEADER = 'x-books-role';

/** GET routes of routes/books.js an auditor may read: the books' figures and lists, no party contact data, nothing that stores into the member's books */
const GRANT_READS = new Set([
  '/accounts', '/daybook', '/ledger/:account', '/trial-balance', '/pl', '/bs', '/dues', '/cashflow', '/periods', '/period-end' /* the months with their open steps: counts and states from /periods, /returns and /bank/statement-files, all on this list; no amounts */, '/year/:fy/status',
  '/terms', '/fx-rates', '/health', '/cheques', '/returns', '/entries/:id/paper' /* ACC-598: the invoice as issued, the source document of an entry the reader already sees */,
  '/overview' /* DOORS SWEEP: the owner's How we are doing; every figure is the code of a page already listed here (/pl /dues /cashflow), cost-blind and cash by the seat (lib/books-mis.seatOf), so an auditor and an adviser read no more than their own pages show; the web header says owner · adviser · auditor; the classification guard was red on it */,
  '/party/:id/statement' /* PAST-YEARS (Athi 16 Nov): a customer's or supplier's ledger, READ ONLY, for the auditor's debtor and creditor confirmations; the same lines and the same cost-blind cut (forBooksDoor) as GET /ledger/:account?party=, no contact or bank data in it */,
  '/opening', '/opening/years' /* DECISIONS-SLICE1 (g, 18 Nov): the opening balances page and the year strip, READ ONLY: on an initial engagement the auditor must obtain evidence on the opening balances (ASA 510); the lines name a party by id or number only (no contact or bank data, as the party statement), POST /opening/preview and /replace stay owner-only (no other method passes this guard) */,
  '/bank/log' /* l16 audbank (W15-71, cb-finance agrees): the reconciliation record - marks (who matched), signed months, the lines posted - open to the auditor READ ONLY (FIN-70 built it for the auditor to read); the rail stays held back */,
  '/loans', '/gst/lodged' /* 1118v2 loansbas: loan balances (the one S.loanBalances read, figures only) and the GST years declared lodged, READ ONLY: the auditor must obtain evidence on liabilities and on returns lodged (ASA 500; /returns is already here) */,
  '/suspense/items' /* SUSPENSE (29 Nov 2026): what is parked in Suspense and its age, READ ONLY: the sign-off caveat's own items and the aged list; the same figures the owner sees (cost-blind cut inside the route) */,
  '/bank/statement-files' /* l16 Statements box (b872): the LIST of kept bank statements; the file download is FILE_READS (MONEY-01 A6): the adviser's, never the auditor's or the parent's by default */
]);
/** MONEY-01 A6 (Athi, industry practice: an accountant's access is explicit): the two FILE downloads, an adviser grant only (the member chose it to act in the books); an auditor or network-parent read is refused until the member gives a file-read grant (none built). One source: the consent words' cannot-list is written from this set. */
const FILE_READS = new Set(['/evidence/:id', '/bank/statement-files/:id/file']);
/** GET routes held back from v1, each with its reason: the classification test needs every books GET in one list or the other */
const GRANT_HELD_BACK = {
  '/dues/ids': 'the party ids of everyone the dues list matches, for the select-all of a bulk action: an action of the owner seat, not an auditor read (list controls, REQ-1133 s14); held until an auditor has a bulk action',
  '/evidence/:id': 'a file download: the adviser grant only (FILE_READS)',
  '/bank/statement-files/:id/file': 'a file download: the adviser grant only (FILE_READS)',
  '/bank/statements/:file_id/undo': 'the dry run of Undo this statement (b942): the step before an owner or accountant action, so it is held back as the action is; an auditor or an adviser has no undo',
  '/bank/answers': 'the cost and income ledgers the bank lines were put in, counted by their statement words: the Bank page of the owner or an adviser firm; no auditor read until a consent sentence names it (bank flow row 41a)',
  '/bank/rules': "a book's payee rules (the owner's own answers for a payee): the Bank page of the owner or an adviser firm; no auditor read until a consent sentence names it",
  '/bank/batches': 'batch upload: statement file names, counts and amounts; no auditor read until a consent sentence names it',
  '/bank/rail': 'returns payment_advice and the party list (held until cb-country agrees)',
  '/backfill': 'owner only: where the books start and how many bills sit before it is the owners call alone (the start day is on /status); walks P-F-02 / S2-F-07',
  '/status': 'owner only today; an auditor reads the ledger switch only after its gate is widened (the register line moves with it)',
  '/payments/:id/advice': 'bank details of a payee (C6)',
  '/compare': 'stores into the member books',
  '/compare/:id': 'stores into the member books',
  '/compare/:id/csv': 'a copy of books data (no export)',
  '/events': 'internal events',
  '/move-in/imports': 'import history of the owner',
  '/packs': 'owner documents',
  '/packs/:id': 'owner documents',
  '/packs/:id/file': 'a file download (no export)',
  '/recurring': 'owner schedule',
  '/todo': 'owner to-do list',
  '/risk': 'Risk & Compliance: the owner and the in-house accountant in step 1 (REQ-RISK-COMPLIANCE); what a firm may see is step 2',
  '/attention': 'who needs the owner and why: the owner own to-do, with party names (held back like /todo; the ADVISER reads it (ADVISER_EXTRA_READS); an auditor only after cb-finance agrees, and the web does not ask in the auditor seat)',
  '/party/:id/bills': 'one party own bills with the party name: party data (held back like the party statement; open to an auditor only after cb-finance agrees)',
  '/assets': 'owner register',
  '/assets/:id/missed-years': 'owner register',
  '/depreciation/schedule': 'owner register',
  '/fx-revalue': 'a preview that reads like a write'
};
/**
 * THE ADVISER'S DOORS (ACC-176b), keyed by METHOD and the full path: the books the adviser may read (the auditor's list), the server's own preview, and the maker-checker action doors (prepare, review, return, and the queue).
 * Nothing else: an adviser has NO direct write on the books, and accept is the owner's own door (no grant is involved in it; under adviser_posts the server accepts for the owner inside the prepare, stamped delegated). A new books POST is born refused for an adviser as it is for an auditor.
 */
const ADVISER_DOORS = new Set(['GET /api/books-actions/drafts', 'POST /api/books-actions/drafts', 'PUT /api/books-actions/drafts/:id', 'DELETE /api/books-actions/drafts/:id', 'POST /api/books-actions/drafts/:id/send', 'POST /api/books-actions/:id/approve', /* ACC-676: drafts and the second person (404 while CB_JOURNALS is off) */
  'POST /api/books/preview', 'GET /api/books-actions', 'GET /api/books-actions/:id', 'POST /api/books-actions', 'POST /api/books-actions/:id/review', 'POST /api/books-actions/:id/return',
  /* l16 Statements box: an adviser may KEEP a statement file for the client (a file filed against an account and period; it writes no book row, the grant stamps the row), under the live grant row and X-Books-Role: adviser, whatever the posting policy: filing is not posting */
  'POST /api/books/bank/statement-files',
  /* FW4-04: the count of lines still to answer, kept against a statement file the adviser may keep (a count beside the file: no book row) */
  'POST /api/books/bank/statement-files/:id/count',
  /* FW2-03: an adviser may ATTACH a receipt to an entry of the client's books (a file beside the entry: no book row, no amount, add-only), as it may keep a statement file: filing is not posting. The door reads the seat again (lib/books-evidence-attach.mayAttach: a live adviser grant, an editor level; an auditor, a reviewer and a key never) */
  'POST /api/books/evidence',
  /* Batch upload: pause, resume, stop an upload the firm may start (the start is a bank write below; the run asks the starter's right again every turn) */
  'POST /api/books/bank/batches/:id/state']);
const ADVISER_TESTS = [...ADVISER_DOORS].map((door) => ({ door, test: new RegExp('^' + door.replace(/:[^/]+/g, '[^/]+') + '/?$') }));
/**
 * THE OWNER'S READS THE ADVISER ALSO MAKES (Athi: the adviser acts from the owner's perspective): the books screen's own reads that the auditor's list holds back. Still held back from the adviser, each for its reason: party statements, payment
 * advice, the bank rail (party and bank details, C6, cb-country), compare (stores), the import history, file downloads and the FX preview. An adviser GET is always read only; its writes go through /api/books-actions.
 */
const ADVISER_EXTRA_READS = new Set(['/events', '/status', '/todo', '/recurring', '/assets', '/depreciation/schedule', '/packs', '/packs/:id', '/attention' /* l16 fable2 R2-3: the Day book's evidence counts are the owner's own to-do read, like /todo: the accountant reads them; the auditor (party names) stays held back and his page does not ask */]);
const EXTRA_TESTS = [...ADVISER_EXTRA_READS].map((pattern) => ({ test: new RegExp('^' + pattern.replace(/:[^/]+/g, '[^/]+') + '/?$') }));
const adviserReadsExtra = (path) => EXTRA_TESTS.some((item) => item.test.test(path));
/**
 * THE ADVISER'S BANK DOORS (l16 adviser-bank; Athi: "the owner doesn't look into all, only the accountant does"): the one Bank page works for an adviser as it does for the owner.
 *   reads   GET /api/books/bank/log · GET /api/books/bank/rail: any live adviser grant (the page's own reads; the rail brings the open bills the lines settle against).
 *   writes  POST /api/books/bank/marks · /bank/statements · /events · /payments: ONLY when the live grant row says posting = adviser_posts with no cap (lib/books-grant.look decides, from the row, never from the request), and ONLY the bank page's own bodies:
 *           an event of the four kinds the bank page posts, a payment, each with a client_ref of 'bank:<fingerprint>' (bankWriteBody below). Run in ONE normal transaction stamped with the grant (runActingFor), the same writers the owner's request reaches.
 * The auditor never reaches any of these (GRANT_HELD_BACK and read_only stand), and the party doors stay the owner's (BOOKS_FOR_NOT_HERE).
 */
const ADVISER_BANK_READS = new Set(['GET /api/books/bank/log', 'GET /api/books/bank/rail', 'GET /api/books/bank/answers', 'GET /api/books/bank/rules', 'GET /api/books/bank/transfers', 'GET /api/books/bank/batches', 'GET /api/books/bank/statement-files'/* the box's list; its file download (:id) is the auditor list's own GRANT_READS pattern, which the adviser reads too */]);
const ADVISER_BANK_WRITES = new Set(['POST /api/books/bank/marks', 'POST /api/books/bank/rules', 'POST /api/books/bank/rules/post', 'POST /api/books/bank/batches', 'POST /api/books/bank/statements', 'POST /api/books/events', 'POST /api/books/events/batch', 'POST /api/books/payments', 'POST /api/books/tax-invoice/confirm', 'POST /api/books/bank/last4', 'POST /api/books/bank/transfers/accept']); /* FIN-206: the batch is on this list ONLY together with its own body test in bankWriteBody; so is the confirm press (27 Dec) */
const { bankEventBody, bankLineBody, bankBatchLines } = require('../lib/books-bank-body'); /* BB-P1-2: the ONE bank-body test (kinds, foreign keys, the bank: ref) */
const noSlash = (path) => (path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path);
const bankRoute = (set, req) => set.has(req.method + ' ' + noSlash(fullPathOf(req)));
const bankRead = (req) => bankRoute(ADVISER_BANK_READS, req);
const bankWrite = (req) => bankRoute(ADVISER_BANK_WRITES, req);
/**
 * BB-P1-2 · THE PROPOSE DOORS: under posting = owner_approves the firm's bank lines become PROPOSED entries (the owner's queue), never posts. A SEPARATE set from ADVISER_BANK_WRITES.
 * A list has no top-level kind or ref, so the single-body test would pass it unseen: the batch is answered by proposeBodyOk (every line passes bankEventBody, the body has no other key) under BOTH sets.
 */
const PROPOSE_DOORS = new Set(['POST /api/books/events', 'POST /api/books/events/batch']);
const proposeDoor = (req) => bankRoute(PROPOSE_DOORS, req);
/**
 * MOVE-IN FIRM DOOR (slice 2, cb-security 4 Dec): a firm seat under a live ADVISER grant may run the DRY RUN of a client's move-in: preflight and preview, and nothing else. A SEPARATE set on purpose (never ADVISER_BANK_WRITES, never bank_write):
 * the doors write nothing, so they run READ ONLY (writesUnderGrant leaves them out). The IMPORT is not here: posting alone is consent for bank lines, not for history (requirement 7.1: held for the owner's accept, slice 3), so it is refused in words (MOVE_IN_OWNER_ONLY).
 * Matched on the exact method and path (bankRoute: trailing slash cut; any other case or an encoded path is not in the set, so it fails CLOSED). The flag the `owner` gate reads (lib/books-may firmDoor) is set from the live grant row, never from a header or the body.
 */
const MOVEIN_DRY_DOORS = new Set(['POST /api/books/move-in/preflight', 'POST /api/books/move-in/preview']);
const moveInDryDoor = (req) => bankRoute(MOVEIN_DRY_DOORS, req);
const MOVEIN_IMPORT_WORDS = "Your seat can check a client's move-in file (the dry run), but only the owner can import it. Send the owner the file, or ask them to import it. Nothing was imported.";
const moveInImportDoor = (req) => req.method === 'POST' && noSlash(fullPathOf(req)).toLowerCase() === '/api/books/move-in/import';
/** the adviser's request for the import: refused in words before any look (the import is the owner's until the held path, slice 3) */
const heldImport = (req) => moveInImportDoor(req) && grants.roleOf(roleNamed(req)) === grants.ADVISER;
function proposeBodyOk(req) {
  const body = req.body || {};
  if (noSlash(fullPathOf(req)) !== '/api/books/events/batch') return bankEventBody(body);
  return Object.keys(body).every((key) => key === 'events') && bankBatchLines(body.events);
}
/** the bank page's payment body: an EXISTING party (never one to make), no cheque, no bill to settle against */
function bankPaymentBody(body) {
  const hasChequeKey = Object.keys(body).some((key) => /^cheque/.test(key));
  return !!body.party_id && !body.party && !body.cheque && String(body.mode || '') !== 'cheque' && !hasChequeKey && !body.against_ref;
}
/** POST /bank/rules/post: the account, the currency, the lines and the statement's refs; no kind, no account to post to, no rule's words */
const RULES_POST_KEYS = new Set(['account', 'currency', 'lines', 'statement_refs', 'statement_file_id']);
/** rulesPostBody(body) → true when the body is facts of statement lines and nothing beside them */
const rulesPostBody = (body) => Array.isArray(body.lines) && Object.keys(body).every((key) => RULES_POST_KEYS.has(key));
/** POST /bank/batches: which bank account and which kept file, and nothing else; the server reads the lines itself */
const BATCH_KEYS = new Set(['account', 'file_id']);
/** POST /bank/transfers/accept: the currency and the pairs of statement lines; the accounts in a pair are checked to be two banks of this book by the door */
const TRANSFER_KEYS = new Set(['currency', 'pairs']);
/** the bank doors whose body is judged by its own test: exact path → test of the request */
const OWN_BODY_TESTS = new Map([
  ['/api/books/bank/marks', () => true],
  ['/api/books/bank/statements', () => true],
  ['/api/books/bank/rules', () => true],
  ['/api/books/bank/rules/post', (req) => rulesPostBody(req.body || {})],
  ['/api/books/bank/batches', (req) => onlyKeys(req.body, BATCH_KEYS)],
  ['/api/books/events/batch', (req) => proposeBodyOk(req)], /* FIN-206: every line of the list, and nothing beside it */
  ['/api/books/tax-invoice/confirm', (req) => confirmBody(req.body)], /* which purchases, and nothing else */
  ['/api/books/bank/last4', (req) => onlyKeys(req.body, LAST4_KEYS)], /* which account and its four digits, and nothing else */
  ['/api/books/bank/transfers/accept', (req) => onlyKeys(req.body, TRANSFER_KEYS)],
]);
/** oneLineBody(door, body) → true when the body is one statement line's own event, or (at the payments door) its payment */
function oneLineBody(door, body) {
  if (!bankLineBody(body)) return false;
  return door === '/api/books/payments' ? bankPaymentBody(body) : bankEventBody(body);
}
/** the bank page's own bodies only: an event is one of its four kinds, an event or a payment carries the line's client_ref 'bank:…' (so a journal, a drawing or a capital entry is never posted through here) */
function bankWriteBody(req) {
  const door = noSlash(fullPathOf(req));
  const ownTest = OWN_BODY_TESTS.get(door);
  return ownTest ? ownTest(req) : oneLineBody(door, req.body || {});
}
/** the confirm press names purchases already posted: entry ids, or all of a date range; no other key */
const CONFIRM_KEYS = new Set(['entry_ids', 'all', 'from', 'to']);
const onlyKeys = (body, keys) => !!body && typeof body === 'object' && Object.keys(body).every((key) => keys.has(key));
const confirmBody = (body) => onlyKeys(body, CONFIRM_KEYS);
const LAST4_KEYS = new Set(['account_id', 'last4', 'only_if_empty']);
/** the adviser door a request is, or null */
const adviserDoor = (method, fullPath) => (ADVISER_TESTS.find((item) => item.test.test(method + ' ' + fullPath)) || {}).door || null;
/** is this request one the role may make: an auditor reads the listed GETs; an adviser reads them too and passes through the adviser doors, and only those */
/**
 * THE AUDITOR'S EVIDENCE READS (RC-11, ISA 230; DECISIONS 19 Nov): the auditor reads, READ ONLY, the review/sign-off record of the books under audit (the action queue and one action with its steps) and the message thread of a chit of those books. Listed by METHOD and full path;
 * the adviser reads them too. Posting stays refused, and says why (BOOKS_FOR_READ_ONLY). The thread route keeps the EXTERNAL messages only for a grant (routes/chits GET /:chit_id/messages): the client's internal notes are not audit evidence.
 */
const EVIDENCE_PATHS = [/^[/]api[/]tax[/]gstr[/]?$/ /* M-F-02 (21 Nov): GSTR-1 / 3B are returns, read like the books' own returns by an adviser or auditor grant (GRANT_READS); the route gates them with moneyReader */, /^\/api\/books-actions\/?$/, /^\/api\/books-actions\/[^/]+\/?$/, /^\/api\/chits\/[^/]+\/messages\/?$/, /^\/api\/chits\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i /* SEC-117 (P1-3): the SOURCE DOCUMENT of an entry of the granted books, read only: a uuid only (the static GETs on /api/chits stay closed); routes/chits GET /:chit_id then asks books-evidence.isSourceOf */];
const evidencePath = (fullPath) => EVIDENCE_PATHS.some((test) => test.test(fullPath));
/** ACC-375: the auditor's ONE write door: POST /api/books-actions (prepare a proposed adjusting journal); the route and lib/books-action then admit the journal kind only */
const auditorProposeDoor = (req) => req.method === 'POST' && fullPathOf(req) === '/api/books-actions';
const evidenceRead = (req) => req.method === 'GET' && evidencePath(fullPathOf(req));
/** an ADVISER request is listed when it is a door, a bank read, a bank write with its body, or a GET on a listed pattern / extra read / evidence read */
const proposeListed = (req) => proposeDoor(req) && proposeBodyOk(req);
/** the bank doors an adviser may reach: the bank reads, a bank write with the Bank page's own body, a proposal with the Bank page's own body (BB-P1-2) */
const bankListed = (req) => bankRead(req) || (bankWrite(req) && bankWriteBody(req)) || proposeListed(req);
/** a named adviser door (the action doors) or the move-in dry-run door */
const namedDoor = (req) => adviserDoor(req.method, (req.baseUrl || '') + req.path) !== null || moveInDryDoor(req);
const adviserListed = (req) => namedDoor(req) || bankListed(req) || (req.method === 'GET' && (listedPattern(req.path) !== null || filePattern(req.path) !== null || adviserReadsExtra(req.path) || evidenceRead(req)));
/** W4-03: the auditor's one file read: the kept statement loaded into the Bank page's reader (use=read, GET); the DOWNLOAD (use=download or none) stays held (MONEY-01 A6), and the grant's own log names the look */
const statementReaderRead = (req) => req.method === 'GET' && filePattern(req.path) === '/bank/statement-files/:id/file' && !!req.query && req.query.use === 'read';
const listedFor = (role, req) => (isPartyRead(req) ? true /* CON-165: the exact area path, GET only (isPartyRead): the look lists it for either role */ : isMarks(req) ? markReadDoor(req) !== null : role === grants.ADVISER ? adviserListed(req) : listedPattern(req.path) !== null || evidenceRead(req) || statementReaderRead(req));

/**
 * THE MARKS ROUTER'S DOORS (MARK & QUERY, routes/marks.js, mounted at /api/marks): the same front, a third family. An allow-list again, keyed by METHOD and the full path:
 *   reads   GET /api/marks (the list, the open items) · GET /api/marks/:thread_id/messages · POST /api/marks/query (a READ with the ids in the body): the auditor and the adviser read under the grant, READ ONLY as always.
 *   writes  EXACTLY TWO: POST /api/marks (set a mark) and POST /api/marks/:thread_id/messages (a reply). They run in ONE normal transaction opened by lib/mark-door (the grant look, the insert and the log row commit or roll back together),
 *           never inside runReadOnly. Which role may set and which may reply is the adopter's policy (lib/mark-adopters), not this file.
 * ⚠️ tests/mark-write-door-classification.test.cjs fails any other non-GET on the marks router, as unclassifiedGets does for GETs.
 */
const MARK_BASE = '/api/marks';
const MARK_READ_DOORS = new Set(['GET /api/marks', 'GET /api/marks/:thread_id/messages', 'POST /api/marks/query']);
const MARK_WRITE_DOORS = new Set(['POST /api/marks', 'POST /api/marks/:thread_id/messages']);
const markTest = (door) => new RegExp('^' + door.replace(/:[^/]+/g, '[^/]+') + '/?$');
const MARK_READ_TESTS = [...MARK_READ_DOORS].map((door) => ({ door, test: markTest(door) }));
const MARK_WRITE_TESTS = [...MARK_WRITE_DOORS].map((door) => ({ door, test: markTest(door) }));
const fullPathOf = (req) => (req.baseUrl || '') + (req.path === '/' ? '' : req.path);
const isMarks = (req) => fullPathOf(req) === MARK_BASE || fullPathOf(req).startsWith(MARK_BASE + '/');
const markWriteDoor = (req) => (MARK_WRITE_TESTS.find((item) => item.test.test(req.method + ' ' + fullPathOf(req))) || {}).door || null;
const markReadDoor = (req) => (MARK_READ_TESTS.find((item) => item.test.test(req.method + ' ' + fullPathOf(req))) || {}).door || null;
/** unclassifiedWrites(router) → the non-GET routes of the marks router in neither door list ('POST /api/marks/query' as the router's path makes it); empty = honest */
function unclassifiedWrites(router) {
  const found = [];
  for (const layer of router.stack.filter((item) => item.route)) {
    for (const method of Object.keys(layer.route.methods).filter((name) => name !== 'get' && layer.route.methods[name])) {
      const door = method.toUpperCase() + ' ' + (layer.route.path === '/' ? MARK_BASE : MARK_BASE + layer.route.path);
      if (!MARK_WRITE_DOORS.has(door) && !MARK_READ_DOORS.has(door)) found.push(door);
    }
  }
  return found;
}

/** each listed pattern as a path test: ':name' is any one segment */
const LISTED = [...GRANT_READS].map((pattern) => ({ pattern, test: new RegExp('^' + pattern.replace(/:[^/]+/g, '[^/]+') + '/?$') }));
const listedPattern = (path) => (LISTED.find((item) => item.test.test(path)) || {}).pattern || null;
const FILE_LISTED = [...FILE_READS].map((pattern) => ({ pattern, test: new RegExp('^' + pattern.replace(/:[^/]+/g, '[^/]+') + '/?$') }));
const filePattern = (path) => (FILE_LISTED.find((item) => item.test.test(path)) || {}).pattern || null;
/** the route as the log says it: the listed pattern, else the path with every id-like segment named :id (no value of the member's data is kept) */
const routeForLog = (method, path) => method + ' ' + (listedPattern(path) || filePattern(path) || String(path).replace(/\/[0-9a-f-]{8,}(?=\/|$)/gi, '/:id').slice(0, 120));

/** unclassifiedGets(router) → the GET routes of a router in neither GRANT_READS nor GRANT_HELD_BACK (the classification test: a new GET must be classified before it ships; empty = honest) */
function unclassifiedGets(router) {
  const gets = router.stack.filter((layer) => layer.route && layer.route.methods.get).map((layer) => layer.route.path);
  return gets.filter((path) => !GRANT_READS.has(path) && !(path in GRANT_HELD_BACK));
}

/** THE ONE SEAT RULE lives in lib/delegation.js (area-neutral: the grant is the ceiling, the seat narrows within it); this door asks it for the area 'books' */
const delegation = require('../lib/delegation');
const registrationView = require('../lib/registration-grant-view'); /* ACC-449: the refusal sentences of the registration read and of adding a customer for a client */
const AREA = 'books';
const { seatKindOf, SEAT_CAPS } = delegation;
/** the caps of this person under the grant of a KNOWN role (the ceiling LEVEL and the seat: mayActIn); with no role named, the SEAT alone (capsOf): a person-level pre-check, never a grant decision (syntheticOf applies the live grant's own ceiling) */
const seatCaps = (req, role) => {
  if (req.api_key) return { read: false, reports: false, review: false, write: false };
  if (!role) return Object.assign({ read: false, reports: false, review: false, write: false }, delegation.capsOf(AREA, req.identity));
  const may = (action) => delegation.mayActIn(AREA, action, { identity: req.identity, via: 'grant', role, api_key: req.api_key }).may;
  return { read: may('read'), reports: may('reports'), review: may('review'), write: may('write') };
};

/**
 * the SEAT of the work a person holds in the firm: the adviser seat is the accountant's (does the work: owner or accountant), the auditor seat is the review seat (owner, accountant or reviewer, who sees costs). The practice list (routes/books-grants) and
 * mayUseGrant both read it, so the seats printed and the door can never drift. A person the firm removed is refused before this runs (middleware/auth re-reads the identity row on every request).
 */
function holdsSeat(req, role) {
  const holder = req.identity;
  const kind = req.api_key ? null : seatKindOf(holder);
  if (!kind) return false;
  if (role === grants.ADVISER) return kind === 'owner' || kind === 'accountant';
  /* RC-8 (DECISIONS 19 Nov): one firm employee may hold BOTH skills; the independence is kept per client and period at the SIGN-OFF (lib/books-baseline), not by a one-level seat. */
  return kind === 'owner' || (kind !== 'reports' && holder.can_see_costs === true);
}

/**
 * may this identity open a client's books under a grant: any person with a books seat (seatKindOf), under the grant of EITHER role, narrowed by the seat (SEAT_CAPS, syntheticOf, reportsOnly). SEC-117 (ISO 27001 A.5.3, ASA 220) stands: nothing more than the grant gives, and the look still needs a live grant row.
 * The rule "no auditing your own work" is enforced per client and period when the check is SIGNED (lib/books-baseline setBaseline).
 */
function mayUseGrant(req, role) {
  return seatCaps(req, role).reports === true;
}
/** may this person review (a mark, a note, a check point, a private note on a client): the seats that review. The practice's private notes and check point read this, never a second list. */
const mayReview = (req, role) => seatCaps(req, role).review === true;

/** the grant roles this person may open: the ONE reader of the door (mayUseGrant), used by the door's callers and by the practice list, so the list can never hold fewer clients than the door opens (S1) */
const usableRoles = (req) => [grants.ADVISER, grants.AUDITOR].filter((role) => mayUseGrant(req, role));
/** the roles whose clients this person may REVIEW or note on (usableRoles for a reviewing seat, none for a reports-only seat) */
const reviewRoles = (req) => [grants.ADVISER, grants.AUDITOR].filter((role) => mayReview(req, role));

/** the synthetic identity of the member's books for this grant: an auditor (the existing auditor preset, as a value) or an adviser, who acts for the owner (editor level, the owner's gates on the books router) */
function syntheticOf(real, grant) {
  const adviser = delegation.mayActIn(AREA, 'write', { identity: real, via: 'grant', role: grant.preset }).may; /* the grant is the ceiling, the seat narrows: a reviewer on an adviser grant acts as a commenter (the hat gate then says COMMENT_ONLY to any write) */
  return {
    identity_id: real.identity_id,
    bridge_id: real.bridge_id,
    display_name: real.display_name,
    identity_type: 'actor',
    parent_entity_id: grant.grantor_entity,
    owner_scope: null,
    hat: adviser ? 'act' : 'audit',
    access_level: adviser ? 'editor' : 'commenter',
    whole_entity: true,
    can_see_costs: grant.can_see_costs === true && require('../lib/owner').personSeesCosts(real), /* the seat narrows the costs too: a Reports seat reads no prices or margin */
    acting_for_grant: grant.grant_id,
    acting_preset: grant.preset /* from the live grant row only: never a header, a query or a body */
  };
}

/** the request's shape for the log: its query keys only, never the values */
const shapeOf = (req) => Object.keys(req.query || {}).sort().slice(0, 12).join(',') || null;

/** refuse in words with the old { error, message } keys beside the Problem */
function refuse(req, res, status, code, words) {
  return problem(req, res, { status, code, detail: words, legacy: { error: words, message: words } });
}

/** the real caller's own entity: the business (an owner) or the business its person acts for */
const entityOfReal = (real) => real.parent_entity_id || real.identity_id;

/** the role the request names. Absent (SEC-117): the person's OWN least-privilege seat, never the firm's widest grant: the auditor seat and the firm's owner (both seats) stay the auditor; a PERSON holding the adviser seat (alone, or with the auditor seat too: RC-8) is the adviser. A value that is no role finds no grant. */
const roleNamed = (req) => String(req.headers[ROLE_HEADER] || '').trim() || req.books_role || (holdsSeat(req, grants.ADVISER) && req.identity && req.identity.identity_type === 'actor' ? grants.ADVISER : undefined);

/** the one look of this request: the member the header names, the route and the shape of the question */
async function decide(req) {
  const member = String(req.headers[HEADER] || '').trim();
  if (!grants.UUID.test(member)) return { bad: true };
  const role = grants.roleOf(roleNamed(req));
  const request = { actor: req.identity.identity_id, actor_name: req.identity.display_name, owner: !req.api_key && !req.identity.parent_entity_id, manager: require('../lib/owner').isManager(req), role: roleNamed(req), pattern: routeForLog(req.method, isMarks(req) || isPartyRead(req) ? fullPathOf(req) : req.path), method: isMarks(req) && markReadDoor(req) ? 'GET' : req.method /* a marks READ that carries ids in a body is a read */, listed: listedFor(role, req), query_shape: shapeOf(req), bank_propose: proposeDoor(req), auditor_propose: auditorProposeDoor(req), bank_write: bankWrite(req) /* the look checks the grant's posting policy for it */ };
  return grants.look(entityOfReal(req.identity), member.toLowerCase(), request);
}

/**
 * the marks WRITE variant of actOn: the caller is checked (mayUseGrant, above) and the member is named, nothing more here. NO look, NO log row and NO runReadOnly: the grant look, the insert and the log row are ONE transaction opened by
 * lib/mark-door (so a log row that cannot be written rolls the mark back), and req.identity stays the real caller (the door builds the member's context from the grant row it reads inside that transaction).
 */
function markWrite(req, res, next) {
  const member = String(req.headers[HEADER] || '').trim().toLowerCase();
  if (!grants.UUID.test(member)) return refuse(req, res, 403, 'BOOKS_GRANT_NONE', 'No access has been given for these books.');
  req.mark_door = { member, role: grants.roleOf(roleNamed(req)), real_entity: entityOfReal(req.identity), door: markWriteDoor(req) };
  return next();
}

/** the failure of a look is a refusal in words: never the caller's own books, never an open answer */
function answerFailure(req, res, failure) {
  if (failure && failure.words) return refuse(req, res, failure.status || 503, failure.code, failure.words);
  require('../lib/logger').error('books grant: the look failed, answered 503', { code: (failure && failure.code) || null });
  return refuse(req, res, 503, 'BOOKS_GRANT_LOG_UNAVAILABLE', 'We could not record this look at the books, so nothing was shown. Try again in a minute.');
}

/** BB-P1-2: under owner_approves the live grant row (lib/books-grant.bankPostingOutcome marked it) lets the firm PROPOSE a bank line: a NEW flag, never acting_bank_write, so no owner door admits it; the proposing gate (lib/books-approval.grantProposeGate) is terminal */
function markProposal(req, verdict) {
  const may = verdict.grant.preset === grants.ADVISER && verdict.grant.bank_propose === true && proposeDoor(req);
  if (may && require('../lib/access').canEdit(req.identity)) req.acting_bank_propose = true;
}
/** MOVE-IN slice 2: a seat that may edit, under a live ADVISER grant, on the dry-run door: a NEW flag (never acting_bank_write), read by the one firm-door input of the owner gate (lib/books-may firmDoor) */
function markMoveInDry(req, verdict) {
  const may = verdict.grant.preset === grants.ADVISER && moveInDryDoor(req);
  if (may && require('../lib/access').canEdit(req.identity)) req.acting_movein_dry = true;
}
/** ACC-375: an auditor's PROPOSAL: the one door, under a live auditor grant, by a seat that may review under it: sets the flag the hat gate reads (the named action `propose`); a real comment-only seat is refused by the gate's first pass, before any grant is known */
function markAuditorProposal(req, verdict) {
  const may = verdict.grant.preset === grants.AUDITOR && auditorProposeDoor(req) && delegation.mayActIn(AREA, 'review', { identity: req.realIdentity, via: 'grant', role: verdict.grant.preset }).may;
  if (may) req.acting_auditor_proposes = true;
}
/** ACC-375: who may WRITE under a grant: an adviser's action doors (never a marks read), and the auditor's ONE door, the proposal; each writes only its own step, in one normal transaction stamped with the grant */
/** an adviser's request that may write: not a GET, not a marks read, not the move-in dry run (it writes nothing: READ ONLY) */
const adviserWrites = (req) => req.method !== 'GET' && !moveInDryDoor(req) && !(isMarks(req) && markReadDoor(req));
const writesUnderGrant = (req, grant) => (grant.preset === grants.ADVISER && adviserWrites(req)) || (grant.preset === grants.AUDITOR && auditorProposeDoor(req));
/** the request, run as the grant says: the bank page's adviser writes flagged for the owner gates, an adviser's action doors in one normal transaction stamped with the grant, everything else READ ONLY */
async function runStamped(req, next, verdict) {
  /* the bank page's writes under an adviser_posts grant: the OWNER gates of POST /events read this flag (set here from the live grant row, never from the request) */
  if (verdict.grant.preset === grants.ADVISER && bankWrite(req) && require('../lib/access').canEdit(req.identity)) { /* a seat that cannot write is refused by the hat gate: no alert for a write that never happens */
    req.acting_bank_write = true;
    if (verdict.grant.bank_propose !== true) await require('../lib/books-action').alertBankFirst(verdict.grant.grantor_entity, { identity_id: req.realIdentity.identity_id, name: req.realIdentity.display_name, firm_name: verdict.firm_name || null, grant_id: verdict.grant.grant_id }); /* the owner's record of the first bank write, before it is made */
  }
  markMoveInDry(req, verdict);
  markProposal(req, verdict);
  markAuditorProposal(req, verdict);
  /* an adviser's GET is read only like an auditor's; the action doors (POST) run in one normal transaction stamped with the grant: they write ONLY the action's own step, never the books */
  if (writesUnderGrant(req, verdict.grant)) return reqctx.runActingFor(verdict.grant.grant_id, () => next(), { name: req.realIdentity.display_name, firm: verdict.firm_name || null });
  return reqctx.runReadOnly(() => next());
}

/** why this person may not open the books: only a person with a books seat (accountant, reviewer or reports) may; View-only and Counter seats are not books roles */
const notForYouWords = () => "Only an owner, or a person with a books seat (accountant, reviewer or reports), can open another business's books.";
/** the TB, P&L and balance sheet: the whole of what a Reports / MIS seat opens */
const REPORT_PATTERNS = new Set(['/trial-balance', '/pl', '/bs']);
const REPORTS_ONLY_WORDS = 'Your seat reads the reports (trial balance, profit and loss, balance sheet) of this client, nothing else.';
/** the seat's own ceiling on top of the grant: a Reports / MIS seat opens the three reports and nothing else (no day book, no ledger, no notes, no writes) */
const seatRefuses = (req) => seatKindOf(req.identity) === 'reports' && !(req.method === 'GET' && !isMarks(req) && REPORT_PATTERNS.has(listedPattern(req.path)));
/** the role this request works under: the header names it; absent, a person's seat looks at the client's LIVE grants (the adviser's first, else the auditor's) so a staff seat is never refused for the want of a header on a client that holds the other role */
async function resolveRole(req) {
  const named = String(req.headers[ROLE_HEADER] || '').trim();
  const member = String(req.headers[HEADER] || '').trim().toLowerCase();
  if (named || !req.identity || req.identity.identity_type !== 'actor' || !grants.UUID.test(member)) return named || undefined;
  return grants.liveRoleOf(entityOfReal(req.identity), member);
}

const CHOOSE_VIEW_WORDS = 'Choose the adviser or auditor view for this client.';
/**
 * the answer for a denied verdict → { status, code, words }. S2-F-09: no role named and no grant under the look we gave (SEC-117: a firm owner without X-Books-Role gets the auditor look) is not "no access" — the other view may hold it: same code, words that say what to do.
 * AT-F-05: the owner revoked the auditor look and gave the adviser one (the default row is ended, the adviser row is live): say "choose a view", never "ended". Otherwise the verdict's own words.
 */
async function deniedAs(req, verdict) {
  const roleUnnamed = !String(req.headers[ROLE_HEADER] || '').trim();
  if (roleUnnamed && verdict.code === 'BOOKS_GRANT_NONE') return { status: verdict.status, code: verdict.code, words: CHOOSE_VIEW_WORDS };
  const otherLive = roleUnnamed && verdict.code === 'BOOKS_GRANT_ENDED' && (await grants.liveInOtherRole(entityOfReal(req.identity), String(req.headers[HEADER]).trim().toLowerCase(), grants.roleOf(roleNamed(req))));
  if (otherLive) return { status: 403, code: 'BOOKS_GRANT_NONE', words: CHOOSE_VIEW_WORDS };
  return { status: verdict.status, code: verdict.code, words: verdict.words };
}
/**
 * CON-165 (Athi 27 Nov): THE PARTY READS A FIRM SEAT MAKES under a grant: exactly GET /api/crm/parties and GET /api/crm/parties/:id (the delegation area 'parties', an exact-path regex). The two routes put this front in themselves (routes/crm.js);
 * the answer is cut to the allow-list of lib/party-grant-view. Every other method on those paths is BOOKS_FOR_READ_ONLY (refuseElsewhere), every other CRM and Marketing path is BOOKS_FOR_NOT_HERE: a new route is born closed.
 */
const PARTIES_READ_ONLY = "Read only for a firm seat: a conversation or a client's parties can be read, not changed. Nothing was done.";
/** is this request one of the listed party reads: a GET on the exact paths of the delegation area 'parties' */
const isPartyRead = (req) => req.method === 'GET' && delegation.FIRM_READ_AREAS.has(delegation.areaOfPath(fullPathOf(req))); /* ACC-449: the party reads and the registration read are the same kind of door: one helper, the set of areas decides */
/** is this request a write (any method but GET) on the party paths: refused read-only before it can reach a handler */
const partyWrite = (req) => req.method !== 'GET' && delegation.FIRM_READ_AREAS.has(delegation.areaOfPath(req.path));
/** ACC-449: adding a customer for a client is refused in its own words (the path is outside every area, so the generic sentence would be the only one) */
const walkInAdd = (req) => req.method !== 'GET' && /^\/api\/crm\/walk-ins\/add\/?$/.test(String(req.path));
/** the refusal of a write a firm seat makes on a read-only area, or of adding a customer for the client → { code, words } | null (no header: null): the registration's sentence, the parties' sentence, the customer sentence */
function firmWriteRefusal(req) {
  if (req.headers[HEADER] === undefined) return null;
  if (partyWrite(req)) return { code: 'BOOKS_FOR_READ_ONLY', words: delegation.areaOfPath(req.path) === 'registration' ? registrationView.READ_ONLY_WORDS : PARTIES_READ_ONLY };
  return walkInAdd(req) ? { code: 'BOOKS_FOR_NOT_HERE', words: registrationView.NO_CUSTOMER_WORDS } : null;
}

/** a write (any method but GET/HEAD) whose page says it is open on another store than the client X-Books-For names: the stale tab, the client switched under an open page (item 3). A write that carries no store id passes: the grant row decides the store, the id only proves the page is not stale */
const staleWrite = (req) => !!req.headers[HEADER] && req.method !== 'GET' && req.method !== 'HEAD' && storeRight.mismatch(req, req.headers[HEADER], false);

/** the refusals that need no look at the grant → { code, words } | null: a seat that may not open a client's books, a Reports seat past its three reports, the adviser's import (the owner's until slice 3). Also resolves the role the request works under (req.books_role). */
async function refusalBeforeLook(req) {
  if (!mayUseGrant(req)) return { code: 'BOOKS_GRANT_NOT_FOR_YOU', words: notForYouWords() };
  if (seatRefuses(req)) return { code: 'BOOKS_GRANT_NOT_FOR_YOU', words: REPORTS_ONLY_WORDS };
  req.books_role = await resolveRole(req);
  return heldImport(req) ? { code: 'MOVE_IN_OWNER_ONLY', words: MOVEIN_IMPORT_WORDS } : null;
}
/** a request that names a member: who may, the look, then the synthetic identity: an auditor runs READ ONLY for the rest of the request, an adviser in one normal transaction stamped with the grant */
async function actOn(req, res, next) {
  const early = await refusalBeforeLook(req);
  if (early) return refuse(req, res, 403, early.code, early.words);
  if (isMarks(req) && markWriteDoor(req)) return markWrite(req, res, next);
  if (isMarks(req) && !markReadDoor(req)) return refuse(req, res, 403, 'MARK_WRITE_NOT_LISTED', 'This part of the books is not open to an auditor.');
  const verdict = await decide(req);
  if (verdict.bad) return refuse(req, res, 403, 'BOOKS_GRANT_NONE', 'No access has been given for these books.');
  if (!verdict.allowed) {
    const denied = await deniedAs(req, verdict);
    return refuse(req, res, denied.status, denied.code, denied.words);
  }
  req.realIdentity = req.identity;
  req.identity = syntheticOf(req.realIdentity, verdict.grant);
  req.acting_for_grant = verdict.grant.grant_id;
  req.acting_firm_name = verdict.firm_name || null;
  return runStamped(req, next, verdict);
}

/**
 * frontOf(auth) → the router-level middleware: a request with no X-Books-For header passes through untouched; one that names a member is signed in by `auth` first (the route's own `auth` then re-enters on its DECIDED set and
 * runs the hat gate over the synthetic identity), then the grant decides.
 */
function frontOf(auth) {
  const front = (req, res, next) => {
    if (!req.headers[HEADER] || req.acting_for_grant) return next();
    auth(req, res, (err) => {
      if (err) return next(err);
      actOn(req, res, next).catch((failure) => answerFailure(req, res, failure));
    });
  };
  const gate = (req, res, next) => (staleWrite(req) ? problem(req, res, storeRight.refusal()) : front(req, res, next)); /* a stale page is refused first: nothing is signed in, looked at or stored */
  return Object.assign(gate, { addsStatuses: [409] }); /* the register reads a status a gate writes */
}

/** a request that names a client's books (X-Books-For) is for the books screens only: anywhere else the header would be ignored and the firm would act as ITSELF under a client banner, so it is refused, nothing done (ACC-176b) */

const BOOKS_FOR_NOT_HERE = "This request names a client's books, which only the books screens use. Nothing was done.";
/** the grant kind the header names (the auditor's when none); the areas are the same for both today */
const roleOfHeader = (req) => grants.roleOf(req.headers[ROLE_HEADER]) || grants.AUDITOR;
/** the grants are the client's own consent: a firm acting for a client (X-Books-For) never creates or changes one, so a write on /api/books-grants that names a client's books is refused, nothing done (A15, 20 Nov) */
const grantsWrite = (req) => req.method !== 'GET' && req.method !== 'HEAD' && /^\/api\/books-grants(\/|$)/.test(String(req.path));
/** the app-level fence: X-Books-For on a path no grant area reaches is refused in words; a write on a party path is refused read-only; a path an area reaches passes on to its own front */
function refuseElsewhere(req, res, next) {
  if (req.headers[HEADER] !== undefined && grantsWrite(req)) return problem(req, res, { status: 403, code: 'BOOKS_FOR_NOT_HERE', detail: BOOKS_FOR_NOT_HERE, legacy: { error: BOOKS_FOR_NOT_HERE, message: BOOKS_FOR_NOT_HERE } });
  const writeRefusal = firmWriteRefusal(req);
  if (writeRefusal) return problem(req, res, { status: 403, code: writeRefusal.code, detail: writeRefusal.words, legacy: { error: writeRefusal.words, message: writeRefusal.words } });
  if (req.headers[HEADER] === undefined || delegation.grantReaches(roleOfHeader(req), delegation.areaOfPath(req.path))) return next(); /* the grant's areas decide: a path outside every area the grant reaches is refused (today the only area is books) */
  if (evidencePath(req.path)) { /* RC-11: the routes themselves put the grant front in (routes/chits GET /:chit_id/messages); only a GET gets this far */
    if (req.method === 'GET') return next();
    const said = grants.threadReadOnlyWords(grants.roleOf(roleNamed(req)) || grants.AUDITOR); /* BB-F-04: the seat that asked, from the one role reader (header, else the person's own seat) */
    return problem(req, res, { status: 403, code: 'BOOKS_FOR_READ_ONLY', detail: said, legacy: { error: said, message: said } });
  }
  return problem(req, res, { status: 403, code: 'BOOKS_FOR_NOT_HERE', detail: BOOKS_FOR_NOT_HERE, legacy: { error: BOOKS_FOR_NOT_HERE, message: BOOKS_FOR_NOT_HERE } });
}

module.exports = Object.assign(frontOf(require('./auth')), { MOVEIN_DRY_DOORS, moveInDryDoor, isPartyRead, FILE_READS, bankWriteBody, proposeBodyOk, proposeDoor, listedFor, unclassifiedWrites, MARK_READ_DOORS, MARK_WRITE_DOORS, refuseElsewhere, frontOf, ROLE_HEADER, ADVISER_DOORS, ADVISER_EXTRA_READS, adviserDoor, GRANT_READS, GRANT_HELD_BACK, HEADER, mayUseGrant, mayReview, reviewRoles, seatKindOf, SEAT_CAPS, usableRoles, holdsSeat, syntheticOf, unclassifiedGets, listedPattern, routeForLog });
