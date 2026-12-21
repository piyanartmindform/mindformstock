# Release plan — Smart Document Import, PR #9

Target: MINDFORM Supabase `bttgvxzbggexjazgyuhy` + Vercel `mindformstock` only. WMSPRO is not touched.
Nothing in this file has been executed on Production. Every step marked **[owner approval]** waits for the owner's explicit go-ahead (AGENTS.md §4.5). Risk: **Level 3** (schema migration, new RLS table).

## 1. What ships

| Part | Change |
|---|---|
| Migration | `supabase/migrations/20261223000000_smart_import.sql` — forward-only, additive, one transaction, re-runnable. Adds optional `material_unit_price`, `labour_unit_price numeric(14,2)` to `quotation_items_mf` and `supplier_quote_items_mf` (CHECK: both null, or both **not null**, ≥ 0 and their sum = `unit_price`; one without the other is refused); new `import_mappings_mf` (RLS on, admin read only, writes only through `save_import_mapping` / `archive_import_mapping`, whitelist: layout and column letters only); helper functions not executable by clients; replaces `mf_quotation_put_items`, `mf_supplier_quote_put_items`, `create_quotation_revision` (same signatures; they now carry the split, and the two line writers refuse a payload with no split keys for a quotation whose lines already have a split, so a client that predates the split cannot wipe it). Existing rows are not modified (no backfill). |
| App | Import wizard (header rows, column/row range, material/labour, lump sums, % discounts, explained totals, saved mappings), split on the quotation edit form and detail pages, XLSX reader (merged cells, percentage formats, prefixed XML). PDF stays on the AI-off path. |
| Rollback | `supabase/rollback/20261223000000_smart_import_rollback.sql` — locks the two item tables and `import_mappings_mf`, then refuses to run while any line has material or labour or any mapping exists; restores the three previous function bodies verbatim, then drops the new objects. |

AI: unchanged — Production stays `ai_extract_mode = 'off'`; no provider, no key.

## 2. Production readiness — read-only checks (21 Dec 2026)

All by `npx supabase db query --remote=bttgvxzbggexjazgyuhy --read-only`.

| Check | Result |
|---|---|
| Target | CLI ref and `NEXT_PUBLIC_SUPABASE_URL` both `bttgvxzbggexjazgyuhy`; CLI reports "MINDFORM · production" ✅ |
| Smart Import objects already present | none: 0 split columns, `import_mappings_mf` NULL, 0 new functions ✅ |
| Migration history | latest `20261222000000 documents_phase2c` ✅ |
| Functions replaced = repo versions | `md5(prosrc)` and identity arguments of `mf_quotation_put_items`, `mf_supplier_quote_put_items`, `create_quotation_revision` on Production equal those built from the repo's 2A–2C migrations → the rollback restores exactly what runs today ✅ |
| Tables altered = repo versions | `quotation_items_mf`, `supplier_quote_items_mf`: column names/types/not-null identical; CHECK / FK / UNIQUE constraints identical ✅ |
| Existing rows vs new constraints | `quotation_items_mf` 0, `supplier_quote_items_mf` 0 → nothing to violate; new columns are nullable anyway ✅ |
| RLS | 32/32 public tables on ✅ |
| `get_public_warranty` | anon ✗, authenticated ✗, service_role ✓ (unchanged) ✅ |
| AI switch | `runtime_settings_mf` = `production` / `off` ✅ |
| Baseline counts (compare after apply) | customers_mf 87 · mf_authorized_users 5 · products_mf 48 · qr_codes_mf 1538 · stock_in_mf 476 · stock_out_mf 37 · projects_mf 1 · quotations_mf 0 · quotation_items_mf 0 · supplier_quotes_mf 0 · supplier_quote_items_mf 0 · project_documents_mf 2 · document_extractions_mf 0 |
| Old app ↔ new DB | signatures unchanged; lines without a split behave exactly as before (PGlite 2A/2B/2C suites pass with this migration on top) → the live app keeps working between migration and deploy ✅. If the old app edits a quotation whose lines have a split, the save is refused with a "reload the page" message and nothing is lost (PGlite L1/L2/L5) |
| New app ↔ old DB | the import page reads `import_mappings_mf` → **apply the migration before deploying the app** |

## 3. Tests (local, fake data; real files checked locally only, results without customer data)

