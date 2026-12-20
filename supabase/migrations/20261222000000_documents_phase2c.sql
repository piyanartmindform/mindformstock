-- MINDFORM Documents — Phase 2C (AI OFF): supplier quotations kept apart from sales quotations, and the
-- "read with AI" path (PDF/photo -> extraction -> the same review/import as Excel/CSV), wired to a MOCK reader only.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only, additive. Requires Phase 1, 2A and 2B.
-- Does NOT modify or backfill existing rows. Apply only after owner approval (AGENTS.md §4.5).
--
-- Separation rule (owner decision): supplier prices are COSTS. They live in their own tables (supplier_quotes_mf,
-- supplier_quote_items_mf). project_values_mf (project sales value) reads quotations_mf only and is not touched, so
-- a supplier price can never be counted as sales value. A document is either a sales quotation or a supplier
-- quotation (project_documents_mf.doc_type); each import function accepts only its own kind.
--
-- Phase 3 hooks (no Phase 3 logic here): supplier quote items have stable ids and an optional product_id, so costs,
-- purchase orders and margins can point at them later. Amounts stay in the quotation's own currency; no exchange
-- rates or cross-currency totals (Phase 3).
--
-- AI: no AI provider is called by anything in this migration. save_ai_extraction() only stores a result produced by
-- the app's server route. AI reading is OFF in the database itself (runtime_settings_mf): a MOCK reader is accepted only
-- in a database marked as a test database, and no API role (anon, authenticated, service_role) can change that.
-- Document type corrections keep history (project_document_events_mf); nothing is deleted.
-- Access: admin + allowlist, enforced in every function; tables are SELECT-only for allowlisted admins.

begin;

-- ---------------------------------------------------------------------------
-- 1) Document type: supplier quotation
-- ---------------------------------------------------------------------------
alter table project_documents_mf drop constraint if exists project_documents_mf_doc_type_check;
alter table project_documents_mf add constraint project_documents_mf_doc_type_check
  check (doc_type in ('sales_quote', 'supplier_quote', 'other'));
-- a supplier quotation (cost) is never filed under a sales quotation, whichever function writes the row
alter table project_documents_mf drop constraint if exists project_documents_mf_supplier_no_sales_link_ck;
alter table project_documents_mf add constraint project_documents_mf_supplier_no_sales_link_ck
  check (doc_type <> 'supplier_quote' or quotation_id is null);

-- History of a document's own changes (type corrections). Rows are never updated or deleted.
create table if not exists project_document_events_mf (
  id          bigint generated always as identity primary key,
  document_id uuid not null references project_documents_mf(id) on delete restrict,
  action      text not null check (action in ('type_changed')),
  actor       uuid,
  at          timestamptz not null default now(),
  detail      jsonb not null default '{}'::jsonb
);
create index if not exists project_document_events_mf_doc_idx on project_document_events_mf (document_id, at);

-- ---------------------------------------------------------------------------
-- 1b) AI reading switch, enforced in the database (one row). Production = 'production' + 'off' (the defaults).
--     'mock' needs environment 'test' (constraint). Only the database owner can change it: no API role has any
--     privilege on this table, not even service_role. The local test setup marks its own database as 'test'.
--     A real reader ('live') does not exist in this phase; adding it needs a reviewed migration (owner C1–C6).
-- ---------------------------------------------------------------------------
create table if not exists runtime_settings_mf (
  id              boolean primary key default true check (id),
  environment     text not null default 'production' check (environment in ('production', 'test')),
  ai_extract_mode text not null default 'off' check (ai_extract_mode in ('off', 'mock')),
  updated_at      timestamptz not null default now(),
  constraint runtime_settings_mf_mock_only_in_test check (ai_extract_mode = 'off' or environment = 'test')
);
insert into runtime_settings_mf (id) values (true) on conflict (id) do nothing;
alter table runtime_settings_mf enable row level security;
revoke all on runtime_settings_mf from public, anon, authenticated, service_role;

create or replace function mf_ai_extract_mode() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select case when environment = 'test' then ai_extract_mode else 'off' end from runtime_settings_mf where id), 'off');
$$;
revoke all on function mf_ai_extract_mode() from public, anon, authenticated;

-- what the app may show: 'off' or 'mock' (not sensitive; signed-in users only)
create or replace function get_ai_extract_mode() returns text
language sql stable security definer set search_path = public as $$ select mf_ai_extract_mode() $$;

