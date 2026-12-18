# Critique: firm_invite table (walk realbooks row 13) · 17 Dec 2026 · cb-network

Decision: Athi 17 Dec "yes, add the invitations table" (PM/ATHI-DECISIONS.md, last entry). Requirement: docs PM/firm-staff/REQ-INVITE-ONE-YES-2026-12-17.md (row 13).

(a) Brief assumptions, checked against the code
- The caps live in two process Maps (lib/firm-invite.js:25-26, `byBusiness`, `byAddress`): TRUE. A restart or a second instance resets them.
- "No table" is a written design rule (lib/firm-invite.js:15): TRUE. This change reverses it with Athi's yes.
- An invitee has no entity id: TRUE (the address is not an identity). The ROW belongs to the inviter, so RLS is by `entity_id` = inviter (the b935/b940 own_rows pattern).
- The address cap is PER ADDRESS ACROSS ALL SHOPS: TRUE (inviteVerdict, 1 per address per 7 days). RLS by inviter hides other shops' rows, so the count needs a SECURITY DEFINER door that returns ONE NUMBER (the ops.* pattern of b941, lib/platform-count.js). No table row is ever returned across shops.
- The list reader is `asksOf` by_me: FALSE as the single home. asksOf reads edges (cb_edge); an invite is not an edge. A separate small list route (GET /firm-invites) keeps asksOf and the bell's `badgeAsksSql` untouched, so invites stay out of pendingCount by construction.

(b) Conflicts with rules
- Personal data: the e-mail is stored only as sha256 (cap key, as today) and a masked hint (j***@firm.example, local part cut to its first letter, domain kept so the owner can tell which firm). No plain address, no free text, no name. Retention: purge after the cap window plus one day (8 days); the list also hides rows past 7 days, so the list is right even if no purge has run. FK to identities ON DELETE CASCADE: deleting a business deletes its invites.
- One writer: lib/firm-invite.js only. cb_app gets SELECT, INSERT and UPDATE(cancelled_at) only; no DELETE (purge goes through a definer function, ops.firm_invite_purge). Rows are never edited otherwise.
- Cancelled rows STAY (the cap counts them); cancel only sets cancelled_at, and does not recall the e-mail (said in words).

(c) Simpler way? Keep the Maps and only add a list: no, the Maps cannot survive a restart, so a list from them is false after one. Hash-only list without hint: no, the owner cannot tell invitations apart. A table with RLS and two definer numbers is the least that is true.

(d) Risks
- Migration number: b944 (b942, b943 taken; checked origin branches 17 Dec). Rename before landing if another round took it. Athi runs it; api falls back to a worded 503 (not-migrated sentence) for the send and an empty list until it runs.
- DB-79 gate: cb-db reviews the migration. Definer functions use search_path = '' and schema-qualified names, EXECUTE to cb_app only.
- The 429 INVITE_LIMIT stays one code for both caps. New codes: INVITE_NOT_FOUND (404). Client branches on the code, never prose.
- Twin PR: web lists the rows; api lands first. Web must tolerate an api without the route (404 = no list, no error).
- Money: none. Engines: none. Other rounds on lib/firm-invite.js / network.js: none found in open branches (git grep firm-invite).

(e) VERDICT: BUILD WITH CHANGES (list route separate from asksOf; definer door for the cross-shop address count and the purge; hint masked; cancel keeps the row; worded 503 before the migration runs).
