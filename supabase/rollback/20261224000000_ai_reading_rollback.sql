-- Rollback for 20261224000000_ai_reading.sql
-- The normal way to stop AI reading is the switch (Settings › AI อ่านเอกสาร → off), not this file.
-- SAFE ONLY while no real (non-mock) AI read and no switch change exists: those rows are the cost/audit history.
-- After go-live, turn the switch off and revert the app code instead (2D objects are additive).
-- Restores the 2C versions of mf_ai_extract_mode() and save_ai_extraction() verbatim.

begin;

lock table runtime_settings_mf, document_extractions_mf in share row exclusive mode;

do $$
declare a int; b int;
begin
  select count(*) into a from document_extractions_mf where method = 'ai' and model is distinct from 'mock';
  select count(*) into b from ai_setting_events_mf;
  if a > 0 or b > 0 then
    raise exception 'Rollback aborted: % real AI read(s), % switch change(s). Turn AI off and revert the app instead.', a, b;
  end if;
end $$;

drop function if exists discard_ai_extraction(uuid);
drop function if exists ai_finish_read(uuid, jsonb, int, int, numeric, text);
drop function if exists ai_reserve_read(uuid, uuid, text, numeric, int);
drop function if exists set_ai_extract_mode(text, text);
drop function if exists get_ai_reading_status();
drop function if exists mf_ai_reads_today(uuid);
drop function if exists mf_ai_month_spent();
drop function if exists mf_ai_period_start(text);
drop table if exists ai_setting_events_mf;

update runtime_settings_mf set ai_extract_mode = 'off', updated_at = now() where ai_extract_mode = 'live';
-- back to the 2B precision (only mock rows can exist here: checked above under the lock)
alter table document_extractions_mf alter column est_cost_usd type numeric(10,4);
alter table runtime_settings_mf
  drop column if exists ai_max_bytes,
  drop column if exists ai_max_pages,
  drop column if exists ai_daily_reads_per_user,
  drop column if exists ai_monthly_budget_usd;
alter table runtime_settings_mf drop constraint if exists runtime_settings_mf_ai_extract_mode_check;
alter table runtime_settings_mf add constraint runtime_settings_mf_ai_extract_mode_check
  check (ai_extract_mode in ('off', 'mock'));
alter table runtime_settings_mf drop constraint if exists runtime_settings_mf_mock_only_in_test;
alter table runtime_settings_mf add constraint runtime_settings_mf_mock_only_in_test
  check (ai_extract_mode = 'off' or environment = 'test');

-- 2C versions, verbatim
create or replace function mf_ai_extract_mode() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select case when environment = 'test' then ai_extract_mode else 'off' end from runtime_settings_mf where id), 'off');
$$;
revoke all on function mf_ai_extract_mode() from public, anon, authenticated;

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

commit;
