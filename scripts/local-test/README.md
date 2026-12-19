# Local Supabase + UI regression tests (fake data only)

Everything here runs on your machine against a **local** Supabase started by the Supabase CLI. Scripts refuse to run if
a URL is not `localhost`/`127.0.0.1`. The only contact with MINDFORM is a one-time, read-only, **structure-only** dump
(no rows), saved to `supabase/local/schema.sql` (git-ignored). No test ever writes to MINDFORM or to a Vercel Preview.

## One-time machine setup (owner)

```powershell
wsl --install --no-distribution      # as administrator, then restart Windows
winget install -e --id Docker.DockerDesktop
npx playwright install chromium       # test browser (~150 MB)
```

## Run

```powershell
npx supabase start                            # local stack (Docker)
node scripts/local-test/setup-local-db.mjs    # schema dump (first run) -> Projects migration -> fake users -> fake data
node scripts/local-test/dev-local.mjs         # next dev on http://127.0.0.1:3100, wired to the LOCAL Supabase
npm run test:e2e                              # in a second terminal; HTML report in test-results/e2e-report
npx supabase stop                             # when done
```

`setup-local-db.mjs` drops and rebuilds the local `public` schema each run, so the tests always start from the same
fake data (`supabase/local/seed.sql`). Fake accounts: `admin@mindform.test` and `staff@mindform.test`; the password is in
`scripts/local-test/lib.mjs` (override with `LOCAL_TEST_PASSWORD`). They exist only in the local stack.

## What the UI tests cover (`tests/e2e/projects.spec.ts`, desktop 1280×800 + mobile 375×812)

- signed-out redirect; staff can read but not create projects
- admin creates a project for an existing customer (code from the DB)
- ProjectField keeps the saved link when loading projects fails, shows the error and a retry button
- project shown read-only on a used expected item and on a stock-out made from an expected item
- stock-out edit saves the row and the stock change together; a failed save says nothing changed and keeps the form
- a delivery round only offers expected items of its own project
- projects list/detail fit the screen with no sideways scrolling (screenshots saved)

Other test layers: `npm run test:db` (DB rules on in-memory Postgres), `npm run test:unit` (grouping), and
`supabase/tests/projects_phase1/concurrency.mjs` (two real sessions; see its header).
