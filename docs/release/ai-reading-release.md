# Release plan — Phase 2D: AI reading of PDF/photo quotations (OpenAI)

Target: MINDFORM Supabase `bttgvxzbggexjazgyuhy` + Vercel `mindformstock` only. WMSPRO is not touched.
Nothing in this file has been executed on Production. Every step marked **[owner approval]** waits for the owner's explicit go-ahead (AGENTS.md §4.5). Risk: **Level 3** (external provider, secret, money, schema migration).

## 1. What ships

| Part | Change |
|---|---|
| Migration | `supabase/migrations/20261224000000_ai_reading.sql` — forward-only, additive, one transaction. `runtime_settings_mf`: mode `live` allowed (`mock` stays test-only), limits `ai_monthly_budget_usd` 5, `ai_daily_reads_per_user` 20, `ai_max_pages` 10, `ai_max_bytes` 20 MB (no API role can change them). New `ai_setting_events_mf` (switch history, no API access). New functions: `get_ai_reading_status`, `set_ai_extract_mode` (admin on/off, recorded), `ai_reserve_read` (worst-case cost reserved under the monthly budget and the per-user daily quota, under one lock; reuse of an earlier read of the same file; one running read per document), `ai_finish_read` (result + real cost; a failure keeps its cost), `discard_ai_extraction`. Replaces `mf_ai_extract_mode` and `save_ai_extraction` (mock results only in `mock` mode). **Leaves AI OFF** (`production` / `off`). Existing rows untouched. |
| App | Real reader `src/lib/aiOpenAI.ts` (Responses API, `store: false`, strict JSON schema, `reasoning.effort: low`, `max_output_tokens` 16,000, 110 s timeout, no retry), route `/api/documents/extract` (download with the admin's session → reserve → call → finish), cost/budget shown before reading, reader doubts + cost + "discard and read again" on the review, Settings › AI อ่านเอกสาร (admin switch, monthly spend). Results go through the existing Smart Import review and draft import. |
| Rollback | `supabase/rollback/20261224000000_ai_reading_rollback.sql` — refuses once a real read or a switch change exists; restores the two 2C functions verbatim (md5 checked) and the 2C constraints. |

The app reads with AI only when **all three** agree: `MF_AI_MODE` contains `live`, `OPENAI_API_KEY` is set (server-only), and an admin has switched it on (database). Model: `OPENAI_MODEL` (default `gpt-6.1-terra`; only models with a price in the code are accepted).

## 2. Production readiness — read-only checks (21 Dec 2026)

| Check | Result |
|---|---|
| Target | CLI "MINDFORM (bttgvxzbggexjazgyuhy) · production" ✅ |
| 2D objects present | none (0 new functions, no `ai_setting_events_mf`, `runtime_settings_mf` 4 columns) ✅ |
| Migration history | latest `20261223000000` ✅ |
| Replaced functions = repo | `md5(prosrc)` `mf_ai_extract_mode` c9b0b03b…, `save_ai_extraction` b42dafef… = built from the repo; after migration + rollback on PGlite the same md5 ✅ |
| Switch | `production` / `off` ✅ · RLS 33/33 ✅ |
| Note | `document_extractions_mf` now has 1 row (0 at the Smart Import release) — normal use since then, not touched by this work |

## 3. Tests (local, invented data only; no real customer document used anywhere)

- PGlite `supabase/tests/ai_reading/run.mjs` 64/64: AI off after migration, anon/staff/non-allowlisted refused, limits not writable by API roles, switch history, reserve → finish (real cost replaces reserve), idempotent request id, one running read per document, budget refusal leaves no row, quota per person, last month not counted, stale read closed after 15 min (cost kept), reuse of the same file at no cost (not after a discard), mock refused while live, rollback refuses with data / restores exactly / re-apply. 2C 95/95 and Smart Import 59/59 still pass.
- Unit `tests/aiOpenAI.test.mjs` (in `npm run test:unit`): prices and worst-case reserve, page count (also inside compressed streams), request shape (`store: false`, strict schema valid, no Thai file name sent), Thai quotation with material/labour + % line discount + bill discount + VAT through the review with every total matching, wrong printed figure kept and flagged, unreadable value left empty and flagged, VAT inclusive/none, HTTP 429 / incomplete / refusal / bad JSON / no usage, one call no retry, timeout.
- e2e `tests/e2e/ai-live.spec.ts` against a **fake OpenAI on 127.0.0.1** (the dev server always uses a fake key and a local URL): switch on in Settings → read → what was sent (file only, `store: false`, no project/customer name) → review (doubts, cost) → sales draft with material/labour and totals 32,300 / 2,261 / 34,561 → same file elsewhere reused with no call → discard → provider 429 shown and kept as failed with its reserve → spend in Settings = database → switch off; budget refusal before any call; staff/anon refused; layout.
- Model comparison (real API, owner's TEST key, ≤ USD 1): see section 7.

## 4. Backup

Same four dumps as earlier phases immediately before applying **[owner approval]**, folder `prod-bttgvxzbggexjazgyuhy-<UTC>-pre-ai-reading`.

## 5. Release checklist

Before
- [ ] Codex review of the PR head SHA; owner approval to merge **[owner approval]**
- [ ] Owner creates a **Production** OpenAI key in a project with its own USD 5 monthly limit (OpenAI dashboard) and sets in Vercel Production (never in Git/chat): `OPENAI_API_KEY`, `MF_AI_MODE=live`, optionally `OPENAI_MODEL` **[owner]**
- [ ] Fresh backup; re-run section 2; stop on any difference

Apply (database first, then app) **[owner approval]**
1. Apply the migration with its `schema_migrations` row (as for Smart Import), dry-run first on PGlite
2. Verify read-only: 4 new columns + defaults; constraints; `ai_setting_events_mf` RLS on, no API privilege; new functions executable by authenticated only; `mf_ai_*` helpers not executable by clients; switch still `production` / `off`; RLS 34/34; `get_public_warranty` unchanged; counts unchanged
3. Merge → Vercel Production deploy; confirm SHA

After
- [ ] Admin: Settings › AI อ่านเอกสาร shows **ปิด**, $0.00 of $5.00; staff does not see the menu
- [ ] Admin switches on; reads ONE invented test PDF (e.g. `test-results/ai-eval/docs/02-split-th.pdf`, regenerated locally) in a test project; checks the review; **does not import**, discards it; spend shown ≈ the cost in the OpenAI dashboard
- [ ] Owner decides to leave the switch on or off

## 6. Rollback

- **Stop spending at once**: Settings › AI อ่านเอกสาร → ปิด AI (or remove `MF_AI_MODE`/`OPENAI_API_KEY` in Vercel). Nothing else changes.
- **App problem**: promote the previous deployment (`c414a73`). The previous app ignores the new columns/functions; with the switch at `live` it shows no read button (its gate knows only `mock`), so nothing is sent.
- **Database, before any real read or switch change**: app first, then the rollback script **[owner approval]**, then verify md5 as in section 2.
- **After real reads**: keep the database (cost history); switch off and revert the app.

## 7. Model comparison and cost

21 Dec 2026, `scripts/ai-eval/` (invented documents only, rendered by Chromium: 10 PDFs incl. a 2-page one, 2 photo-like JPEGs; Thai and English; sections, 2-line descriptions, material/labour columns, % and baht line discounts, bill discount, VAT exclusive/inclusive/none, USD supplier, a document whose own arithmetic is wrong, a free line with no price). Owner's TEST key, cap USD 1.00, **spent USD 0.08**.

| | gpt-6.1-terra | gpt-5.6-luna |
|---|---|---|
| Item prices / amounts | 152/152 | 152/152 |
| Quantities | 82/82 | 82/82 |
| Material / labour | 20/20 | 20/20 |
| Discounts | 3/3 | 3/3 |
| VAT mode, rate, amount | 32/32 | 32/32 |
| Document totals | 27/27 | 27/27 |
| Descriptions exactly as printed (Thai) | 82/82 | 81/82 (one Thai word misread on a photo) |
| Numbers invented where none was printed | 0 | 0 |
| Customer details in the output | 0 | 0 |
| Avg cost / time per document | USD 0.0055 / 11 s (2 pages: 0.026 / 49 s) | USD 0.0014 / 9 s (2 pages: 0.006 / 34 s) |

The wrong-arithmetic document was copied as printed by both (not corrected) and the review flagged the line; the free line was left without a price and flagged. Decision D1 kept: default `gpt-6.1-terra`; `OPENAI_MODEL=gpt-5.6-luna` is a supported ~4× cheaper option. These documents are clean and invented; real scans are harder, so the owner's first real reads on Production should be checked line by line.

Cost at USD 5/month with terra: ~900 one-page reads (~190 two-page). The UI and the database reserve far more per read (worst case), so the budget can never be exceeded; the stored cost is the real one.

## 8. Known limitations

- Pages hidden in PDF streams the counter can't read are reserved as 10 pages (the worst case); the real cost is stored after the read.
- The reserve uses a safe token estimate; a read can cost more than its reserve only if OpenAI changes prices — the code's price table must be updated with them.
- `maxDuration` 120 s on the route; very long PDFs should be split (10-page limit).
- No logged-in write test on Vercel Preview (it points at Production).
