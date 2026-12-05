# Critique round: employee pay details (M1) and pay items (M2), api P2 · 5 Dec 2026 · cb-people (lanePeople2)

Owning spec: docs/17-people-employees-hr-and-payroll/REQUIREMENT-PAYROLL-MIN.md rows M1, M2; plan PM/PLAN-LEAVE-PAYROLL-BUILD-2026-12-05.md row P2.

## Plan (before code)
Migration b932 `employee_pay` (one row per person per shop; PK entity_id + person_id; person_id = identities.identity_id of the actor):
pay_basis ('salary'|'hourly'), rate_minor bigint (money = minor units; per year for salary, per hour for hourly), currency from the entity (not stored),
frequency ('weekly'|'fortnightly'|'monthly'), start_date, end_date (nullable), bank_bsb text, bank_account text (BSB + account for net pay, needed by M6),
tax_free_threshold bool, tfn_declaration_held bool (FLAG ONLY: no TFN column, no free-text column that could hold one; bank/fund text validated to digits),
fund_name, fund_abn, fund_usi, fund_member_no, updated_at, updated_by. RLS: ENABLE + FORCE, policy entity_id = app.current_entity (USING + WITH CHECK).
Own-only for a staff seat is NOT in RLS (the binding knows the shop, not the person): it is the route's decision, one helper `mayReadPay(req, personId)`.
Migration b933 `pay_item` (entity_id, item_key, kind: ordinary|overtime|allowance|deduction|super, label, ledger_role (a pack ledger role, never a code), enabled bool, PK entity_id+item_key). RLS same.
Pay items are SEEDED BY THE PACK: lib/pay-items.js owns the default list (ordinary -> wages expense role, overtime, allowance, deduction -> wages_payable/payg_withholding_payable, super -> super_payable) and a shop's rows only override enabled/label; the list read = seed + overrides, so no write on GET.
Routes (under /api/people, contract in lib/people-contract.js, cb-api signs): GET /:id/pay (owner and in-house accountant: any person; staff seat: own id only, any other id = 403 with a sentence), PUT /:id/pay (owner only), GET /pay-items, PUT /pay-items/:key (owner only).
Before the migration runs (schema.hasTables false): GET answers { available:false, said: shopkeeper sentence } 200 and PUT answers 409 with a sentence, never a 500.
Privacy: bank and fund fields masked for everyone but owner and the person themself (account shown as last 3 digits for a manager seat); every read of pay details by someone other than the person writes an audit trail row (access_events, reuse); a write writes one too (before/after with bank masked).
Stored tests: owner saves then reloads and sees the same row; staff reads own only; another person = 403 with sentence; pre-migration answer; no TFN column in the migration (a guard greps the migration and the route for tfn/tax_file as a stored value); RLS: another shop cannot read the row.
Out: no calculation, no TFN storage (Q2 open: cb-compliance), no web screen (twin PR later), no production SQL.

## Asked of the critic
Reuse missed? a second calculation? neutrality (AU fields in a neutral table: frequency and basis neutral, bsb/abn/usi AU-named: split into a `pack_json` or keep named columns)? risks (money, privacy, number clash with L2)?

## Verdicts (5 Dec, before code)
cb-critic: CHANGE. (1) audit: access_events action CHECK is another area's table (cb-db + cb-compliance) or a small own pay_access log; a failed audit write must refuse a bank read. (2) one mask helper, last 4 (lib/iddoc-verify.js:41 maskTo). (3) neutral columns bank_routing, bank_account, fund_name, fund_ref; AU-only items (tax-free threshold, TFN-declaration-held flag, fund USI) in pack_json with a per-pack key allowlist; bank validation from the pack. (4) effective-dated rate history; state sub-cent rounding. (5) firm-seat access: deny until Athi decides; PUT owner-only blocks the bookkeeper user. (6) pay items from the pack (engines reg-au.js:252-256); table holds only item_key, enabled, label; check deduction mapping with cb-accounting. (7) numbers: b932 employee_pay, b933 pay_item, b934 L2 (coordinator recording); update rls-baseline.json, fresh-db.accepted.json, schema-lint baseline.
cb-security: GO WITH CHANGES. bank_enc via lib/vaultcrypto.js (fail closed, VAULT_ENC_KEY is an Athi host setting) + test the column never holds digits; TFN guard allows only tfn_declaration_held; reject 8-9 digit runs; person id from session, same 403 for foreign/unknown/non-uuid before lookup; read-audit is a new control kind (not per page view, never fails the read); no bank values in logs or problem().

## Open decisions (not cb-people's)
1. Athi: firm-seat access to pay details.  2. Coordinator + cb-db + cb-compliance: audit table vs widening access_events CHECK.  3. cb-compliance Q2: TFN (flag only meanwhile).  4. cb-accounting: deduction ledger mapping.
