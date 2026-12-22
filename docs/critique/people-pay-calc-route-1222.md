# Critique round: the pay calculation PREVIEW route, api PPL-61 part 2 · 22 Dec 2026 · cb-people

Owning spec: docs/17-people-employees-hr-and-payroll/BUILD-READY-PAYROLL-AU.md (PPL-61), HAND-FIGURES-PAYROLL-AU.md (12 cases). Library merged in api #2041 (lib/pay-calc.js, OFF twice: policy flag pay_calc_door and the pack register row data/pay-door-register.json, AU 1.0.17 = draft).

## (a) What the brief assumes, checked
- "A preview route exists to widen": FALSE as asked. The only preview is POST /api/books/preview (routes/books.js:1604), a JOURNAL composer behind the ledger-on gate that any seat may call (a co-assist gets a refusal sentence, not a 403) and whose answer is a hand-built key list. #2035 added owed_minor there. No pay-run route exists (no stored pay run with an id; a run is a journal entry).
- Library takes (rules, payRows, lines): TRUE (lib/pay-calc.js calcRun). Pay rows: lib/pay-details-store.js reads one person; a many-person read does not exist. Flags: policy.get. Pack at the pay date: books-pack-pin.packAt(setting, day) (needs the books setting row).
## (b) Conflicts and choices
- Widening POST /preview would put one person's pay into a route open to every seat, and tie the figures to a journal that cannot be posted from them yet. The pay data gate is lib/pay-details.payDetailsGate (owner + in-house accountant): REUSE it, do not make a second seat rule.
- Proposal: ONE new route POST /api/people/pay-calc (the name lib/pay-calc.js already says it is CALLED BY), a CALC preview, not a journal preview. The later web step sends its staffRow output to the existing POST /events pay_run: no second journal composer, no second sum (totals stay lib/pay-calc totalsOf = totalsByCurrency).
- Codes: door off and draft register row answer 409 PAY_CALC_DOOR_OFF / PAY_CALC_PACK_DRAFT / PAY_CALC_NO_RULES (the lib's own); a bad body 400 PAY_CALC_INPUT_INVALID; a person not in this shop 404 NOT_FOUND (the whole request, nothing about other lines); 403 reuses PAY_DETAILS_SEAT; tables missing reuses PAY_DETAILS_UNAVAILABLE. A line refused by the reader stays INSIDE a 200 answer (its code and words in lines[].refused), as lib/pay-calc.calcLine does.
## (c) Simpler way
- Widening POST /preview is not simpler once the seat gate, the privacy log and the 404 are added. No new table, no migration, no new setting.
## (d) Risks
- Money: no arithmetic in the route; every figure from lib/pay-calc. Privacy: the answer holds pay; owner + accountant only, every call logged by field NAMES (logAccess), never a value; the pay is not logged. No TFN in (body is closed, TFN-shaped keys refused as PAY_TFN_REFUSED by the one checker) or out (RESULT_KEYS has none).
- OFF order: the flag is read FIRST (one policy.get); while off, no person, pay row or pack is read. Draft register row also refuses before any line is worked.
- A read only: GET-like transaction (withEntity read), no write, no counter; POST because the lines are a body.
- Evidence the CI makes cannot be committed (3 derived files): hand-kept inputs only (contract example bodies and params, stand-in hasTables answer, hardening-scope, output-shapes recordings, error tests, round-trips budget and volume from a booked box).
- Other areas: routes/people.js and lib/people-contract.js are shared with PPL-51 (merged). cb-api signs; cb-db: no migration; cb-compliance: access as PPL-51.
## (e) VERDICT: pending cb-critic.
