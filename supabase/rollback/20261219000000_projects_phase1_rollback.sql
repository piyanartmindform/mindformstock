-- Rollback for 20261219000000_projects_phase1.sql
-- SAFE ONLY while no project has been created and no record is linked.
-- Preferred rollback after go-live is to revert the app code only (all new columns are nullable,
-- old code ignores them). Do NOT drop objects that hold real data — get owner approval first.

begin;

do $$
declare
  n_projects int;
  n_links    int;
begin
  select count(*) into n_projects from projects_mf;
  select (select count(*) from stock_out_expected_mf where project_id is not null)
       + (select count(*) from stock_out_mf          where project_id is not null)
       + (select count(*) from deliveries_mf         where project_id is not null)
    into n_links;
  if n_projects > 0 or n_links > 0 then
    raise exception 'Rollback aborted: % project(s) and % linked record(s) exist. Revert app code instead.', n_projects, n_links;
  end if;
end $$;

drop trigger if exists stock_out_mf_expected_project_check on stock_out_mf;
drop trigger if exists delivery_items_mf_project_check     on delivery_items_mf;
drop trigger if exists stock_out_expected_mf_project_lock  on stock_out_expected_mf;
drop trigger if exists deliveries_mf_project_lock          on deliveries_mf;
drop function if exists mf_check_stock_out_expected_project();
drop function if exists mf_check_delivery_item_project();
drop function if exists mf_lock_expected_project();
drop function if exists mf_lock_delivery_project();
drop function if exists rename_customer(uuid, text);
drop function if exists update_stock_out(uuid, int, date, text, text, uuid, numeric, text, boolean);
-- NOTE: the anon/PUBLIC revokes on rename_customer_project / rename_customer_references are
-- intentionally NOT undone here (re-granting anon would reopen access with no benefit).

-- restore the pre-migration body of rename_customer_project (verbatim from live, 2026-12-19)
create or replace function rename_customer_project(p_old_customer text, p_old_project text, p_new_customer text, p_new_project text)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_old_project text := coalesce(p_old_project, '');
  v_new_project text := nullif(btrim(coalesce(p_new_project, '')), '');
  v_current     text := p_old_customer;
  v_customer_renamed boolean := false;
  n_expected int := 0;
  n_stock_out int := 0;
  n_qr int := 0;
  n_deliveries int := 0;
  n int;
begin
  if btrim(coalesce(p_new_customer, '')) = '' then
    raise exception 'ต้องมีชื่อลูกค้า';
  end if;

  if p_old_customer <> p_new_customer
     and exists (select 1 from customers_mf where name = p_old_customer)
     and not exists (select 1 from customers_mf where name = p_new_customer) then
    update customers_mf set name = p_new_customer where name = p_old_customer;
    perform rename_customer_references(p_old_customer, p_new_customer);
    v_customer_renamed := true;
    v_current := p_new_customer;
  end if;

  if v_current <> p_new_customer or v_old_project <> coalesce(v_new_project, '') then
    update stock_out_expected_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project;
    get diagnostics n = row_count; n_expected := n_expected + n;

    update stock_out_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project;
    get diagnostics n = row_count; n_stock_out := n_stock_out + n;

    update qr_codes_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project;
    get diagnostics n = row_count; n_qr := n_qr + n;

    update deliveries_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project;
    get diagnostics n = row_count; n_deliveries := n_deliveries + n;
  end if;

  return jsonb_build_object(
    'customer_renamed', v_customer_renamed,
    'expected', n_expected, 'stock_out', n_stock_out, 'qr_codes', n_qr, 'deliveries', n_deliveries
  );
end $$;

drop trigger if exists stock_out_expected_mf_project_check on stock_out_expected_mf;
drop trigger if exists stock_out_mf_project_check          on stock_out_mf;
drop trigger if exists deliveries_mf_project_check         on deliveries_mf;
drop function if exists mf_check_project_customer();

alter table stock_out_expected_mf drop column if exists project_id;
alter table stock_out_mf          drop column if exists project_id;
alter table deliveries_mf         drop column if exists project_id;

drop function if exists mf_user_directory();
drop table if exists projects_mf;
drop function if exists projects_mf_before_write();
drop table if exists project_counters_mf;

commit;
