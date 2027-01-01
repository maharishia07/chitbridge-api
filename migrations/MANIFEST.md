# Migration manifest

## ⭐ FROM 21 OCT 2026: ONE BASELINE = PRODUCTION'S SCHEMA + NUMBERED MIGRATIONS AFTER IT (DB-3, Athi)

> "db baselining so we don't need to run multiple migrations … then we can note down migrations from this moment onwards" (Athi, 18 Oct 2026)
> DECISIONS 2026-10-18: "one baseline = production schema now; only numbered migrations after it".

**The rule.** A new database = `migrations/000_baseline_2026-10-21.sql`, then ONLY the numbered migrations after it (`b768` onward),
in number order. Each one is logged in `migrations/MIGRATIONS-LOG.md` with **run-by / run-at** for every database it ran on.
The one runner is `tools/migrate.cjs` (it records each file in `schema_migrations`). Never edit the baseline or an applied file:
a change is a new `bNNN`.

| | |
|---|---|
| Baseline | `000_baseline_2026-10-21.sql`: the public schema of production exactly as Athi's `pg_dump --schema-only --no-owner -n public` showed it on 21 Oct 2026 06:46 IST (server 17.6), plus the `ops` and `metrics` schemas and the reference rows of the 28 seeded tables. Roles: makes `cb_app` / `cb_ops` / `cb_metrics` / `cb_backup` if missing. |
| Covers | everything up to and including **b767**, and `RUN-2026-10-20-0..4` (backup role, public-role revokes, column grants, add-only grants). `tools/migrate.cjs` `BASELINE_THROUGH = 767`: a `bNNN` at or below it in `migrations/` is never run and is named as a stray. |
| Made by | `tools/baseline-from-snapshot.cjs` from the snapshot (kept OUTSIDE git). The edits are listed in its header: `\restrict` lines, `SET transaction_timeout`, `CREATE SCHEMA public`, Supabase-only roles' grants (service_role anon authenticated postgres supabase_*), search_path `pg_catalog, public`, and 20 varchar CHECKs written without the outer `::text[]` cast so they re-parse to the dumped tree. |
| NOT compared with live | `ops` (the app role is closed out of it by design), `metrics`, and the reference rows: the snapshot had none of them. They come from the migration files through a scratch database. |
| Left out | `RUN-2026-10-20-8..11` (test-shop purge, VACUUM FULL: they change rows, not schema). `blueprint_source` and `blueprint_template` and the other columns the old chain had and production does not (below). |
| Proven | replay on PostgreSQL 17.11: a database built from the baseline alone, dumped the same way, equals the snapshot line for line except the Supabase-role grants it leaves out. `ops` and `metrics` equal the migration-built scratch database; the reference rows equal it row for row. |
| Production | production already HAS this schema: **never run the baseline there**. The owner records it: `node tools/migrate.cjs --db <prod> --record 000_baseline_2026-10-21.sql`. |
| History | the files the baseline replaces are kept unchanged in `migrations/archive/`: `000_baseline.sql` + `000_baseline_part2.sql`, `migration_b42..b57`, `b58..b767` (with their dry runs / verifies), `net01..03`, `sim01`, `RUN-2026-10-20-0..4`. The static guards read them through `writtenSqlFiles()`. |
| Still here | `purge_test_entities_*`, `READ-*` and `RUN-2026-10-20-8..11`: utilities and data runs, never in the chain. |

**Production is not the old chain** (found by the replay, 21 Oct; the baseline follows production, so none of the chain-only objects is in it).
The old chain (b767) has, and production does not: tables `blueprint_source`, `blueprint_template` (b60); columns `blueprints.{prerequisites,provides,requires,source_key,template_keys,version}`,
`entity_governance.{blueprint_key,blueprint_version,boilerplate_version}` (b294), `cb_entity.root_path` + trigger `cb_entity_root_immutable` (b243/b244), `folder.kind` (b275), `test_result.project` (b292);
functions `register_blueprint`, `cb_entity_root_is_immutable`; policy `register_entry_isolation`; 13 indexes (b121 `idx_ci_*_trgm` x3, `cb_entity_root_path_idx`, `idx_test_result_project`, and
`account_balance_year_idx` `bt_source_idx` `catalogue_items_updated_idx` `journal_entry_page_idx` `journal_entry_reverses_idx` `journal_line_account_entry_idx`
`party_item_account_party_idx` `party_item_payment_idx` `usage_ledger_ai_day`). Production has, and the chain does not: `purge_test_entities`, indexes `journal_entry_date_idx` `journal_line_account_idx`,
policies `chit_line_raida_isolation` and `read_all`. 8 functions have older bodies in production (`chit_dispute_deliver`, `chit_log_all`, `chit_log_targets`, `chit_participant_parity`,
`chit_participants`, `chit_set_customer_priority_all`, `chit_set_status_all`, `create_from_blueprint`). Which of these production should get is Athi's call; each would be a new `bNNN` above b767.

**Needs Athi (production SQL, files only):** `b768_membership_kind_read_policy.sql`: `membership_kind` has RLS on and no policy in production, so the app role reads 0 rows (no code reads it yet). The baseline stays equal to production; b768 is the fix.

