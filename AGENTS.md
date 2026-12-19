# AGENTS.md — MINDFORM Stock

These repository-wide rules apply to Codex, Claude Code, and other development agents. Follow them for every change. Ask the owner if a request conflicts with these rules.

## 1. Project isolation (after the December 2026 migration)

- This repository is exclusively MINDFORM Stock: piyanartmindform/mindformstock.
- Supabase project: MINDFORM (bttgvxzbggexjazgyuhy). Expected endpoint: https://bttgvxzbggexjazgyuhy.supabase.co.
- Vercel project: mindformstock. Production URL: https://mindformstock.vercel.app.
- WMSPRO/WMC is a separate system. Never write to, delete from, migrate back to, or change its database, Auth, Storage, policies, credentials, deployments, or settings. Historical source checks require explicit owner authorization and must be read-only. Do not copy WMC accounts or data into MINDFORM.
- Before running any data, Auth, Storage, migration, CLI, or deployment operation, verify the repository, project reference, branch, environment, and target URL. Stop on any mismatch. Do not use old WMSPRO configuration, even if legacy SQL or documentation mentions it.
- Do not create replacement projects or reconnect the systems without explicit owner approval.

## 2. Database, authentication, and privacy

- Inspect the live MINDFORM schema, dependencies, current rows, and policies with read-only checks before proposing a migration. Existing schema is authoritative; the legacy *_mf naming and mf_authorized_users are retained. Do not reset, truncate, blindly replay historical migration scripts, or duplicate migrated records.
- Preserve existing IDs/UUIDs, foreign keys, stock history, QR identifiers, delivery records, and authorization relationships. Use reviewed, version-controlled, forward-only SQL and verify counts/integrity before and after; prepare a backup and a safe rollback plan. Obtain owner approval before applying production schema/data changes and notify the owner before any maintenance or write pause.
- Keep RLS enabled and effective on all application tables, including mf_authorized_users. Preserve least-privilege policies and grants. Do not disable RLS, make broad public read/write policies, or expose restricted tables/views/RPCs to fix a UI error. Test unauthorized as well as authorized access.
- Maintain the existing authorized-user allowlist and role checks. Preserve migrated users' UUIDs. Never import WMC users, auto-authorize a new Google account, or manually change access without owner approval. Do not modify shared Google OAuth credentials/configuration in ways that could break WMSPRO; changes to providers/callbacks need review and approval.
- Public warranty routes must remain accessible without login but return only approved minimum warranty/product/status fields. Keep get_public_warranty server-only, callable with the service role, not anon/authenticated. Never expose customer name, project, notes, private documents, or internal records on public pages/API responses. Enforce authorization on the server and database, not only in the UI.
- Preserve Storage bucket access policies for product-images and delivery-docs. Use MINDFORM URLs; do not make restricted delivery documents public or overwrite existing files without checking.

## 3. Secrets and environment boundaries

- No passwords, API keys, service-role keys, OAuth secrets, access tokens, signed document links, private customer data, or production dumps in Git, PRs, screenshots, logs, or chat. This repository is public. Use managed environment variables and redact sensitive outputs.
- NEXT_PUBLIC_SUPABASE_URL must point to MINDFORM; NEXT_PUBLIC_SUPABASE_ANON_KEY must match it. SUPABASE_SERVICE_ROLE_KEY is server-only, never in NEXT_PUBLIC_* or client code. NEXT_PUBLIC_APP_URL must match the approved environment; live QR links use the production domain. Verify configured OAuth redirect/callback URLs for the exact environment.
- Never test writes using the live production database just because the application is a Vercel Preview. Prefer local/mocked or approved isolated test data; use read-only smoke checks if Preview points to production. Do not switch project/environment values or rotate keys without approval.

## 4. Development and release workflow

1. At task start, check git status, the appropriate base branch, and relevant code and dependencies. Protect unrelated user work. Use a task-specific branch from the latest appropriate main; do not force-push.
2. Make focused changes. Keep interfaces and data flows consistent across related screens (product, stock in/out, expected movements, conversions, QR/warranty, customers and delivery documents). Avoid unrelated refactors and speculative features. Retain mobile-first design and MINDFORM visual identity.
3. Inspect package.json for supported lint, type-check, test and build scripts when relevant. Apply the risk-based validation in section 7; fix introduced failures and actual workflow/release blockers. Review the diff for unintended changes and secrets. For database-related work, validate schema, RLS, grants, authorization and integrity separately.
4. Push only the task branch and create a PR. Verify Vercel Preview when runtime/deployment behavior is affected. Test affected workflows and relevant regressions: Google login/authorization, stock counts and history, QR lookup/printing, public warranty privacy, product images, delivery document preview/PDF and responsive UI. Use non-production test data for any write or physical-print test. Report what passed, failed, or was not tested.
5. Obtain the owner's explicit approval after presenting results before merging/pushing main, applying production migrations, changing production configuration, or deploying/promoting Production. A passing build is not approval. Never bypass this gate, even for a small change.
6. After approved release, verify the deployed commit, Production target, login, relevant workflows and critical security/privacy checks. Provide a concise summary of changes, checks, known limitations, and rollback approach.