- PGlite: smart_import 59/59 (apply, no backfill, re-run; split through import → edit → revision; refusals; CHECK refuses one-sided splits on both tables; an old-app payload cannot wipe a split; mapping whitelist; staff/anon/outsider refused; RLS; rollback refuses with data, restores exact functions, re-apply). Phase 1 76/76, 2A 67/67, 2B 79/79, 2C 95/95, and 2A/2B/2C again with this migration on top.
- Unit 41/41; e2e full suite desktop + mobile (see PR #9 for the head SHA run); `tsc`, `next lint`, `npm run build` pass.
- Three real customer workbooks (git-ignored, never committed or shared): the acceptance file's net total equals the expected figure exactly with every line's material/labour kept and no row invalid; the other two read correctly and every remaining difference is listed with its cause (unrounded amounts in the file; one line whose amount ÷ quantity is not a whole satang). No figure is adjusted.

## 4. Backup

Take immediately before applying **[owner approval]**, read-only, stored on the owner's machine outside the repo (same four dumps as Phase 2C: `schema.sql`, `data-public.sql`, `data-auth-storage.sql`, `roles.sql` + `SHA256SUMS.txt`), folder `prod-bttgvxzbggexjazgyuhy-<UTC timestamp>-pre-smart-import`.

## 5. Release checklist

Before
- [ ] Codex final review of the PR #9 head SHA; owner approval to merge **[owner approval]**
- [ ] PR description and comments contain no customer names, sites, amounts or screenshots of real documents
- [ ] Fresh backup (section 4), checksums recorded
- [ ] Re-run section 2 read-only checks; stop if any Smart Import object exists, a replaced function's md5 differs, or counts changed unexpectedly

Apply (order matters: database first, then app) **[owner approval]**
1. `npx supabase db query --remote=bttgvxzbggexjazgyuhy -f supabase/migrations/20261223000000_smart_import.sql`
2. Record it: `npx supabase migration repair --status applied 20261223000000` (history row, as for earlier phases)
3. Verify (read-only): both item tables have the two columns and the `_split_ck` constraints; `import_mappings_mf` exists with RLS on, anon has no privilege, authenticated has SELECT only; `mf_item_price` / `mf_col_index` / `mf_import_mapping_check` not executable by anon/authenticated; `save_import_mapping` / `archive_import_mapping` executable by authenticated only; RLS 33/33; `get_public_warranty` grants unchanged; baseline counts unchanged; `runtime_settings_mf` still `production` / `off`
4. Merge PR #9 into `main` → Vercel Production deploy; confirm the deployed commit SHA

After (Production, read-only / no test writes)
- [ ] Google login as an allowlisted admin; staff still cannot see Documents / quotations
- [ ] Open a project's Documents tab and the import page of an existing spreadsheet **without importing**: steps 1–4 render, header/columns/mapping are suggested, totals comparison shows; nothing is saved
- [ ] An existing quotation (if any) opens and its edit form loads; lines without a split show no split fields
- [ ] Public warranty page still shows only the minimal fields; `/api/documents/extract` still 403
- [ ] Dashboard / stock / QR pages unchanged; baseline counts unchanged

## 6. Rollback

Order: **always the app first, then (only if needed) the database.** The previous app works on the new database; the new app does not work on the old one (it reads `import_mappings_mf`).

- **App problem only**: revert the merge on `main` (or promote the previous Production deployment `d57d4e7` in Vercel). Keep the database as it is. The previous app ignores the new columns and table; lines without a split save as before. A quotation that already has material/labour cannot be saved from the previous app: the database refuses that save ("หน้าจอเป็นเวอร์ชันเก่า … กรุณาโหลดหน้าใหม่") instead of dropping the split. Tell users to leave those quotations until the fix is redeployed.
- **Database problem, before any split line or saved mapping exists**: (1) app back to `d57d4e7` and confirm the deployed SHA; (2) re-run the section 2 read-only counts: lines with material or labour = 0 and mappings = 0; (3) run the rollback script with `-f` **[owner approval]**. It takes a lock on the item and mapping tables, checks again under the lock and aborts if anything appeared, so no split can be written between the check and the drop; (4) `npx supabase migration repair --status reverted 20261223000000`; (5) verify the three functions' md5 equal the section 2 values and RLS / `get_public_warranty` are unchanged.
- **After real split lines or mappings exist**: do not drop anything and do not run the script (it refuses anyway); revert the app only and fix forward with a reviewed migration.
- Last resort: restore from the section 4 backup (owner decision; data written after the backup would be lost).

## 7. Known limitations

- Column and header guesses are heuristics; the user confirms every mapping, and the preview shows every row before anything is saved.
- PDF import still uses the AI-off/mock path; no PDF table parsing.
- No logged-in write test on Vercel Preview (Preview points at the Production database; writes there are not allowed).
- Not tested on real iOS Safari / Android devices (Playwright mobile viewport only).
