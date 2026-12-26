# Release plan: Phase 3A-3 Confirming the cost budget

Level 3 (migration). Nothing here has been run on Production. Every step needs the owner's explicit approval.

Migration `20261230000000_cost_budget.sql`; rollback `supabase/rollback/20261230000000_cost_budget_rollback.sql`.
Requires `20261229000000_cost_compare`.

## Order: migration first, then the app

The migration only adds: one table, its trigger, three internal functions and three functions for admins. No existing table,
function, right or row changes (test M1), so the app before this one keeps working. Without the migration the new app still
shows costs and profit, but the budget box says it could not load.

1. Confirm the target is MINDFORM `bttgvxzbggexjazgyuhy`. Take a database backup, stored outside Git.
2. Read only: save counts and sums of the cost, supplier, quotation and product tables.
3. Apply the migration in one transaction and add its history row. Then `notify pgrst, 'reload schema'`.
4. Repeat the counts and sums: all identical. RLS on for `project_cost_budgets_mf`; `anon` and staff read nothing; `anon` can
   execute none of the new functions, `authenticated` none of the four internal ones.
5. Merge the PR, wait for the Production deployment, then open as Admin (read only) the cost tab of a project.
   Do not confirm a budget as a test: it can never be deleted.

## Rollback

- App: promote the previous deployment. Budgets stay in the database, unseen.
- Database: the script runs only while no budget exists; it then leaves exactly what was there (test B2). After the first
  budget, roll back the app only.

## Good to know

- A budget can't be changed or deleted, not even with the service role: a trigger refuses it. A mistake is corrected with a new
  version and a reason. A project with a budget can't be deleted either.
- The confirmation token is the md5 of the whole copy that gets stored, computed again under the project lock. Any change to
  what was shown refuses the confirmation, also one without an amount (a note, a warning, the name of a comparison).
- "Changed from the budget" doesn't need another amount: a new sales revision, other terms of a cost (import cost, exchange date,
  note ...), a comparison, or a warning that appeared or went away also count, and allow a new version. A warning can appear by
  itself, e.g. the day after a supplier price expires.
- A budget that still matches is shown with a warning, not as "matches", while today's costs are incomplete.
