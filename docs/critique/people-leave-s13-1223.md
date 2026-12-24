# Critique round: leave, api PAY-SUITE S13a · 23 Dec 2026 · cb-people

Owning plan: PM/PLAN-PAYROLL-BUILD-2026-12-23.md S13. This file holds the slice's plan as reviewed and what each reviewer changed.

## Plan (before code)
1. One switch, `policy_flags.payroll_suite`, read only by `suiteOn`. Off: every leave route answers 409 PAYROLL_SUITE_OFF.
2. b968: leave_type, leave_request, leave_entry. Whole minutes. The balance is the sum of the entries and is never stored. leave_entry is insert only.
3. Ten routes under /api/people/leave. No entitlement and no day length is stated: those are law, and this slice holds no law figure.
4. The owner alone decides, cancels, adjusts and changes types, never for themself. The owner and in-house accountant read and ask for anyone; everyone else sees and asks for their own.
5. Approval writes the taken row in the same transaction and refuses a balance below zero unless the owner accepts it in words. It counts the person's open jobs and moves none.
6. Every write takes one lock per person, then re-reads the request FOR UPDATE.

## Verdicts
- cb-critic, first plan: CHANGE. Split S13b (assignment honours approved leave) from S13a. Then GO for S13a; S13b is not covered by it.
- cb-security: CHANGE, adopted. Decisions are owner only. The self rule is on every decision and in the database. By-id reads of plain seats carry their own id, so another person's request answers 404.
- cb-orders: the automatic assignment door must honour approved leave. That is S13b.

## The access change
middleware/hat-gate.js lets a seat that cannot edit POST exactly /people/leave/request and /people/leave/withdraw, for its own leave. Both reviewers accepted it; Athi is asked to confirm.

## Hand figures (Ana)
Three accruals of 351 = 1,053 minutes. She asks for 456: 597 after it. Approved: 597. Cancelled: 1,053. Stored in tests/leave-balance.test.cjs and tests/people-leave.realstack.cjs.
