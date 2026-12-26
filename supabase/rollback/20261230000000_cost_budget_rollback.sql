-- Rollback for 20261230000000_cost_budget.sql
-- SAFE ONLY while no budget was confirmed (else it aborts: revert the app instead and keep the table).

begin;

lock table project_cost_budgets_mf in access exclusive mode;

do $$
declare n int;
begin
  select count(*) into n from project_cost_budgets_mf;
  if n > 0 then
    raise exception 'Rollback aborted: % confirmed budget(s) exist. Revert app code instead.', n;
  end if;
end $$;

drop function confirm_project_budget(uuid, text, text, jsonb, uuid);
drop function get_project_budget(uuid);
drop function get_budget_preview(uuid);
drop table project_cost_budgets_mf;
drop function mf_budget_diff(jsonb, jsonb);
drop function mf_budget_fields(jsonb, jsonb, text[]);
drop function mf_budget_snapshot(jsonb);
drop function mf_budget_frozen();

commit;
