-- Rollback for 20261231000000_purchase_orders.sql
-- SAFE ONLY while nothing was recorded with it (else it aborts: revert the app instead and keep the tables).
-- Order: revert the app first. Everything below is one transaction: writes are locked out, then checked, then changed.

begin;
set local lock_timeout = '10s'; -- a write is still running: stop, change nothing, try later

lock table projects_mf, project_costs_mf, project_cost_sets_mf, project_documents_mf, suppliers_mf, supplier_documents_mf, purchase_orders_mf, purchase_order_lines_mf in access exclusive mode;

do $$
declare n int;
begin
  select (select count(*) from suppliers_mf) + (select count(*) from supplier_documents_mf) + (select count(*) from purchase_orders_mf) into n;
  if n > 0 then
    raise exception 'Rollback aborted: % supplier / purchase record(s) exist. Revert app code instead.', n;
  end if;
  select count(*) into n from project_documents_mf where doc_type in ('purchase_order', 'supplier_bill');
  if n > 0 then
    raise exception 'Rollback aborted: % document(s) have a type that would no longer exist. Revert app code instead.', n;
  end if;
end $$;

drop trigger project_costs_mf_purchases on project_costs_mf;
drop trigger project_costs_mf_unit_guard on project_costs_mf;
drop trigger project_cost_sets_mf_purchases on project_cost_sets_mf;
drop trigger document_extractions_mf_ai_guard on document_extractions_mf;
drop function get_purchase_order(uuid);
drop function get_project_purchasing(uuid);
drop function move_purchases_and_save_cost_set(uuid, uuid, bigint, text, jsonb, int, jsonb, uuid);
drop function move_purchases_and_remove_cost(uuid, text, bigint, jsonb, uuid);
drop function move_purchases_and_choose_option(uuid, bigint, int, jsonb, uuid);
drop function void_purchase_order(uuid, int, text, uuid);
drop function cancel_po_remaining(uuid, int, text, text, uuid);
drop function revise_purchase_order(uuid, int, jsonb, jsonb, text, uuid);
drop function issue_purchase_order(uuid, int, text, uuid);
drop function save_purchase_order(uuid, uuid, int, jsonb, jsonb, uuid);
drop function save_supplier(uuid, int, jsonb, uuid);

