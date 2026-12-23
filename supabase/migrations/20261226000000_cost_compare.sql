-- MINDFORM Cost Mapping — Phase 3A-2: price comparison, supplier price replacement, effect of a sales revision.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only. Requires 20261225000000_cost_mapping. Apply only after owner approval.
--
-- Rules
--   * a comparison set holds costs that are alternatives (option 1, 2, ...). Only the chosen option is counted; a set without
--     a choice counts nothing and keeps the project "not complete". The system never chooses.
--   * a newer supplier quote REPLACES the old one in one step, after the admin checked which new line each cost moves to.
--     A cost without a new line keeps the old price and is flagged. The old quote stays as history ('superseded').
--   * existing rows are not changed. No function signature changes, so the app version before this one keeps working.

begin;

-- ---------------------------------------------------------------------------
-- 1) Comparison sets
-- ---------------------------------------------------------------------------
create table if not exists project_cost_sets_mf (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references projects_mf(id) on delete restrict,
  name          text not null check (btrim(name) <> ''),
  chosen_option int check (chosen_option between 1 and 9),   -- null = not decided yet
  created_by    uuid,
  created_at    timestamptz not null default now(),
  updated_by    uuid,
  updated_at    timestamptz not null default now(),
  closed_at     timestamptz                                   -- no costs left in it
);
create index if not exists project_cost_sets_mf_project_idx on project_cost_sets_mf (project_id) where closed_at is null;
alter table project_cost_sets_mf enable row level security;
drop policy if exists mf_m1_restrict on project_cost_sets_mf;
drop policy if exists project_cost_sets_mf_admin_read on project_cost_sets_mf;
create policy mf_m1_restrict on project_cost_sets_mf as restrictive for all to authenticated using (mf_is_authorized()) with check (mf_is_authorized());
create policy project_cost_sets_mf_admin_read on project_cost_sets_mf for select to authenticated using (is_admin_mf(auth.uid()));
revoke all on project_cost_sets_mf from public, anon, authenticated;
grant select on project_cost_sets_mf to authenticated;

alter table project_costs_mf add column if not exists compare_set_id uuid references project_cost_sets_mf(id) on delete restrict;
alter table project_costs_mf add column if not exists option_no int;
alter table project_costs_mf drop constraint if exists project_costs_mf_option_ck;
alter table project_costs_mf add constraint project_costs_mf_option_ck check (
  (compare_set_id is null) = (option_no is null) and (option_no is null or option_no between 1 and 9));
create index if not exists project_costs_mf_set_idx on project_costs_mf (compare_set_id) where compare_set_id is not null;

alter table project_cost_events_mf add column if not exists set_id uuid references project_cost_sets_mf(id) on delete restrict;
alter table project_cost_events_mf drop constraint if exists project_cost_events_mf_action_check;
alter table project_cost_events_mf add constraint project_cost_events_mf_action_check check (action in ('added', 'edited', 'removed',
  'line_completed', 'line_reopened', 'central_changed', 'central_confirmed', 'set_saved', 'option_chosen'));

-- ---------------------------------------------------------------------------
-- 2) Supplier price replacement
-- ---------------------------------------------------------------------------
alter table supplier_quotes_mf add column if not exists supersedes_id uuid references supplier_quotes_mf(id) on delete restrict;
alter table supplier_quotes_mf drop constraint if exists supplier_quotes_mf_status_check;
alter table supplier_quotes_mf add constraint supplier_quotes_mf_status_check check (status in ('draft', 'recorded', 'superseded', 'void'));
alter table supplier_quote_events_mf drop constraint if exists supplier_quote_events_mf_action_check;
alter table supplier_quote_events_mf add constraint supplier_quote_events_mf_action_check check (action in ('imported', 'recorded', 'voided', 'superseded'));
-- A new version often keeps the supplier's number, so the draft of a replacement is let through; the number is unique again
-- the moment it takes over (the old one becomes 'superseded' in the same step). At most one live replacement per quote.
drop index if exists supplier_quotes_mf_doc_no_uq;
create unique index supplier_quotes_mf_doc_no_uq
  on supplier_quotes_mf (project_id, lower(btrim(supplier_name)), lower(btrim(doc_no)))
  where doc_no is not null and status not in ('void', 'superseded') and not (status = 'draft' and supersedes_id is not null);
create unique index if not exists supplier_quotes_mf_one_replacement on supplier_quotes_mf (supersedes_id)
  where supersedes_id is not null and status <> 'void';

-- ---------------------------------------------------------------------------
-- 3) Internal helpers
-- ---------------------------------------------------------------------------

