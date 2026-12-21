-- Rollback for 20261223000000_smart_import.sql
-- SAFE ONLY while no line uses the material/labour split and no mapping was saved (else it aborts: revert the app
-- instead; the new columns are optional and the old app ignores them). Restores the 2A/2C writers and the 2A
-- revision function verbatim.

begin;

-- No new split line or mapping may appear between the check below and the drops: writers wait until commit.
lock table quotation_items_mf, supplier_quote_items_mf, import_mappings_mf in share row exclusive mode;

do $$
declare a int; b int; c int;
begin
  select count(*) into a from quotation_items_mf where material_unit_price is not null or labour_unit_price is not null;
  select count(*) into b from supplier_quote_items_mf where material_unit_price is not null or labour_unit_price is not null;
  select count(*) into c from import_mappings_mf;
  if a > 0 or b > 0 or c > 0 then
    raise exception 'Rollback aborted: % sales line(s) and % supplier line(s) use material/labour, % saved mapping(s). Revert app code instead.', a, b, c;
  end if;
end $$;

drop function if exists archive_import_mapping(uuid);
drop function if exists save_import_mapping(text, text, jsonb);
drop function if exists mf_import_mapping_check(jsonb);
drop function if exists mf_col_index(text);
drop table if exists import_mappings_mf;

-- 2A versions, verbatim
create or replace function mf_quotation_put_items(p_id uuid, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  r record;
  v_qty numeric;     -- inputs rounded to what the columns store FIRST, then the line computed from them,
  v_price numeric;   -- so line_total always equals round(quantity * unit_price, 2) - discount_amount
  v_disc numeric;    -- as stored (and as the form previews it)
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ต้องมีรายการอย่างน้อย 1 รายการ' using errcode = 'P0001';
  end if;
  delete from quotation_items_mf where quotation_id = p_id;
  for r in
    select x.*, o.ord
      from jsonb_array_elements(p_items) with ordinality as o(e, ord),
           jsonb_to_record(o.e) as x(item_code text, description text, group_name text, unit text,
                                     quantity numeric, unit_price numeric, discount_amount numeric, product_id uuid)
  loop
    if btrim(coalesce(r.description, '')) = '' then
      raise exception 'รายการที่ % ต้องมีรายละเอียด', r.ord using errcode = 'P0001';
    end if;
    v_qty := round(r.quantity, 3);
    v_price := round(r.unit_price, 2);
    v_disc := round(coalesce(r.discount_amount, 0), 2);
    if v_qty is null or v_qty <= 0 then
      raise exception 'รายการที่ % จำนวนต้องมากกว่า 0', r.ord using errcode = 'P0001';
    end if;
    if v_price is null or v_price < 0 then
      raise exception 'รายการที่ % ราคาต่อหน่วยต้องไม่ติดลบ', r.ord using errcode = 'P0001';
    end if;
    if v_disc < 0 then
      raise exception 'รายการที่ % ส่วนลดต้องไม่ติดลบ', r.ord using errcode = 'P0001';
    end if;
    if v_disc > round(v_qty * v_price, 2) then
      raise exception 'รายการที่ % ส่วนลดมากกว่ามูลค่ารายการ', r.ord using errcode = 'P0001';
    end if;
    insert into quotation_items_mf (quotation_id, line_no, item_code, description, group_name, unit,
                                    quantity, unit_price, discount_amount, line_total, product_id)
    values (p_id, r.ord, nullif(btrim(coalesce(r.item_code, '')), ''), btrim(r.description),
            nullif(btrim(coalesce(r.group_name, '')), ''), nullif(btrim(coalesce(r.unit, '')), ''),
            v_qty, v_price, v_disc, round(v_qty * v_price, 2) - v_disc, r.product_id);
  end loop;
  select count(*) into n from quotation_items_mf where quotation_id = p_id;
  return n;
end $$;
revoke all on function mf_quotation_put_items(uuid, jsonb) from public, anon, authenticated;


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
                                  quantity, unit_price, discount_amount, line_total, product_id)
  select v_new, line_no, item_code, description, group_name, unit, quantity, unit_price, discount_amount, line_total, product_id
    from quotation_items_mf where quotation_id = src.id order by line_no;
  perform mf_quotation_recalc(v_new);

  insert into quotation_events_mf (quotation_id, action, actor, detail)
  values (v_new, 'revision_created', auth.uid(), jsonb_build_object('from', src.id, 'from_revision', src.revision_no));
  return jsonb_build_object('id', v_new, 'revision_no', v_rev);
end $$;
revoke all on function create_quotation_revision(uuid) from public, anon;
grant execute on function create_quotation_revision(uuid) to authenticated;

-- 2C version, verbatim
create or replace function mf_supplier_quote_put_items(p_id uuid, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  r record;
  v_qty numeric;
  v_price numeric;
  v_disc numeric;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ต้องมีรายการอย่างน้อย 1 รายการ' using errcode = 'P0001';
  end if;
  delete from supplier_quote_items_mf where supplier_quote_id = p_id;
  for r in
    select x.*, o.ord
      from jsonb_array_elements(p_items) with ordinality as o(e, ord),
           jsonb_to_record(o.e) as x(item_code text, description text, group_name text, unit text,
                                     quantity numeric, unit_price numeric, discount_amount numeric)
  loop
    if btrim(coalesce(r.description, '')) = '' then
      raise exception 'รายการที่ % ต้องมีรายละเอียด', r.ord using errcode = 'P0001';
    end if;
    v_qty := round(r.quantity, 3);
    v_price := round(r.unit_price, 2);
    v_disc := round(coalesce(r.discount_amount, 0), 2);
    if v_qty is null or v_qty <= 0 then
      raise exception 'รายการที่ % จำนวนต้องมากกว่า 0', r.ord using errcode = 'P0001';
    end if;
    if v_price is null or v_price < 0 then
      raise exception 'รายการที่ % ราคาต่อหน่วยต้องไม่ติดลบ', r.ord using errcode = 'P0001';
    end if;
    if v_disc < 0 then
      raise exception 'รายการที่ % ส่วนลดต้องไม่ติดลบ', r.ord using errcode = 'P0001';
    end if;
    if v_disc > round(v_qty * v_price, 2) then
      raise exception 'รายการที่ % ส่วนลดมากกว่ามูลค่ารายการ', r.ord using errcode = 'P0001';
    end if;
    insert into supplier_quote_items_mf (supplier_quote_id, line_no, item_code, description, group_name, unit,
                                         quantity, unit_price, discount_amount, line_total)
    values (p_id, r.ord, nullif(btrim(coalesce(r.item_code, '')), ''), btrim(r.description),
            nullif(btrim(coalesce(r.group_name, '')), ''), nullif(btrim(coalesce(r.unit, '')), ''),
            v_qty, v_price, v_disc, round(v_qty * v_price, 2) - v_disc);
  end loop;
  select count(*) into n from supplier_quote_items_mf where supplier_quote_id = p_id;
  return n;
end $$;
revoke all on function mf_supplier_quote_put_items(uuid, jsonb) from public, anon, authenticated;

drop function if exists mf_item_price(bigint, numeric, numeric, numeric);
alter table quotation_items_mf drop constraint if exists quotation_items_mf_split_ck;
alter table quotation_items_mf drop column if exists material_unit_price;
alter table quotation_items_mf drop column if exists labour_unit_price;
alter table supplier_quote_items_mf drop constraint if exists supplier_quote_items_mf_split_ck;
alter table supplier_quote_items_mf drop column if exists material_unit_price;
alter table supplier_quote_items_mf drop column if exists labour_unit_price;

commit;
