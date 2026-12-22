# Release plan — Phase 2D: AI reading of PDF/photo quotations (OpenAI)

Target: MINDFORM Supabase `bttgvxzbggexjazgyuhy` + Vercel `mindformstock` only. WMSPRO is not touched.
Nothing in this file has been executed on Production. Every step marked **[owner approval]** waits for the owner's explicit go-ahead (AGENTS.md §4.5). Risk: **Level 3** (external provider, secret, money, schema migration).

## 1. What ships

| Part | Change |
|---|---|
| Migration | `supabase/migrations/20261224000000_ai_reading.sql` — forward-only, additive, one transaction. `runtime_settings_mf`: mode `live` allowed (`mock` stays test-only), limits `ai_monthly_budget_usd` 5, `ai_daily_reads_per_user` 20, `ai_max_pages` 10, `ai_max_bytes` 20 MB (no API role can change them). New `ai_setting_events_mf` (switch history, no API access). New functions: `get_ai_reading_status`, `set_ai_extract_mode` (admin on/off, recorded), `ai_reserve_read` (worst-case cost reserved under the monthly budget and the per-user daily quota, under one lock; reuse of an earlier read of the same file; one running read per document), `ai_finish_read` (result + real cost; a request the provider refuses, HTTP 4xx, costs 0; HTTP 5xx without usage, or no answer at all, keeps the reserve), `discard_ai_extraction`. `document_extractions_mf.est_cost_usd` widened to 6 decimals (real costs are fractions of a cent). Status reports the part of the spend that is only a reserve (`month_held_usd`). Replaces `mf_ai_extract_mode` and `save_ai_extraction` (mock results only in `mock` mode). **Leaves AI OFF** (`production` / `off`). Existing rows untouched. |
| App | Real reader `src/lib/aiOpenAI.ts` (Responses API, `store: false`, strict JSON schema, `reasoning.effort: low`, `max_output_tokens` 16,000, 110 s timeout, no retry; every PDF is sent as `document.pdf`, never its real name; error texts are the app's own plus the HTTP status, the provider's text is never stored or shown), route `/api/documents/extract` (requires the admin's confirmation that the whole file is sent → download with the admin's session → page count, refused if unknown → reserve → call → finish), before reading: a plain notice that the WHOLE file goes to OpenAI with everything printed on it (customer name, address, phone, tax ID, prices, signatures) + a required tick box, this file's pages, usual cost range, reserve and budget left; on the review: each reader line can be corrected (every edit re-runs the line checks and totals, and is recorded with the import; the reader's own answer is kept), reader doubts + cost + "discard and read again", Settings › AI อ่านเอกสาร (admin switch, monthly spend). Results go through the existing Smart Import review and draft import. |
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

