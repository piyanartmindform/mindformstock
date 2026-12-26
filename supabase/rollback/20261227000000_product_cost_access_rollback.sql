-- Rollback for 20261227000000_product_cost_access.sql. No data is touched.
-- Run it only after the rollback of 20261228000000 and after the app that uses these functions was reverted.
-- The check below only sees the database rights; that the older app is live must be checked by a person.
begin;

do $$ begin
  if not has_column_privilege('authenticated', 'public.products_mf', 'cost_thb', 'select') then
    raise exception 'Rollback aborted: roll back 20261228000000_product_cost_lockdown first.';
  end if;
end $$;

drop function if exists save_product(uuid, jsonb);
drop function if exists get_product_costs(uuid[]);

commit;
