'use strict';
/**
 * CARD 04-books/books-reads
 * seat-cut.js — the ONE response-edge step that hides cost and books money by seat (ONEP-4; the owner 2 Dec 2026: least privilege, cost never travels unless the seat's role carries can-see-costs).
 *
 * OWNER     cb-security
 * RISK      money · security
 * OWNS      seatOf (the two facts, once per request) · edge(key) (route middleware: resolves the seat AFTER the grant swap, wraps res.json so the registered cut runs on the way out) · REGISTER (route key -> kind) · KINDS (the cuts) · noMoney (moved here from money-seat.js)
 * CALLED BY routes/kyb.js (GET /risk) · routes/relationships.js (GET /customers) · routes/crm.js (reader-option) · tests/seat-cut-guard.test.cjs (reads REGISTER)
 * FLOW      request ──▶ grant front / auth (identity may be swapped here) ──▶ edge(key): seatOf(req) ──▶ handler ──▶ res.json(body) ──▶ KINDS[kind](body, seat) ──▶ the wire
 *
 * ⭐ TWO NAMED FACTS, never merged (critic 2 Dec; ONEP-5a table): `blind` = cost.isCostBlind (can_see_costs) and `noMoney` = not books-readers.mayReadMoney. A grant passes the books gate whatever can_see_costs says. Each KIND names the fact it reads. No new resolver, no copy of a list: the masks are lib/dues-view and lib/cost.
 * ⭐ FAIL CLOSED: edge(key) with a key absent from REGISTER throws when the route file loads; a cut that throws answers 500 in words, the body never passes through. The memo is keyed on the identity OBJECT and acting_for_grant, never the id (books-grant swaps req.identity mid-request, ONEP-5a).
 * ⭐ A NEW ROUTE that sends a registered cost/money field adds a REGISTER row; tests/seat-cut-guard.test.cjs fails a route file that names one and is neither registered, exempt with a reason, nor in the falling legacy baseline.
 * Standards: NIST SP 800-162 (the PEP at the edge), OWASP API3:2023 property-level authorisation, ASVS V4.1 least privilege.
 */
const noMoney = async (req) => !(await require('../routes/books').gates.mayReadMoney(req)); /* the books' own answer: the To do and the books' doors */
/** for pages outside the books (CRM, supplier and customer lists, risk, Home): the older answer, lib/books-readers mayReadPartyMoney. No page decides this itself */
const noPartyMoney = async (req) => !(await require('./books-readers').mayReadPartyMoney(req, require('../middleware/auth').entityOf(req)));

/** the seat's two facts for THIS request after any grant swap; the memo holds only while identity object and grant flag are the same */
async function seatOf(req, entity) {
  const memo = req.seatCut;
  if (memo && memo.identity === req.identity && memo.grant === !!req.acting_for_grant) return memo.seat;
  const seat = { blind: await require('./cost').isCostBlind(req, entity), noMoney: await noPartyMoney(req) }; /* every cut through seatOf is a page outside the books */
  req.seatCut = { identity: req.identity, grant: !!req.acting_for_grant, seat };
  return seat;
}

/** ONE fact, asked alone: the books doors read only `blind`, so they must not pay the money-gate read (round-trip budget unchanged) */
const blindOf = (req, entity) => {
  const memo = req.seatCut;
  if (memo && memo.identity === req.identity && memo.grant === !!req.acting_for_grant) return Promise.resolve(memo.seat.blind);
  return require('./cost').isCostBlind(req, entity);
};

/** the To do kinds a seat the books refuse may still see, with no amount on any of them. An allow-list: a new kind is closed to that seat until it is named here (tests/acc-books-todo-open classes every kind) */
const OPEN_TODO = new Set(['paper_renew', 'bills_to_accept', 'suppliers_to_add', 'bills_unrated']);
const noAmounts = (value) => {
  if (Array.isArray(value)) return value.map(noAmounts);
  if (!value || typeof value !== 'object' || value.constructor !== Object) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !key.endsWith('_minor')).map(([key, item]) => [key, noAmounts(item)]));
};
const moneylessTodo = (rows) => rows.filter((row) => OPEN_TODO.has(row.kind)).map((row) => Object.assign({}, row, row.items ? { items: noAmounts(row.items) } : {}));

