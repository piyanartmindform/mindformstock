-- MINDFORM Cost Mapping — Phase 3A-3: confirm the cost budget of a project.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only. Requires 20261229000000_cost_compare. Apply only after owner approval.
--
-- Rules
--   * a budget is a copy of what the admin saw when confirming: sales lines, counted costs, chosen options, warnings and totals.
--     It is never changed or deleted. A new plan is a new version, with a reason.
--   * only a complete project can be confirmed (get_project_costing decides, no second set of rules here).
--   * confirming locks nothing: costs stay editable, and the difference from the budget is shown.
--   * a cost that still uses a replaced supplier price needs its own reason.
--   * only adds: no existing table, function or row is changed, so the app version before this one keeps working.

begin;

create table if not exists project_cost_budgets_mf (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references projects_mf(id) on delete restrict,
  version      int not null check (version > 0),
  revenue      numeric(14,2) not null,          -- THB before VAT, like every number of get_project_costing
  total_cost   numeric(14,2) not null,
  profit       numeric(14,2) not null,
  snapshot     jsonb not null,                  -- mf_budget_snapshot; its costs carry project_costs_mf.id for Phase 3B
  keep_reasons jsonb not null default '{}'::jsonb, -- cost id -> why it keeps a replaced supplier price
  note         text,
  request_id   uuid not null unique,
  confirmed_by uuid not null,
  confirmed_at timestamptz not null default now(),
  unique (project_id, version)
);
alter table project_cost_budgets_mf enable row level security;
drop policy if exists mf_m1_restrict on project_cost_budgets_mf;
drop policy if exists project_cost_budgets_mf_admin_read on project_cost_budgets_mf;
create policy mf_m1_restrict on project_cost_budgets_mf as restrictive for all to authenticated using (mf_is_authorized()) with check (mf_is_authorized());
create policy project_cost_budgets_mf_admin_read on project_cost_budgets_mf for select to authenticated using (is_admin_mf(auth.uid()));
revoke all on project_cost_budgets_mf from public, anon, authenticated;
grant select on project_cost_budgets_mf to authenticated;

-- also for the service role, which row level security doesn't stop
create or replace function mf_budget_frozen() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception 'งบต้นทุนที่ยืนยันแล้วแก้ไขหรือลบไม่ได้ ให้ยืนยันงบฉบับใหม่' using errcode = 'P0001';
end $$;
drop trigger if exists project_cost_budgets_mf_frozen on project_cost_budgets_mf;
create trigger project_cost_budgets_mf_frozen before update or delete or truncate on project_cost_budgets_mf
  for each statement execute function mf_budget_frozen();

