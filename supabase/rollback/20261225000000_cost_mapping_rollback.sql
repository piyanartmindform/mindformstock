-- Rollback for 20261225000000_cost_mapping.sql
-- SAFE ONLY while no project cost or line check was ever saved (else it aborts: revert the app instead and keep the tables).
-- Restores the previous versions of the three changed functions verbatim. Line ids are dropped; quotations are unchanged.

begin;

lock table quotation_items_mf, project_costs_mf, project_cost_checks_mf in access exclusive mode;

do $$
declare a int; b int;
begin
  select count(*) into a from project_costs_mf;
  select count(*) into b from project_cost_checks_mf;
  if a > 0 or b > 0 then
    raise exception 'Rollback aborted: % project cost(s) and % line check(s) exist. Revert app code instead.', a, b;
  end if;
end $$;

drop function if exists get_cost_supplier_items(uuid);
drop function if exists get_project_costing(uuid);
drop function if exists confirm_central_costs(uuid, bigint);
drop function if exists set_cost_line_check(uuid, uuid, uuid, bigint, boolean, text);
drop function if exists remove_project_cost(uuid, text);
drop function if exists update_project_cost(uuid, int, jsonb, text, jsonb);
drop function if exists save_project_costs(uuid, jsonb, text, jsonb, uuid);
drop function if exists mf_cost_touched(uuid, uuid);
drop function if exists mf_central_pending(uuid);
drop function if exists mf_cost_revision(uuid);
drop function if exists mf_put_cost_shares(uuid, uuid, text, jsonb);
drop function if exists mf_put_project_cost(uuid, uuid, jsonb, uuid, int);
drop function if exists mf_project_cost_snapshot(uuid);
drop function if exists mf_cost_number(text, text, int);
drop function if exists mf_project_cost_split(uuid);
drop function if exists mf_supplier_item_net(uuid);
drop function if exists mf_project_sales_lines(uuid);

