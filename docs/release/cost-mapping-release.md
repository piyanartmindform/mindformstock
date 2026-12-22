# Release plan: Phase 3A-1 Cost Mapping & Estimated Profit

Level 3 (migration). Nothing here has been run on Production. Every step needs the owner's explicit approval.

Migration `20261225000000_cost_mapping.sql`; rollback `supabase/rollback/20261225000000_cost_mapping_rollback.sql`.

## Order: migration first, then the app

The current app keeps working after the migration (a draft saved without line ids simply gets new ones, tested as B2).
The new app does not work without the migration.

1. Confirm the target is MINDFORM `bttgvxzbggexjazgyuhy`. Take a database backup, stored outside Git.
2. Read-only checks. Expect 0 rows from the first query, else the migration stops by itself and lines must be matched by a person:
   `select series_id from quotations_mf group by series_id having count(*) > 1`
   Also save: count and sums of `quotations_mf`, `quotation_items_mf`, `supplier_quotes_mf`, `project_values_mf`, `products_mf` (`cost_thb`, `current_stock`).
3. Apply the migration in one transaction and add its history row. It locks `quotation_items_mf` briefly.
4. Repeat the counts and sums: all identical. Every `quotation_items_mf.line_id` filled and distinct; RLS on for the 5 new tables; `anon` and staff read nothing.
5. Merge the PR, wait for the Production deployment, open the "ต้นทุนและกำไร" tab as Admin (read only) and check a Staff account does not see it.

## Rollback

- App: promote the previous deployment. Quotations keep working, except that drafts of a set whose lines already carry costs
  cannot be saved from the old app (on purpose: it would cut the costs loose).
- Database: the rollback script runs only while no cost and no line check exists. After real use, keep the tables and roll back the app only.
