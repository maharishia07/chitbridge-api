'use strict';
// CALLED BY routes/books.js (mounted on the books router, so the books-grant front, auth and the gates are the router's own)
// @stage-note [BOOKS · RISK] GET /api/books/risk
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/books-risk-route.js - the door of Risk & Compliance (lib/risk-view is the gathering). Its own file because routes/books.js may not grow (filesize ratchet).
 * OWNS      GET /api/books/risk · the wiring of each check to the read that owns its figure
 * FLOW      owner or accountant who sees costs ──▶ books on ──▶ Dues · cash forecast (30 days) · cash on hand and bank difference (To do's reads) · returns · privacy requests ──▶ lib/risk-view
 * OWNER     cb-compliance (the route is signed by cb-api)
 * RISK      money (a read)
 */
const RiskView = require('./risk-view');

const OWNER_WORDS = "Only the owner or the shop's accountant may see Risk & Compliance.";
const CASH_DAYS = 30;

/** the two To do rows this page shows, each from the read the To do itself runs and written by the To do's own writer; one after the other (a small pool) */
async function todoRows(deps, req, e, pack) {
  const rows = [], addRow = (kind, count, words, action, items) => rows.push({ kind, count, words, action, items });
  const CashNegative = require('./books-cash-negative'), today = require('./shop-clock').today(req.books);
  CashNegative.addCashBelowZero(addRow, await deps.withEntity(e, (handle) => CashNegative.read(handle, e, req.books, pack, today)));
  require('./books-todo').addBankUnexplained(addRow, await deps.withEntity(e, (handle) => require('./bank-rec-log').unexplained(handle, e)));
  return rows;
}

/** the reads of one request: each is the function its own screen runs */
function readsOf(deps, req, asOf) {
  const e = deps.ctx(req);
  const inShop = (run) => deps.withEntity(e, run);
  const pack = () => require('./books').packOf(req.books);
  return {
    dues: () => inShop(async (handle) => {
      const Dues = require('./books-dues');
      const { rows } = await Dues.read(handle, e, { req, fin: true, pay: false, sides: ['debtors', 'creditors'], asOf, partyNames: deps.partyNames });
      /* each party's own supplier half (onList): a party on both lists is not left out */
      const supplier = require('./books-needs').sumNeeds(rows.map((row) => Dues.onList(row, 'supplier')).filter(Boolean));
      return { rows, noTaxInvoice: req.taxFlagUnread ? null : (supplier && supplier.no_tax_invoice) || 0 };
    }),
    cash: () => inShop((handle) => require('./books-cashflow').read(handle, e, req.books, { asOf, days: CASH_DAYS })),
    todo: () => todoRows(deps, req, e, pack()),
    bank: () => inShop((handle) => require('./bank-rec-log').unexplained(handle, e)),
    returns: async () => !require('./return-overdue').asksReturns(pack()) ? null : inShop(async (handle) => { /* the overdue row's own test: another country's return is not looked at, and says so */
      const Start = require('./books-start');
      const rows = await require('./books-store').periods(handle, e, null);
      const held = await Start.overdueAndStart(handle, e, req.books, pack(), asOf, { rows });
      const closed = require('./compliance-register').closedPeriods(pack(), held, rows, asOf);
      return { overdue: held.overdue, next: await Start.returnDueNext(handle, e, pack(), asOf, held.closedOf, held.start), closed, unregistered: held.unregistered };
    }),
    papers: () => require('./readiness').resolveReadiness(e, { earlier: true }), /* the shop's own papers, the read the readiness screen runs */
    evidence: () => inShop((handle) => require('./books-todo').evidenceCounts(handle, e, req.books, pack(), asOf, req)), /* the To do's own count */
    privacy: () => inShop(async (handle) => Object.assign({ zone: req.books }, await require('./privacy').requests(handle, e, { open: true, limit: 50 }))) /* the zone: a due moment is the shop's own day */
  };
}

/** mounts GET /risk on the books router with the router's own gates (deps) */
module.exports = function mount(router, deps) {
  /** the owner and the in-house accountant, and only one who may see costs (it names suppliers and what is owed); a refusal carries no amount, count or name */
  const owner = async (req, res, next) => {
    const refuse = (code, detail) => deps.problem(req, res, { status: 403, code, detail });
    if (!RiskView.mayRead(req)) return refuse('OWNER_ONLY', OWNER_WORDS);
    return (await require('./cost').isCostBlind(req, deps.ctx(req))) ? refuse('COST_BLIND', deps.costBlindSay) : next(); /* the one test, fail-closed; the words every report uses */
  };
  // @does Nothing in -> we gather what is late, short or to look at from each figure's own read -> five kinds, each saying whether it was looked at (owner or the shop's accountant).
  router.get('/risk', deps.auth, deps.noKey, deps.ownerOrAccountant, owner, deps.on, deps.declaresStatuses([403, 404, 422, 503]), ...deps.checked('GET /risk'), async (req, res) => {
    try {
      const asOf = require('./shop-clock').today(req.books); /* always the shop's today: three of the reads know no other day, so a date in the address is not read */
      res.json(await RiskView.view({ asOf, currency: deps.curOf(req), list: req.query.list === 'compliance', reads: readsOf(deps, req, asOf), report: (err) => deps.refusalOf(err, req) /* logs the real error with the request id */ }));
    } catch (err) {
      deps.problem(req, res, deps.refusalOf(err, req));
    }
  });
};
