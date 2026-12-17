# Critique: BAS vs books bridge (lane bas-vs-books-1217, cb-accounting, 17 Dec 2026)
(a) Brief assumes: the gap (BAS 735.91 vs books 114.21 Q1; -44.72 vs 38.56 Q2) is cash-basis timing. CHECKED on the made-up shop (sit-au, cfausasd-shop): TRUE, plus one item the brief
 did not name: GST credits on purchases over the tax-invoice threshold with no tax invoice held (credit_waiting, AU pack 1.0.5, GST Act s 29-10(3)) wait and are not claimed. Hand bridge in the PR body.
(b) Conflicts: none with DECISIONS. The BAS is a READ of the books; this adds a read, no figure moves. Law is the pack's (returns.basis.rules R1 R2, creditWaits), cited from the pack, never typed here.
(c) Simpler way: none. The pieces already exist (engine returns.basis.pending, books-return-tax-basis.pendingFor, books-credit-waits.holdBackAt); this only places them side by side in ONE block.
(d) Risks: money read only; no migration; the block must tie or name the difference (unexplained_minor), never hide it; contract + output-shape + FIELDS rows needed (cb-api signs); books-period.js is on a size baseline, so the logic goes in a new lib file with a one-line call.
(e) VERDICT: BUILD AS BRIEFED.