-- the costs that are in the totals: everything not removed, except options that aren't chosen
create or replace function mf_counted_costs(p_project uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select c.id from project_costs_mf c left join project_cost_sets_mf s on s.id = c.compare_set_id
   where c.project_id = p_project and c.removed_at is null and (c.compare_set_id is null or c.option_no = s.chosen_option)
$$;

-- does a change of this cost affect something a person confirmed? (counted, or part of a choice still to be made)
create or replace function mf_cost_matters(p_cost uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select c.compare_set_id is null or s.chosen_option is null or c.option_no = s.chosen_option
    from project_costs_mf c left join project_cost_sets_mf s on s.id = c.compare_set_id where c.id = p_cost
$$;

create or replace function mf_cost_option(p text) returns int
language plpgsql immutable set search_path = public as $$
begin
  if coalesce(p, '') !~ '^[1-9]$' then
    raise exception 'ทางเลือกต้องเป็นเลข 1–9' using errcode = 'P0001';
  end if;
  return p::int;
end $$;

create or replace function mf_cost_revision(p_project uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(max(id), 0) from project_cost_events_mf where project_id = p_project and (cost_id is not null or set_id is not null)
$$;

create or replace function mf_cost_changed(p_project uuid, p_cost uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  with k as (
    update project_cost_checks_mf set cost_changed_at = now()
     where is_complete and cost_changed_at is null
       and line_id in (select line_id from project_cost_shares_mf where cost_id = p_cost)
    returning line_id)
  insert into project_cost_events_mf (project_id, line_id, action, actor, detail)
  select p_project, line_id, 'line_reopened', auth.uid(), jsonb_build_object('cost_id', p_cost) from k;
  if (select share_method from project_costs_mf where id = p_cost) = 'central' and not mf_central_pending(p_project) then
    insert into project_cost_events_mf (project_id, action, actor, detail)
    values (p_project, 'central_changed', auth.uid(), jsonb_build_object('cost_id', p_cost));
  end if;
end $$;

-- the same, but an option that isn't the chosen one is in no total, so nothing confirmed depends on it
create or replace function mf_cost_touched(p_project uuid, p_cost uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if mf_cost_matters(p_cost) then
    perform mf_cost_changed(p_project, p_cost);
  end if;
end $$;

-- after a cost left a set: close an empty set; if the chosen option has no cost left, the choice is open again (never a silent 0)
create or replace function mf_cost_set_settle(p_set uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  s project_cost_sets_mf%rowtype;
  v_cost uuid;
begin
  select * into s from project_cost_sets_mf where id = p_set;
  if not exists (select 1 from project_costs_mf where compare_set_id = p_set and removed_at is null) then
    update project_cost_sets_mf set closed_at = now(), updated_at = now(), updated_by = auth.uid() where id = p_set;
  elsif s.chosen_option is not null
    and not exists (select 1 from project_costs_mf where compare_set_id = p_set and removed_at is null and option_no = s.chosen_option) then
    update project_cost_sets_mf set chosen_option = null, updated_at = now(), updated_by = auth.uid() where id = p_set;
    for v_cost in select id from project_costs_mf where compare_set_id = p_set and removed_at is null loop
      perform mf_cost_touched(s.project_id, v_cost);
    end loop;
    insert into project_cost_events_mf (project_id, set_id, action, actor, detail)
    values (s.project_id, p_set, 'option_chosen', auth.uid(), jsonb_build_object('from', s.chosen_option, 'to', null, 'reason', 'chosen option has no cost left'));
  end if;
end $$;

create or replace function mf_put_project_cost(p_project uuid, p_id uuid, c jsonb, p_request uuid, p_seq int) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  old project_costs_mf%rowtype;
  n project_costs_mf%rowtype;
  si record;
  pr record;
  v_line_net numeric;
begin
  if p_id is not null then
    select * into old from project_costs_mf where id = p_id;
    n := old;
  else
    n.source_type := c->>'source_type';
    n.supplier_quote_item_id := nullif(c->>'supplier_quote_item_id', '')::uuid;
    n.product_id := nullif(c->>'product_id', '')::uuid;
  end if;
  if n.source_type is null or n.source_type not in ('supplier', 'stock', 'labour', 'transport', 'other') then
    raise exception 'แหล่งต้นทุนไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  n.note := nullif(btrim(coalesce(c->>'note', '')), '');
  n.quantity := mf_cost_number(c->>'quantity', 'จำนวน', 3);
  if n.quantity <= 0 then
    raise exception 'จำนวนต้องมากกว่า 0' using errcode = 'P0001';
  end if;
  n.currency := 'THB'; n.fx_rate := 1; n.fx_date := null; n.ref_unit_cost := null;
  n.confirmed_by := null; n.confirmed_at := null;
  if n.source_type in ('supplier', 'stock') then
    if coalesce(c->>'confirmed', '') <> 'true' then
      raise exception '%', case when n.source_type = 'supplier' then 'ต้องยืนยันว่าตรวจการจับคู่รายการ Supplier แล้ว'
                                else 'ต้องยืนยันราคาทุนที่ใช้ รวมถึง VAT และค่านำเข้า' end using errcode = 'P0001';
    end if;
    n.confirmed_by := auth.uid(); n.confirmed_at := now();
    n.import_cost := c->>'import_cost';
    if n.import_cost is null or n.import_cost not in ('included', 'separate', 'missing', 'na') then
      raise exception 'ต้องระบุว่าราคานี้รวมค่านำเข้าแล้วหรือไม่' using errcode = 'P0001';
    end if;
  else
    n.import_cost := 'na';
  end if;

  if n.source_type = 'supplier' then
    -- FOR SHARE: a cancel of this supplier price waits for us, and we wait for one already running
    select i.*, q.status, q.project_id, q.currency, q.vat_mode, q.vat_rate into si
      from supplier_quote_items_mf i join supplier_quotes_mf q on q.id = i.supplier_quote_id
     where i.id = n.supplier_quote_item_id for share of q;
    if si.id is null or si.project_id <> p_project then
      raise exception 'รายการ Supplier นี้ไม่ได้อยู่ในโปรเจกต์นี้' using errcode = 'P0001';
    end if;
    -- a cost left on a replaced price can still be edited (moved, quantity); a replaced price is never newly used
    if si.status <> 'recorded' and not (p_id is not null and si.status = 'superseded') then
      raise exception 'ใช้ได้เฉพาะราคา Supplier ที่ตรวจและบันทึกแล้ว' using errcode = 'P0001';
    end if;
    if exists (select 1 from project_costs_mf x where x.supplier_quote_item_id = si.id and x.removed_at is null and x.id is distinct from p_id) then
      raise exception 'รายการ Supplier "%" ถูกใช้เป็นต้นทุนแล้ว ใช้ซ้ำไม่ได้', left(si.description, 80) using errcode = 'P0001',
        hint = 'ถ้าใช้กับหลายรายการขาย ให้แก้ต้นทุนเดิมแล้วเลือกรายการขายเพิ่ม';
    end if;
    if n.quantity > si.quantity then
      raise exception 'จำนวนที่ใช้ (%) มากกว่าจำนวนในใบ Supplier (%)', n.quantity, si.quantity using errcode = 'P0001';
    end if;
    n.description := si.description; n.unit := si.unit; n.unit_cost := si.unit_price;
    n.price_vat := case si.vat_mode when 'exclusive' then 'excluded' when 'inclusive' then 'included' else 'none' end;
    n.vat_rate := case si.vat_mode when 'none' then 0 else si.vat_rate end;
    v_line_net := mf_supplier_item_net(si.id);
    n.amount := round(v_line_net * n.quantity / si.quantity, 2);
    n.currency := si.currency;
    if n.currency <> 'THB' then
      n.fx_rate := mf_cost_number(c->>'fx_rate', 'อัตราแลกเปลี่ยน ' || n.currency, 6);
      if n.fx_rate <= 0 then
        raise exception 'อัตราแลกเปลี่ยนต้องมากกว่า 0' using errcode = 'P0001';
      end if;
      if coalesce(c->>'fx_date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
        raise exception 'ต้องระบุวันที่ของอัตราแลกเปลี่ยน' using errcode = 'P0001';
      end if;
      n.fx_date := (c->>'fx_date')::date;
    end if;
  else
    if n.source_type = 'stock' then
      select p.id, p.name, p.cost_thb into pr from products_mf p where p.id = n.product_id;
      if pr.id is null then
        raise exception 'ไม่พบสินค้า' using errcode = 'P0001';
      end if;
      if n.quantity <> trunc(n.quantity) then
        raise exception 'จำนวนสินค้าจากสต็อกต้องเป็นจำนวนเต็ม' using errcode = 'P0001';
      end if;
      n.ref_unit_cost := pr.cost_thb; -- reference only: the cost used is the one typed and confirmed
    end if;
    n.description := btrim(coalesce(c->>'description', ''));
    if n.description = '' then
      raise exception 'ต้องระบุรายละเอียดต้นทุน' using errcode = 'P0001';
    end if;
    n.unit := nullif(btrim(coalesce(c->>'unit', '')), '');
    n.unit_cost := mf_cost_number(c->>'unit_cost', 'ต้นทุนต่อหน่วย', 2);
    n.price_vat := c->>'price_vat';
    if n.price_vat is null or n.price_vat not in ('excluded', 'included', 'none') then
      raise exception 'ต้องระบุว่าราคานี้รวม VAT หรือไม่' using errcode = 'P0001';
    end if;
    n.vat_rate := case when n.price_vat = 'none' then 0 else mf_cost_number(c->>'vat_rate', 'อัตรา VAT', 2) end;
    if n.vat_rate > 100 then
      raise exception 'อัตรา VAT ต้องไม่เกิน 100' using errcode = 'P0001';
    end if;
    if n.quantity * n.unit_cost > 99999999999 then
      raise exception 'มูลค่าต้นทุนสูงเกินไป ตรวจจำนวนและราคา' using errcode = 'P0001';
    end if;
    n.amount := round(n.quantity * n.unit_cost, 2);
    if n.price_vat = 'included' then
      n.amount := round(n.amount * 100 / (100 + n.vat_rate), 2);
    end if;
  end if;
  if n.amount * n.fx_rate > 99999999999 then
    raise exception 'มูลค่าต้นทุนสูงเกินไป ตรวจจำนวน ราคา และอัตราแลกเปลี่ยน' using errcode = 'P0001';
  end if;
  n.amount_thb := round(n.amount * n.fx_rate, 2);

  if p_id is null then
    insert into project_costs_mf (project_id, source_type, supplier_quote_item_id, product_id, description, quantity, unit, unit_cost,
                                  price_vat, vat_rate, import_cost, ref_unit_cost, currency, fx_rate, fx_date, amount, amount_thb, note,
                                  request_id, request_seq, confirmed_by, confirmed_at, created_by, updated_by)
    values (p_project, n.source_type, n.supplier_quote_item_id, n.product_id, n.description, n.quantity, n.unit, n.unit_cost,
            n.price_vat, n.vat_rate, n.import_cost, n.ref_unit_cost, n.currency, n.fx_rate, n.fx_date, n.amount, n.amount_thb, n.note,
            p_request, p_seq, n.confirmed_by, n.confirmed_at, auth.uid(), auth.uid())
    returning id into n.id;
  else
    update project_costs_mf
       set description = n.description, quantity = n.quantity, unit = n.unit, unit_cost = n.unit_cost, price_vat = n.price_vat,
           vat_rate = n.vat_rate, import_cost = n.import_cost, ref_unit_cost = n.ref_unit_cost, currency = n.currency,
           fx_rate = n.fx_rate, fx_date = n.fx_date, amount = n.amount, amount_thb = n.amount_thb, note = n.note,
           confirmed_by = n.confirmed_by, confirmed_at = n.confirmed_at,
           version = version + 1, updated_by = auth.uid(), updated_at = now()
     where id = p_id;
  end if;
  return n.id;
end $$;

-- ---------------------------------------------------------------------------
-- 4) Existing client functions, extended
-- ---------------------------------------------------------------------------
-- p_cost_revision: the state of the project's costs on the admin's screen; add, edit and remove are refused when it is
-- outdated. Optional, so the Phase 3A-1 app keeps working (it sends none). The signatures change, hence the drops.
drop function if exists save_project_costs(uuid, jsonb, text, jsonb, uuid);
drop function if exists update_project_cost(uuid, int, jsonb, text, jsonb);
drop function if exists remove_project_cost(uuid, text);

create or replace function save_project_costs(p_project_id uuid, p_costs jsonb, p_method text, p_shares jsonb, p_request_id uuid, p_cost_revision bigint default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[];
  v_id uuid;
  v_set uuid;
  v_option int;
  r record;
begin
  perform mf_require_quotation_admin();
  if p_request_id is null then
    raise exception 'ไม่มีรหัสคำขอ กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  perform 1 from projects_mf where id = p_project_id for no key update; -- one cost change at a time per project
  if not found then
    raise exception 'ไม่พบโปรเจกต์' using errcode = 'P0001';
  end if;
  select array_agg(id order by request_seq) into v_ids from project_costs_mf where request_id = p_request_id and project_id = p_project_id;
  if v_ids is not null then
    return jsonb_build_object('ids', to_jsonb(v_ids), 'repeated', true);
  end if;
  -- after the repeated-request answer: a retry of a save that did go through is not a stale screen
  if p_cost_revision <> mf_cost_revision(p_project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  if p_costs is null or jsonb_typeof(p_costs) <> 'array' or jsonb_array_length(p_costs) not between 1 and 200 then
    raise exception 'ต้องเลือกต้นทุนอย่างน้อย 1 รายการ (ไม่เกิน 200)' using errcode = 'P0001';
  end if;
  for r in select e, ord from jsonb_array_elements(p_costs) with ordinality as o(e, ord) loop
    v_id := mf_put_project_cost(p_project_id, null, r.e, p_request_id, r.ord::int);
    perform mf_put_cost_shares(p_project_id, v_id, p_method, p_shares);
    if nullif(r.e->>'compare_set_id', '') is not null then -- an option of a price comparison
      if p_cost_revision is null then
        raise exception 'หน้านี้เป็นรุ่นเก่า กรุณาโหลดหน้าใหม่ก่อนเพิ่มราคาในชุดเทียบ' using errcode = 'P0001';
      end if;
      select id into v_set from project_cost_sets_mf where id = (r.e->>'compare_set_id')::uuid and project_id = p_project_id and closed_at is null;
      if v_set is null then
        raise exception 'ไม่พบชุดเทียบราคานี้ หรือถูกปิดไปแล้ว กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
      end if;
      v_option := mf_cost_option(r.e->>'option_no');
      update project_costs_mf set compare_set_id = v_set, option_no = v_option where id = v_id;
    end if;
    perform mf_cost_touched(p_project_id, v_id);
    insert into project_cost_events_mf (project_id, cost_id, action, actor, detail)
    values (p_project_id, v_id, 'added', auth.uid(), jsonb_build_object('after', mf_project_cost_snapshot(v_id)));
    v_ids := v_ids || v_id;
  end loop;
  return jsonb_build_object('ids', to_jsonb(v_ids), 'repeated', false);
end $$;

create or replace function update_project_cost(p_id uuid, p_version int, p_cost jsonb, p_method text, p_shares jsonb, p_cost_revision bigint default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c project_costs_mf%rowtype;
  v_before jsonb;
begin
  perform mf_require_quotation_admin();
  select * into c from project_costs_mf where id = p_id;
  if c.id is null then
    raise exception 'ไม่พบต้นทุนนี้' using errcode = 'P0001';
  end if;
  perform 1 from projects_mf where id = c.project_id for no key update;
  select * into c from project_costs_mf where id = p_id; -- read again after the lock
  if c.removed_at is not null then
    raise exception 'ต้นทุนนี้ถูกนำออกแล้ว' using errcode = 'P0001';
  end if;
  if c.version is distinct from p_version then
    raise exception 'ต้นทุนนี้ถูกแก้ไขไปแล้วระหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่ก่อนแก้' using errcode = 'P0001';
  end if;
  if p_cost_revision <> mf_cost_revision(c.project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  -- a screen from before Phase 3A-2 can't know that this cost is in a comparison: joining one, or a new choice, keeps its version
  if p_cost_revision is null and c.compare_set_id is not null then
    raise exception 'หน้านี้เป็นรุ่นเก่า กรุณาโหลดหน้าใหม่แล้วตรวจต้นทุนนี้อีกครั้ง' using errcode = 'P0001';
  end if;
  v_before := mf_project_cost_snapshot(p_id);
  perform mf_cost_touched(c.project_id, p_id); -- where it was
  perform mf_put_project_cost(c.project_id, p_id, p_cost, null, null);
  perform mf_put_cost_shares(c.project_id, p_id, p_method, p_shares);
  perform mf_cost_touched(c.project_id, p_id); -- where it is now
  insert into project_cost_events_mf (project_id, cost_id, action, actor, detail)
  values (c.project_id, p_id, 'edited', auth.uid(), jsonb_build_object('before', v_before, 'after', mf_project_cost_snapshot(p_id)));
  return jsonb_build_object('id', p_id, 'version', c.version + 1);
end $$;

create or replace function remove_project_cost(p_id uuid, p_reason text, p_cost_revision bigint default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c project_costs_mf%rowtype;
begin
  perform mf_require_quotation_admin();
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'ต้องระบุเหตุผลที่นำต้นทุนออก' using errcode = 'P0001';
  end if;
  select * into c from project_costs_mf where id = p_id;
  if c.id is null then
    raise exception 'ไม่พบต้นทุนนี้' using errcode = 'P0001';
  end if;
  perform 1 from projects_mf where id = c.project_id for no key update;
  select * into c from project_costs_mf where id = p_id; -- read again after the lock
  if c.removed_at is null and p_cost_revision <> mf_cost_revision(c.project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  -- a screen from before Phase 3A-2 can't know that this cost is in a comparison or already has a newer supplier price
  if p_cost_revision is null and (c.compare_set_id is not null
     or exists (select 1 from project_cost_events_mf where cost_id = p_id and detail ? 'replaced_by_quote')) then
    raise exception 'หน้านี้เป็นรุ่นเก่า กรุณาโหลดหน้าใหม่แล้วตรวจต้นทุนนี้อีกครั้ง' using errcode = 'P0001';
  end if;
  update project_costs_mf set removed_at = now(), removed_by = auth.uid(), removed_reason = btrim(p_reason),
                              version = version + 1, updated_by = auth.uid(), updated_at = now()
   where id = p_id and removed_at is null;
  if not found then
    raise exception 'ต้นทุนนี้ถูกนำออกแล้ว' using errcode = 'P0001';
  end if;
  perform mf_cost_touched(c.project_id, p_id);
  insert into project_cost_events_mf (project_id, cost_id, action, actor, detail)
  values (c.project_id, p_id, 'removed', auth.uid(), jsonb_build_object('reason', btrim(p_reason), 'amount_thb', c.amount_thb));
  if c.compare_set_id is not null then
    perform mf_cost_set_settle(c.compare_set_id);
  end if;
  return jsonb_build_object('id', p_id);
end $$;

create or replace function set_cost_line_check(p_project_id uuid, p_line_id uuid, p_quotation_id uuid, p_cost_revision bigint, p_complete boolean, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_has_cost boolean;
begin
  perform mf_require_quotation_admin();
  if p_complete is null then
    raise exception 'ข้อมูลไม่ครบ' using errcode = 'P0001';
  end if;
  perform 1 from projects_mf where id = p_project_id for no key update;
  select * into s from mf_project_sales_lines(p_project_id) x where x.line_id = p_line_id;
  if s.line_id is null or s.quotation_id is distinct from p_quotation_id then
    raise exception 'ใบเสนอราคาที่ยืนยันเปลี่ยนไปแล้ว กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  if p_complete and p_cost_revision is distinct from mf_cost_revision(p_project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  if p_complete and exists (select 1 from project_cost_shares_mf h join project_costs_mf c on c.id = h.cost_id
                              join project_cost_sets_mf t on t.id = c.compare_set_id
                             where h.line_id = p_line_id and c.removed_at is null and t.chosen_option is null) then
    raise exception 'รายการนี้มีชุดเทียบราคาที่ยังไม่ได้เลือก ให้เลือกราคาก่อน' using errcode = 'P0001';
  end if;
  v_has_cost := exists (select 1 from project_cost_shares_mf h join project_costs_mf c on c.id = h.cost_id
                         where h.line_id = p_line_id and c.id in (select mf_counted_costs(p_project_id)));
  if p_complete and not v_has_cost and v_reason is null then
    raise exception 'รายการนี้ยังไม่มีต้นทุน ต้องระบุเหตุผลก่อนทำเครื่องหมายว่าครบ' using errcode = 'P0001';
  end if;
  insert into project_cost_checks_mf as k (line_id, is_complete, no_cost_reason, item_code, description, unit, quantity, line_total, checked_by, checked_at)
  values (p_line_id, p_complete, case when p_complete and not v_has_cost then v_reason end, s.item_code, s.description, s.unit, s.quantity, s.line_total, auth.uid(), now())
  on conflict (line_id) do update
    set is_complete = excluded.is_complete, no_cost_reason = excluded.no_cost_reason, item_code = excluded.item_code,
        description = excluded.description, unit = excluded.unit, quantity = excluded.quantity, line_total = excluded.line_total,
        checked_by = excluded.checked_by, checked_at = excluded.checked_at, cost_changed_at = null;
  insert into project_cost_events_mf (project_id, line_id, action, actor, detail)
  values (p_project_id, p_line_id, case when p_complete then 'line_completed' else 'line_reopened' end, auth.uid(),
          jsonb_strip_nulls(jsonb_build_object('quotation_id', s.quotation_id, 'description', s.description, 'quantity', s.quantity,
                                               'line_total', s.line_total, 'reason', v_reason)));
  return jsonb_build_object('line_id', p_line_id, 'is_complete', p_complete);
end $$;

create or replace function confirm_central_costs(p_project_id uuid, p_cost_revision bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform mf_require_quotation_admin();
  perform 1 from projects_mf where id = p_project_id for no key update;
  if p_cost_revision is distinct from mf_cost_revision(p_project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  if exists (select 1 from project_costs_mf c join project_cost_sets_mf t on t.id = c.compare_set_id
              where c.project_id = p_project_id and c.removed_at is null and c.share_method = 'central' and t.chosen_option is null) then
    raise exception 'ส่วนกลางมีชุดเทียบราคาที่ยังไม่ได้เลือก ให้เลือกราคาก่อน' using errcode = 'P0001';
  end if;
  if mf_central_pending(p_project_id) then
    insert into project_cost_events_mf (project_id, action, actor, detail)
    values (p_project_id, 'central_confirmed', auth.uid(), jsonb_build_object('amount_thb',
      (select coalesce(sum(amount_thb), 0) from project_costs_mf where id in (select mf_counted_costs(p_project_id)) and share_method = 'central')));
  end if;
  return jsonb_build_object('project_id', p_project_id);
end $$;

create or replace function get_project_costing(p_project_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_revenue numeric;
  v_total numeric;
  v_central numeric;
  v_orphan numeric;
  v_lines jsonb;
  v_costs jsonb;
  v_warn jsonb;
  v_n int;
  v_done int;
  v_missing int;
  v_undecided int;
  v_sets jsonb;
  v_central_pending boolean := mf_central_pending(p_project_id);
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  perform mf_require_quotation_admin();
  select value_before_vat into v_revenue from project_values_mf where project_id = p_project_id; -- the same number as everywhere else
  select coalesce(sum(amount_thb), 0), coalesce(sum(amount_thb) filter (where share_method = 'central'), 0),
         count(*) filter (where import_cost = 'missing')
    into v_total, v_central, v_missing
    from project_costs_mf where id in (select mf_counted_costs(p_project_id));
  select count(*) filter (where chosen_option is null),
         coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'chosen_option', chosen_option) order by created_at, id), '[]'::jsonb)
    into v_undecided, v_sets
    from project_cost_sets_mf where project_id = p_project_id and closed_at is null;

  with s as (select * from mf_project_sales_lines(p_project_id)),
       x as (select * from mf_project_cost_split(p_project_id) where cost_id in (select mf_counted_costs(p_project_id))),
       u as (select distinct h.line_id from project_costs_mf c join project_cost_sets_mf t on t.id = c.compare_set_id and t.chosen_option is null
               join project_cost_shares_mf h on h.cost_id = c.id where c.project_id = p_project_id and c.removed_at is null),
       l as (
         select s.*, coalesce(t.cost, 0) as cost, coalesce(t.n, 0) as cost_count, k.no_cost_reason, k.checked_at,
                k.cost_changed_at is not null as cost_changed, s.line_id in (select line_id from u) as undecided,
                k.quantity as old_quantity, k.line_total as old_line_total,
                case
                  when k.line_id is null or not k.is_complete then case when t.n is null then 'none' else 'open' end
                  when (k.item_code, k.description, k.unit, k.quantity, k.line_total)
                       is distinct from (s.item_code, s.description, s.unit, s.quantity, s.line_total) then 'stale'
                  when k.cost_changed_at is not null or (t.n is null and k.no_cost_reason is null) -- its costs changed after the check
                    then case when t.n is null then 'none' else 'stale' end
                  else 'complete' end as status
           from s
           left join (select line_id, sum(amount_thb) as cost, count(*) as n from x group by line_id) t on t.line_id = s.line_id
           left join project_cost_checks_mf k on k.line_id = s.line_id)
  select coalesce(jsonb_agg(to_jsonb(l) || jsonb_build_object('profit', l.revenue - l.cost) order by l.series_name, l.series_id, l.line_no), '[]'::jsonb),
         count(*), count(*) filter (where l.status = 'complete')
    into v_lines, v_n, v_done from l;

  with x as (select * from mf_project_cost_split(p_project_id)),
       n as (select mf_counted_costs(p_project_id) as id),
       s as (select line_id from mf_project_sales_lines(p_project_id)),
       y as (select x.*, s.line_id is null as orphan from x left join s using (line_id))
  select coalesce(jsonb_agg(
           (to_jsonb(c) - array['request_id', 'request_seq', 'project_id', 'removed_at', 'removed_by', 'removed_reason'])
           || jsonb_build_object(
                'counted', c.id in (select id from n), 'supplier_status', q.status,
                'supplier_quote_id', q.id, 'supplier_name', q.supplier_name, 'supplier_doc_no', q.doc_no, 'supplier_valid_until', q.valid_until,
                'supplier_item_code', i.item_code, 'supplier_group', i.group_name, 'supplier_quantity', i.quantity,
                'product_name', p.name, 'product_model', p.model, 'product_cost_now', p.cost_thb,
                'shares', coalesce((select jsonb_agg(jsonb_build_object('line_id', y.line_id, 'weight', y.weight, 'amount_thb', y.amount_thb, 'orphan', y.orphan)
                                      || case when y.orphan then (select jsonb_build_object('item_code', o.item_code, 'description', o.description)
                                                                    from quotation_items_mf o join quotations_mf oq on oq.id = o.quotation_id
                                                                   where o.line_id = y.line_id order by oq.revision_no desc limit 1) else '{}'::jsonb end
                                      order by y.line_id)
                                    from y where y.cost_id = c.id), '[]'::jsonb))
           order by c.created_at, c.request_seq, c.id), '[]'::jsonb),
         (select coalesce(sum(y.amount_thb) filter (where y.orphan and y.cost_id in (select id from n)), 0) from y)
    into v_costs, v_orphan
    from project_costs_mf c
    left join supplier_quote_items_mf i on i.id = c.supplier_quote_item_id
    left join supplier_quotes_mf q on q.id = i.supplier_quote_id
    left join products_mf p on p.id = c.product_id
   where c.project_id = p_project_id and c.removed_at is null;

  -- things a person should look at (possible double counting / gaps). Warnings only: some jobs really buy from two sources.
  with c as (select pc.*, i.supplier_quote_id, q.supplier_name, q.doc_no, q.valid_until, q.status as quote_status, p.cost_thb, h.line_id
               from project_costs_mf pc
               left join supplier_quote_items_mf i on i.id = pc.supplier_quote_item_id
               left join supplier_quotes_mf q on q.id = i.supplier_quote_id
               left join products_mf p on p.id = pc.product_id
               left join project_cost_shares_mf h on h.cost_id = pc.id
              where pc.id in (select mf_counted_costs(p_project_id))),
       w as (
         select 1 as ord, 'orphan' as code, null::uuid as line_id, c.id as cost_id, null::text as detail
           from c where c.line_id is not null and c.line_id not in (select line_id from mf_project_sales_lines(p_project_id)) group by c.id
         union all
         select 2, 'import_missing', null, c.id, null from c where c.import_cost = 'missing' group by c.id
         union all
         select 2, 'superseded_price', null, c.id, c.supplier_name || coalesce(' ' || c.doc_no, '') from c where c.quote_status = 'superseded' group by c.id, c.supplier_name, c.doc_no
         union all
         select 3, 'multi_supplier', c.line_id, null, string_agg(distinct c.supplier_name || coalesce(' ' || c.doc_no, ''), ', ')
           from c where c.source_type = 'supplier' and c.line_id is not null group by c.line_id having count(distinct c.supplier_quote_id) > 1
         union all
         select 4, 'stock_and_supplier', c.line_id, null, null
           from c where c.line_id is not null group by c.line_id having bool_or(c.source_type = 'stock') and bool_or(c.source_type = 'supplier')
         union all
         select 5, 'same_product', null, min(c.id::text)::uuid, min(c.description)
           from c where c.source_type = 'stock' group by c.product_id having count(distinct c.id) > 1
         union all
         select 6, 'transport_twice', null, min(c.id::text)::uuid, min(c.description)
           from c where c.source_type = 'supplier' and c.description ~* '(ขนส่ง|จัดส่ง|freight|shipping|transport|delivery)'
            and exists (select 1 from c t where t.source_type = 'transport') having count(*) > 0
         union all
         select 7, 'labour_missing', s.line_id, null, null
           from mf_project_sales_lines(p_project_id) s where s.labour_unit_price > 0
            and exists (select 1 from c where c.line_id = s.line_id)
            and not exists (select 1 from c where c.line_id = s.line_id and c.source_type = 'labour')
            and not exists (select 1 from c where c.source_type = 'labour' and c.share_method = 'central')
         union all
         select 8, 'stock_price_changed', null, c.id, null
           from c where c.source_type = 'stock' and c.ref_unit_cost is distinct from c.cost_thb group by c.id
         union all
         select 9, 'supplier_expired', null, min(c.id::text)::uuid, c.supplier_name || coalesce(' ' || c.doc_no, '')
           from c where c.valid_until < v_today group by c.supplier_quote_id, c.supplier_name, c.doc_no)
  select coalesce(jsonb_agg(jsonb_build_object('code', code, 'line_id', line_id, 'cost_id', cost_id, 'detail', detail) order by ord, line_id, cost_id), '[]'::jsonb)
    into v_warn from w;
  v_warn := coalesce((select jsonb_agg(jsonb_build_object('code', 'undecided', 'line_id', null, 'cost_id', null, 'set_id', t->>'id', 'detail', t->>'name'))
                        from jsonb_array_elements(v_sets) t where t->>'chosen_option' is null), '[]'::jsonb) || v_warn;

  return jsonb_build_object(
    'revenue', v_revenue, 'total_cost', v_total, 'central_cost', v_central, 'orphan_cost', v_orphan,
    'profit', v_revenue - v_total,
    'profit_pct', case when v_revenue > 0 then round((v_revenue - v_total) * 100 / v_revenue, 1) end,
    'line_count', v_n, 'complete_count', v_done,
    'is_complete', v_n > 0 and v_done = v_n and v_orphan = 0 and v_missing = 0 and v_undecided = 0 and not v_central_pending,
    'central_pending', v_central_pending, 'cost_revision', mf_cost_revision(p_project_id),
    'sets', v_sets, 'lines', v_lines, 'costs', v_costs, 'warnings', v_warn);
end $$;

create or replace function get_cost_supplier_items(p_project_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform mf_require_quotation_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object(
            'id', i.id, 'supplier_quote_id', q.id, 'supplier_name', q.supplier_name, 'doc_no', q.doc_no, 'doc_date', q.doc_date,
            'valid_until', q.valid_until, 'currency', q.currency, 'vat_mode', q.vat_mode, 'item_code', i.item_code,
            'group_name', i.group_name, 'description', i.description, 'quantity', i.quantity, 'unit', i.unit, 'unit_price', i.unit_price,
            'net', mf_supplier_item_net(i.id), 'used_by', c.id, 'superseded', q.status = 'superseded')
            order by q.recorded_at, q.id, i.line_no), '[]'::jsonb)
            from supplier_quotes_mf q
            join supplier_quote_items_mf i on i.supplier_quote_id = q.id
            left join project_costs_mf c on c.supplier_quote_item_id = i.id and c.removed_at is null
           where q.project_id = p_project_id and (q.status = 'recorded' or (q.status = 'superseded' and c.id is not null)));
end $$;

create or replace function void_supplier_quote(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  perform mf_require_quotation_admin();
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'ต้องระบุเหตุผลในการยกเลิก' using errcode = 'P0001';
  end if;
  select status into v_status from supplier_quotes_mf where id = p_id for update;
  if v_status is null then
    raise exception 'ไม่พบราคาจาก Supplier' using errcode = 'P0001';
  end if;
  if v_status = 'void' then
    raise exception 'ฉบับนี้ถูกยกเลิกแล้ว' using errcode = 'P0001';
  end if;
  if v_status = 'superseded' then
    raise exception 'ฉบับนี้ถูกแทนที่ด้วยราคาใหม่แล้ว เก็บไว้เป็นประวัติ ยกเลิกไม่ได้' using errcode = 'P0001';
  end if;
  -- save_project_costs locks this row FOR SHARE first, so a cost can't slip in between this check and the update
  if exists (select 1 from project_costs_mf c join supplier_quote_items_mf i on i.id = c.supplier_quote_item_id
              where i.supplier_quote_id = p_id and c.removed_at is null) then
    raise exception 'ยกเลิกไม่ได้: มีต้นทุนของโปรเจกต์ใช้ราคานี้อยู่' using errcode = 'P0001',
      hint = 'ถ้า Supplier ส่งราคาใหม่ ให้นำเข้าฉบับใหม่แล้วเลือก "แทนที่ฉบับเดิม" หรือนำต้นทุนที่ใช้ราคานี้ออกก่อน';
  end if;
  update supplier_quotes_mf set status = 'void', void_reason = btrim(p_reason), voided_by = auth.uid(), voided_at = now(),
                                updated_by = auth.uid(), updated_at = now()
   where id = p_id;
  insert into supplier_quote_events_mf (supplier_quote_id, action, actor, detail)
  values (p_id, 'voided', auth.uid(), jsonb_build_object('reason', btrim(p_reason), 'from', v_status));
  return jsonb_build_object('id', p_id, 'status', 'void');
end $$;

create or replace function record_supplier_quote(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_status text; v_old uuid;
begin
  perform mf_require_quotation_admin();
  select status, supersedes_id into v_status, v_old from supplier_quotes_mf where id = p_id for update;
  if v_status is null then
    raise exception 'ไม่พบราคาจาก Supplier' using errcode = 'P0001';
  end if;
  if v_status <> 'draft' then
    raise exception 'บันทึกได้เฉพาะฉบับร่าง' using errcode = 'P0001';
  end if;
  if v_old is not null then
    raise exception 'ฉบับนี้เป็นราคาใหม่แทนฉบับเดิม ต้องตรวจการจับคู่กับต้นทุนก่อน' using errcode = 'P0001',
      hint = 'ใช้ปุ่ม "ตรวจและแทนที่ฉบับเดิม" (โหลดหน้าใหม่ถ้าไม่เห็นปุ่ม)';
  end if;
  update supplier_quotes_mf set status = 'recorded', recorded_by = auth.uid(), recorded_at = now(),
                                updated_by = auth.uid(), updated_at = now()
   where id = p_id;
  insert into supplier_quote_events_mf (supplier_quote_id, action, actor) values (p_id, 'recorded', auth.uid());
  return jsonb_build_object('id', p_id, 'status', 'recorded');
end $$;

create or replace function import_supplier_quote_from_document(
  p_document_id uuid, p_header jsonb, p_items jsonb,
  p_source jsonb default '{}'::jsonb, p_warnings jsonb default '[]'::jsonb,
  p_document_totals jsonb default null, p_request_id uuid default null, p_extraction_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_prep jsonb;
  v_h jsonb := coalesce(p_header, '{}'::jsonb);
  v_id uuid;
  v_supplier text := btrim(coalesce(p_header->>'supplier_name', ''));
  v_doc_no text := nullif(btrim(coalesce(p_header->>'doc_no', '')), '');
  v_currency text := upper(btrim(coalesce(nullif(p_header->>'currency', ''), 'THB')));
  v_vat_mode text := coalesce(nullif(p_header->>'vat_mode', ''), 'exclusive');
  v_vat_raw text := btrim(coalesce(p_header->>'vat_rate', ''));
  v_vat_rate numeric;
  v_disc_raw text := btrim(coalesce(p_header->>'discount_amount', ''));
  v_sys jsonb;
  v_chk jsonb;
  v_warnings jsonb;
  v_ext uuid;
  v_mismatch boolean;
  v_n int;
  v_old supplier_quotes_mf%rowtype;
  v_constraint text;
begin
  perform mf_require_quotation_admin();
  v_prep := mf_import_prepare(p_document_id, p_request_id, p_extraction_id, 'supplier', p_warnings, p_document_totals);
  if v_prep ? 'repeated' then
    return v_prep->'repeated';
  end if;

  if v_supplier = '' then
    raise exception 'ต้องระบุชื่อ Supplier' using errcode = 'P0001';
  end if;
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'สกุลเงินต้องเป็นรหัส 3 ตัวอักษร เช่น THB, USD, CNY' using errcode = 'P0001';
  end if;
  if v_vat_mode not in ('exclusive', 'inclusive', 'none') then
    raise exception 'รูปแบบ VAT ไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  if v_vat_mode = 'none' then
    v_vat_rate := 0;
  elsif v_vat_raw = '' then
    v_vat_rate := 7;
  elsif v_vat_raw !~ '^[0-9]+(\.[0-9]+)?$' or round(v_vat_raw::numeric, 2) > 100 then
    raise exception 'อัตรา VAT ต้องเป็นตัวเลข 0–100 (ได้รับ "%")', v_vat_raw using errcode = 'P0001';
  else
    v_vat_rate := round(v_vat_raw::numeric, 2);
  end if;
  if v_disc_raw <> '' and v_disc_raw !~ '^[0-9]+(\.[0-9]+)?$' then
    raise exception 'ส่วนลดท้ายเอกสารต้องเป็นตัวเลขไม่ติดลบ' using errcode = 'P0001';
  end if;

  if nullif(p_header->>'supersedes_id', '') is not null then -- a newer price from the same supplier: replaces the old one when checked
    select * into v_old from supplier_quotes_mf where id = (p_header->>'supersedes_id')::uuid and project_id = (v_prep->>'project_id')::uuid;
    if v_old.id is null or v_old.status <> 'recorded' then
      raise exception 'ฉบับเดิมที่จะแทนที่ต้องเป็นราคา Supplier ที่บันทึกแล้วในโปรเจกต์นี้ กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
    end if;
    if lower(btrim(v_old.supplier_name)) <> lower(v_supplier) then
      raise exception 'แทนที่ได้เฉพาะราคาของ Supplier รายเดียวกัน (ฉบับเดิมเป็นของ %)', v_old.supplier_name using errcode = 'P0001',
        hint = 'ถ้าเป็นคนละราย ให้บันทึกแยก แล้วใช้ "เทียบราคา"';
    end if;
  end if;

  begin
    insert into supplier_quotes_mf (project_id, document_id, supplier_name, doc_no, doc_date, valid_until, status, currency,
                                    vat_mode, vat_rate, discount_amount, notes, supersedes_id, created_by, updated_by)
    values ((v_prep->>'project_id')::uuid, p_document_id, v_supplier, v_doc_no,
            nullif(v_h->>'doc_date', '')::date, nullif(v_h->>'valid_until', '')::date, 'draft', v_currency,
            v_vat_mode, v_vat_rate, round(coalesce(nullif(v_disc_raw, '')::numeric, 0), 2),
            nullif(btrim(coalesce(v_h->>'notes', '')), ''), v_old.id, auth.uid(), auth.uid())
    returning id into v_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'supplier_quotes_mf_one_replacement' then
      raise exception 'มีราคาใหม่ที่จะแทนฉบับนี้อยู่แล้ว ให้ตรวจฉบับนั้น หรือยกเลิกก่อน' using errcode = 'P0001';
    end if;
    raise exception 'โปรเจกต์นี้มีราคาจาก % เลขที่ % แล้ว', v_supplier, v_doc_no using errcode = 'P0001',
      hint = 'ถ้าเป็นฉบับใหม่ของ Supplier ให้เลือก "แทนที่ฉบับเดิม" หรือใช้เลขที่ที่ถูกต้อง';
  end;
  v_n := mf_supplier_quote_put_items(v_id, p_items);
  perform mf_supplier_quote_recalc(v_id);

  select jsonb_build_object('subtotal', subtotal, 'vat', vat_amount, 'total', total) into v_sys from supplier_quotes_mf where id = v_id;
  v_chk := mf_totals_check(p_document_totals, v_sys);
  v_mismatch := (v_chk->>'mismatch')::boolean;
  v_warnings := (v_chk->'warnings') || coalesce(p_warnings, '[]'::jsonb);
  v_ext := mf_import_finish(p_document_id, v_prep->>'method', p_extraction_id, p_source,
             jsonb_build_object('header', v_h, 'items', p_items,
                                'totals_check', jsonb_build_object('compared', v_chk->'compared', 'system', v_sys, 'mismatch', v_mismatch)),
             v_warnings, null, v_id, p_request_id);

  insert into supplier_quote_events_mf (supplier_quote_id, action, actor, detail)
  values (v_id, 'imported', auth.uid(),
          jsonb_build_object('document_id', p_document_id, 'file_name', v_prep->>'file_name', 'extraction_id', v_ext,
                             'method', v_prep->>'method', 'items', v_n, 'warnings', jsonb_array_length(v_warnings),
                             'totals_mismatch', v_mismatch));
  return jsonb_build_object('supplier_quote_id', v_id, 'extraction_id', v_ext, 'totals_mismatch', v_mismatch);
end $$;

-- ---------------------------------------------------------------------------
-- 5) New client functions (admin only)
-- ---------------------------------------------------------------------------

-- Make or change a comparison set. p_members: every cost in it, [{cost_id, option_no}]; a cost left out goes back to being
-- counted on its own; [] ends the set. p_chosen null = not decided. p_cost_revision: the costs on screen.
create or replace function save_cost_set(p_project_id uuid, p_set_id uuid, p_cost_revision bigint, p_name text, p_members jsonb, p_chosen int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_set uuid := p_set_id;
  v_ids uuid[];
  v_counted uuid[];
  v_cost uuid;
  r record;
begin
  perform mf_require_quotation_admin();
  perform 1 from projects_mf where id = p_project_id for no key update;
  if not found then
    raise exception 'ไม่พบโปรเจกต์' using errcode = 'P0001';
  end if;
  if p_cost_revision is distinct from mf_cost_revision(p_project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  if p_members is null or jsonb_typeof(p_members) <> 'array' or (p_set_id is null and jsonb_array_length(p_members) = 0) then
    raise exception 'กรุณาเลือกต้นทุนที่จะเทียบอย่างน้อย 1 รายการ' using errcode = 'P0001';
  end if;
  if btrim(coalesce(p_name, '')) = '' then
    raise exception 'กรุณาตั้งชื่อชุดเทียบราคา' using errcode = 'P0001';
  end if;
  if p_set_id is not null and not exists (select 1 from project_cost_sets_mf where id = p_set_id and project_id = p_project_id and closed_at is null) then
    raise exception 'ไม่พบชุดเทียบราคานี้ หรือถูกปิดไปแล้ว กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  select coalesce(array_agg((e->>'cost_id')::uuid), '{}') into v_ids from jsonb_array_elements(p_members) e;
  if (select count(distinct x) from unnest(v_ids) x) <> jsonb_array_length(p_members) then
    raise exception 'ต้นทุนซ้ำกันในชุดเทียบราคา' using errcode = 'P0001';
  end if;
  if exists (select 1 from unnest(v_ids) x where not exists (
      select 1 from project_costs_mf c where c.id = x and c.project_id = p_project_id and c.removed_at is null
         and (c.compare_set_id is null or c.compare_set_id = p_set_id))) then
    raise exception 'มีต้นทุนที่ถูกนำออกแล้ว หรืออยู่ในชุดเทียบราคาอื่น กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  if p_chosen is not null and not exists (select 1 from jsonb_array_elements(p_members) e where e->>'option_no' = p_chosen::text)
     and jsonb_array_length(p_members) > 0 then
    raise exception 'ทางที่เลือกไม่มีต้นทุนอยู่' using errcode = 'P0001';
  end if;

  select coalesce(array_agg(x), '{}') into v_counted from mf_counted_costs(p_project_id) x;
  if v_set is null then
    insert into project_cost_sets_mf (project_id, name, chosen_option, created_by, updated_by)
    values (p_project_id, btrim(p_name), p_chosen, auth.uid(), auth.uid()) returning id into v_set;
  else
    update project_cost_sets_mf set name = btrim(p_name), chosen_option = case when jsonb_array_length(p_members) = 0 then null else p_chosen end,
           closed_at = case when jsonb_array_length(p_members) = 0 then now() end, updated_by = auth.uid(), updated_at = now() where id = v_set;
    update project_costs_mf set compare_set_id = null, option_no = null where compare_set_id = v_set and removed_at is null and not (id = any (v_ids));
  end if;
  for r in select (e->>'cost_id')::uuid as cost_id, mf_cost_option(e->>'option_no') as option_no from jsonb_array_elements(p_members) e loop
    update project_costs_mf set compare_set_id = v_set, option_no = r.option_no where id = r.cost_id;
  end loop;
  -- whatever is counted differently now, and everything in a set that still needs a choice, has to be confirmed again
  for v_cost in
    select c.id from project_costs_mf c
     where c.project_id = p_project_id and c.removed_at is null
       and ((c.id = any (v_counted)) <> (c.id in (select mf_counted_costs(p_project_id)))
            or (c.compare_set_id = v_set and p_chosen is null))
  loop
    perform mf_cost_changed(p_project_id, v_cost);
  end loop;
  insert into project_cost_events_mf (project_id, set_id, action, actor, detail)
  values (p_project_id, v_set, 'set_saved', auth.uid(), jsonb_build_object('name', btrim(p_name), 'chosen', p_chosen, 'members', p_members));
  return jsonb_build_object('id', v_set);
end $$;

-- Use one option of a set. Costs of the old and the new option have to be confirmed again.
create or replace function choose_cost_option(p_set_id uuid, p_cost_revision bigint, p_option int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s project_cost_sets_mf%rowtype;
  v_cost uuid;
begin
  perform mf_require_quotation_admin();
  select * into s from project_cost_sets_mf where id = p_set_id;
  if s.id is null then
    raise exception 'ไม่พบชุดเทียบราคา' using errcode = 'P0001';
  end if;
  perform 1 from projects_mf where id = s.project_id for no key update;
  select * into s from project_cost_sets_mf where id = p_set_id; -- read again after the lock
  if p_cost_revision is distinct from mf_cost_revision(s.project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  if s.closed_at is not null or p_option is null
     or not exists (select 1 from project_costs_mf where compare_set_id = s.id and removed_at is null and option_no = p_option) then
    raise exception 'ทางที่เลือกไม่มีต้นทุนอยู่ กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  if s.chosen_option is not distinct from p_option then
    return jsonb_build_object('id', s.id, 'chosen_option', p_option);
  end if;
  update project_cost_sets_mf set chosen_option = p_option, updated_by = auth.uid(), updated_at = now() where id = s.id;
  for v_cost in select id from project_costs_mf where compare_set_id = s.id and removed_at is null and (option_no = p_option or option_no = s.chosen_option) loop
    perform mf_cost_changed(s.project_id, v_cost);
  end loop;
  insert into project_cost_events_mf (project_id, set_id, action, actor, detail)
  values (s.project_id, s.id, 'option_chosen', auth.uid(), jsonb_build_object('from', s.chosen_option, 'to', p_option,
    'amount_from', (select sum(amount_thb) from project_costs_mf where compare_set_id = s.id and removed_at is null and option_no = s.chosen_option),
    'amount_to', (select sum(amount_thb) from project_costs_mf where compare_set_id = s.id and removed_at is null and option_no = p_option)));
  return jsonb_build_object('id', s.id, 'chosen_option', p_option);
end $$;

-- Lines of one supplier quote with their value before VAT (the replacement screen shows them before the quote is recorded).
create or replace function get_supplier_quote_net(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform mf_require_quotation_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'item_code', i.item_code, 'group_name', i.group_name, 'description', i.description,
            'quantity', i.quantity, 'unit', i.unit, 'unit_price', i.unit_price, 'net', mf_supplier_item_net(i.id)) order by i.line_no), '[]'::jsonb)
            from supplier_quote_items_mf i where i.supplier_quote_id = p_id);
end $$;

-- The checked draft p_id takes over from the quote it replaces, all or nothing: old -> superseded, new -> recorded, and every
-- cost on the old quote moves to the line the admin matched. p_pairs: exactly the costs now on the old quote,
-- [{cost_id, item_id, quantity}]; item_id null = no such line any more: the cost keeps the old price and is flagged.
-- Same currency: each cost keeps its exchange rate. Another currency: p_fx_rate / p_fx_date are required.
create or replace function replace_supplier_quote(p_id uuid, p_cost_revision bigint, p_pairs jsonb, p_fx_rate text default null, p_fx_date text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  n supplier_quotes_mf%rowtype;
  o supplier_quotes_mf%rowtype;
  c project_costs_mf%rowtype;
  r record;
  v_before jsonb;
  v_moved int := 0;
  v_kept int := 0;
begin
  perform mf_require_quotation_admin();
  select * into n from supplier_quotes_mf where id = p_id;
  if n.id is null or n.supersedes_id is null then
    raise exception 'ฉบับนี้ไม่ได้ตั้งไว้ให้แทนที่ราคาเดิม' using errcode = 'P0001';
  end if;
  -- same order as save_project_costs: project first, then the quotes
  perform 1 from projects_mf where id = n.project_id for no key update;
  perform 1 from supplier_quotes_mf where id in (n.id, n.supersedes_id) order by id for update;
  select * into n from supplier_quotes_mf where id = p_id;
  select * into o from supplier_quotes_mf where id = n.supersedes_id;
  if n.status <> 'draft' then
    raise exception 'แทนที่ได้จากฉบับร่างเท่านั้น ฉบับนี้ถูกบันทึกหรือยกเลิกไปแล้ว' using errcode = 'P0001';
  end if;
  if o.status <> 'recorded' then
    raise exception 'ฉบับเดิมถูกยกเลิกหรือถูกแทนที่ไปแล้ว' using errcode = 'P0001', hint = 'ยกเลิกฉบับร่างนี้ แล้วนำเข้าใหม่';
  end if;
  if p_cost_revision is distinct from mf_cost_revision(n.project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array'
     or exists (
       select 1 from (select x.id from project_costs_mf x join supplier_quote_items_mf i on i.id = x.supplier_quote_item_id
                       where i.supplier_quote_id = o.id and x.removed_at is null) have
       full join (select (e->>'cost_id')::uuid as id from jsonb_array_elements(p_pairs) e) got using (id)
       where have.id is null or got.id is null)
     or (select count(distinct e->>'cost_id') from jsonb_array_elements(p_pairs) e) <> jsonb_array_length(p_pairs) then
    raise exception 'ต้องระบุให้ครบทุกต้นทุนที่ใช้ฉบับเดิม กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_array_elements(p_pairs) e where nullif(e->>'item_id', '') is not null group by e->>'item_id' having count(*) > 1) then
    raise exception 'รายการในฉบับใหม่หนึ่งรายการใช้กับต้นทุนได้รายการเดียว' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_array_elements(p_pairs) e where nullif(e->>'item_id', '') is not null
                and not exists (select 1 from supplier_quote_items_mf i where i.id = (e->>'item_id')::uuid and i.supplier_quote_id = n.id)) then
    raise exception 'รายการที่จับคู่ไม่ได้อยู่ในฉบับใหม่' using errcode = 'P0001';
  end if;

  update supplier_quotes_mf set status = 'superseded', updated_by = auth.uid(), updated_at = now() where id = o.id;
  begin
    update supplier_quotes_mf set status = 'recorded', recorded_by = auth.uid(), recorded_at = now(), updated_by = auth.uid(), updated_at = now() where id = n.id;
  exception when unique_violation then
    raise exception 'โปรเจกต์นี้มีราคาจาก % เลขที่ % อีกใบหนึ่งแล้ว', n.supplier_name, n.doc_no using errcode = 'P0001';
  end;

  for r in select (e->>'cost_id')::uuid as cost_id, nullif(e->>'item_id', '')::uuid as item_id, e->>'quantity' as quantity from jsonb_array_elements(p_pairs) e loop
    select * into c from project_costs_mf where id = r.cost_id;
    v_before := mf_project_cost_snapshot(c.id);
    perform mf_cost_touched(n.project_id, c.id);
    if r.item_id is null then
      v_kept := v_kept + 1;
      insert into project_cost_events_mf (project_id, cost_id, action, actor, detail)
      values (n.project_id, c.id, 'edited', auth.uid(), jsonb_build_object('kept_old_price', true, 'replaced_by_quote', n.id));
      continue;
    end if;
    update project_costs_mf set supplier_quote_item_id = r.item_id where id = c.id;
    perform mf_put_project_cost(n.project_id, c.id, jsonb_build_object('quantity', r.quantity, 'import_cost', c.import_cost, 'note', c.note, 'confirmed', true,
      'fx_rate', case when n.currency = c.currency then c.fx_rate::text else p_fx_rate end,
      'fx_date', case when n.currency = c.currency then c.fx_date::text else p_fx_date end), null, null);
    v_moved := v_moved + 1;
    insert into project_cost_events_mf (project_id, cost_id, action, actor, detail)
    values (n.project_id, c.id, 'edited', auth.uid(), jsonb_build_object('before', v_before, 'after', mf_project_cost_snapshot(c.id), 'replaced_by_quote', n.id));
  end loop;

  insert into supplier_quote_events_mf (supplier_quote_id, action, actor, detail)
  values (o.id, 'superseded', auth.uid(), jsonb_build_object('by', n.id, 'costs_moved', v_moved, 'costs_kept', v_kept)),
         (n.id, 'recorded', auth.uid(), jsonb_build_object('replaces', o.id, 'costs_moved', v_moved, 'costs_kept', v_kept));
  return jsonb_build_object('id', n.id, 'moved', v_moved, 'kept', v_kept);
end $$;

-- What a sales revision does to costs and profit. Draft: compared with the confirmed revision it would replace (a preview).
-- Confirmed: compared with the revision before it. Costs are today's; a removed line's costs still count. null = nothing to compare.
create or replace function get_revision_impact(p_quotation_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  n quotations_mf%rowtype;
  b quotations_mf%rowtype;
  v_now numeric;
  v_cost numeric;
  v_lines jsonb;
begin
  perform mf_require_quotation_admin();
  select * into n from quotations_mf where id = p_quotation_id;
  if n.status = 'draft' then
    select * into b from quotations_mf where series_id = n.series_id and status = 'confirmed';
  elsif n.status = 'confirmed' then
    select * into b from quotations_mf where series_id = n.series_id and status = 'superseded' and revision_no < n.revision_no order by revision_no desc limit 1;
  end if;
  if b.id is null then
    return null;
  end if;
  select value_before_vat into v_now from project_values_mf where project_id = n.project_id;
  select coalesce(sum(amount_thb), 0) into v_cost from project_costs_mf where id in (select mf_counted_costs(n.project_id));
  with o as (select * from quotation_items_mf where quotation_id = b.id),
       w as (select * from quotation_items_mf where quotation_id = n.id),
       k as (select line_id, sum(amount_thb) as cost, count(*) as n from mf_project_cost_split(n.project_id)
              where cost_id in (select mf_counted_costs(n.project_id)) group by line_id)
  select coalesce(jsonb_agg(jsonb_build_object(
           'line_id', line_id, 'kind', case when o.id is null then 'added' when w.id is null then 'removed'
                when (o.item_code, o.description, o.unit, o.quantity, o.line_total) is distinct from (w.item_code, w.description, w.unit, w.quantity, w.line_total) then 'changed'
                else 'same' end,
           'item_code', coalesce(w.item_code, o.item_code), 'description', coalesce(w.description, o.description), 'unit', coalesce(w.unit, o.unit),
           'old_quantity', o.quantity, 'new_quantity', w.quantity, 'old_total', o.line_total, 'new_total', w.line_total,
           'cost', coalesce(k.cost, 0), 'cost_count', coalesce(k.n, 0)) order by coalesce(w.line_no, o.line_no), w.id is null), '[]'::jsonb)
    into v_lines
    from o full join w using (line_id) left join k using (line_id);
  return jsonb_build_object('preview', n.status = 'draft', 'base_id', b.id, 'base_doc_no', b.doc_no, 'base_revision', b.revision_no,
    'revenue_before', case when n.status = 'draft' then v_now else v_now - n.subtotal + b.subtotal end,
    'revenue_after', case when n.status = 'draft' then v_now - b.subtotal + n.subtotal else v_now end,
    'total_cost', v_cost, 'lines', v_lines);
end $$;

do $$
declare f text;
begin
  foreach f in array array['mf_counted_costs(uuid)', 'mf_cost_matters(uuid)', 'mf_cost_option(text)', 'mf_cost_changed(uuid, uuid)', 'mf_cost_set_settle(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['save_project_costs(uuid, jsonb, text, jsonb, uuid, bigint)', 'update_project_cost(uuid, int, jsonb, text, jsonb, bigint)', 'remove_project_cost(uuid, text, bigint)',
      'save_cost_set(uuid, uuid, bigint, text, jsonb, int)', 'choose_cost_option(uuid, bigint, int)', 'get_supplier_quote_net(uuid)',
      'replace_supplier_quote(uuid, bigint, jsonb, text, text)', 'get_revision_impact(uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;
