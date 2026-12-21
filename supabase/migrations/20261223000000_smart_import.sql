-- MINDFORM Smart Document Import: material / labour split on quotation lines, and saved column mappings.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only, additive. Requires Phase 1, 2A, 2B, 2C.
-- Does NOT modify or backfill existing rows: existing lines keep material/labour NULL ("not split").
-- Apply only after owner approval (AGENTS.md §4.5).
--
-- 1) Material / labour (owner decision D1): two optional columns on sales AND supplier quotation lines.
--    unit_price stays the price the totals use; when the split is given it must equal material + labour, so
--    every total, rounding rule and report is unchanged. Kept through import -> edit -> new revision.
-- 2) Saved mappings (owner decision D2): admin-only, and by construction free of customer data and prices. A mapping
--    stores only a SHA-256 of the header labels (not the labels), the header row position, the column range,
--    field -> column LETTER, and a few enumerated options. Anything else is refused by the database.

begin;

-- ---------------------------------------------------------------------------
-- 1) Material / labour split
-- ---------------------------------------------------------------------------
alter table quotation_items_mf add column if not exists material_unit_price numeric(14,2);
alter table quotation_items_mf add column if not exists labour_unit_price numeric(14,2);
alter table quotation_items_mf drop constraint if exists quotation_items_mf_split_ck;
alter table quotation_items_mf add constraint quotation_items_mf_split_ck check (
  (material_unit_price is null and labour_unit_price is null)
  or (material_unit_price is not null and labour_unit_price is not null
      and material_unit_price >= 0 and labour_unit_price >= 0 and material_unit_price + labour_unit_price = unit_price));

alter table supplier_quote_items_mf add column if not exists material_unit_price numeric(14,2);
alter table supplier_quote_items_mf add column if not exists labour_unit_price numeric(14,2);
alter table supplier_quote_items_mf drop constraint if exists supplier_quote_items_mf_split_ck;
alter table supplier_quote_items_mf add constraint supplier_quote_items_mf_split_ck check (
  (material_unit_price is null and labour_unit_price is null)
  or (material_unit_price is not null and labour_unit_price is not null
      and material_unit_price >= 0 and labour_unit_price >= 0 and material_unit_price + labour_unit_price = unit_price));

-- One rule for both tables: returns the unit price to store and the split (or nulls). Never adjusts a number to
-- make it fit: a unit price that is not material + labour is refused with both numbers in the message.
create or replace function mf_item_price(p_ord bigint, p_unit_price numeric, p_material numeric, p_labour numeric,
                                         out unit_price numeric, out material numeric, out labour numeric)
language plpgsql immutable set search_path = public as $$
begin
  if p_material is null and p_labour is null then
    unit_price := round(p_unit_price, 2);
    return;
  end if;
  if p_material is null or p_labour is null then
    raise exception 'รายการที่ % ต้องมีทั้งค่าวัสดุและค่าแรง (ใส่ 0 ได้) หรือไม่ใส่ทั้งคู่', p_ord using errcode = 'P0001';
  end if;
  material := round(p_material, 2);
  labour := round(p_labour, 2);
  if material < 0 or labour < 0 then
    raise exception 'รายการที่ % ค่าวัสดุและค่าแรงต้องไม่ติดลบ', p_ord using errcode = 'P0001';
  end if;
  if p_unit_price is not null and round(p_unit_price, 2) <> material + labour then
    raise exception 'รายการที่ % ราคาต่อหน่วย (%) ไม่เท่ากับค่าวัสดุ + ค่าแรง (% + % = %)',
      p_ord, round(p_unit_price, 2), material, labour, material + labour using errcode = 'P0001';
  end if;
  unit_price := material + labour;
end $$;
revoke all on function mf_item_price(bigint, numeric, numeric, numeric) from public, anon, authenticated;

-- 2A writer, now with the split. Same validation and rounding as before for lines without it.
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
revoke all on function mf_quotation_put_items(uuid, jsonb) from public, anon, authenticated;