-- ---------------------------------------------------------------------------
-- 2) Supplier quotations (costs). One row = one quotation received from a supplier.
--    draft (just imported, check it) -> recorded (checked against the document) ; void (with reason) from either.
-- ---------------------------------------------------------------------------
create table if not exists supplier_quotes_mf (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references projects_mf(id) on delete restrict,
  document_id     uuid references project_documents_mf(id) on delete restrict,   -- source file
  supplier_name   text not null check (btrim(supplier_name) <> ''),
  doc_no          text,                                                          -- the supplier's own number
  doc_date        date,
  valid_until     date,
  status          text not null default 'draft' check (status in ('draft', 'recorded', 'void')),
  currency        text not null default 'THB' check (currency ~ '^[A-Z]{3}$'),   -- as quoted, never converted here
  vat_mode        text not null default 'exclusive' check (vat_mode in ('exclusive', 'inclusive', 'none')),
  vat_rate        numeric(5,2)  not null default 7 check (vat_rate >= 0 and vat_rate <= 100),
  discount_amount numeric(14,2) not null default 0 check (discount_amount >= 0),
  -- computed by mf_supplier_quote_recalc(), never sent by a client
  gross_amount    numeric(14,2) not null default 0,
  subtotal        numeric(14,2) not null default 0,
  vat_amount      numeric(14,2) not null default 0,
  total           numeric(14,2) not null default 0,
  notes           text,
  void_reason     text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_by      uuid,
  updated_at      timestamptz not null default now(),
  recorded_by     uuid,
  recorded_at     timestamptz,
  voided_by       uuid,
  voided_at       timestamptz,
  constraint supplier_quotes_mf_dates_check check (doc_date is null or valid_until is null or valid_until >= doc_date),
  constraint supplier_quotes_mf_void_reason_check check (status <> 'void' or btrim(coalesce(void_reason, '')) <> '')
);
create index if not exists supplier_quotes_mf_project_idx on supplier_quotes_mf (project_id, created_at desc);
create index if not exists supplier_quotes_mf_document_idx on supplier_quotes_mf (document_id) where document_id is not null;
-- the same supplier number twice in one project is a duplicate (void ones don't count)
create unique index if not exists supplier_quotes_mf_doc_no_uq
  on supplier_quotes_mf (project_id, lower(btrim(supplier_name)), lower(btrim(doc_no)))
  where doc_no is not null and status <> 'void';

create table if not exists supplier_quote_items_mf (
  id              uuid primary key default gen_random_uuid(),   -- stable id: Phase 3 costs / POs can point here
  supplier_quote_id uuid not null references supplier_quotes_mf(id) on delete restrict,
  line_no         int  not null check (line_no > 0),
  item_code       text,
  description     text not null check (btrim(description) <> ''),
  group_name      text,
  unit            text,
  quantity        numeric(12,3) not null check (quantity > 0),
  unit_price      numeric(14,2) not null check (unit_price >= 0),
  discount_amount numeric(14,2) not null default 0 check (discount_amount >= 0),
  line_total      numeric(14,2) not null check (line_total >= 0),
  product_id      uuid references products_mf(id) on delete restrict,   -- optional; set by hand in Phase 3
  constraint supplier_quote_items_mf_line_uq unique (supplier_quote_id, line_no)
);
create index if not exists supplier_quote_items_mf_product_idx on supplier_quote_items_mf (product_id) where product_id is not null;

create table if not exists supplier_quote_events_mf (
  id                bigint generated always as identity primary key,
  supplier_quote_id uuid not null references supplier_quotes_mf(id) on delete restrict,
  action            text not null check (action in ('imported', 'recorded', 'voided')),
  actor             uuid,
  at                timestamptz not null default now(),
  detail            jsonb not null default '{}'::jsonb
);
create index if not exists supplier_quote_events_mf_quote_idx on supplier_quote_events_mf (supplier_quote_id, at);

-- an extraction is applied to a sales quotation OR a supplier quotation, never both
alter table document_extractions_mf add column if not exists supplier_quote_id uuid references supplier_quotes_mf(id) on delete restrict;
-- idempotency key of the call that APPLIED an AI result (request_id is the key of the call that created the row)
alter table document_extractions_mf add column if not exists apply_request_id uuid unique;
alter table document_extractions_mf drop constraint if exists document_extractions_mf_applied_ck;
alter table document_extractions_mf add constraint document_extractions_mf_applied_ck check (
  (quotation_id is null or supplier_quote_id is null)
  and (status <> 'applied' or quotation_id is not null or supplier_quote_id is not null));
create index if not exists document_extractions_mf_supplier_quote_idx on document_extractions_mf (supplier_quote_id) where supplier_quote_id is not null;

-- ---------------------------------------------------------------------------
-- 3) RLS + grants (same pattern as 2A/2B): read for allowlisted admins only, no direct writes
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['supplier_quotes_mf', 'supplier_quote_items_mf', 'supplier_quote_events_mf', 'project_document_events_mf'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists mf_m1_restrict on %I', t);
    execute format('drop policy if exists %I on %I', t || '_admin_read', t);
    execute format('create policy mf_m1_restrict on %I as restrictive for all to authenticated using (mf_is_authorized()) with check (mf_is_authorized())', t);
    execute format('create policy %I on %I for select to authenticated using (is_admin_mf(auth.uid()))', t || '_admin_read', t);
    execute format('revoke all on %I from public, anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 4) Internal helpers (not callable by clients)
-- ---------------------------------------------------------------------------

-- Same money rules as mf_quotation_recalc (2A)
create or replace function mf_supplier_quote_recalc(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  q supplier_quotes_mf%rowtype;
  v_gross numeric(14,2);
  v_after numeric(14,2);
  v_sub numeric(14,2);
  v_vat numeric(14,2);
begin
  select * into q from supplier_quotes_mf where id = p_id;
  select coalesce(sum(line_total), 0) into v_gross from supplier_quote_items_mf where supplier_quote_id = p_id;
  if q.discount_amount > v_gross then
    raise exception 'ส่วนลดท้ายเอกสาร (%) มากกว่ายอดรวมรายการ (%)', q.discount_amount, v_gross using errcode = 'P0001';
  end if;
  v_after := v_gross - q.discount_amount;
  if q.vat_mode = 'exclusive' then
    v_sub := v_after;
    v_vat := round(v_sub * q.vat_rate / 100, 2);
  elsif q.vat_mode = 'inclusive' then
    v_sub := round(v_after * 100 / (100 + q.vat_rate), 2);
    v_vat := v_after - v_sub;
  else
    v_sub := v_after;
    v_vat := 0;
  end if;
  update supplier_quotes_mf
     set gross_amount = v_gross, subtotal = v_sub, vat_amount = v_vat, total = v_sub + v_vat
   where id = p_id;
end $$;
revoke all on function mf_supplier_quote_recalc(uuid) from public, anon, authenticated;

-- Same item rules as mf_quotation_put_items (2A)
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

-- Start of every import (sales or supplier, Excel/CSV or AI): lock the document, recognise a repeated call,
-- and refuse anything that would mix the two kinds. Returns {"repeated": {...}} or {"method": ..., ...}.
create or replace function mf_import_prepare(
  p_document_id uuid, p_request_id uuid, p_extraction_id uuid, p_purpose text, p_warnings jsonb, p_document_totals jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  d project_documents_mf%rowtype;
  x document_extractions_mf%rowtype;
  v_prev document_extractions_mf%rowtype;
  v_method text;
  v_totals jsonb := coalesce(p_document_totals, '{}'::jsonb);
begin
  -- FOR UPDATE: imports of the same document queue here, one at a time (see 2B)
  select * into d from project_documents_mf where id = p_document_id for update;
  if d.id is null then
    raise exception 'ไม่พบเอกสาร' using errcode = 'P0001';
  end if;
  if p_request_id is not null then
    select * into v_prev from document_extractions_mf where request_id = p_request_id or apply_request_id = p_request_id;
    if v_prev.id is not null then
      if v_prev.document_id <> d.id then
        raise exception 'รหัสคำขอนำเข้านี้ถูกใช้กับเอกสารอื่นแล้ว' using errcode = 'P0001';
      end if;
      if v_prev.status = 'applied' then
        return jsonb_build_object('repeated', jsonb_build_object(
          'quotation_id', v_prev.quotation_id, 'supplier_quote_id', v_prev.supplier_quote_id,
          'extraction_id', v_prev.id, 'repeated', true));
      end if;
    end if;
  end if;
  if d.archived_at is not null then
    raise exception 'เอกสารนี้ถูกเก็บถาวร นำกลับมาก่อนจึงนำเข้าได้' using errcode = 'P0001';
  end if;
  if p_purpose = 'sales' and d.doc_type = 'supplier_quote' then
    raise exception 'เอกสารนี้เป็นใบเสนอราคาจาก Supplier (ต้นทุน) นำเข้าเป็นใบเสนอราคาขายไม่ได้' using errcode = 'P0001',
      hint = 'นำเข้าเป็นราคา Supplier แทน หรือเปลี่ยนประเภทเอกสารถ้าเลือกผิด';
  end if;
  if p_purpose = 'supplier' and d.doc_type <> 'supplier_quote' then
    raise exception 'เอกสารนี้ไม่ได้เป็นประเภท "ใบเสนอราคาจาก Supplier"' using errcode = 'P0001',
      hint = 'เปลี่ยนประเภทเอกสารก่อน ถ้าเป็นราคาจาก Supplier จริง';
  end if;

  if p_extraction_id is not null then
    if mf_ai_extract_mode() = 'off' then
      raise exception 'การอ่านเอกสารอัตโนมัติปิดอยู่ในระบบนี้ — นำเข้าจากผลการอ่านไม่ได้' using errcode = 'P0001';
    end if;
    select * into x from document_extractions_mf where id = p_extraction_id for update;
    if x.id is null or x.document_id <> d.id or x.method <> 'ai' then
      raise exception 'ไม่พบผลการอ่านของเอกสารนี้' using errcode = 'P0001';
    end if;
    if x.status <> 'extracted' then
      raise exception 'ผลการอ่านนี้ถูกใช้ไปแล้ว — อ่านเอกสารใหม่ถ้าต้องการนำเข้าอีกครั้ง' using errcode = 'P0001';
    end if;
    v_method := 'ai';
  else
    v_method := case d.file_kind when 'xlsx' then 'excel' when 'csv' then 'csv' end;
    if v_method is null then
      raise exception 'นำเข้าโดยตรงได้จากไฟล์ Excel (XLSX) หรือ CSV เท่านั้น — PDF/รูปต้องอ่านข้อมูลก่อน' using errcode = 'P0001';
    end if;
  end if;

  if p_warnings is not null and jsonb_typeof(p_warnings) <> 'array' then
    raise exception 'warnings ต้องเป็น array' using errcode = 'P0001';
  end if;
  if jsonb_typeof(v_totals) <> 'object'
     or exists (select 1 from jsonb_each(v_totals) e
                where e.key not in ('subtotal', 'vat', 'total')
                   or jsonb_typeof(e.value) <> 'string'
                   or (e.value #>> '{}') !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$') then
    raise exception 'ยอดจากเอกสารต้นฉบับไม่ถูกต้อง (รับ subtotal, vat, total เป็นตัวเลข 2 ตำแหน่ง)' using errcode = 'P0001';
  end if;
  return jsonb_build_object('method', v_method, 'project_id', d.project_id, 'file_name', d.file_name,
                            'linked_quotation_id', d.quotation_id);
end $$;
revoke all on function mf_import_prepare(uuid, uuid, uuid, text, jsonb, jsonb) from public, anon, authenticated;

-- Compare the totals printed in the document with the totals the database computed (2B rule, shared).
-- Returns {"compared": {...}, "mismatch": bool, "warnings": [...]}
create or replace function mf_totals_check(p_document_totals jsonb, p_system jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  v_totals jsonb := coalesce(p_document_totals, '{}'::jsonb);
  v_check jsonb := '{}'::jsonb;
  v_warn jsonb := '[]'::jsonb;
  v_mismatch boolean := false;
  v_key text;
  v_label text;
  v_doc numeric;
  v_ours numeric;
begin
  for v_key, v_label in select * from (values ('subtotal', 'ยอดก่อน VAT'), ('vat', 'VAT'), ('total', 'ยอดสุทธิ')) t(k, l) loop
    if v_totals ? v_key then
      v_doc := (v_totals->>v_key)::numeric;
      v_ours := (p_system->>v_key)::numeric;
      v_check := v_check || jsonb_build_object(v_key, jsonb_build_object('document', v_doc, 'system', v_ours, 'difference', v_ours - v_doc));
      if v_doc <> v_ours then
        v_mismatch := true;
        v_warn := v_warn || jsonb_build_array(format('%s ในเอกสารต้นฉบับ %s ไม่ตรงกับที่ระบบคำนวณ %s (ต่าง %s)',
                                                     v_label, mf_baht_text(v_doc), mf_baht_text(v_ours), mf_baht_text(v_ours - v_doc)));
      end if;
    end if;
  end loop;
  return jsonb_build_object('compared', v_check, 'mismatch', v_mismatch, 'warnings', v_warn);
end $$;
revoke all on function mf_totals_check(jsonb, jsonb) from public, anon, authenticated;

-- End of every import: record what was imported. Excel/CSV -> a new 'applied' extraction row; AI -> the existing
-- 'extracted' row becomes 'applied' (its raw reader output is kept, the reviewed rows are added under "applied").
create or replace function mf_import_finish(
  p_document_id uuid, p_method text, p_extraction_id uuid, p_source jsonb, p_applied jsonb, p_warnings jsonb,
  p_quotation_id uuid, p_supplier_quote_id uuid, p_request_id uuid
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_ext uuid;
begin
  if p_extraction_id is null then
    insert into document_extractions_mf (document_id, method, status, source, result, warnings, quotation_id,
                                         supplier_quote_id, request_id, created_by)
    values (p_document_id, p_method, 'applied', coalesce(p_source, '{}'::jsonb), p_applied, p_warnings,
            p_quotation_id, p_supplier_quote_id, p_request_id, auth.uid())
    returning id into v_ext;
  else
    update document_extractions_mf
       set status = 'applied',
           result = coalesce(result, '{}'::jsonb) || jsonb_build_object('applied', p_applied,
                                                                         'totals_check', p_applied->'totals_check'),
           source = source || jsonb_build_object('review', coalesce(p_source, '{}'::jsonb)),
           warnings = p_warnings,
           quotation_id = p_quotation_id,
           supplier_quote_id = p_supplier_quote_id,
           apply_request_id = p_request_id
     where id = p_extraction_id
    returning id into v_ext;
  end if;
  return v_ext;
end $$;
revoke all on function mf_import_finish(uuid, text, uuid, jsonb, jsonb, jsonb, uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5) Client functions (admin only)
-- ---------------------------------------------------------------------------

-- Correct a document's type (e.g. a supplier quotation uploaded as a sales quotation). The file is not uploaded again
-- (the same bytes can't be stored twice in a project) and nothing is deleted:
--  - crossing the sales/supplier line needs everything imported from the document on the other side to be void first,
--    so a cost can never sit behind a live sales quotation or the other way round;
--  - a document that was used needs a reason; a link to a void sales quotation is cleared when it becomes a supplier
--    document, unread reader results are set aside ('discarded'); all of it is written to project_document_events_mf.
drop function if exists set_project_document_type(uuid, text); -- earlier 2C draft (never released)
create or replace function set_project_document_type(p_id uuid, p_doc_type text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  d project_documents_mf%rowtype;
  v_used boolean;
  v_block text;
  v_cleared uuid;
  v_discarded int := 0;
begin
  perform mf_require_quotation_admin();
  if p_doc_type not in ('sales_quote', 'supplier_quote', 'other') then
    raise exception 'ประเภทเอกสารไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  select * into d from project_documents_mf where id = p_id for update;
  if d.id is null then
    raise exception 'ไม่พบเอกสาร' using errcode = 'P0001';
  end if;
  if d.doc_type = p_doc_type then
    return jsonb_build_object('id', p_id, 'doc_type', p_doc_type, 'changed', false);
  end if;
  if d.archived_at is not null then
    raise exception 'เอกสารนี้ถูกเก็บถาวร นำกลับมาก่อนจึงเปลี่ยนประเภทได้' using errcode = 'P0001';
  end if;

  if p_doc_type = 'supplier_quote' then
    -- sales quotations imported from or linked to this document must all be void
    select string_agg(distinct format('%s Rev.%s', q.doc_no, q.revision_no), ', ') into v_block
      from quotations_mf q
     where q.status <> 'void'
       and (q.id = d.quotation_id
            or q.id in (select x.quotation_id from document_extractions_mf x where x.document_id = d.id and x.quotation_id is not null));
    if v_block is not null then
      raise exception 'เปลี่ยนเป็นใบเสนอราคาจาก Supplier ไม่ได้ เพราะยังมีใบเสนอราคาขายจากเอกสารนี้ที่ใช้งานอยู่: %', v_block
        using errcode = 'P0001', hint = 'ยกเลิกใบเสนอราคาขายนั้น (หรือยกเลิกการผูก) ก่อน แล้วจึงเปลี่ยนประเภท';
    end if;
  elsif d.doc_type = 'supplier_quote' then
    select string_agg(distinct s.supplier_name || coalesce(' · ' || s.doc_no, ''), ', ') into v_block
      from supplier_quotes_mf s
     where s.status <> 'void' and s.document_id = d.id;
    if v_block is not null then
      raise exception 'เปลี่ยนประเภทไม่ได้ เพราะยังมีราคา Supplier จากเอกสารนี้ที่ใช้งานอยู่: %', v_block
        using errcode = 'P0001', hint = 'ยกเลิกราคา Supplier นั้นก่อน แล้วจึงเปลี่ยนประเภท';
    end if;
  end if;

  v_used := d.quotation_id is not null
            or exists (select 1 from document_extractions_mf where document_id = d.id and status = 'applied');
  if v_used and btrim(coalesce(p_reason, '')) = '' then
    raise exception 'เอกสารนี้เคยใช้นำเข้าหรือผูกใบเสนอราคาแล้ว ต้องระบุเหตุผลในการเปลี่ยนประเภท' using errcode = 'P0001';
  end if;

  if p_doc_type = 'supplier_quote' and d.quotation_id is not null then
    v_cleared := d.quotation_id; -- void (checked above); the link stays in the history below
  end if;
  update document_extractions_mf set status = 'discarded'
   where document_id = d.id and method = 'ai' and status = 'extracted';
  get diagnostics v_discarded = row_count;

  update project_documents_mf
     set doc_type = p_doc_type, quotation_id = case when v_cleared is null then quotation_id else null end
   where id = p_id;
  insert into project_document_events_mf (document_id, action, actor, detail)
  values (p_id, 'type_changed', auth.uid(),
          jsonb_strip_nulls(jsonb_build_object('from', d.doc_type, 'to', p_doc_type,
            'reason', nullif(btrim(coalesce(p_reason, '')), ''), 'unlinked_quotation_id', v_cleared,
            'discarded_reads', nullif(v_discarded, 0))));
  return jsonb_build_object('id', p_id, 'doc_type', p_doc_type, 'changed', true);
end $$;

-- 2B function, now refusing to link a supplier document to a sales quotation
create or replace function link_project_document(p_id uuid, p_quotation_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d project_documents_mf%rowtype;
begin
  perform mf_require_quotation_admin();
  select * into d from project_documents_mf where id = p_id for update;
  if d.id is null then
    raise exception 'ไม่พบเอกสาร' using errcode = 'P0001';
  end if;
  if p_quotation_id is not null and d.doc_type = 'supplier_quote' then
    raise exception 'ใบเสนอราคาจาก Supplier ผูกกับใบเสนอราคาขายไม่ได้ (ต้นทุนไม่นับเป็นมูลค่างานขาย)' using errcode = 'P0001';
  end if;
  if p_quotation_id is not null and not exists (select 1 from quotations_mf where id = p_quotation_id and project_id = d.project_id) then
    raise exception 'ใบเสนอราคาที่เลือกไม่ได้อยู่ในโปรเจกต์นี้' using errcode = 'P0001';
  end if;
  update project_documents_mf set quotation_id = p_quotation_id where id = p_id;
  return jsonb_build_object('id', p_id);
end $$;

-- Store a reader result for a PDF/photo as an 'extracted' AI extraction (nothing is created from it yet).
-- Called by the app's server route after its reader ran; in Phase 2C that reader is a MOCK or switched off.
-- p_result: {"header": {...}, "items": [{...}], "totals": {"subtotal","vat","total"}, "mock": bool}
create or replace function save_ai_extraction(
  p_document_id uuid, p_model text, p_result jsonb, p_request_id uuid,
  p_input_tokens int default null, p_output_tokens int default null, p_est_cost_usd numeric default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  d project_documents_mf%rowtype;
  v_prev document_extractions_mf%rowtype;
  v_id uuid;
begin
  perform mf_require_quotation_admin();
  -- AI off is enforced here, not only in the app: only a test database may store (mock) reader results
  if mf_ai_extract_mode() = 'off' then
    raise exception 'การอ่านเอกสารอัตโนมัติปิดอยู่ในระบบนี้' using errcode = 'P0001';
  end if;
  if p_model is distinct from 'mock' or p_result->>'mock' is distinct from 'true'
     or p_input_tokens is not null or p_output_tokens is not null or p_est_cost_usd is not null then
    raise exception 'ระบบนี้รับเฉพาะผลจำลอง (mock) — ยังไม่เปิดใช้ AI จริง' using errcode = 'P0001';
  end if;
  select * into d from project_documents_mf where id = p_document_id for update;
  if d.id is null then
    raise exception 'ไม่พบเอกสาร' using errcode = 'P0001';
  end if;
  if p_request_id is not null then
    select * into v_prev from document_extractions_mf where request_id = p_request_id;
    if v_prev.id is not null then
      if v_prev.document_id <> d.id then
        raise exception 'รหัสคำขอนี้ถูกใช้กับเอกสารอื่นแล้ว' using errcode = 'P0001';
      end if;
      return jsonb_build_object('extraction_id', v_prev.id, 'repeated', true);
    end if;
  end if;
  if d.archived_at is not null then
    raise exception 'เอกสารนี้ถูกเก็บถาวร นำกลับมาก่อนจึงอ่านข้อมูลได้' using errcode = 'P0001';
  end if;
  if d.file_kind not in ('pdf', 'image') then
    raise exception 'อ่านข้อมูลอัตโนมัติได้เฉพาะ PDF หรือรูปภาพ — Excel/CSV ใช้การนำเข้าตามปกติ' using errcode = 'P0001';
  end if;
  if btrim(coalesce(p_model, '')) = '' then
    raise exception 'ต้องระบุตัวอ่าน (model)' using errcode = 'P0001';
  end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' or jsonb_typeof(p_result->'items') is distinct from 'array' then
    raise exception 'ผลการอ่านไม่ถูกต้อง (ต้องมี items)' using errcode = 'P0001';
  end if;
  if coalesce(p_input_tokens, 0) < 0 or coalesce(p_output_tokens, 0) < 0 or coalesce(p_est_cost_usd, 0) < 0 then
    raise exception 'ตัวเลขการใช้งานต้องไม่ติดลบ' using errcode = 'P0001';
  end if;
  insert into document_extractions_mf (document_id, method, status, source, result, model, input_tokens, output_tokens,
                                       est_cost_usd, request_id, created_by)
  values (d.id, 'ai', 'extracted', jsonb_build_object('file_name', d.file_name, 'doc_type', d.doc_type, 'model', btrim(p_model)),
          p_result, btrim(p_model), p_input_tokens, p_output_tokens, p_est_cost_usd, p_request_id, auth.uid())
  returning id into v_id;
  return jsonb_build_object('extraction_id', v_id);
end $$;

-- 2B sales import, now also from a reviewed AI extraction (p_extraction_id) and refusing supplier documents.
-- Same behaviour as 2B otherwise: always a DRAFT, totals compared and stored, idempotent per p_request_id.
drop function if exists import_quotation_from_document(uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid);
create or replace function import_quotation_from_document(
  p_document_id uuid, p_base_quotation_id uuid, p_series_name text, p_header jsonb, p_items jsonb,
  p_source jsonb default '{}'::jsonb, p_warnings jsonb default '[]'::jsonb,
  p_document_totals jsonb default null, p_request_id uuid default null, p_extraction_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_prep jsonb;
  v_q uuid;
  v_base quotations_mf%rowtype;
  v_header jsonb := coalesce(p_header, '{}'::jsonb);
  v_project uuid;
  v_sys jsonb;
  v_chk jsonb;
  v_warnings jsonb;
  v_ext uuid;
  v_mismatch boolean;
begin
  perform mf_require_quotation_admin();
  v_prep := mf_import_prepare(p_document_id, p_request_id, p_extraction_id, 'sales', p_warnings, p_document_totals);
  if v_prep ? 'repeated' then
    return v_prep->'repeated';
  end if;
  v_project := (v_prep->>'project_id')::uuid;

  if p_base_quotation_id is null then
    v_q := (save_quotation_draft(null, v_project, p_series_name, v_header, p_items)->>'id')::uuid;
  else
    select * into v_base from quotations_mf where id = p_base_quotation_id;
    if v_base.id is null or v_base.project_id <> v_project then
      raise exception 'ใบเสนอราคาที่เลือกไม่ได้อยู่ในโปรเจกต์ของเอกสารนี้' using errcode = 'P0001';
    end if;
    v_q := (create_quotation_revision(p_base_quotation_id)->>'id')::uuid;
    if coalesce(btrim(v_header->>'doc_no'), '') = '' then
      v_header := v_header || jsonb_build_object('doc_no', v_base.doc_no);
    end if;
    perform save_quotation_draft(v_q, null, null, v_header, p_items);
  end if;

  select jsonb_build_object('subtotal', subtotal, 'vat', vat_amount, 'total', total) into v_sys from quotations_mf where id = v_q;
  v_chk := mf_totals_check(p_document_totals, v_sys);
  v_mismatch := (v_chk->>'mismatch')::boolean;
  v_warnings := (v_chk->'warnings') || coalesce(p_warnings, '[]'::jsonb); -- totals first
  v_ext := mf_import_finish(p_document_id, v_prep->>'method', p_extraction_id, p_source,
             jsonb_build_object('header', v_header, 'items', p_items,
                                'totals_check', jsonb_build_object('compared', v_chk->'compared', 'system', v_sys, 'mismatch', v_mismatch)),
             v_warnings, v_q, null, p_request_id);

  insert into quotation_events_mf (quotation_id, action, actor, detail)
  values (v_q, 'imported', auth.uid(),
          jsonb_build_object('document_id', p_document_id, 'file_name', v_prep->>'file_name', 'extraction_id', v_ext,
                             'method', v_prep->>'method', 'warnings', jsonb_array_length(v_warnings), 'totals_mismatch', v_mismatch));

  if v_prep->>'linked_quotation_id' is null then
    update project_documents_mf set quotation_id = v_q where id = p_document_id;
  end if;
  return jsonb_build_object('quotation_id', v_q, 'extraction_id', v_ext, 'totals_mismatch', v_mismatch);
end $$;

-- Import a supplier quotation (Excel/CSV, or a reviewed AI extraction) as a DRAFT supplier quote (cost side).
-- p_header: {supplier_name*, doc_no, doc_date, valid_until, currency, vat_mode, vat_rate, discount_amount, notes}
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

  begin
    insert into supplier_quotes_mf (project_id, document_id, supplier_name, doc_no, doc_date, valid_until, status, currency,
                                    vat_mode, vat_rate, discount_amount, notes, created_by, updated_by)
    values ((v_prep->>'project_id')::uuid, p_document_id, v_supplier, v_doc_no,
            nullif(v_h->>'doc_date', '')::date, nullif(v_h->>'valid_until', '')::date, 'draft', v_currency,
            v_vat_mode, v_vat_rate, round(coalesce(nullif(v_disc_raw, '')::numeric, 0), 2),
            nullif(btrim(coalesce(v_h->>'notes', '')), ''), auth.uid(), auth.uid())
    returning id into v_id;
  exception when unique_violation then
    raise exception 'โปรเจกต์นี้มีราคาจาก % เลขที่ % แล้ว', v_supplier, v_doc_no using errcode = 'P0001',
      hint = 'ถ้าเป็นฉบับใหม่ของ Supplier ให้ยกเลิกฉบับเดิมก่อน หรือใช้เลขที่ที่ถูกต้อง';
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

-- Draft -> recorded: the admin checked it against the document. Recorded quotes are not edited (void + re-import).
create or replace function record_supplier_quote(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  perform mf_require_quotation_admin();
  select status into v_status from supplier_quotes_mf where id = p_id for update;
  if v_status is null then
    raise exception 'ไม่พบราคาจาก Supplier' using errcode = 'P0001';
  end if;
  if v_status <> 'draft' then
    raise exception 'บันทึกได้เฉพาะฉบับร่าง' using errcode = 'P0001';
  end if;
  update supplier_quotes_mf set status = 'recorded', recorded_by = auth.uid(), recorded_at = now(),
                                updated_by = auth.uid(), updated_at = now()
   where id = p_id;
  insert into supplier_quote_events_mf (supplier_quote_id, action, actor) values (p_id, 'recorded', auth.uid());
  return jsonb_build_object('id', p_id, 'status', 'recorded');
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

revoke all on function set_project_document_type(uuid, text, text) from public, anon;
revoke all on function get_ai_extract_mode() from public, anon;
revoke all on function link_project_document(uuid, uuid) from public, anon;
revoke all on function save_ai_extraction(uuid, text, jsonb, uuid, int, int, numeric) from public, anon;
revoke all on function import_quotation_from_document(uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, uuid) from public, anon;
revoke all on function import_supplier_quote_from_document(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, uuid) from public, anon;
revoke all on function record_supplier_quote(uuid) from public, anon;
revoke all on function void_supplier_quote(uuid, text) from public, anon;
grant execute on function set_project_document_type(uuid, text, text) to authenticated;
grant execute on function get_ai_extract_mode() to authenticated;
grant execute on function link_project_document(uuid, uuid) to authenticated;
grant execute on function save_ai_extraction(uuid, text, jsonb, uuid, int, int, numeric) to authenticated;
grant execute on function import_quotation_from_document(uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, uuid) to authenticated;
grant execute on function import_supplier_quote_from_document(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, uuid) to authenticated;
grant execute on function record_supplier_quote(uuid) to authenticated;
grant execute on function void_supplier_quote(uuid, text) to authenticated;

commit;