- PGlite `supabase/tests/ai_reading/run.mjs` 68/68: AI off after migration, anon/staff/non-allowlisted refused, limits not writable by API roles, switch history, reserve → finish (real cost replaces reserve), idempotent request id, one running read per document, budget refusal leaves no row, quota per person, last month not counted, stale read closed after 15 min (cost kept), reuse of the same file at no cost (not after a discard), mock refused while live, HTTP 4xx = cost 0, HTTP 5xx without usage = reserve kept, sub-cent cost stored exactly, reserve-only spend reported separately, rollback refuses with data / restores exactly / re-apply. 2C 95/95 and Smart Import 59/59 still pass.
- Unit `tests/aiOpenAI.test.mjs` (in `npm run test:unit`): prices and worst-case reserve, usual cost range below the reserve, page count (page tree count confirmed by page objects, also inside compressed object streams; unknown → 0 for hidden pages, unreadable or predictor streams, no tree, not a PDF), request shape (`store: false`, strict schema valid, file name always `document.pdf`), Thai quotation with material/labour + % line discount + bill discount + VAT through the review with every total matching, wrong printed figure kept and flagged, unreadable value left empty and flagged, VAT inclusive/none, HTTP 4xx (cost 0) / HTTP 5xx (no usage → cost unknown, reserve kept; usage → real cost) / no provider text in any error / incomplete / refusal / bad JSON / no usage, one call no retry, timeout (cost unknown → reserve kept).
- e2e `tests/e2e/ai-live.spec.ts` against a **fake OpenAI on 127.0.0.1** (the dev server always uses a fake key and a local URL): switch on in Settings → whole-file notice, page count, reserve and usual cost shown; read button off until confirmed; the API refuses an unconfirmed read → read → what was sent (the file, `store: false`, nothing from the system added) → review: a misread price corrected on its line, totals recomputed to match → sales draft with material/labour and totals 32,300 / 2,261 / 34,561, the edit on record and the reader's answer kept → same file elsewhere reused with no call → discard → provider 429 shown, cost 0 → provider 503 shown, its reserve kept, the provider's text neither stored nor shown → spend in Settings = database → switch off; a PDF whose pages can't be counted is stopped before any reserve or call; a read whose reserve exceeds the budget left is refused on the page and by the database; real cost stored to 6 decimals; staff/anon refused; layout.
- Model comparison (real API, owner's TEST key, ≤ USD 1): see section 7.

## 4. Backup

Same four dumps as earlier phases immediately before applying **[owner approval]**, folder `prod-bttgvxzbggexjazgyuhy-<UTC>-pre-ai-reading`.

## 5. Release checklist

Nothing below has been done. Stop at the first item that does not match.

**A. Before release**
- [ ] A1 Codex approves the PR head SHA; the SHA to release is written here: `________`
- [ ] A2 Owner approves: merge, migration, deploy **[owner approval]**
- [ ] A3 Owner creates a **Production** OpenAI key (not the TEST key) in its own OpenAI project with a USD 5 monthly limit **[owner]**
- [ ] A4 Owner sets in Vercel, **Production environment only** (Preview uses the live database, so it must not get the key): `OPENAI_API_KEY`, `MF_AI_MODE=live`, optionally `OPENAI_MODEL`. Never in Git or chat. They take effect at the next deploy **[owner]**
- [ ] A5 The Vercel plan allows `maxDuration` 120 s (a 2-page read took ~50 s; a lower cap would cut long reads after they may have been billed)
- [ ] A6 Re-run section 2 read-only: target `bttgvxzbggexjazgyuhy`, last migration `20261223000000`, no 2D objects, md5 of the two replaced functions, switch `production` / `off`, RLS 33/33; note the row counts
- [ ] A7 Fresh backup (section 4), files not empty **[owner approval]**

**B. Database** **[owner approval]**
- [ ] B1 Dry run of the exact file on PGlite: `node supabase/tests/ai_reading/run.mjs` → 68/68
- [ ] B2 Apply `20261224000000_ai_reading.sql` with its `schema_migrations` row, in one transaction
- [ ] B3 Verify read-only: 4 new columns + defaults (5 / 20 / 10 / 20 MB); `est_cost_usd` numeric(12,6); `ai_setting_events_mf` RLS on, no API privilege; new functions executable by authenticated only, `mf_ai_*` helpers by no client; switch still `production` / `off`; RLS 34/34; `get_public_warranty` unchanged; row counts as in A6
- [ ] B4 The current app (`c414a73`) still works on the new schema: open a project's Documents and a quotation

**C. App**
- [ ] C1 Merge the PR → Vercel Production deploy; deployed SHA = the merge of A1
- [ ] C2 Google login, dashboard, stock and a public warranty page (no customer data) open normally
- [ ] C3 Admin: Settings › AI อ่านเอกสาร shows **ปิด**, $0.00 of $5.00. Staff: no such menu. A PDF's import page offers no AI read

**D. First read (AI on)** **[owner approval]**
- [ ] D1 Admin switches AI on; the change appears in the switch history
- [ ] D2 Read ONE invented PDF (`test-results/ai-eval/docs/02-split-th.pdf`, regenerated locally) in a test project: the notice and tick box appear; the lines and totals match the PDF
- [ ] D3 The cost shown ≈ the OpenAI dashboard; **do not import**, press discard; archive the test document
- [ ] D4 Owner decides: leave AI on or switch it off
- [ ] D5 First real documents: check every line against the original (the test documents were clean, real scans are harder)

**E. First week**
- [ ] E1 Compare the month's spend in Settings with the OpenAI dashboard. Settings may be higher: a read that ended in HTTP 5xx or a timeout counts its reserve (shown separately)
- [ ] E2 Failed reads: their messages in the system carry only the HTTP status; details are in the OpenAI dashboard

**Stop and roll back if**: a row count or md5 differs, RLS is not 34/34, staff can see or use AI reading, a cost is far from the OpenAI dashboard, or any existing page fails. Fastest stop: switch AI off (section 6).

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

Cost at USD 5/month with terra: ~900 one-page reads (~190 two-page). Each read first reserves an estimated maximum for its page count (terra: USD 0.088 for 1 page, 0.10 for 3, 0.142 for 10) and is refused if that does not fit what is left; afterwards the real cost from OpenAI's token counts is stored. The reserve is an estimate, not a hard cap: a page much denser than anything tested could cost more than reserved, so the budget can be passed by at most that difference on the last read. **Keep a USD 5 limit on the OpenAI project as the hard ceiling.** The app counts the month in Thai time, OpenAI in UTC; the stored cost is tokens × the price table in the code, so a price change at OpenAI must be copied there.

## 8. Known limitations

- A PDF whose page count can't be read (pages in streams this reader can't open, an empty or missing page tree, broken files) is not sent; the admin re-saves/prints it as a new PDF or photographs the pages.
- The reserve is an estimate (see section 7); the OpenAI project limit is the hard ceiling.
- The whole file is sent as it is; the system does not mask anything in it. The admin decides per read, after the notice.
- `maxDuration` 120 s on the route; very long PDFs should be split (10-page limit).
- No logged-in write test on Vercel Preview (it points at Production).
