-- Rollback for 20261222000000_documents_phase2c.sql
-- SAFE ONLY while no supplier quotation and no AI extraction exist and no document is typed 'supplier_quote'.
-- Restores the 2B functions (import_quotation_from_document with 9 arguments, link_project_document) verbatim.
-- After go-live with real supplier data, revert the app code instead (2C objects are additive).

begin;

do $$
declare a int; b int; c int;
begin
  select count(*) into a from supplier_quotes_mf;
  select count(*) into b from document_extractions_mf where method = 'ai' or supplier_quote_id is not null;
  select count(*) into c from project_documents_mf where doc_type = 'supplier_quote';
  select c + count(*) into c from project_document_events_mf;
  if a > 0 or b > 0 or c > 0 then
    raise exception 'Rollback aborted: % supplier quote(s), % AI/supplier extraction(s), % supplier document(s). Revert app code instead.', a, b, c;
  end if;
end $$;

drop function if exists void_supplier_quote(uuid, text);
drop function if exists record_supplier_quote(uuid);
drop function if exists import_supplier_quote_from_document(uuid, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, uuid);
drop function if exists import_quotation_from_document(uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid, uuid);
drop function if exists save_ai_extraction(uuid, text, jsonb, uuid, int, int, numeric);
drop function if exists set_project_document_type(uuid, text, text);
drop function if exists get_ai_extract_mode();
drop function if exists mf_ai_extract_mode();
drop function if exists mf_import_finish(uuid, text, uuid, jsonb, jsonb, jsonb, uuid, uuid, uuid);
drop function if exists mf_totals_check(jsonb, jsonb);
drop function if exists mf_import_prepare(uuid, uuid, uuid, text, jsonb, jsonb);
drop function if exists mf_supplier_quote_put_items(uuid, jsonb);
drop function if exists mf_supplier_quote_recalc(uuid);

