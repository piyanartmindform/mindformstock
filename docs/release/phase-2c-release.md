# Release plan — Documents Phase 2C (AI off), PR #8

Target: MINDFORM Supabase `bttgvxzbggexjazgyuhy` + Vercel `mindformstock` only. WMSPRO is not touched.
Nothing in this file has been executed on Production. Every step marked **[owner approval]** waits for the owner's explicit go-ahead (AGENTS.md §4.5).

## 1. What ships

| Part | Change |
|---|---|
| Migration | `supabase/migrations/20261222000000_documents_phase2c.sql` — forward-only, additive, one transaction. New: `supplier_quotes_mf`, `supplier_quote_items_mf`, `supplier_quote_events_mf`, `project_document_events_mf`, `runtime_settings_mf` (AI switch: `production` + `off` by default; no API role can change it), 2 columns on `document_extractions_mf`, new/updated functions. `doc_type` gains `supplier_quote`. Existing rows are not modified. |
| App | Supplier prices (cost, kept apart from sales value), document type correction with history, source review page, mock reader **only** outside Vercel Production and only when the DB says `test`/`mock`. |
| Rollback | `supabase/rollback/20261222000000_documents_phase2c_rollback.sql` — refuses to run once any supplier price, AI/supplier extraction, supplier-typed document or type-change event exists. |

AI: no real AI provider exists in this phase. Production stays `ai_extract_mode = 'off'` in the database, and `aiMode()` returns `off` on `VERCEL_ENV=production` regardless of env vars.

## 2. Production readiness — read-only checks (20 Dec 2026, 15:10 UTC)

All by `supabase db query --remote=bttgvxzbggexjazgyuhy --read-only`.

| Check | Result |
|---|---|
| Target | CLI linked ref and `NEXT_PUBLIC_SUPABASE_URL` both `bttgvxzbggexjazgyuhy` ✅ |
| 2C objects already present | none (5 tables NULL, 0 functions, 0 columns) ✅ |
| 2B prerequisites | `import_quotation_from_document` (9 args), `link_project_document`, `register_project_document` present; bucket `project-docs` private, 20 MB limit ✅ |
| Existing rows vs new constraints | `project_documents_mf` 0, `document_extractions_mf` 0, `quotations_mf` 0, `projects_mf` 0 → nothing can violate the new checks ✅ |
| RLS | 27/27 public tables on ✅ |
| `get_public_warranty` | anon ✗, authenticated ✗, service_role ✓ (unchanged) ✅ |
| Baseline row counts (compare after apply) | customers_mf 87 · mf_authorized_users 5 · products_mf 48 · qr_codes_mf 1538 · stock_in_mf 476 · stock_out_mf 37 · projects/quotations/documents 0 |
| Old app ↔ new DB | `main` calls `import_quotation_from_document` with 9 named args; the 2C version adds a 10th with a default → the live 2B app keeps working between migration and deploy ✅ |

## 3. Rehearsal on a copy of the Production schema (local Docker only)

Pre-2C Production schema dump loaded into the local test DB, then:

1. apply 2C → OK (0.6 s); `runtime_settings_mf` = `production/off`, RLS on, `service_role` has no UPDATE
2. rollback → OK; 2B 9-arg import function restored, 2C tables gone
3. re-apply 2C → OK
4. apply again (idempotent) → OK
5. RLS still on for all tables; anon still cannot execute `get_public_warranty`

The local test DB was rebuilt afterwards (`setup-local-db.mjs`).

## 4. Backup

Taken 20 Dec 2026 15:11 UTC, read-only `supabase db dump`, stored on the owner's machine outside the repo (folder `prod-bttgvxzbggexjazgyuhy-20261220-151103Z-pre-2c`): `schema.sql`, `data-public.sql`, `data-auth-storage.sql`, `roles.sql` + `SHA256SUMS.txt`.
**Take a fresh one immediately before applying** (same 4 commands) if any data changed after this time.

## 5. Release checklist

Before
- [ ] Codex final review of the PR head SHA; owner approval to merge **[owner approval]**
- [ ] Vercel Production env: `MF_AI_MODE` not set (harmless if set: ignored on Production, and DB is `off`)
- [ ] Fresh backup (section 4), checksums recorded
- [ ] Re-run section 2 read-only checks; stop if any 2C object already exists or counts differ unexpectedly

Apply (order matters: database first, then app) **[owner approval]**
1. `npx supabase db query --remote=bttgvxzbggexjazgyuhy -f supabase/migrations/20261222000000_documents_phase2c.sql`
2. Verify (read-only): 5 new tables exist with RLS on; `select environment, ai_extract_mode from runtime_settings_mf` = `production`, `off`; anon/authenticated/service_role have no privilege on `runtime_settings_mf`; baseline counts unchanged; `get_public_warranty` grants unchanged
3. Merge PR #8 into `main` → Vercel Production deploy; confirm the deployed commit SHA

After (Production, read-only / no test writes)
- [ ] Google login as an allowlisted admin; staff cannot see Documents
- [ ] Project → Documents tab loads; document type options include "ใบเสนอราคาจาก Supplier"; "อ่านข้อมูลเพื่อนำเข้า" is **not** shown for PDF/photo ("ยังไม่เปิดใช้ (รออนุมัติ)")
- [ ] `POST /api/documents/extract` → 403
- [ ] Public warranty page still shows only the minimal fields
- [ ] Dashboard / stock / QR pages unchanged; baseline counts unchanged

## 6. Rollback

- **App problem only**: revert the merge on `main` (or promote the previous Production deployment `3135c80` in Vercel). The 2C database objects are additive and the 2B app works with them (section 2).
- **Database problem, before any supplier data exists**: run the rollback script with `-f` **[owner approval]**; it aborts on its own if supplier prices, AI/supplier extractions, supplier-typed documents or type-change events exist. Then redeploy `3135c80`.
- **After real supplier data exists**: do not drop tables; revert the app only, and fix forward with a reviewed migration.
- Last resort: restore from the section 4 backup (owner decision; data written after the backup would be lost).

## 7. Known limitations

- Not tested on real iOS Safari / Android devices (PDF in an iframe may show only the first page; "เปิดในแท็บใหม่" opens the whole file).
- No logged-in test on Vercel Preview (Preview points at the Production DB, which has no 2C tables; writes there are not allowed).
- Real AI reading is not built; enabling it needs owner approval of C1–C6 and a separate reviewed migration.
