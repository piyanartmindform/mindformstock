-- Rollback for 20261228000000_product_cost_lockdown.sql: gives back the previous rights and policies. No data is touched.
-- Run it BEFORE going back to an older app. mf_m12_no_anon is still there, so anon still reads no QR or warranty row.
-- WARNING: Staff can read AND change products_mf.cost_thb through the API again. Needs the owner's approval; see docs/release/product-cost-access-release.md.
begin;

revoke select, insert, update on products_mf from authenticated; -- also removes the per-column grants
grant select, insert, update on products_mf to authenticated;

drop policy if exists warranty_read on warranty_items_mf;
drop policy if exists warranty_read_public on warranty_items_mf;
create policy warranty_read_public on warranty_items_mf for select using (true);
drop policy if exists "anon read qr_codes_mf" on qr_codes_mf;
create policy "anon read qr_codes_mf" on qr_codes_mf for select to anon using (true);

grant all on warranty_items_mf, qr_codes_mf, delivery_customer_links_mf, stock_in_mf, stock_in_expected_mf, products_mf, categories_mf, customers_mf,
  profiles_mf, conversions_mf, stock_out_mf, stock_out_expected_mf, customer_branches_mf, delivery_customer_items_mf, delivery_items_mf, deliveries_mf,
  delivery_counters_mf, conversion_items_mf to anon;
grant execute on function handle_new_user(), is_admin_mf(uuid), next_delivery_doc_no(), update_own_full_name(text),
  create_conversion(date, text, jsonb, text, text), update_conversion(uuid, date, text, jsonb, text, text), decrement_stock(uuid, integer),
  increment_stock(uuid, integer), increment_expected_received(uuid, integer), increment_expected_sold(uuid, integer) to public, anon;

alter default privileges for role postgres grant execute on functions to public;
alter default privileges for role postgres in schema public grant all on functions to anon;
alter default privileges for role postgres in schema public grant all on tables to anon;

commit;
