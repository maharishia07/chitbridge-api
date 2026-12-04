-- b929 — the FIRM setup at sign-up (W3-04; Athi, 4 Dec 2026: "yes to W3-04, add the firm option at sign-up").
-- ⭐ NOT YET RUN on production (production SQL is Athi's). Idempotent; safe to re-run.
--
-- One new constitution row (GOV layer 3): key 'practice', vertical 'accounting-firm'. Its governance is EMPTY on purpose: govresolve.cascade takes allowed and
-- defaults from the base row when the entity's constitution states none, so a later base change (a new country) reaches the firm with no second copy. Only the
-- capabilities list is copied from the live base row (cascade reads it whole). is_default is FALSE: signin.js:746 picks the default by that flag.
-- govresolve.verticalOf then answers 'accounting-firm', and lib/people firmSql / practiceOf read that one answer (declaresFirmSql). The row grants
-- nothing: client books access still comes only from each client's own books_access_grant.
-- Supabase → SQL Editor → paste → Run.
INSERT INTO constitution (constitution_key, version, label, vertical, governance, capabilities, active, minted_at, is_default)
SELECT 'practice', 'v1', 'I''m an accounting or audit firm', 'accounting-firm', '{}'::jsonb, b.capabilities, true, now(), false
  FROM constitution b
 WHERE b.constitution_key = 'base' AND b.active = true
 ORDER BY b.minted_at DESC
 LIMIT 1
ON CONFLICT DO NOTHING;

-- ROLLBACK (only if no shop is stamped on it): DELETE FROM constitution WHERE constitution_key = 'practice';