## 5. Product guidance

See CLAUDE.md for the UI and product context; actual current source and verified database schema determine implemented behavior. Keep historical SQL and old documents as reference only; do not assume they describe the current production schema. These rules take precedence over stale shared-project or publicly visible warranty-data guidance elsewhere in the repository.


## 6. Flow-first product design and friendly UX/UI

- Start every feature or UX change with the real user task and end-to-end workflow, not the screen layout. Inspect existing related pages, roles, data dependencies, and business rules. Map entry point → steps/decisions → validation → completion/feedback → affected screens/documents. Identify bottlenecks, duplicated work and edge cases.
- Design one coherent journey across the whole system. A change to stock, QR, customers, conversions, or delivery must be checked on every related list, detail, form, report, dashboard and print/PDF output. Keep terminology, statuses, data and calculations consistent; do not fix just one page.
- Prefer intuitive, task-oriented navigation; progressive disclosure of advanced options; clear primary actions; readable forms and tables; meaningful empty/loading/error/success states; and actionable validation. Avoid unnecessary steps, duplicate entry, decorative clutter, ambiguous labels, and hidden critical actions. Preserve existing user work on errors.
- Make the experience friendly on mobile (warehouse use), tablet and desktop, using the existing MINDFORM design system. Support touch and keyboard access, readable contrast and responsive layouts. Never sacrifice data integrity, authorization or privacy for convenience.
- Before material workflow or design changes, describe the journey, affected screens and improvements; obtain owner feedback. After affected UI or workflow changes, review relevant screens on mobile and desktop with realistic scenarios, including errors, permissions, empty states and print/PDF where relevant. Report UX regressions and what was not tested. See CLAUDE.md for detailed product/UX standards.

## 7. Token efficiency and risk-based validation (Codex + Claude Code)

- Use the current repository/branch as the shared source of truth. Read AGENTS.md, relevant CLAUDE.md context and the task handoff once per working session; refresh when the branch, policy, scope, environment or context changes. Verify the exact target before data, Auth, Storage, migration, CLI or deployment operations as required by sections 1–3.
- Start with the smallest relevant diff, files and dependencies. Expand only for concrete dependencies, risks, failures or uncertainty. Do not scan the whole repository, repeat plans, or create duplicate reports for routine changes.
- Classify the change by its highest applicable risk:
  - **Level 1 — Minor:** docs, copy, styling or isolated UI with no data, permission or workflow impact. Review the focused diff, run relevant targeted checks and inspect affected UI if applicable. No unrelated database inspection or full regression suite.
  - **Level 2 — Feature:** new or changed forms, features, reports or workflows. Inspect related dependencies/screens, run applicable lint/type/build/tests, and test affected journeys and regressions.
  - **Level 3 — Critical:** stock accounting/transactions, schema/migrations, Auth/RLS/privacy, Storage permissions, destructive operations, integrations, secrets or production deployment. Validate environment, integrity, permissions, isolated functional/security tests, backups, rollback and release checks as applicable under sections 1–4. Never reduce these safeguards to save tokens.
- Reuse trustworthy evidence from either agent only when the commit (or affected code/dependencies), test scope and environment still match. Re-run affected, failed, missing or high-risk checks as needed. Do not claim untested behavior passed. Record pre-existing unrelated lint/build findings as a baseline; do not perform unrelated cleanup, ignore new failures, or bypass required release checks.
- Keep one concise shared handoff in the PR or agreed project location: branch/commit, risk level, changes and affected workflows, checks/results, baseline issues, limitations and next action. Claude Code normally implements/tests; Codex reviews evidence, UX/workflow and remaining risks. Follow the owner's requested roles. Avoid duplicating another agent's valid work.
- At feature completion or before release, cover applicable integrated checks and missing regressions. For docs-only changes, focused diff/content review is sufficient; mark runtime checks not applicable. The owner approval gate before main/Production, environment isolation, privacy, integrity and rollback requirements remain unchanged.
