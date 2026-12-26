# Release plan: product cost access and QR/warranty rights (security hardening, PR A)

Level 3 (rights). Nothing here has been run on Production. Every step needs the owner's explicit approval.

| Step | File | Effect |
|---|---|---|
| 1 | `20261227000000_product_cost_access.sql` | Adds `get_product_costs` and `save_product` (Admin only). Nothing else changes. |
| 2 | the app of this PR | Reads and saves the cost price through those functions; asks for product columns by name. |
| 3 | `20261228000000_product_cost_lockdown.sql` | Takes `products_mf.cost_thb` away from direct API access; removes the old open QR/warranty policies; `anon` loses its rights on the old tables and functions, and on objects created later. |

No row, column or existing function body changes in any step.

## Order: step 1, app, step 3

The current app works after step 1. **It does not work after step 3** (it selects every product column), so step 3 waits until the new
deployment is live and checked. Until step 3 is done, Staff can still read and change the cost price through the API.
Browser tabs left open on the old app keep working for reading pages, but saving a product from such a tab fails after step 3: reload the page.

1. Confirm the target is MINDFORM `bttgvxzbggexjazgyuhy`. Take a backup, stored outside Git.
2. Save, read-only: row count, `sum(cost_thb)`, `count(cost_thb)` and `sum(current_stock)` of `products_mf`; row counts of `qr_codes_mf` and `warranty_items_mf`.
   Also save the cost fingerprint `select md5(string_agg(id::text || '=' || coalesce(cost_thb::text, ''), ',' order by id)) from products_mf`, and the
   migration history: `select version, name from supabase_migrations.schema_migrations order by version desc limit 3`. Neither `20261227000000` nor `20261228000000` may be there.
3. Apply step 1 as `postgres`, with its history row (see "Migration history").
4. Merge the PR, wait for the Production deployment. As Admin, read only: a product page and its edit form show the cost, `/reports/cost` shows the same total as before.
5. **Person check, no script does this:** the live Production deployment is the commit of this PR. Then apply step 3 as `postgres`, with its history row.
6. Repeat the numbers from 2 (identical unless an Admin edited a product meanwhile), check both history rows are there, and repeat the pages from 4. Open one public warranty link without signing in. As Staff: `/products` and the stock-in/out forms open.

## Migration history

The files in `supabase/migrations` and `supabase/rollback` do **not** write the history. Add the line just before the final `commit;`, so the
change and its history row are saved together or not at all, followed by `notify pgrst, 'reload schema';` so the API sees the change.

| Run | Line to add |
|---|---|
| step 1 | `insert into supabase_migrations.schema_migrations (version, name) values ('20261227000000', 'product_cost_access');` |
| step 3 | `insert into supabase_migrations.schema_migrations (version, name) values ('20261228000000', 'product_cost_lockdown');` |
| rollback of step 3 | `delete from supabase_migrations.schema_migrations where version = '20261228000000';` |
| rollback of step 1 | `delete from supabase_migrations.schema_migrations where version = '20261227000000';` |

`insert` fails if the row exists: stop and find out why, do not remove it. PR #12 (`20261226000000`, on hold) has a lower number and may be
released later than these two. Apply it by hand in the same way; `supabase db push` refuses an older version by default.

## What the scripts check themselves, and what they do not

| Script | Stops when | Does not check |
|---|---|---|
| step 1 | nothing (it can be run again without harm) | - |
| step 3 | the two functions of step 1 are missing | that the new app is live. Run too early, it breaks the product pages. |
| rollback of step 3 | nothing | which app is live, or whether step 3 was applied |
| rollback of step 1 | `cost_thb` is still closed, that is, step 3 was not rolled back | that the older app is live. Run too early, it breaks cost pages and saving products. |

## Rollback

> **Warning: rolling back step 3 gives Staff the cost price back.** From that moment every Staff account can read **and change** `products_mf.cost_thb`
> through the API again, and the older app sends it to their browsers. Do it only with the owner's explicit approval. If the problem is in the
> app only, prefer a fixed deployment: it keeps the lockdown.

Order: database step 3, then the app, then step 1. No data is touched.

1. Save the cost fingerprint (step 2 of the release).
2. `supabase/rollback/20261228000000_product_cost_lockdown_rollback.sql`, with its history line. The new app keeps working after it.
3. Promote the previous deployment. **Not before 2:** the older app cannot open its product pages while step 3 is in force.
4. Check that the previous deployment is live, then `supabase/rollback/20261227000000_product_cost_access_rollback.sql`, with its history line. Optional: the two functions do no harm if they stay.
5. Read back the history: the removed versions are gone, nothing else changed.

While Staff rights are open: keep the time short, write down when it began and ended, and before applying step 3 again compare the cost
fingerprint. A cost changed through the API leaves no record of who changed it. `anon` gets its old grants back too, but the restrictive policies still
hide every row from it.

## For later changes

- A new column on `products_mf` must be granted to `authenticated` in its own migration, and added to `PRODUCT_COLUMNS` (`src/lib/queries/products.ts`) if pages need it.
- `select("*")` on `products_mf` is refused for signed-in users.
- A function or table created later gives `anon` nothing unless its migration says so.

## Not part of this change

- Staff can still change other product columns (name, `current_stock`) through the API; the stock functions run with the caller's rights.
- `stock_out_mf.price` stays readable by Staff: they type it in the stock-out form.
