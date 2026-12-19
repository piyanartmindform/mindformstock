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
