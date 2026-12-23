# Release plan: Phase 3A-2 Price comparison, supplier price replacement, revision impact

Level 3 (migration). Nothing here has been run on Production. Every step needs the owner's explicit approval.

Migration `20261226000000_cost_compare.sql`; rollback `supabase/rollback/20261226000000_cost_compare_rollback.sql`.

## Order: migration first, then the app

The migration adds one table and a few columns and changes no existing row: costs, shares, profit and completeness made by
3A-1 are identical before and after (test M1), and every 3A-1 database test passes with it on top. The new app does not work
without the migration.

The add, edit and remove functions get one optional argument (the cost revision of the admin's screen), so their signatures
change. The 3A-1 app sends none and keeps working for ordinary costs, also in the minutes between the migration and the new
app. Without a revision the database refuses only what that app can't know about: adding an option to a comparison,
editing or removing a cost that is in one, and removing a cost already moved to a newer supplier price ("กรุณาโหลดหน้าใหม่").

1. Confirm the target is MINDFORM `bttgvxzbggexjazgyuhy`. Take a database backup, stored outside Git.
2. Read only: save counts and sums of `project_costs_mf`, `project_cost_shares_mf`, `supplier_quotes_mf`, `quotations_mf`,
   `project_values_mf`, `products_mf` (`cost_thb`, `current_stock`).
3. Apply the migration in one transaction and add its history row. Then `notify pgrst, 'reload schema'`, so the API
   sees the new signatures.
4. Repeat the counts and sums: all identical. RLS on for `project_cost_sets_mf`; `anon` and staff read nothing;
   `anon` can execute none of the new functions.
5. Merge the PR, wait for the Production deployment, then open as Admin (read only): a project's cost tab, a supplier price,
   and a quotation revision.

## Rollback

- App: promote the previous deployment. Totals and profit stay right because the database computes them. The old cost list
  does not say which costs are options that aren't counted, and has no label for a replaced supplier price. It also
  can't edit or remove costs that are in a comparison, or remove costs moved to a newer price.
- Database: the rollback script runs only while no comparison and no replacement exists; it then restores the previous
  functions, rights, constraints and indexes exactly (test B2). After real use, roll back the app only.

## Good to know

- A replacement can't be undone with a button. To go back, import the earlier document again as the newer price.
  The replaced price and the before/after amounts stay in the history.