**Needs Athi · K-DB (wave W1, 21 Oct 2026; numbers b769-b775 reserved, b769-b775 written; b769-b772 RUN 21 Oct).** Run each in the Supabase SQL editor AS postgres, then
`node tools/migrate.cjs --db <prod> --record <file>` (as the owner: since K-DB `--status` and apply() refuse a role that cannot see the ledger) and a
`MIGRATIONS-LOG.md` row. The code works before each one runs (it checks the schema first).

| # | file / decision | what | to whom |
|---|---|---|---|
| 1 | `b769_local_entity_kind.sql` | `'local'` joins `identities_entity_kind_chk`; from then a minted party is `local`, not `supplier` (OPS-41) | Athi runs |
| 2 | `b770_trace_parents_gin.sql` | GIN on the trace parents (jsonb_ops), **CREATE INDEX CONCURRENTLY: paste it ALONE**, no transaction | Athi runs |
| 3 | `b771_chit_status_retention_source.sql` | each copy records which rule set its retention (SET-26) | Athi runs |
| 4 | `b772_ops_retention_flush_log.sql` | the retention flush event log in `ops` (DB-21, PM-16); closed to cb_app, one definer door | Athi runs |
| 4a | `b773_chit_status_current_status_check.sql` | DB-72: CHECK on `chit_status.current_status` = the rail's 9 statuses (NOT VALID, then VALIDATE); NULL allowed | Athi runs |
| 4b | `b774_definition_name_unique_folded.sql` | DB-44: UNIQUE (entity_id, kind, lower(btrim(name))) on `definition`; counts first and stops with the number; parent is not a column, see header | Athi runs |
| 4c | `b775_minted_parties_to_local.sql` | OPS-41: the minted `~` parties move `supplier` to `local` (expected 1); run AFTER b769 | Athi runs |
| 4d | `b778_rls_governance_exceptions.sql` | SEC-75: RLS ON + FORCE + rls_entity on `governance_exceptions`; run AFTER the api with the new-shop binding (routes/governance.js) is deployed | Athi ran 2026-10-30 (production, SQL editor); logged |
| 4e | `b779_rls_dormant_cb_tables.sql` | SEC-75: RLS ON + FORCE + rls_entity on six legacy cb_* tables no code reads (cb_device, cb_external_reference, cb_entity_supplier, cb_contact, cb_entity_employee, cb_consumer_traction) | Athi ran 2026-10-29 (production, no rows); logged |
| 4f | `b843_cb_entity_root_path.sql` | DB-88 (DB-3 rehearsal, 8 Nov): `cb_entity.root_path` (generated) + index + immutability trigger; the baseline does NOT carry b243/b244 (production never ran them), so `GET /api/entities/routing` failed open | Athi runs, after the rehearsal file says so |
| 4g | `b844_optional_columns_dropped_from_baseline.sql` | DB-3 rehearsal: `folder.kind`, `test_result.project`, `entity_governance.{boilerplate_version,blueprint_key,blueprint_version}` (b275/b292/b294 never ran in production; the code probes for each) | Athi runs, after the rehearsal file says so |
| 4g2 | `b845_commercial_changed_at.sql` | CAT-264a (CTR-212 prerequisite): `catalogue_items.commercial_changed_at` + ONE BEFORE trigger `catalogue_commercial_stamp_trg`; widens `cb_item_fields` (currency, mrp, hsn, rate keys, categories) and the version brake; backfill from the open version; idempotent, RLS unchanged, rollback in the header | Athi runs on SIT, then production |
| 4g3 | `b846_chit_header_currency.sql` | CUR-1 slice 3 (D1): `chit_header.currency_code` + `currency_source` (CHECKs NOT VALID), `chit_currency_review`, `chit_currency_violation` (RLS per entity, cb_app reads only); additive, nothing reads them before slice 4; rollback `RUN-2026-11-09-1-cur1-b846-ROLLBACK.sql` | Athi runs on SIT, then production |
| 4g4 | `b847_chit_header_currency_backfill.sql` | CUR-1 slice 3: the batched backfill (re-run until `UPDATE 0`, again after slice 4 is deployed), review list instead of defaults, never reads the Country-setup currency, never updates `chit_detail`; then VALIDATE; needs b846 and the census read first | Athi runs on SIT, then production |
| 4g5 | `b848_net_reroot_door.sql` | NET-93 (9 Nov): replaces `cb_entity_root_is_immutable()` so a business joins or leaves a network only inside a transaction that names its own root in `cb.net_reroot` (approve and disconnect of a tree edge, src/services/network.js reRootGuard); run AFTER b843; one function, no rows, safe to repeat, rollback in the header | Athi runs on SIT (sit-in, sit-au), then production |
| 4g6 | `b849_journal_entry_tax_period.sql` | ACC-336 slice 1a: `journal_entry.tax_period text NULL` (the tax period a GST payment names; insert-only table, written in the same INSERT; length CHECK); nothing reads it until slice 2 (guarded by schema.hasColumn); idempotent, RLS unchanged, rollback in the header | Athi runs on SIT, then production |
| 4g7 | `b850_advance_account_backfill.sql` | ACC-336 slice 1b: the four `tax_advance_*` asset ledgers (1830-1833 under G1800) in every India shop chart already seeded; rows only, ON CONFLICT DO NOTHING, copies tally/sch3/saft from the shop's own prepaid_expenses row; AU/AE not seeded (wording TO CONFIRM); 0 rows on a fresh DB gives a NOTICE; rollback in the header. Check: `READ-2026-11-09-2-acc336-s1-check.sql` | Athi runs on SIT, then production |
| 4g8 | `b851_catalogue_items_public_read_select_only.sql` | DB-102: catalogue_items rls_entity becomes owner-only (FOR ALL); the public-schema read moves to its own FOR SELECT policy catalogue_items_public_read; no rows, no grants; rollback in the header | Athi runs on SIT, then production |
| 4g9 | `b854_journal_entry_tax_close.sql` | ACC-336/336b: `journal_entry.tax_close jsonb NULL` (the figures a tax close used and answered, carried on its own entry, written in the same INSERT; replay compares carried totals); nothing reads it until the build (guarded by schema.hasColumn); idempotent, RLS unchanged, rollback in the header | Athi runs on SIT after b849, then production |
| 4g10 | `b859_trigram_search_indexes.sql` | QA-172: `pg_trgm` + six `gin_trgm_ops` indexes (catalogue name/code/sku = b121's three names, identities display_name + user_id, supplier_list nickname) for the substring searches; production has none of b121's (b121 is chain-only). **CREATE INDEX CONCURRENTLY: paste it ALONE**, no transaction, idempotent | Athi runs |
| 4g11 | `b863_books_access_grant.sql` | ACC-176: `books_access_grant` (a member owner lets its network parent read its books: purpose, expiry, one open grant per pair, RLS) + `books_access_log` (insert-only, one row per look) + access_events gains three grant actions. Not run anywhere; Athi runs it. | Athi runs |
| 4g12 | `b864_bank_rec_log.sql` | FIN-70: new table `bank_rec_log` (insert-only, two row kinds: `mark` = the bank rec step actions accept/undo/note/attach, `statement` = the signed BRS figures with currency and file hash; made_by/made_at stamped by the server); RLS ENABLE+FORCE+rls_entity, SELECT+INSERT only, books_insert_only trigger refuses UPDATE/DELETE. Idempotent; the routes check hasTable, so the api is correct before and after | Athi runs |
| 4g13 | `b866_books_adviser_grant.sql` | ACC-176b: a store can hold a second, separate access for its network parent, `adviser` (the firm's team acting for the owner): `preset` CHECK widened, one open grant per pair AND preset, the log keeps the role + the person's and the firm's name, `grant_id` on `journal_entry` and `books_change_log`. Not run anywhere; Athi runs it after b863/b865. | Athi runs |
| 4g14 | `b867_books_action_step.sql` | ACC-176b: `books_action_step`, the maker-checker steps of an adviser firm acting in a store's books (prepared, reviewed, returned, accepted, withdrawn): insert-only, forced RLS, one row per step. Not run anywhere; Athi runs it after b866. | Athi runs |
| 4g15 | `RUN-2026-11-14-b860-identities-rls.sql` | SEC-185 (SEC-184 step B): row level security on `identities`, FORCE. The RUN- prefix keeps `tools/migrate.cjs` and the CI fresh-db build from applying it. Manual: off on every SIT box (checked 16 Nov), prod state unchecked. | Athi runs |
| 4g16 | `RUN-2026-11-16-identities-read-grant-party.sql` | l16 integ2c-ident: a SELECT-only policy `identities_read_grant_party` so a shop reads the firm (and the firm's people) that holds or held a grant on it, once b860 is on. Run AFTER b860, in the editor; rollback `DROP POLICY identities_read_grant_party ON identities`. cb-db review: GO (idempotent, 0.17 ms primary-key lookup). Not for the fresh build (RUN- prefix). ⚠️ With b860 it lets a shop read pin_hash, otp_code_hash and otp_code of the people it names: apply only together with SEC-186. | Athi runs |
| 4g17 | `RUN-2026-12-16-sales-group-parents.sql` | BIZ-new-1 (16 Dec): a pack ledger whose key is also a group key was seeded with no parent and its siblings under it (AU 4000/5000/2900, IN 3000/2020…); re-parents them to the pack group, only where the parent is NULL or the old wrong ledger; rows only, idempotent, a NOTICE counts rows. Not in the chain: Athi runs it, SIT first, then production. Run it BEFORE the release that reads the Sales group | Athi runs |
| 4g15 | `b872_bank_statement_file.sql` | l16 Statements box (W15-51): new tables `bank_statement_file` (a bank statement kept against a chart bank account and a period: label, period_from/to NOT NULL, currency, sha256 of the UTF-8 text NOT NULL, storage adapter id, kind, source owner/adviser/feed, overlaps flag, who and which firm; UNIQUE (entity, account, sha256)) and `bank_statement_file_event` (added/read/downloaded); both insert-only, FORCE RLS + rls_entity, SELECT+INSERT to cb_app, SELECT to cb_backup. Idempotent; NOT RUN: the deployer lane runs it SIT first. Before it the api answers 503 in words. |
| 4g16 | `b873_year_carry.sql` | l16-scale (5-year growth): new table `year_carry`, a CACHE of CBLedger.carryForward's rows for a year (its period-0 opening) under a key that moves when any earlier year's month rows, or the pack or engine pin, move; with retained and profit beside it. Never a book, never in a balance; insert-only, FORCE RLS + rls_entity, SELECT+INSERT to cb_app, SELECT to cb_backup. Idempotent; NOT RUN: the deployer lane runs it SIT first. Before it the carry is made from every year, as always (same answers). | Athi runs |
| 4g17 | `b875_books_review_baseline.sql` | Auditor rank 10 (17 Nov 2026): new insert-only table `books_review_baseline` in the FIRM's entity (one "Mark as checked" per person and client; RLS on entity AND app.current_actor; never read by the client) and two read indexes (`journal_entry (entity_id, created_at)`, a partial one on `books_access_log` for real allowed looks). The api is correct before and after it runs (count falls back to the grant start, the act answers 503 in words). Roll back: DROP INDEX books_access_log_look_idx, journal_entry_created_idx; DROP TABLE books_review_baseline. |
| 4h | `b783_rls_legacy_cb_chit_catalogue.sql` | SEC-75 group A: RLS ON + FORCE + rls_entity on seven legacy cb_* tables no code reads (cb_catalogue_category, cb_catalogue_item, cb_chit, cb_chit_item, cb_chit_log, cb_task, cb_transaction_history); run AFTER b778+b779 (api #338) | Athi ran 2026-10-29 (production, no rows); logged |
| 5 | `READ-2026-10-21-1-chit-status-values.sql` | DB-72: every current_status value; the CHECK (NOT VALID, then VALIDATE) is written only from this paste | paste back |
| 6 | `READ-2026-10-21-2-db44-duplicate-names.sql` | DB-44: definitions that would break UNIQUE (entity_id, kind, parent, name); which copy survives | paste back; then cb-catalogue + cb-accounting decide |
| 7 | `READ-2026-10-21-3-db65-governance-rows.sql` | DB-65: governed identities with no entity_governance row; then the drop of identities.constitution_version / governed_by | paste back; the drop is Athi's yes |
| 8 | `READ-2026-10-21-4-local-kind-count.sql` | OPS-41: the existing `~` rows by kind; moving them from `supplier` to `local` (after b769) | paste back; the row move is Athi's yes |
| 9 | where the retention archive lives | lib/retention.js now refuses a commit without an archive receipt (`archive_ref`, `sha256`, `rows`, `at`); no table holds archived copies (quota) | Athi decides |
| 10 | `docs/27-…/census/2026-10-21-proposals-db5-db6.md` (docs repo) | DB-5 / DB-6: index and tidy proposals, one yes / no per line; nothing removed | Athi answers per line |
| 11 | `READ-2026-10-24-1-sec100-folder-fk-census.sql` | SEC-100 (api #397): rows pointing at another shop's folder (parents, rules, routing); row 0 is the count | paste back; any cleanup is Athi's yes |
| 12 | `b781_staff_code_hash.sql` | SEC-106: `identities.otp_code_hash varchar(64)` (a keyed hash of a staff first code, never the code) and `access_events.action` gains `code_issued`; numbers b778-b780 are held by #338 and #348; the code checks the column first and keeps the old way until it runs | Athi runs |
| 13 | `READ-2026-10-24-2-sec103-assignee-census.sql` | SEC-103 (api stacked on #397): routing rows whose assignee is not an actor of the row's shop (another shop, or nobody); row 0 is the count | paste back; any cleanup is Athi's yes |
| 14 | `b790_network_member.sql` | PLT-45 / RAIL-96 / RAIL-97: `installation.network_role` (standalone default), `root_handle`, `root_bridge_id`; tables `membership_certificate`, `network_revoked`, `registry_change` (the member's outbox, one trigger), `registry_entry`, `registry_cursor` (the master's mirror: ids and counts only); RLS stated; the code checks the tables and stays standalone until it runs; number chosen above b781, renumber on landing if another round took it | Athi runs |
| 15 | `b797_network_member_rls.sql` (`RUN-2026-10-25-b797-network-rls.sql` for production) | DB-85: b790's five network tables (`membership_certificate`, `network_revoked`, `registry_change`, `registry_entry`, `registry_cursor`) restated ENABLE + FORCE + owner/app policies in plain text (b790 closes them in a format() loop the file scanner cannot read); idempotent; carried from api #443 (superseded) into sit/run6 | Athi runs |

**Monthly routine (DB-8, b221 v2):** on the first maintenance night of each month, `RUN-2026-10-21-5-test-result-summarise.sql` then
`RUN-2026-10-21-6-test-result-purge.sql` then `READ-2026-10-21-5-test-result-check.sql` (paste back). They add 0 rows / delete 0 rows until
Sep 2027 (test_result starts Sep 2026, the window is 12 whole months). A purge frees quota only after `RUN-2026-10-20-9` (VACUUM FULL, alone).
Proven by `tests/test-result-routine.test.cjs` (CI fresh-db, one rolled-back transaction).

**Writing a new migration:** take the next number above the highest in `migrations/` (and above any reserved for a round), header rule as
before (what · RLS stated · idempotent · who runs it), then a row in `MIGRATIONS-LOG.md` when it runs anywhere that matters.

---

# History (before 21 Oct 2026) — kept as written

# Migration manifest — single ordered chain (Phase-1 consolidation, 2026-06-27)

The canonical apply order for a fresh database. Files live in two places today
(root `migration_*.sql` + `db/schema*.sql` + this `migrations/` folder); this manifest
defines the **one ordered chain** until they are physically collapsed into `migrations/`.

Apply in this order:

| # | File | Purpose |
|---|------|---------|
| 1 | `db/schema.sql` | base tables (identities, chit_header/detail/status, state_log, connections, …) |
| 2 | `db/schema_b2_migration.sql` | lifecycle |
| 3 | `db/schema_b3_pin_migration.sql` | actor PIN |
| 4 | `migration_b35.sql` | messaging + disputes |
| 5 | `migration_b36.sql` | supplier + customer lists |
| 6 | `migration_b37.sql` | public catalogue + end-customer order |
| 7 | `migration_b37a.sql` | catalogue items (products) |
| 8 | `migration_b39.sql` | storefront identity/trust |
| 9 | `migration_b310.sql` | targeted & erasure-aware disputes |
| 10 | `migration_b310a_freeze.sql` | freeze-at-send (schema_version/schema_id/created_by_actor_id) |
| 11 | `migration_b311_shop_status.sql` | shop business_status (open/closed/away) |
| 12 | `migration_gov01_protected_entity.sql` | governance substrate |
| 13 | `migrations/net01_network.sql` | cb_entity / cb_edge (network — KEPT, Q2) |
| 14 | `migrations/net02_chit.sql` | cb_chit / cb_chit_item (**DORMANT**, Q3 — table kept, chit-loop ROUTE retired) |
| 15 | `migrations/net03_full_schema.sql` | NET full-schema enhancement |
| 16 | `migrations/sim01_simulator.sql` | /tour showcase tables |
| 17 | `migration_fp01.sql` | priority (customer_priority/locked + priority_flag) + typed messages (msg_type) + identities.message_type_mode — **applied to prod 2026-06-25; reconstructed from spine v2.34** |
| 18 | `migration_user_id_identities.sql` | ATH-114 external `identities.user_id` (unique, ci) for login/lookup/connect |
| 19 | `migration_chit_header_role.sql` | per-copy role on chit_header (Compose To/CC/For fan-out) |
| 20 | `migration_chit_direction.sql` | two-copy `direction` on chit_header/status/detail |
| 21 | `migration_dispute_routing.sql` | `identities.dispute_handler_actor_id` |
| 22 | `migration_chit_reads.sql` | `chit_reads` (per-actor unread) |
| 23 | `migration_check_constraints.sql` | CHECK `direction IN ('sent','received')` (NOT VALID) |
| 24 | `migration_otp_attempts.sql` | `identities.otp_attempts` (OTP attempt cap) |
| 25 | `migration_customer_contact.sql` | `identities.otp_contact` (F2 dual-channel customer OTP) |

## Newer migrations (migrations/ folder — not yet chained above)
`b42_assist_qa` · `b43_help_entity` · `b44_assist_projection` · `b45_gov01help_rename` · `b46_helpdesk_blueprint` ·
`b47_mint_path` · `b48_cb_app_role` · `b49_rls_policies` · `b50/b51_rls_delivery_functions` · `b52_rls_parity_read` ·
`b53_assist_residency_qa` · `b54_disable_rls_carveout` · `b55_connector_blueprint_and_capabilities` ·
`b56_dispute_schema` (idempotent no-op safety — dispute_participants already existed) ·
`b57_connector_actor` (**NOT applied to prod yet** — connector_connection + identities.connector_type).

## ✅ BASELINE CAPTURED (2026-07-05) — repo now = prod
Prod had drifted from the repo (the ~30 `idx_*` indexes, `dispute_participants`, `chit_messages.is_dispute`/`dispute_id`
were added ad-hoc in Supabase, in no committed migration). **FIXED:** `migrations/000_baseline.sql` (tables) +
`migrations/000_baseline_part2.sql` (constraints, indexes, RLS enable, policies, triggers, functions) were captured from
prod via a catalog-reconstruction query on 2026-07-05 — the **authoritative schema, matching prod exactly**.

**Fresh-build order:** `000_baseline.sql` → `000_baseline_part2.sql` → `b48_cb_app_role` (role + GRANTs) → post-baseline
migrations in order: **`b58_dispute_msg_fk.sql`** (chit_messages.dispute_id FK, applied to prod 2026-07-05) →
**`b57_connector_actor.sql`** (connector_connection + connector_type — NOT yet applied) →
**`b59_delivery_lifecycle_blueprint.sql`** (mint-path options seeding + delivery-lifecycle blueprint — NOT yet applied) →
**`b60_blueprint_catalogue.sql`** (source/template catalogue + provenance/deps + register_blueprint path; seeds CMMI
standard + moves connector & delivery-lifecycle into the catalogue — the LAST blueprint-mechanism migration; NOT yet applied) →
**`b61_chit_reads.sql`** (creates the per-actor read table that was never applied — fixed a live actor 500 from
tx-poisoning; APPLIED to prod 2026-07-05). The
pre-baseline chain below (`db/schema.sql`, root `migration_*.sql`, `net0x`, `b35..b57`) is **historical record only** —
superseded by the baseline for a clean build.

**Baseline covers:** all 50 tables, all constraints (PK/FK/UNIQUE/CHECK), all indexes, RLS enable-state + the 6 `rls_entity`
policies, 4 triggers, and our 17 functions (incl. the SECURITY DEFINER rail: `chit_deliver`, `chit_log_all/targets`,
`chit_participants`, etc.). **Does NOT cover:** the `cb_app` role + GRANTs (→ b48/b49), seed/reference data, or the `ltree`
extension's internal C functions (provided by `CREATE EXTENSION ltree`). Rule going forward: **all schema changes via a
committed `migrations/bNN_*.sql` only** — no more ad-hoc Supabase DDL.

## Notes / open items
- **fp01 (#17):** already applied to legacy prod Supabase 2026-06-25. The canonical original file was not in the repo, so `migration_fp01.sql` here is a **faithful reconstruction from spine v2.34's documented columns** (idempotent `IF NOT EXISTS`, so re-running against prod is a safe no-op). The `files20/migrations-fixed/001_002_003` set is the **WRONG** `cb_*`-messaging version — do NOT use it. If the original surfaces from Supabase migration history, diff it against this reconstruction.
- **cb_chit (#14) is dormant:** the table stays (Q3, reversible); only the `/api/network` chit-loop *route* was retired. `src/services/chit.js` is retained because `src/services/network.js` uses `edgeHasOpenChit` for the disconnect settle-guard.
- All `migration_*.sql` are written idempotent (`IF NOT EXISTS` / safe re-run).
- Physical collapse of files into a single `migrations/NNN_*.sql` sequence is deferred to avoid churn; this manifest is the ordered source of truth meanwhile.

## Pending, not yet run (batch 1128) — Athi runs
| file | run on | by | note |
|---|---|---|---|
| b908_identities_auth_fail_grant.sql | SIT (done by the db lane), then production BEFORE the 1128 api lands | Athi | after b900; column grants on identities.auth_fail_count / auth_fail_at for cb_app (SEC-186 DBs refuse sign-in without it) |
| RUN-2026-11-22-b909-identities-creator-narrow.sql | SIT: sit-root = no-op (no b860 there), so the hole stays open until b860 + b909 run; then production AFTER RUN-2026-11-14-b860 and the 1129 api | Athi | F13: the creator arm of identities RLS no longer deletes, and updates only an unclaimed or network-provisioned identity; idempotent, rollback in the header |
| b937_bank_rec_log_timing_items.sql | SIT first (gate DB-79, cb-db), then production BEFORE the web release that sends `timing_items` | Athi | NOT RUN anywhere. Three nullable columns on bank_rec_log (timing_minor, timing_items, timing_source) and four named constraints (mark rows carry none; all or none; array of at most 500; source). The api is correct before and after it runs (lane BNK-new-4). |
| b943_bank_statement_layout.sql | SIT first (gate DB-79, cb-db), then production | Athi | NOT RUN anywhere. One nullable jsonb column bank_statement_file.layout (the preset or columns a file was read with; the account's layout is its newest file's). The api is correct before and after it runs (lane bank-finish-1217). |
| b938_books_setting_live_from.sql | SIT first (gate DB-79, cb-db), then production BEFORE the api that lowers a start (until then the lowering refuses in words) | Athi | NOT RUN anywhere. One nullable column books_setting.live_from: the day the shop's own books began, set once when a move-in lowers enabled_at |
| b941_ops_identity_platform_counts.sql | SIT first (gate DB-79, cb-db), then production (as postgres) ONLY IF RUN-2026-11-26-identity-platform-counts.sql was never run there; any time, the api falls back until then | Athi | NOT RUN on production. The same two SECURITY DEFINER count functions as the RUN file, now in the chain so a fresh database has them (walk 16 Dec row 7); execute for cb_app only; no table, row or policy changes; safe to repeat. |
| b944_firm_invite.sql | SIT first (gate DB-79, cb-db), then production (as postgres) BEFORE the api that sends invitations lands (until then the send answers 503 in words and the list is empty) | Athi | NOT RUN anywhere. One table firm_invite (RLS by the inviting entity_id, cb_app SELECT + UPDATE(delivered, cancelled_at) only, no cb_backup grant) and two SECURITY DEFINER doors, ops.firm_invite_claim (the caps and the insert in one transaction) and ops.firm_invite_purge (8-day retention). Replaces the in-memory caps of lib/firm-invite.js (Athi 17 Dec "yes, add the invitations table"; walk row 13). Needs b944 free: b942/b943 held by other rounds. |
| b945_journal_line_tax_code.sql | SIT first (gate DB-79, cb-db), then production (as postgres), safe before or after the api (the api reads the column only when it exists) | Athi | NOT RUN anywhere. One nullable column journal_line.tax_code (the pack id of the move-in tax code; NULL = unknown, never "no tax") with a NOT VALID format check; lock_timeout 5s, idempotent re-run, no DO block. RUN copy: RUN-2026-12-17-b945-journal-line-tax-code.sql. |
| b947_journal_entry_source_gen.sql | SIT first (gate DB-79, cb-db), then production (as postgres), in a quiet minute (one index rebuild on journal_entry); the api is correct before and after | Athi | Run on the bank-p1-1217 test box only. One column journal_entry.source_gen (default 0) and journal_entry_src_uq becomes (entity_id, source_ref, source_gen): a bank line whose entry was reversed posts again under the SAME reference (bank P1, lib/books-source-gen.js). Other references still post once. Needs b947 free: b945/b946 held by other rounds. |
| b948_move_in_import_payment_links_kind.sql | SIT first (gate DB-79, cb-db), then production (as postgres), safe before or after the api (until it runs a payment-links import works and says its proof is not kept) | Athi | NOT RUN anywhere. move_in_import_kind_check gains 'payment_links'; lock_timeout 5s, idempotent re-run, no DO block. RUN copy: RUN-2026-12-17-b948-move-in-import-payment-links-kind.sql. |
| b949_bank_rec_log_rule.sql | SIT first (gate DB-79, cb-db), then production (as postgres); the api is correct before and after (before it GET /bank/rules answers kept:false and POST answers 503 in words) | Athi | Run on the payee-memory-1218 test box only. bank_rec_log gains kind 'rule' (the payee rules of a book, REQ-BANK-PAYEE-MEMORY B9): rule_answer jsonb, rule_pack, rule_max; account_id may be NULL for a rule row only; kind and act CHECKs widened; one partial index; lock_timeout 5s, idempotent re-run, no DO block. RUN copy: RUN-2026-12-18-b949-bank-rec-log-rule.sql |
| b951_ledger_account_source_tax_code.sql | SIT first (gate DB-79, cb-db), then production (as postgres), safe before or after the api (the api reads the column only when it exists) | Athi | NOT RUN anywhere. One nullable column ledger_account.source_tax_code (the pack id of a BAS-excluded source account default) with a NOT VALID format check; lock_timeout 5s, idempotent. RUN copy: RUN-2026-12-18-b951-ledger-account-source-tax-code.sql; per-shop repair template: RUN-2026-12-18-b951-repair-xero3-bas-excluded.sql. |
| b950_party_item_reversal_index.sql | SIT first (gate DB-79, cb-db), then production (as postgres), ON ITS OWN (CREATE INDEX CONCURRENTLY: no BEGIN/COMMIT, paste nothing else with it); the api is correct before and after, only slow on a book with many payments | Athi | Run on sit-x3 test DB only. One partial index party_item (entity_id, reverses) WHERE ref_kind = reversal: the cash-basis GST read (books-cash-docs openPayments) fell from 41.9 s to 44 ms on the xero3 book. RUN copy: RUN-2026-12-18-b950-party-item-reversal-index.sql. |
| b966_payroll_columns_converge.sql | SIT first (gate DB-79, cb-db), then production (as postgres), any time after b935 and b957; it changes nothing where those ran in their current text | Athi | Run on SIT test DBs only (lane boxschema-1224). Forward fix: a database that ran the first text of b935/b957 gets pay_run_line.currency, deductions_minor, deduction_items, their CHECKs, and employee_pay.rate_currency. No row is edited: it stops with the recovery steps if a row lacks its currency. RUN copy: RUN-2026-12-24-b966-payroll-columns-converge.sql. |
| b971_bank_line_claim.sql | SIT first (gate DB-79, cb-db), then production (as postgres), after a backup exists; run it again a minute after the api is deployed; the api is correct before and after (no table: one look, as before) | Athi | NOT RUN anywhere. A new table books_bank_line (one holder a bank line), a release trigger on journal_entry, and a backfill that changes no entry and prints the lines booked twice |
| b976_books_counted_after_bulk.sql | DO NOT RUN ALONE, b977 corrects it. SIT first (gate DB-79, cb-db), then production (as postgres), any time, before or after the api (the code is correct with or without it) | Athi | NOT RUN on production. Run file RUN-2026-12-26-b976-books-counted-after-bulk.sql. Settings only (autovacuum analyze on journal_entry, journal_line, account_balance, party_item, books_payment, bank_rec_log: threshold 1000, scale 0), no function, no column (SPD-67) |
| b977_books_counted_never_later.sql | SIT first (gate DB-79, cb-db), then production (as postgres), any time, before or after the api | Athi | NOT RUN anywhere. Run file RUN-2026-12-27-b977-books-counted-never-later.sql. Corrects b976: analyze after 50 rows + 0.2 percent on the same six tables; settings only (SPD-67) |
| b979_books_journal_draft.sql | SIT first (gate DB-79, cb-db), then production (as postgres), before the api switch CB_JOURNALS is turned on | Athi | NOT RUN anywhere. Run file RUN-2026-12-27-b979-books-journal-draft.sql. New table books_journal_draft (forced row security) and one insert policy: a client's owner may write a `prepared` journal step |
| b986_bank_rule_place.sql | SIT first (gate DB-79, cb-db), after b980, then production (as postgres), any time; the api is correct before and after | Athi | NOT RUN anywhere. Run file RUN-2026-12-27-b986-bank-rule-place.sql. One empty column bank_rule.place (the order between two rules); touches no existing row |
| b982_bank_rule_autopost.sql | SIT first (gate DB-79, cb-db), after b980, then production (as postgres), any time; the api is correct before and after (needs BOOKS_BANK_AUTOPOST=1, the columns and the table) | Athi | NOT RUN anywhere. Run file RUN-2026-12-27-b982-bank-rule-autopost.sql. Five empty columns on bank_rule and a new insert-only table bank_rule_run (one row an entry a rule posted, one a line ever); touches no existing row |
| b980_bank_rule.sql | SIT first (gate DB-79, cb-db), then production (as postgres), any time; the api is correct before and after (needs BOOKS_BANK_CONDITIONS=1 and the table) | Athi | NOT RUN anywhere. Run file RUN-2026-12-27-b980-bank-rule.sql. A new table bank_rule (written bank rules with several conditions); touches no existing row |
| b983_client_access.sql | SIT first (gate DB-79, cb-db), then production (as postgres), any time; the api is correct before and after (an ask with access answers 503 in words before) | Athi | NOT RUN anywhere. Run file RUN-2026-12-27-b983-client-access.sql. One column cb_edge.asked, one unique index for open agency asks, one SELECT policy on identities; changes no row |
| b985_ledger_account_bank_last4.sql | SIT first (gate DB-79, cb-db), then production (as postgres), any time; the api is correct before and after | Athi | NOT RUN anywhere. Run file RUN-2026-12-27-b985-bank-last4.sql. One nullable column ledger_account.bank_last4 (four digits) with its check; no existing row touched |
| b988_bank_line_account.sql | SIT first (gate DB-79, cb-db), then production (as postgres), after b971; the api is correct before and after | Athi | NOT RUN anywhere. Run file RUN-2026-12-27-b988-bank-line-account.sql. books_bank_line.account_id (composite key to ledger_account) and transfer_side, one side per account and entry; lock_timeout 5s; way back in the file. |
| b990_books_payment_client_gen.sql | SIT first (gate DB-79, cb-db), then production (as postgres), AFTER the api that writes ON CONFLICT DO NOTHING is live; the older api fails on every payment insert once it has run | Athi | NOT RUN anywhere. Run file RUN-2026-12-28-b990-books-payment-client-gen.sql. One column books_payment.client_gen (integer, not null, default 0) and the unique index widened to (entity_id, client_ref, client_gen): a bank line whose payment was reversed can be answered again. |
| b991_journal_line_note.sql | SIT first (gate DB-79, cb-db), then production (as postgres), any time; the api is correct before and after | Athi | NOT RUN anywhere. Run file RUN-2026-12-30-b991-journal-line-note.sql. journal_line.note: a description on each line of a journal entry (requirement 11). Nullable, no backfill. |
| b834_revoke_write_access_events.sql | SIT first (gate DB-79, cb-db), then production (as postgres), any time, together with b993; no code waits for it | Athi | NOT RUN on production as far as the file and repo show; a fresh database applies it. No separate RUN file: paste this one. access_events becomes insert-only for the app: UPDATE, DELETE and TRUNCATE revoked from cb_app; touches no rows. Check: has_table_privilege('cb_app', 'public.access_events', 'UPDATE') and the same for 'DELETE' both read false. Way back: GRANT UPDATE, DELETE ON access_events TO cb_app; |
| b992_bank_batch.sql | SIT first (gate DB-79, cb-db), then production (as postgres), any time; the api is correct before and after | Athi | NOT RUN anywhere. Run file RUN-2026-12-30-b992-bank-batch.sql. bank_batch, bank_batch_line, ops.f_bank_batches_due(): batch upload of a bank statement. New tables only, no backfill; off unless BOOKS_BANK_BATCH=1. |
| b993_access_events_bank_changed.sql | SIT first (gate DB-79, cb-db), then production (as postgres), after b946; the api is correct before and after | Athi | NOT RUN anywhere. Run file RUN-2026-12-30-b993-bank-details-history.sql. access_events action list gains 'bank_changed' (no value removed) and a constraint that such a row holds no full number; no row touched |
| b994_pay_run_money.sql | SIT first (gate DB-79, cb-db), then production (as postgres), after b935; the api is correct before and after | Athi | NOT RUN anywhere. Run file RUN-2026-12-30-b994-pay-run-money.sql. pay_run_line.run_id and replaces_entry_id (nullable, no backfill); table pay_run_money (insert-only, shop wall, the one purge widened). |
| b995_followup_promise_touch.sql | SIT first (gate DB-79, cb-db), then production (as postgres), after b955 and b970; no api change goes with it | Athi | NOT RUN anywhere. Run file RUN-2026-12-31-b995-followup-promise-touch.sql. Three row triggers on party_followup call the b955 stamp books_touch_key for promise rows, so the firm client list reads a promise at once (FIN-251); until it runs the list can be up to 20 h behind. No column, no function, no backfill. |
| b996_supplier_bill_twin.sql | SIT first (gate DB-79, cb-db GO), then production (as postgres), BEFORE or after the api: it is correct both ways | Athi | NOT RUN on production. Run file RUN-2027-01-01-b996-supplier-bill-twin.sql. New tables supplier_bill_twin (the -01 / -02 mark of two supplier bills with one number) and supplier_bill_twin_real (who said both are real): insert and read only for cb_app, row security forced, read for cb_backup; no column changed, no backfill. Way back: drop the table (the api then marks nothing). |
