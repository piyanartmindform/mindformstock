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
3. Apply step 1 as `postgres` and add its history row.
4. Merge the PR, wait for the Production deployment. As Admin, read only: a product page and its edit form show the cost, `/reports/cost` shows the same total as before.
5. Apply step 3 as `postgres` and add its history row.
6. Repeat the numbers from 2 (identical) and the pages from 4. Open one public warranty link without signing in. As Staff: `/products` and the stock-in/out forms open.

## Rollback

Database step 3 first, then the app, then step 1. Going back to the older app **before** undoing step 3 breaks its product pages.
No data is touched; both scripts refuse to run in the wrong order.

- `supabase/rollback/20261228000000_product_cost_lockdown_rollback.sql`
- promote the previous deployment
- `supabase/rollback/20261227000000_product_cost_access_rollback.sql`

## For later changes

- A new column on `products_mf` must be granted to `authenticated` in its own migration, and added to `PRODUCT_COLUMNS` (`src/lib/queries/products.ts`) if pages need it.
- `select("*")` on `products_mf` is refused for signed-in users.
- A function or table created later gives `anon` nothing unless its migration says so.

## Not part of this change

- Staff can still change other product columns (name, `current_stock`) through the API; the stock functions run with the caller's rights.
- `stock_out_mf.price` stays readable by Staff: they type it in the stock-out form.