/* ── in-handler cuts (PR 2): the same dues-view rules the books routes used locally, now asked here. Each reads `blind` only (can_see_costs) and returns the answer unchanged for the owner and a cost-seeing seat. ── */
/** the /dues answer for THIS reader (RAIL-146i, dues-view R1-R6) */
async function forReader(req, entity, answer) {
  return (await blindOf(req, entity)) ? require('./dues-view').blindDuesAnswer(answer) : answer;
}
/** a payment answer (RAIL-146m, R7): only a supplier payment asks the flag. FIN-146b: `side` (the derived side, when the door has it) decides whose money this is, not the direction alone; none = the direction rule */
async function forPayer(req, entity, kind, direction, answer, side) {
  const DV = require('./dues-view');
  if (!(side ? DV.paymentSide(direction, side) === 'supplier' : direction === 'out')) return answer;
  return (await blindOf(req, entity)) ? DV.blindPayment(kind, answer, direction, side) : answer;
}
/** the statement / ledger / daybook / reports answer (RAIL-146n, R9); dues-view throws for a kind with no rule, so a new kind cannot pass through */
async function forBooksDoor(req, entity, kind, answer, opt) {
  return (await blindOf(req, entity)) ? require('./dues-view').blindBooks(kind, answer, opt) : answer;
}
/** GET /terms: the supplier side, or a history that holds a supplier's limit, is cut for a reader without cost sight (dues-view termsCutFor) */
async function forTerms(req, entity, side, party, terms) {
  const cut = require('./dues-view').termsCutFor(side, party, terms.events);
  return cut ? forBooksDoor(req, entity, cut, terms) : terms;
}
/** a party-timeline chit entry (RAIL-146h) for a blind reader: a sale stands, anything else keeps its shape with value null */
const timelineChit = (entry, side) => require('./cost-view').hideTimelineChit(entry, side);

/** the cuts, each reading ONE named fact; they return a copy or cut the rows in place as dues-view always did */
const KINDS = {
  'books-risk': (body, seat) => (seat.noMoney ? require('./dues-view').noMoneyRisk(body) : body),
  'books-customers': (body, seat) => {
    if (seat.noMoney && body && Array.isArray(body.customers)) body.customers.forEach(require('./dues-view').noMoneyRow);
    return body;
  }
};

/** every route that sends a registered cost/money field. kind = a KINDS key, or a reason-bearing legacy form (counted by the guard, may only fall) */
const REGISTER = {
  'GET /api/kyb/risk': { file: 'routes/kyb.js', route: "router.get('/risk'", kind: 'books-risk', fields: ['value', 'total'] },
  'GET /api/relationships/customers': { file: 'routes/relationships.js', route: "router.get('/customers',", kind: 'books-customers', fields: ['balance_minor'] },
  'GET /api/books/*': { file: 'routes/books.js', route: 'forBooksDoor', kind: 'in-handler', reason: 'dues, payments and the reports/ledger/statement doors answer through seatCut.forReader / forPayer / forBooksDoor (one can_see_costs read, dues-view rules)', fields: ['*_minor'] },
  'GET /api/crm/parties/:id/timeline': { file: 'lib/crm-timeline-rows.js', route: 'timelineChit', kind: 'in-handler', reason: 'the timeline entry is cut through seatCut.timelineChit', fields: ['value'] },
  'GET /api/crm/parties': { file: 'routes/crm.js', route: "router.get('/parties'", kind: 'reader-option', reason: 'the reader takes no_money and blind (lib/crm.js) so the cut happens before the response; PR 2 moves it', fields: ['balance_minor'] }
};

/** route middleware: resolves the seat once (after the grant swap) and cuts the answer on its way out */
const edge = (key) => {
  const entry = REGISTER[key];
  if (!entry) throw new Error('seat-cut.edge: ' + key + ' is not in REGISTER');
  const cutAnswer = KINDS[entry.kind];
  if (!cutAnswer) throw new Error('seat-cut.edge: ' + key + ' has kind ' + entry.kind + ' which is not a cutting kind');
  return async (req, res, next) => {
    try {
      const seat = await seatOf(req, require('../middleware/auth').entityOf(req));
      const send = res.json.bind(res);
      res.json = (body) => {
        let out;
        try { out = cutAnswer(body, seat); } catch (failure) {
          res.json = send; /* the refusal below is not cut again */
          require('./respond').safeErr(failure, { seat_cut: key });
          const sentence = 'We could not hide what your access does not allow, so nothing was shown.';
          return require('./problem').problem(req, res, { status: 500, code: 'SEAT_CUT_FAILED', detail: sentence, legacy: { error: sentence } });
        }
        return send(out);
      };
      next();
    } catch (failure) { next(failure); }
  };
};

module.exports = { moneylessTodo, noMoney, noPartyMoney, seatOf, blindOf, edge, forReader, forPayer, forBooksDoor, forTerms, timelineChit, KINDS, REGISTER };