-- 2C writer for supplier prices, now with the split.
create or replace function mf_supplier_quote_put_items(p_id uuid, p_items jsonb) returns int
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
  if exists (select 1 from supplier_quote_items_mf where supplier_quote_id = p_id
                and (material_unit_price is not null or labour_unit_price is not null))
     and not exists (select 1 from jsonb_array_elements(p_items) e
                      where jsonb_typeof(e) = 'object' and (e ? 'material_unit_price' or e ? 'labour_unit_price')) then
    raise exception 'รายการเดิมมีค่าวัสดุ/ค่าแรง แต่ข้อมูลที่ส่งมาไม่มีช่องนี้ (หน้าจอเป็นเวอร์ชันเก่า) — ไม่ได้บันทึก กรุณาโหลดหน้าใหม่แล้วบันทึกอีกครั้ง'
      using errcode = 'P0001';
  end if;
  delete from supplier_quote_items_mf where supplier_quote_id = p_id;
  for r in
    select x.*, o.ord
      from jsonb_array_elements(p_items) with ordinality as o(e, ord),
           jsonb_to_record(o.e) as x(item_code text, description text, group_name text, unit text,
                                     quantity numeric, unit_price numeric, discount_amount numeric,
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
    insert into supplier_quote_items_mf (supplier_quote_id, line_no, item_code, description, group_name, unit,
                                         quantity, unit_price, discount_amount, line_total,
                                         material_unit_price, labour_unit_price)
    values (p_id, r.ord, nullif(btrim(coalesce(r.item_code, '')), ''), btrim(r.description),
            nullif(btrim(coalesce(r.group_name, '')), ''), nullif(btrim(coalesce(r.unit, '')), ''),
            v_qty, p.unit_price, v_disc, round(v_qty * p.unit_price, 2) - v_disc, p.material, p.labour);
  end loop;
  select count(*) into n from supplier_quote_items_mf where supplier_quote_id = p_id;
  return n;
end $$;
revoke all on function mf_supplier_quote_put_items(uuid, jsonb) from public, anon, authenticated;

-- 2A revision, now copying the split (everything else verbatim).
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
revoke all on function create_quotation_revision(uuid) from public, anon;
grant execute on function create_quotation_revision(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2) Saved column mappings — structure only, never customer data or prices
-- ---------------------------------------------------------------------------
create table if not exists import_mappings_mf (
  id           uuid primary key default gen_random_uuid(),
  purpose      text not null check (purpose in ('sales', 'supplier')),
  header_hash  text not null check (header_hash ~ '^[0-9a-f]{64}$'),   -- SHA-256 of the normalised header labels
  spec         jsonb not null,                                          -- validated by mf_import_mapping_check
  created_by   uuid,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  use_count    int not null default 1 check (use_count > 0),
  archived_at  timestamptz
);
create unique index if not exists import_mappings_mf_active_uq on import_mappings_mf (purpose, header_hash) where archived_at is null;

-- "A".."ZZ" -> 1..702
create or replace function mf_col_index(p text) returns int
language sql immutable set search_path = public as $$
  select case when p ~ '^[A-Z]$' then ascii(p) - 64
              when p ~ '^[A-Z]{2}$' then (ascii(substr(p, 1, 1)) - 64) * 26 + ascii(substr(p, 2, 1)) - 64 end
$$;
revoke all on function mf_col_index(text) from public, anon, authenticated;

-- The whole allowed shape. Every key and value is checked; free text has nowhere to go.
--   { "header_start": 1..500, "header_rows": 1..3, "col_from": "A", "col_to": "K",
--     "fields": { <field>: "<letter within the range>" ... },
--     "options": { "line_discount": "amount" | "percent" } }
create or replace function mf_import_mapping_check(p_spec jsonb) returns void
language plpgsql immutable set search_path = public as $$
declare
  k text;
  v jsonb;
  v_from int;
  v_to int;
  v_fields text[] := array['description', 'item_code', 'group_name', 'unit', 'quantity', 'unit_price', 'discount_amount',
                           'discount_percent', 'line_total', 'material_unit_price', 'material_amount',
                           'labour_unit_price', 'labour_amount'];
begin
  if p_spec is null or jsonb_typeof(p_spec) <> 'object' then
    raise exception 'รูปแบบ Mapping ไม่ถูกต้อง' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(p_spec) loop
    if k not in ('header_start', 'header_rows', 'col_from', 'col_to', 'fields', 'options') then
      raise exception 'Mapping มีข้อมูลที่ไม่อนุญาต (%)', k using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_spec->'header_start') <> 'number' or (p_spec->>'header_start') !~ '^\d+$'
     or (p_spec->>'header_start')::int not between 1 and 500 then
    raise exception 'Mapping: แถวหัวตารางต้องเป็น 1–500' using errcode = '22023';
  end if;
  if jsonb_typeof(p_spec->'header_rows') <> 'number' or (p_spec->>'header_rows') !~ '^[123]$' then
    raise exception 'Mapping: จำนวนแถวหัวตารางต้องเป็น 1–3' using errcode = '22023';
  end if;
  v_from := mf_col_index(p_spec->>'col_from');
  v_to := mf_col_index(p_spec->>'col_to');
  if jsonb_typeof(p_spec->'col_from') <> 'string' or jsonb_typeof(p_spec->'col_to') <> 'string'
     or v_from is null or v_to is null or v_from > v_to then
    raise exception 'Mapping: ช่วงคอลัมน์ไม่ถูกต้อง' using errcode = '22023';
  end if;
  if jsonb_typeof(p_spec->'fields') <> 'object' or not (p_spec->'fields' ? 'description') then
    raise exception 'Mapping: ต้องมีคอลัมน์รายละเอียด' using errcode = '22023';
  end if;
  for k, v in select * from jsonb_each(p_spec->'fields') loop
    if not (k = any (v_fields)) then
      raise exception 'Mapping: ไม่รู้จักช่อง %', k using errcode = '22023';
    end if;
    if jsonb_typeof(v) <> 'string' or mf_col_index(v #>> '{}') is null
       or mf_col_index(v #>> '{}') not between v_from and v_to then
      raise exception 'Mapping: คอลัมน์ของ % ต้องเป็นตัวอักษรคอลัมน์ในช่วงที่เลือก', k using errcode = '22023';
    end if;
  end loop;
  if p_spec ? 'options' then
    if jsonb_typeof(p_spec->'options') <> 'object' then
      raise exception 'Mapping: options ไม่ถูกต้อง' using errcode = '22023';
    end if;
    for k, v in select * from jsonb_each(p_spec->'options') loop
      if not (k = 'line_discount' and v #>> '{}' in ('amount', 'percent')) then
        raise exception 'Mapping: ตัวเลือก % ไม่อนุญาต', k using errcode = '22023';
      end if;
    end loop;
  end if;
end $$;
revoke all on function mf_import_mapping_check(jsonb) from public, anon, authenticated;

-- Save (or refresh) the mapping for this header layout. Same layout again = same row, use_count + 1.
create or replace function save_import_mapping(p_purpose text, p_header_hash text, p_spec jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform mf_require_quotation_admin();
  if p_purpose not in ('sales', 'supplier') then
    raise exception 'ประเภท Mapping ต้องเป็น sales หรือ supplier' using errcode = '22023';
  end if;
  if p_header_hash is null or p_header_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'รหัสหัวตารางไม่ถูกต้อง' using errcode = '22023';
  end if;
  perform mf_import_mapping_check(p_spec);
  update import_mappings_mf
     set spec = p_spec, last_used_at = now(), use_count = use_count + 1
   where purpose = p_purpose and header_hash = p_header_hash and archived_at is null
  returning id into v_id;
  if v_id is null then
    insert into import_mappings_mf (purpose, header_hash, spec, created_by)
    values (p_purpose, p_header_hash, p_spec, auth.uid())
    returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id);
end $$;

-- Stop offering a mapping (kept, not deleted).
create or replace function archive_import_mapping(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform mf_require_quotation_admin();
  update import_mappings_mf set archived_at = now() where id = p_id and archived_at is null;
  if not found then
    raise exception 'ไม่พบ Mapping นี้' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', p_id);
end $$;

-- RLS + grants (same pattern as 2A/2B/2C): allowlisted admins read, writes only through the functions above
alter table import_mappings_mf enable row level security;
drop policy if exists mf_m1_restrict on import_mappings_mf;
drop policy if exists import_mappings_mf_admin_read on import_mappings_mf;
create policy mf_m1_restrict on import_mappings_mf as restrictive for all to authenticated using (mf_is_authorized()) with check (mf_is_authorized());
create policy import_mappings_mf_admin_read on import_mappings_mf for select to authenticated using (is_admin_mf(auth.uid()));
revoke all on import_mappings_mf from public, anon, authenticated;
grant select on import_mappings_mf to authenticated;

revoke all on function save_import_mapping(text, text, jsonb) from public, anon;
revoke all on function archive_import_mapping(uuid) from public, anon;
grant execute on function save_import_mapping(text, text, jsonb) to authenticated;
grant execute on function archive_import_mapping(uuid) to authenticated;

commit;
