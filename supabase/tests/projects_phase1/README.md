# DB tests — Projects Phase 1

Runs `supabase/migrations/20261219000000_projects_phase1.sql` and its rollback against an **in-memory Postgres (PGlite)**.
It never connects to any Supabase project.

`baseline.sql` is a test-only stand-in for the live objects the migration touches. Columns, policies and the
`rename_customer_*` bodies were copied from a read-only inspection of MINDFORM on 2026-12-19. The fixtures are fake.

```bash
mkdir /tmp/pgtest && cd /tmp/pgtest && npm i @electric-sql/pglite
cp <repo>/supabase/tests/projects_phase1/* .
node run.mjs <repo>/supabase/migrations/20261219000000_projects_phase1.sql \
             <repo>/supabase/rollback/20261219000000_projects_phase1_rollback.sql
```

Covers code generation, validation, RLS for admin / staff / signed-in-but-not-allowlisted / anon, customer-match
trigger on expected/stock-out/delivery, expected → actual project carry-over, legacy rows, existing rename RPCs,
customer delete, the rollback guard and re-running the migration.

Review round 1 (E1–E16, X1–X4, N1–N7): one project per expected → stock-out → delivery chain, locks on used expected
items and rounds, project-scoped `rename_customer_project`, and atomic `rename_customer` (incl. a simulated failure
part-way through that must leave no partial update). The grouping helper has a unit test:
`node --test tests/projectGroupKey.test.mjs`.

Not covered here: concurrent code generation under real parallel sessions, PostgREST/Auth behaviour and UI
(those need local Supabase via Docker).