-- What a budget keeps, from one result of get_project_costing: only counted costs, and nothing that changes by itself
-- (today's reference cost of a product, traces of earlier checks).
create or replace function mf_budget_snapshot(c jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'revenue', c->'revenue', 'total_cost', c->'total_cost', 'central_cost', c->'central_cost', 'profit', c->'profit', 'profit_pct', c->'profit_pct',
    'sets', c->'sets', 'warnings', c->'warnings',
    'lines', coalesce((select jsonb_agg(l - array['cost_changed', 'undecided', 'old_quantity', 'old_line_total'] order by n)
                         from jsonb_array_elements(c->'lines') with ordinality x(l, n)), '[]'::jsonb),
    'costs', coalesce((select jsonb_agg(k - 'product_cost_now' order by n)
                         from jsonb_array_elements(c->'costs') with ordinality x(k, n) where (k->>'counted')::boolean), '[]'::jsonb))
$$;

-- a -> b, per sales line and per cost. The amounts of 'costs' add up to the change of total_cost, those of 'lines' to the change of revenue.
create or replace function mf_budget_diff(a jsonb, b jsonb) returns jsonb
language sql immutable set search_path = public as $$
  with l as (
    select o.x as o, w.x as w, coalesce(w.n, o.n) as n
      from (select x, n from jsonb_array_elements(a->'lines') with ordinality t(x, n)) o
      full join (select x, n from jsonb_array_elements(b->'lines') with ordinality t(x, n)) w on w.x->>'line_id' = o.x->>'line_id'),
  k as (
    select o.x as o, w.x as w, coalesce(w.n, o.n) as n,
           (select jsonb_object_agg(s->>'line_id', s->'amount_thb') from jsonb_array_elements(o.x->'shares') s) as os,
           (select jsonb_object_agg(s->>'line_id', s->'amount_thb') from jsonb_array_elements(w.x->'shares') s) as ws
      from (select x, n from jsonb_array_elements(a->'costs') with ordinality t(x, n)) o
      full join (select x, n from jsonb_array_elements(b->'costs') with ordinality t(x, n)) w on w.x->>'id' = o.x->>'id'),
  dl as (
    select coalesce(jsonb_agg(jsonb_build_object(
             'line_id', coalesce(w, o)->'line_id', 'kind', case when o is null then 'added' when w is null then 'removed' else 'changed' end,
             'item_code', coalesce(w, o)->'item_code', 'description', coalesce(w, o)->'description', 'unit', coalesce(w, o)->'unit',
             'old_quantity', o->'quantity', 'new_quantity', w->'quantity', 'old_amount', o->'revenue', 'new_amount', w->'revenue') order by n, w is null), '[]'::jsonb) as r
      from l where o is null or w is null
        or (o->'item_code', o->'description', o->'unit', o->'quantity', o->'revenue') is distinct from (w->'item_code', w->'description', w->'unit', w->'quantity', w->'revenue')),
  dk as (
    select coalesce(jsonb_agg(jsonb_build_object(
             'cost_id', coalesce(w, o)->'id', 'kind', case when o is null then 'added' when w is null then 'removed' else 'changed' end,
             'source_type', coalesce(w, o)->'source_type', 'description', coalesce(w, o)->'description', 'unit', coalesce(w, o)->'unit',
             'supplier_name', coalesce(w, o)->'supplier_name', 'old_doc_no', o->'supplier_doc_no', 'new_doc_no', w->'supplier_doc_no',
             'old_quantity', o->'quantity', 'new_quantity', w->'quantity', 'old_amount', o->'amount_thb', 'new_amount', w->'amount_thb',
             'moved', o is not null and w is not null and os is distinct from ws and o->'amount_thb' = w->'amount_thb') order by n, w is null), '[]'::jsonb) as r
      from k where o is null or w is null or os is distinct from ws
        or (o->'description', o->'unit', o->'quantity', o->'unit_cost', o->'currency', o->'fx_rate', o->'price_vat', o->'vat_rate', o->'amount_thb', o->'supplier_quote_item_id')
           is distinct from (w->'description', w->'unit', w->'quantity', w->'unit_cost', w->'currency', w->'fx_rate', w->'price_vat', w->'vat_rate', w->'amount_thb', w->'supplier_quote_item_id'))
  select jsonb_build_object(
    'changed', dl.r <> '[]'::jsonb or dk.r <> '[]'::jsonb, 'lines', dl.r, 'costs', dk.r,
    'old_revenue', a->'revenue', 'new_revenue', b->'revenue', 'old_total_cost', a->'total_cost', 'new_total_cost', b->'total_cost',
    'old_profit', a->'profit', 'new_profit', b->'profit')
    from dl, dk
$$;

-- What would be confirmed now, its token, and how it differs from the latest budget
create or replace function get_budget_preview(p_project_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  c jsonb;
  s jsonb;
  b project_cost_budgets_mf%rowtype;
begin
  perform mf_require_quotation_admin();
  c := get_project_costing(p_project_id);
  s := mf_budget_snapshot(c);
  select * into b from project_cost_budgets_mf where project_id = p_project_id order by version desc limit 1;
  return jsonb_build_object('snapshot', s, 'token', md5(s::text), 'is_complete', c->'is_complete',
    'latest', case when b.id is not null then to_jsonb(b) - array['snapshot', 'request_id', 'keep_reasons'] end,
    'diff', case when b.id is not null then mf_budget_diff(b.snapshot, s) end);
end $$;

-- One budget as it was confirmed, and the difference to today
create or replace function get_project_budget(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  c jsonb;
  b project_cost_budgets_mf%rowtype;
begin
  perform mf_require_quotation_admin();
  select * into b from project_cost_budgets_mf where id = p_id;
  if b.id is null then
    return null;
  end if;
  c := get_project_costing(b.project_id);
  return jsonb_build_object('budget', to_jsonb(b) - 'request_id', 'is_complete', c->'is_complete', 'diff', mf_budget_diff(b.snapshot, mf_budget_snapshot(c)));
end $$;

create or replace function confirm_project_budget(p_project_id uuid, p_token text, p_note text, p_keep_reasons jsonb, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status text;
  c jsonb;
  s jsonb;
  old project_cost_budgets_mf%rowtype;
  b project_cost_budgets_mf%rowtype;
  w jsonb;
  v_reason text;
  v_keep jsonb := '{}'::jsonb;
  v_ask boolean;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform mf_require_quotation_admin();
  if p_token is null or p_request_id is null then
    raise exception 'ข้อมูลไม่ครบ' using errcode = 'P0001';
  end if;
  select status into v_status from projects_mf where id = p_project_id for no key update; -- the lock every cost change takes
  if v_status is null then
    raise exception 'ไม่พบโปรเจกต์' using errcode = 'P0001';
  end if;
  select * into b from project_cost_budgets_mf where request_id = p_request_id;
  if b.id is not null then -- the same click sent again
    if b.project_id <> p_project_id then
      raise exception 'ข้อมูลไม่ถูกต้อง' using errcode = 'P0001';
    end if;
    return jsonb_build_object('id', b.id, 'version', b.version, 'repeated', true);
  end if;
  if v_status = 'cancelled' then
    raise exception 'โปรเจกต์นี้ยกเลิกแล้ว ยืนยันงบต้นทุนไม่ได้' using errcode = 'P0001';
  end if;
  -- ONE call: get_project_costing is STABLE, so everything in it is read from one point in time. A quotation confirmed at the same
  -- moment (which doesn't take the project lock) is either in the whole copy or in none of it. Checked and stored is this same copy.
  select get_project_costing(p_project_id) into c;
  s := mf_budget_snapshot(c);
  if md5(s::text) is distinct from p_token then
    raise exception 'ข้อมูลเปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดข้อมูลล่าสุดแล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  if not (c->>'is_complete')::boolean then
    raise exception 'ต้นทุนยังไม่ครบ จึงยังยืนยันงบไม่ได้' using errcode = 'P0001';
  end if;
  select * into old from project_cost_budgets_mf where project_id = p_project_id order by version desc limit 1;
  if old.id is not null and not (mf_budget_diff(old.snapshot, s)->>'changed')::boolean then
    raise exception 'ต้นทุนยังตรงกับงบฉบับ % ไม่ต้องยืนยันใหม่', old.version using errcode = 'P0001';
  end if;
  for w in select x from jsonb_array_elements(s->'warnings') x where x->>'code' = 'superseded_price' loop
    v_reason := nullif(btrim(coalesce(p_keep_reasons->>(w->>'cost_id'), '')), '');
    if v_reason is null then
      raise exception 'กรุณาระบุเหตุผลที่ยังใช้ราคาเดิมของ %', w->>'detail' using errcode = 'P0001';
    end if;
    v_keep := v_keep || jsonb_build_object(w->>'cost_id', left(v_reason, 500));
  end loop;
  v_ask := exists (select 1 from jsonb_array_elements(s->'warnings') x where x->>'code' <> 'superseded_price');
  if v_note is null and (v_ask or old.id is not null or (s->>'profit')::numeric < 0) then
    raise exception '%', case when old.id is not null then 'กรุณาระบุเหตุผลที่ยืนยันงบฉบับใหม่' else 'กรุณาเขียนหมายเหตุ เพราะยังมีเรื่องที่ต้องรับทราบ' end using errcode = 'P0001';
  end if;
  insert into project_cost_budgets_mf (project_id, version, revenue, total_cost, profit, snapshot, keep_reasons, note, request_id, confirmed_by)
  values (p_project_id, coalesce(old.version, 0) + 1, (s->>'revenue')::numeric, (s->>'total_cost')::numeric, (s->>'profit')::numeric, s, v_keep, left(v_note, 1000), p_request_id, auth.uid())
  returning * into b;
  return jsonb_build_object('id', b.id, 'version', b.version, 'repeated', false);
end $$;

do $$
declare f text;
begin
  foreach f in array array['mf_budget_frozen()', 'mf_budget_snapshot(jsonb)', 'mf_budget_diff(jsonb, jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['get_budget_preview(uuid)', 'get_project_budget(uuid)', 'confirm_project_budget(uuid, text, text, jsonb, uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;