-- 2B versions, verbatim
create or replace function link_project_document(p_id uuid, p_quotation_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_project uuid;
begin
  perform mf_require_quotation_admin();
  select project_id into v_project from project_documents_mf where id = p_id for update;
  if v_project is null then
    raise exception 'ไม่พบเอกสาร' using errcode = 'P0001';
  end if;
  if p_quotation_id is not null and not exists (select 1 from quotations_mf where id = p_quotation_id and project_id = v_project) then
    raise exception 'ใบเสนอราคาที่เลือกไม่ได้อยู่ในโปรเจกต์นี้' using errcode = 'P0001';
  end if;
  update project_documents_mf set quotation_id = p_quotation_id where id = p_id;
  return jsonb_build_object('id', p_id);
end $$;

create or replace function import_quotation_from_document(
  p_document_id uuid, p_base_quotation_id uuid, p_series_name text, p_header jsonb, p_items jsonb,
  p_source jsonb default '{}'::jsonb, p_warnings jsonb default '[]'::jsonb,
  p_document_totals jsonb default null, p_request_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  d project_documents_mf%rowtype;
  v_method text;
  v_q uuid;
  v_base quotations_mf%rowtype;
  v_header jsonb := coalesce(p_header, '{}'::jsonb);
  v_ext uuid;
  v_prev document_extractions_mf%rowtype;
  v_doc_totals jsonb := coalesce(p_document_totals, '{}'::jsonb);
  v_sys jsonb;
  v_check jsonb := '{}'::jsonb;
  v_warnings jsonb := coalesce(p_warnings, '[]'::jsonb);
  v_key text;
  v_label text;
  v_doc numeric;
  v_ours numeric;
  v_mismatch boolean := false;
  v_total_warnings jsonb := '[]'::jsonb;
begin
  perform mf_require_quotation_admin();
  -- FOR UPDATE: imports of the same document queue here, one at a time. FOR SHARE let two calls run side by side:
  -- a repeated request could not see the first one's record (raw unique-key error instead of its draft), and two
  -- first imports could deadlock when both linked the document.
  select * into d from project_documents_mf where id = p_document_id for update;
  if d.id is null then
    raise exception 'ไม่พบเอกสาร' using errcode = 'P0001';
  end if;
  if p_request_id is not null then
    select * into v_prev from document_extractions_mf where request_id = p_request_id;
    if v_prev.id is not null then
      if v_prev.document_id <> d.id then
        raise exception 'รหัสคำขอนำเข้านี้ถูกใช้กับเอกสารอื่นแล้ว' using errcode = 'P0001';
      end if;
      -- the same import sent again: hand back what it already made
      return jsonb_build_object('quotation_id', v_prev.quotation_id, 'extraction_id', v_prev.id, 'repeated', true);
    end if;
  end if;
  if d.archived_at is not null then
    raise exception 'เอกสารนี้ถูกเก็บถาวร นำกลับมาก่อนจึงนำเข้าได้' using errcode = 'P0001';
  end if;
  v_method := case d.file_kind when 'xlsx' then 'excel' when 'csv' then 'csv' end;
  if v_method is null then
    raise exception 'นำเข้ารายการได้จากไฟล์ Excel (XLSX) หรือ CSV เท่านั้น' using errcode = 'P0001';
  end if;
  if p_warnings is not null and jsonb_typeof(p_warnings) <> 'array' then
    raise exception 'warnings ต้องเป็น array' using errcode = 'P0001';
  end if;
  if jsonb_typeof(v_doc_totals) <> 'object'
     or exists (select 1 from jsonb_each(v_doc_totals) e
                where e.key not in ('subtotal', 'vat', 'total')
                   or jsonb_typeof(e.value) <> 'string'
                   or (e.value #>> '{}') !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$') then
    raise exception 'ยอดจากเอกสารต้นฉบับไม่ถูกต้อง (รับ subtotal, vat, total เป็นตัวเลข 2 ตำแหน่ง)' using errcode = 'P0001';
  end if;

  if p_base_quotation_id is null then
    v_q := (save_quotation_draft(null, d.project_id, p_series_name, v_header, p_items)->>'id')::uuid;
  else
    select * into v_base from quotations_mf where id = p_base_quotation_id;
    if v_base.id is null or v_base.project_id <> d.project_id then
      raise exception 'ใบเสนอราคาที่เลือกไม่ได้อยู่ในโปรเจกต์ของเอกสารนี้' using errcode = 'P0001';
    end if;
    v_q := (create_quotation_revision(p_base_quotation_id)->>'id')::uuid;
    if coalesce(btrim(v_header->>'doc_no'), '') = '' then
      v_header := v_header || jsonb_build_object('doc_no', v_base.doc_no);
    end if;
    perform save_quotation_draft(v_q, null, null, v_header, p_items);
  end if;

  -- compare the document's own totals with what the database computed for the draft
  select jsonb_build_object('subtotal', subtotal, 'vat', vat_amount, 'total', total) into v_sys from quotations_mf where id = v_q;
  for v_key, v_label in select * from (values ('subtotal', 'ยอดก่อน VAT'), ('vat', 'VAT'), ('total', 'ยอดสุทธิ')) t(k, l) loop
    if v_doc_totals ? v_key then
      v_doc := (v_doc_totals->>v_key)::numeric;
      v_ours := (v_sys->>v_key)::numeric;
      v_check := v_check || jsonb_build_object(v_key, jsonb_build_object('document', v_doc, 'system', v_ours, 'difference', v_ours - v_doc));
      if v_doc <> v_ours then
        v_mismatch := true;
        v_total_warnings := v_total_warnings || jsonb_build_array(format('%s ในเอกสารต้นฉบับ %s ไม่ตรงกับที่ระบบคำนวณ %s (ต่าง %s)',
                                               v_label, mf_baht_text(v_doc), mf_baht_text(v_ours), mf_baht_text(v_ours - v_doc)));
      end if;
    end if;
  end loop;
  v_warnings := v_total_warnings || v_warnings; -- totals first: the most important thing to check

  insert into document_extractions_mf (document_id, method, status, source, result, warnings, quotation_id, request_id, created_by)
  values (d.id, v_method, 'applied', coalesce(p_source, '{}'::jsonb),
          jsonb_build_object('header', v_header, 'items', p_items,
                             'totals_check', jsonb_build_object('compared', v_check, 'system', v_sys, 'mismatch', v_mismatch)),
          v_warnings, v_q, p_request_id, auth.uid())
  returning id into v_ext;

  insert into quotation_events_mf (quotation_id, action, actor, detail)
  values (v_q, 'imported', auth.uid(),
          jsonb_build_object('document_id', d.id, 'file_name', d.file_name, 'extraction_id', v_ext,
                             'warnings', jsonb_array_length(v_warnings), 'totals_mismatch', v_mismatch));

  if d.quotation_id is null then
    update project_documents_mf set quotation_id = v_q where id = d.id;
  end if;
  return jsonb_build_object('quotation_id', v_q, 'extraction_id', v_ext, 'totals_mismatch', v_mismatch);
end $$;

revoke all on function link_project_document(uuid, uuid) from public, anon;
revoke all on function import_quotation_from_document(uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid) from public, anon;
grant execute on function link_project_document(uuid, uuid) to authenticated;
grant execute on function import_quotation_from_document(uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid) to authenticated;

alter table document_extractions_mf drop constraint if exists document_extractions_mf_applied_ck;
alter table document_extractions_mf add constraint document_extractions_mf_applied_ck check (status <> 'applied' or quotation_id is not null);
alter table document_extractions_mf drop column if exists apply_request_id;
alter table document_extractions_mf drop column if exists supplier_quote_id;

drop table if exists project_document_events_mf;
drop table if exists runtime_settings_mf;
drop table if exists supplier_quote_events_mf;
drop table if exists supplier_quote_items_mf;
drop table if exists supplier_quotes_mf;

alter table project_documents_mf drop constraint if exists project_documents_mf_supplier_no_sales_link_ck;
alter table project_documents_mf drop constraint if exists project_documents_mf_doc_type_check;
alter table project_documents_mf add constraint project_documents_mf_doc_type_check check (doc_type in ('sales_quote', 'other'));

commit;