-- previous versions, verbatim (Smart Import / Phase 2C)
create or replace function mf_quotation_put_items(p_id uuid, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  r record;
  p record;
  v_qty numeric;
  v_disc numeric;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ต้องมีรายการอย่างน้อย 1 รายการ' using errcode = 'P0001';
  end if;
  -- A client that predates the split sends no split keys at all. Replacing the lines from such a payload would
  -- silently drop the material/labour already saved, so it is refused instead (the new app always sends both
  -- keys, null for a line without a split).
  if exists (select 1 from quotation_items_mf where quotation_id = p_id
                and (material_unit_price is not null or labour_unit_price is not null))
     and not exists (select 1 from jsonb_array_elements(p_items) e
                      where jsonb_typeof(e) = 'object' and (e ? 'material_unit_price' or e ? 'labour_unit_price')) then
    raise exception 'รายการเดิมมีค่าวัสดุ/ค่าแรง แต่ข้อมูลที่ส่งมาไม่มีช่องนี้ (หน้าจอเป็นเวอร์ชันเก่า) — ไม่ได้บันทึก กรุณาโหลดหน้าใหม่แล้วบันทึกอีกครั้ง'
      using errcode = 'P0001';
  end if;
  delete from quotation_items_mf where quotation_id = p_id;
  for r in
    select x.*, o.ord
      from jsonb_array_elements(p_items) with ordinality as o(e, ord),
           jsonb_to_record(o.e) as x(item_code text, description text, group_name text, unit text,
                                     quantity numeric, unit_price numeric, discount_amount numeric, product_id uuid,
                                     material_unit_price numeric, labour_unit_price numeric)
  loop
    if btrim(coalesce(r.description, '')) = '' then
      raise exception 'รายการที่ % ต้องมีรายละเอียด', r.ord using errcode = 'P0001';
    end if;
    select * into p from mf_item_price(r.ord, r.unit_price, r.material_unit_price, r.labour_unit_price);
    v_qty := round(r.quantity, 3);
    v_disc := round(coalesce(r.discount_amount, 0), 2);
    if v_qty is null or v_qty <= 0 then
      raise exception 'รายการที่ % จำนวนต้องมากกว่า 0', r.ord using errcode = 'P0001';
    end if;
    if p.unit_price is null or p.unit_price < 0 then
      raise exception 'รายการที่ % ราคาต่อหน่วยต้องไม่ติดลบ', r.ord using errcode = 'P0001';
    end if;
    if v_disc < 0 then
      raise exception 'รายการที่ % ส่วนลดต้องไม่ติดลบ', r.ord using errcode = 'P0001';
    end if;
    if v_disc > round(v_qty * p.unit_price, 2) then
      raise exception 'รายการที่ % ส่วนลดมากกว่ามูลค่ารายการ', r.ord using errcode = 'P0001';
    end if;
    insert into quotation_items_mf (quotation_id, line_no, item_code, description, group_name, unit,
                                    quantity, unit_price, discount_amount, line_total, product_id,
                                    material_unit_price, labour_unit_price)
    values (p_id, r.ord, nullif(btrim(coalesce(r.item_code, '')), ''), btrim(r.description),
            nullif(btrim(coalesce(r.group_name, '')), ''), nullif(btrim(coalesce(r.unit, '')), ''),
            v_qty, p.unit_price, v_disc, round(v_qty * p.unit_price, 2) - v_disc, r.product_id,
            p.material, p.labour);
  end loop;
  select count(*) into n from quotation_items_mf where quotation_id = p_id;
  return n;
end $$;

create or replace function create_quotation_revision(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  src quotations_mf%rowtype;
  v_new uuid;
  v_rev int;
begin
  perform mf_require_quotation_admin();
  select * into src from quotations_mf where id = p_id;
  if src.id is null then
    raise exception 'ไม่พบใบเสนอราคา' using errcode = 'P0001';
  end if;
  perform 1 from quotation_series_mf where id = src.series_id for update;
  -- read again AFTER the lock: another session may have voided/confirmed it while we waited
  select * into src from quotations_mf where id = p_id for update;
  if src.status not in ('confirmed', 'superseded') then
    raise exception 'สร้างฉบับแก้ไขได้จากฉบับที่ยืนยันหรือถูกแทนที่เท่านั้น (ฉบับร่างแก้ไขได้โดยตรง)' using errcode = 'P0001';
  end if;
  if exists (select 1 from quotations_mf where series_id = src.series_id and status = 'draft') then
    raise exception 'ชุดนี้มีฉบับร่างที่ยังไม่ยืนยันอยู่แล้ว ให้แก้ไขฉบับร่างนั้นแทน' using errcode = 'P0001';
  end if;
  select max(revision_no) + 1 into v_rev from quotations_mf where series_id = src.series_id;

  insert into quotations_mf (series_id, project_id, revision_no, supersedes_id, doc_no, doc_date, valid_until, status,
                             currency, vat_mode, vat_rate, discount_amount, notes, created_by, updated_by)
  values (src.series_id, src.project_id, v_rev, src.id, src.doc_no, src.doc_date, src.valid_until, 'draft',
          src.currency, src.vat_mode, src.vat_rate, src.discount_amount, src.notes, auth.uid(), auth.uid())
  returning id into v_new;

  insert into quotation_items_mf (quotation_id, line_no, item_code, description, group_name, unit,
                                  quantity, unit_price, discount_amount, line_total, product_id,
                                  material_unit_price, labour_unit_price)
  select v_new, line_no, item_code, description, group_name, unit, quantity, unit_price, discount_amount, line_total, product_id,
         material_unit_price, labour_unit_price
    from quotation_items_mf where quotation_id = src.id order by line_no;
  perform mf_quotation_recalc(v_new);

  insert into quotation_events_mf (quotation_id, action, actor, detail)
  values (v_new, 'revision_created', auth.uid(), jsonb_build_object('from', src.id, 'from_revision', src.revision_no));
  return jsonb_build_object('id', v_new, 'revision_no', v_rev);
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
  update supplier_quotes_mf set status = 'void', void_reason = btrim(p_reason), voided_by = auth.uid(), voided_at = now(),
                                updated_by = auth.uid(), updated_at = now()
   where id = p_id;
  insert into supplier_quote_events_mf (supplier_quote_id, action, actor, detail)
  values (p_id, 'voided', auth.uid(), jsonb_build_object('reason', btrim(p_reason), 'from', v_status));
  return jsonb_build_object('id', p_id, 'status', 'void');
end $$;

drop table if exists project_cost_events_mf;
drop table if exists project_cost_checks_mf;
drop table if exists project_cost_shares_mf;
drop table if exists project_costs_mf;
alter table quotation_items_mf drop constraint if exists quotation_items_mf_line_once;
alter table quotation_items_mf drop constraint if exists quotation_items_mf_line_fk;
alter table quotation_items_mf drop column if exists line_id;
drop table if exists quotation_lines_mf;

commit;
