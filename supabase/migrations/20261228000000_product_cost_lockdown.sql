-- MINDFORM Security hardening, step 2 of 2: rights only. No row, column or function body changes.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only. Apply only after owner approval, and only when the app that
-- uses get_product_costs / save_product is live: an older app selects every column of products_mf and would stop working.

begin;

do $$ begin
  if to_regprocedure('public.get_product_costs(uuid[])') is null or to_regprocedure('public.save_product(uuid, jsonb)') is null then
    raise exception 'Apply 20261227000000_product_cost_access first.';
  end if;
end $$;

-- 1) products_mf.cost_thb: no direct read or write by signed-in users. Every other column stays as it was, so stock in/out
--    and conversions (which run with the caller's rights) keep working.
--    A column added to products_mf later must be granted here on purpose.
revoke select, insert, update on products_mf from authenticated;
do $$
declare cols text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum) into cols
    from pg_attribute where attrelid = 'public.products_mf'::regclass and attnum > 0 and not attisdropped and attname <> 'cost_thb';
  execute format('grant select (%1$s), insert (%1$s), update (%1$s) on products_mf to authenticated', cols);
end $$;

-- 2) QR and warranty: old "everyone may read" policies. A second policy (mf_m12_no_anon) blocked them; now the opening is gone too.
drop policy if exists "anon read qr_codes_mf" on qr_codes_mf;
drop policy if exists warranty_read_public on warranty_items_mf;
drop policy if exists warranty_read on warranty_items_mf;
create policy warranty_read on warranty_items_mf for select to authenticated using (true); -- staff read it through the old one

-- 3) Not signed in = no table and no function. The public warranty page asks the server (service role), not this role.
revoke all on warranty_items_mf, qr_codes_mf, delivery_customer_links_mf, stock_in_mf, stock_in_expected_mf, products_mf, categories_mf, customers_mf,
  profiles_mf, conversions_mf, stock_out_mf, stock_out_expected_mf, customer_branches_mf, delivery_customer_items_mf, delivery_items_mf, deliveries_mf,
  delivery_counters_mf, conversion_items_mf from public, anon;
revoke execute on function handle_new_user(), is_admin_mf(uuid), next_delivery_doc_no(), update_own_full_name(text),
  create_conversion(date, text, jsonb, text, text), update_conversion(uuid, date, text, jsonb, text, text), decrement_stock(uuid, integer),
  increment_stock(uuid, integer), increment_expected_received(uuid, integer), increment_expected_sold(uuid, integer) from public, anon;

-- 4) The same default for whatever is created later: anon gets nothing unless a migration grants it by name.
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke all on functions from anon;
alter default privileges for role postgres in schema public revoke all on tables from anon;

commit;
