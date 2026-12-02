'use strict';
/**
 * CARD 04-books/books-reads
 * money-seat.js — the ONE question "does the books' own gate refuse this seat?", asked by every route that is not the Books page but shows books money (drift 19b, 35a; 28 Nov 2026).
 *
 * OWNER     cb-security
 * RISK      money · security
 * OWNS      noMoney(req) (the answer routes/books gates.mayReadMoney gives, turned round; lazy so a route file loads without books.js) · (the route list moved to lib/seat-cut.js REGISTER)
 * CALLED BY routes/crm.js (GET /parties, /parties/:id) · routes/relationships.js (GET /customers) · routes/kyb.js (GET /risk)
 * FLOW      a request ──▶ noMoney(req) ──▶ true: the route masks its figures with lib/dues-view (noMoneyRow · noMoneyRisk: null + cost_hidden:true) · false: the figures as they were
 *
 * ⭐ ONE DECISION: who reads the ledger's money is lib/books-readers.mayReadMoney (owner · in-house accountant · live grant · the shop's auditor; never a key). This file never re-decides it (OWASP API3:2023 property level, API5:2023; NIST SP 800-162: the PDP is one function).
 * ⭐ A NEW ROUTE that returns a customer's balance or a trade total adds itself to MONEY_SEAT_ROUTES and calls noMoney; the guard fails a listed route that does not, and any route file that returns balance_minor / total_value and is not listed.
 */
const { noMoney } = require('./seat-cut'); /* ONEP-4: the one enforcer lives in lib/seat-cut.js; this name stays for the callers that ask the bare question (crm, home facts) */

module.exports = { noMoney };