-- the document functions as they were
create or replace function register_project_document(
  p_project_id uuid, p_file_name text, p_mime_type text, p_size_bytes bigint, p_sha256 text,
  p_doc_type text default 'sales_quote', p_quotation_id uuid default null, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_kind text := mf_document_kind(p_mime_type);
  v_sha text := lower(btrim(coalesce(p_sha256, '')));
  v_path text;
  v_size bigint;
  v_dup record;
  v_id uuid;
begin
  perform mf_require_quotation_admin();
  if not exists (select 1 from projects_mf where id = p_project_id) then
    raise exception 'ไม่พบโปรเจกต์' using errcode = 'P0001';
  end if;
  if v_kind is null then
    raise exception 'ชนิดไฟล์ไม่รองรับ (รับ PDF, XLSX, CSV, JSON, JPG, PNG)' using errcode = 'P0001';
  end if;
  if p_size_bytes is null or p_size_bytes <= 0 or p_size_bytes > 20971520 then
    raise exception 'ไฟล์ต้องมีขนาดไม่เกิน 20 MB' using errcode = 'P0001';
  end if;
  if v_sha !~ '^[0-9a-f]{64}$' then
    raise exception 'รหัสตรวจสอบไฟล์ไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  if btrim(coalesce(p_file_name, '')) = '' then
    raise exception 'ต้องมีชื่อไฟล์' using errcode = 'P0001';
  end if;
  if p_quotation_id is not null and not exists (select 1 from quotations_mf where id = p_quotation_id and project_id = p_project_id) then
    raise exception 'ใบเสนอราคาที่เลือกไม่ได้อยู่ในโปรเจกต์นี้' using errcode = 'P0001';
  end if;

  select file_name, archived_at into v_dup from project_documents_mf where project_id = p_project_id and sha256 = v_sha;
  if found then
    raise exception 'ไฟล์นี้มีในโปรเจกต์แล้ว: "%"', v_dup.file_name using errcode = 'P0001',
      hint = case when v_dup.archived_at is not null then 'ไฟล์เดิมถูกเก็บถาวรไว้ กด "นำกลับมา" ในรายการเอกสาร' else 'เปิดไฟล์เดิมจากแท็บเอกสาร' end;
  end if;

  v_path := p_project_id::text || '/' || v_sha || '.' || mf_document_ext(p_mime_type);
  select (metadata->>'size')::bigint into v_size from storage.objects where bucket_id = 'project-docs' and name = v_path;
  if v_size is null then
    raise exception 'ยังไม่พบไฟล์ในที่จัดเก็บ กรุณาอัปโหลดใหม่' using errcode = 'P0001';
  end if;
  if v_size <> p_size_bytes then
    raise exception 'ขนาดไฟล์ในที่จัดเก็บไม่ตรงกับไฟล์ที่เลือก กรุณาอัปโหลดใหม่' using errcode = 'P0001';
  end if;

  begin
    insert into project_documents_mf (project_id, quotation_id, doc_type, file_kind, mime_type, file_name, size_bytes,
                                      sha256, storage_path, note, uploaded_by)
    values (p_project_id, p_quotation_id, coalesce(nullif(p_doc_type, ''), 'sales_quote'), v_kind, p_mime_type,
            btrim(p_file_name), p_size_bytes, v_sha, v_path, nullif(btrim(coalesce(p_note, '')), ''), auth.uid())
    returning id into v_id;
  exception when unique_violation then
    -- the same file registered at the same moment from another tab or device: one wins, this one is told why
    raise exception 'ไฟล์นี้มีในโปรเจกต์แล้ว (เพิ่งมีการอัปโหลดไฟล์เดียวกันพร้อมกัน)' using errcode = 'P0001',
      hint = 'เปิดไฟล์เดิมจากแท็บเอกสาร';
  end;
  return jsonb_build_object('id', v_id, 'storage_path', v_path);
end $$;

create or replace function archive_project_document(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform mf_require_quotation_admin();
  if v_reason = '' then
    raise exception 'ต้องระบุเหตุผลในการเก็บถาวร' using errcode = 'P0001';
  end if;
  update project_documents_mf set archived_at = now(), archived_by = auth.uid(), archive_reason = v_reason
   where id = p_id and archived_at is null;
  if not found then
    raise exception 'ไม่พบเอกสาร หรือเอกสารถูกเก็บถาวรแล้ว' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', p_id);
end $$;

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

alter table project_documents_mf drop constraint project_documents_mf_doc_type_check;
alter table project_documents_mf add constraint project_documents_mf_doc_type_check check (doc_type in ('sales_quote', 'supplier_quote', 'other'));
alter table project_documents_mf drop constraint project_documents_mf_supplier_no_sales_link_ck;
alter table project_documents_mf add constraint project_documents_mf_supplier_no_sales_link_ck check (doc_type <> 'supplier_quote' or quotation_id is null);

drop function mf_lock_po(uuid, int);
drop table purchase_events_mf, purchase_order_versions_mf, purchase_order_lines_mf, purchase_orders_mf, supplier_document_files_mf, supplier_documents_mf, suppliers_mf, purchase_counters_mf, request_log_mf;
alter table project_costs_mf drop constraint project_costs_mf_project_uq;
drop function mf_move_purchases(uuid, jsonb);
drop function mf_document_purchases(uuid);
drop function mf_po_file(uuid, uuid);
drop function mf_ai_read_guard();
drop function mf_change_document_type(project_documents_mf, text, text);
drop function mf_lock_purchasing(uuid);
drop function mf_po_reason(jsonb, text);
drop function mf_po_costs_ready(uuid);
drop function mf_po_issues(uuid, numeric);
drop function mf_put_purchase_order(uuid, jsonb, jsonb);
drop function mf_po_recalc(uuid);
drop function mf_cost_unit_guard();
drop function mf_check_purchases_trg();
drop function mf_check_purchases(uuid);
drop function mf_purchase_usage(uuid);
drop function mf_supplier_snapshot(uuid);
drop function mf_po_json(uuid);
drop function mf_po_no(uuid);
drop function mf_date(text, text);
drop function mf_purchase_event(uuid, uuid, uuid, text, jsonb);
drop function mf_request_end(uuid, jsonb);
drop function mf_request_begin(uuid, text, jsonb);
drop function mf_require_purchasing_admin();
drop function mf_po_guard();
drop function mf_purchase_history_frozen();

commit;
