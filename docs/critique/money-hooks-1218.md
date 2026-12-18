# money-hooks-1218 critique (api lib/books-hooks.js, money standard R12/R17)
(a) Assumption "waitingMinor is minor": FALSE. It sums paidParts.waiting, filled by modesOf with roundMoney (major units), and is added to major mode values; it is only compared > 0 (waitingPartyOf). A misnamed variable, not a mixed-unit sum; renamed waitingMajor. No P1.
(a) Assumption "the per-mode / per-rate sums are in major units": TRUE (modesOf, byRateOf, expenseTaxAmount round with roundMoney first), so toMinor each + sumMinor + fromMinor gives the same figure when inputs sit on the currency grain.
(b) Rules: one money door (books-money-ops sumMinor / diffMinor; books-cashflow toMinor / fromMinor). No second rounder. A chit's currency may be null (classifyFrame, T2-NATDEF) and the value type refuses null or unlisted codes: those chits keep the integer minor sum behind one sum-ok line, so behaviour does not change.
(c) Simpler way: leave roundMoney(a + b). Rejected: Athi's R12/R17 count these sites.
(d) Risks: round(a + b) differs from round(a) + round(b) when an input is off the grain. Left as they are (a posted figure could move, so Athi's): sumIntoRow_ cess/taxable/tax adds and the single-head TaxAmt add (raw invoice line amounts). Compares (expense GST, press quote, receipt match) and the pack-step integer maths are left.
(e) Proof: every classify / modesOf call the existing tests make is recorded (tests/support/replay-classify.cjs); the hashes before and after must be equal.
VERDICT: BUILD WITH CHANGES (only grid-safe sites; raw-input sites reported).
