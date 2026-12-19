-- Rollback for 20261220000000_quotations_phase2a.sql
-- SAFE ONLY while no quotation set exists. After go-live, revert the app code instead (the new tables are
-- additive; old code never reads them). Do NOT drop objects that hold real data — get owner approval first.

begin;

do $$
declare n int;
begin
  select count(*) into n from quotation_series_mf;
  if n > 0 then
    raise exception 'Rollback aborted: % quotation set(s) exist. Revert app code instead.', n;
  end if;
end $$;

drop trigger if exists projects_mf_quotation_customer_lock on projects_mf;
drop function if exists mf_lock_project_customer_quotations();
drop function if exists void_quotation(uuid, text);
drop function if exists create_quotation_revision(uuid);
drop function if exists confirm_quotation(uuid);
drop function if exists save_quotation_draft(uuid, uuid, text, jsonb, jsonb);
drop function if exists mf_quotation_snapshot(uuid);
drop function if exists mf_quotation_put_items(uuid, jsonb);
drop function if exists mf_quotation_recalc(uuid);
drop function if exists mf_require_quotation_admin();
drop view if exists project_values_mf;
drop table if exists quotation_events_mf;
drop table if exists quotation_items_mf;
drop table if exists quotations_mf;
drop table if exists quotation_series_mf;

commit;
