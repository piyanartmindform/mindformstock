-- Phase 2D: real AI reading of PDF/photo documents (OpenAI), switched OFF by this migration.
--
-- Builds on 2C (runtime_settings_mf, document_extractions_mf, save_ai_extraction). Forward-only, additive:
--  1) runtime_settings_mf: mode 'live' (any environment; 'mock' stays test-only) + cost limits (owner-set, SQL only).
--  2) set_ai_extract_mode(): an admin turns AI reading on ('live') or off. Every change is written to
--     ai_setting_events_mf. Limits (budget, quota, size) are not changeable through the API.
--  3) ai_reserve_read() / ai_finish_read(): every real read first RESERVES its worst-case cost under the monthly
--     budget and the per-user daily quota (one lock, so two reads can't both pass the last dollar), then the app
--     calls the provider and stores the result with the real cost. A failed read keeps its cost (it may be billed).
--  4) save_ai_extraction() (mock results) now runs only in 'mock' mode, never while 'live'.
--  5) discard_ai_extraction(): set an unread result aside so the document can be read again.
-- After this migration AI reading is OFF everywhere ('production' + 'off' stays as it is). Nothing here calls a
-- provider; the key lives only in the app's server environment.

begin;

-- ---------------------------------------------------------------------------
-- 1) settings
-- ---------------------------------------------------------------------------
alter table runtime_settings_mf drop constraint if exists runtime_settings_mf_ai_extract_mode_check;
alter table runtime_settings_mf add constraint runtime_settings_mf_ai_extract_mode_check
  check (ai_extract_mode in ('off', 'mock', 'live'));
-- 2C: "anything but off needs a test database" -> now only 'mock' needs one ('live' is the real reader)
alter table runtime_settings_mf drop constraint if exists runtime_settings_mf_mock_only_in_test;
alter table runtime_settings_mf add constraint runtime_settings_mf_mock_only_in_test
  check (ai_extract_mode <> 'mock' or environment = 'test');
alter table runtime_settings_mf
  add column if not exists ai_monthly_budget_usd numeric(10,4) not null default 5
    constraint runtime_settings_mf_budget_ck check (ai_monthly_budget_usd >= 0 and ai_monthly_budget_usd <= 100),
  add column if not exists ai_daily_reads_per_user int not null default 20
    constraint runtime_settings_mf_daily_ck check (ai_daily_reads_per_user between 0 and 500),
  add column if not exists ai_max_pages int not null default 10
    constraint runtime_settings_mf_pages_ck check (ai_max_pages between 1 and 100),
  add column if not exists ai_max_bytes bigint not null default 20971520
    constraint runtime_settings_mf_bytes_ck check (ai_max_bytes between 1 and 52428800);

-- real costs are fractions of a cent (a short page on the cheaper model ~USD 0.0008): keep 6 decimals, not 4, so the
-- stored spend is the real one (widening; existing values unchanged)
alter table document_extractions_mf alter column est_cost_usd type numeric(12,6);

-- 'mock' only counts in a test database; 'live' counts anywhere (an admin turned it on)
create or replace function mf_ai_extract_mode() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select case when ai_extract_mode = 'mock' and environment <> 'test' then 'off' else ai_extract_mode end
                   from runtime_settings_mf where id), 'off');
$$;
revoke all on function mf_ai_extract_mode() from public, anon, authenticated;

create table if not exists ai_setting_events_mf (
  id        bigint generated always as identity primary key,
  from_mode text not null,
  to_mode   text not null,
  reason    text,
  actor     uuid,
  at        timestamptz not null default now()
);
alter table ai_setting_events_mf enable row level security;
revoke all on ai_setting_events_mf from public, anon, authenticated, service_role;

-- start of the current month / day in Thai time (budgets and quotas follow the office calendar)
create or replace function mf_ai_period_start(p_unit text) returns timestamptz
language sql stable set search_path = public as $$
  select (date_trunc(p_unit, now() at time zone 'Asia/Bangkok')) at time zone 'Asia/Bangkok';
$$;
revoke all on function mf_ai_period_start(text) from public, anon, authenticated;

-- money held by real reads this month: finished reads at their real cost, running/failed reads at their reserve
create or replace function mf_ai_month_spent() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(est_cost_usd), 0) from document_extractions_mf
  where method = 'ai' and model is distinct from 'mock' and created_at >= mf_ai_period_start('month');
$$;
revoke all on function mf_ai_month_spent() from public, anon, authenticated;

create or replace function mf_ai_reads_today(p_user uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from document_extractions_mf
  where method = 'ai' and model is distinct from 'mock' and created_by = p_user
    and created_at >= mf_ai_period_start('day') and not (source ? 'reused_from');
$$;
revoke all on function mf_ai_reads_today(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2) status and switch (admin)
-- ---------------------------------------------------------------------------
create or replace function get_ai_reading_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s runtime_settings_mf%rowtype;
begin
  perform mf_require_quotation_admin();
  select * into s from runtime_settings_mf where id;
  return jsonb_build_object(
    'mode', mf_ai_extract_mode(),
    'environment', coalesce(s.environment, 'production'),
    'monthly_budget_usd', coalesce(s.ai_monthly_budget_usd, 0),
    'month_spent_usd', mf_ai_month_spent(),
    -- part of the spend that is a reserve, not a known cost: reads still running, or ended without a known cost
    'month_held_usd', (select coalesce(sum(est_cost_usd), 0) from document_extractions_mf
                       where method = 'ai' and model is distinct from 'mock' and created_at >= mf_ai_period_start('month')
                         and status in ('pending', 'failed') and input_tokens is null),
    'daily_reads_per_user', coalesce(s.ai_daily_reads_per_user, 0),
    'my_reads_today', mf_ai_reads_today(auth.uid()),
    'max_pages', coalesce(s.ai_max_pages, 1),
    'max_bytes', coalesce(s.ai_max_bytes, 0),
    'month_reads', (select count(*) from document_extractions_mf where method = 'ai' and model is distinct from 'mock'
                    and created_at >= mf_ai_period_start('month') and not (source ? 'reused_from')),
    'last_change', (select jsonb_build_object('from', from_mode, 'to', to_mode, 'at', at, 'reason', reason)
                    from ai_setting_events_mf order by id desc limit 1));
end $$;

create or replace function set_ai_extract_mode(p_mode text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_from text;
begin
  perform mf_require_quotation_admin();
  if p_mode not in ('off', 'mock', 'live') then
    raise exception 'โหมดไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  select ai_extract_mode into v_from from runtime_settings_mf where id for update;
  if v_from is null then
    raise exception 'ไม่พบการตั้งค่าระบบ' using errcode = 'P0001';
  end if;
  if p_mode = 'mock' and (select environment from runtime_settings_mf where id) <> 'test' then
    raise exception 'ข้อมูลจำลองใช้ได้เฉพาะฐานข้อมูลทดสอบ' using errcode = 'P0001';
  end if;
  if v_from = p_mode then
    return jsonb_build_object('mode', p_mode, 'changed', false);
  end if;
  update runtime_settings_mf set ai_extract_mode = p_mode, updated_at = now() where id;
  insert into ai_setting_events_mf (from_mode, to_mode, reason, actor)
  values (v_from, p_mode, nullif(left(btrim(coalesce(p_reason, '')), 300), ''), auth.uid());
  return jsonb_build_object('mode', p_mode, 'changed', true);
end $$;

-- ---------------------------------------------------------------------------
-- 3) real reads: reserve -> (app calls the provider) -> finish
-- ---------------------------------------------------------------------------
-- p_reserve_usd: the app's worst case for this file (pages x input estimate + max output tokens, at the model's
-- price). Returns {extraction_id, status}: 'reserved' (go and read), 'exists' (an unread result is waiting),
-- 'reused' (the same file was read before: its result is copied, no cost), or the earlier state of p_request_id.
create or replace function ai_reserve_read(
  p_document_id uuid, p_request_id uuid, p_model text, p_reserve_usd numeric, p_pages int
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s runtime_settings_mf%rowtype;
  d project_documents_mf%rowtype;
  v_prev document_extractions_mf%rowtype;
  v_src document_extractions_mf%rowtype;
  v_spent numeric;
  v_id uuid;
begin
  perform mf_require_quotation_admin();
  -- one reservation at a time across the whole system: the budget check and the insert can't interleave
  select * into s from runtime_settings_mf where id for update;
  if mf_ai_extract_mode() <> 'live' then
    raise exception 'การอ่านเอกสารด้วย AI ปิดอยู่ (เปิดได้ที่ ตั้งค่า › AI อ่านเอกสาร)' using errcode = 'P0001';
  end if;
  if p_request_id is null then
    raise exception 'ต้องมีรหัสคำขอ' using errcode = 'P0001';
  end if;
  select * into v_prev from document_extractions_mf where request_id = p_request_id;
  if v_prev.id is not null then
    if v_prev.document_id <> p_document_id or v_prev.created_by is distinct from auth.uid() then
      raise exception 'รหัสคำขอนี้ถูกใช้กับเอกสารอื่นแล้ว' using errcode = 'P0001';
    end if;
    return jsonb_build_object('extraction_id', v_prev.id, 'status', v_prev.status, 'repeated', true, 'error', v_prev.error);
  end if;
  if btrim(coalesce(p_model, '')) = '' or p_model = 'mock' then
    raise exception 'ต้องระบุโมเดล' using errcode = 'P0001';
  end if;
  if p_reserve_usd is null or p_reserve_usd <= 0 or p_reserve_usd > 1 then
    raise exception 'ประมาณค่าใช้จ่ายต่อครั้งไม่ถูกต้อง' using errcode = 'P0001';
  end if;

  select * into d from project_documents_mf where id = p_document_id for update;
  if d.id is null then
    raise exception 'ไม่พบเอกสาร' using errcode = 'P0001';
  end if;
  if d.archived_at is not null then
    raise exception 'เอกสารนี้ถูกเก็บถาวร นำกลับมาก่อนจึงอ่านข้อมูลได้' using errcode = 'P0001';
  end if;
  if d.file_kind not in ('pdf', 'image') then
    raise exception 'อ่านด้วย AI ได้เฉพาะ PDF หรือรูปภาพ — Excel/CSV ใช้การนำเข้าตามปกติ' using errcode = 'P0001';
  end if;
  if d.size_bytes > s.ai_max_bytes then
    raise exception 'ไฟล์ใหญ่เกินกำหนดสำหรับการอ่านด้วย AI (ไม่เกิน % MB)', round(s.ai_max_bytes / 1048576.0, 1) using errcode = 'P0001';
  end if;
  if p_pages is null or p_pages < 1 or p_pages > s.ai_max_pages then
    raise exception 'เอกสารยาวเกินกำหนดสำหรับการอ่านด้วย AI (ไม่เกิน % หน้า) — แยกไฟล์เฉพาะหน้าที่มีรายการ', s.ai_max_pages using errcode = 'P0001';
  end if;

  -- a read left running for over 15 minutes is over (its reserve stays counted: it may have been billed)
  update document_extractions_mf set status = 'failed', error = 'หมดเวลา — ไม่ได้รับผลการอ่าน'
  where method = 'ai' and status = 'pending' and created_at < now() - interval '15 minutes';
  if exists (select 1 from document_extractions_mf where document_id = d.id and method = 'ai' and status = 'pending') then
    raise exception 'กำลังอ่านเอกสารนี้อยู่ รอสักครู่แล้วโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  -- an unread result is already waiting: never pay twice for it
  select * into v_prev from document_extractions_mf
  where document_id = d.id and method = 'ai' and status = 'extracted' order by created_at desc limit 1;
  if v_prev.id is not null then
    return jsonb_build_object('extraction_id', v_prev.id, 'status', 'exists');
  end if;
  -- the same file (same bytes) was read before, here or in another project: copy that result at no cost.
  -- Not after an admin set a result of THIS document aside: that is a request to read it again.
  if not exists (select 1 from document_extractions_mf where document_id = d.id and method = 'ai' and status = 'discarded') then
    select x.* into v_src from document_extractions_mf x join project_documents_mf o on o.id = x.document_id
    where o.sha256 = d.sha256 and x.method = 'ai' and x.model = btrim(p_model) and x.status in ('extracted', 'applied')
      and x.result is not null and not coalesce((x.result->>'mock')::boolean, false)
    order by x.created_at desc limit 1;
  end if;
  if v_src.id is not null then
    insert into document_extractions_mf (document_id, method, status, source, result, model, input_tokens, output_tokens,
                                         est_cost_usd, request_id, created_by)
    values (d.id, 'ai', 'extracted',
            jsonb_build_object('file_name', d.file_name, 'doc_type', d.doc_type, 'model', v_src.model, 'reused_from', v_src.id),
            v_src.result, v_src.model, 0, 0, 0, p_request_id, auth.uid())
    returning id into v_id;
    return jsonb_build_object('extraction_id', v_id, 'status', 'reused');
  end if;

  if mf_ai_reads_today(auth.uid()) >= s.ai_daily_reads_per_user then
    raise exception 'วันนี้อ่านด้วย AI ครบ % ครั้งแล้ว (โควตาต่อคนต่อวัน)', s.ai_daily_reads_per_user using errcode = 'P0001';
  end if;
  v_spent := mf_ai_month_spent();
  if v_spent + p_reserve_usd > s.ai_monthly_budget_usd then
    raise exception 'งบ AI เดือนนี้ไม่พอ (ใช้ไป $% จาก $%, ครั้งนี้กันไว้ $%)',
      round(v_spent, 2), round(s.ai_monthly_budget_usd, 2), round(p_reserve_usd, 3) using errcode = 'P0001';
  end if;

  insert into document_extractions_mf (document_id, method, status, source, model, est_cost_usd, request_id, created_by)
  values (d.id, 'ai', 'pending',
          jsonb_build_object('file_name', d.file_name, 'doc_type', d.doc_type, 'model', btrim(p_model), 'pages', p_pages,
                             'reserved_usd', p_reserve_usd),
          btrim(p_model), p_reserve_usd, p_request_id, auth.uid())
  returning id into v_id;
  return jsonb_build_object('extraction_id', v_id, 'status', 'reserved');
end $$;

-- p_error set = the read failed. Cost: what the app passes (the real one from the provider's usage; 0 when the provider
-- refused the request, HTTP 4xx, which is not billed); null = unknown (no answer, or HTTP 5xx without usage), so the
-- reserve stays counted. p_error is the app's own text, never the provider's.
create or replace function ai_finish_read(
  p_extraction_id uuid, p_result jsonb, p_input_tokens int, p_output_tokens int, p_cost_usd numeric, p_error text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x document_extractions_mf%rowtype;
begin
  perform mf_require_quotation_admin();
  select * into x from document_extractions_mf where id = p_extraction_id for update;
  if x.id is null or x.method <> 'ai' or x.created_by is distinct from auth.uid() then
    raise exception 'ไม่พบรายการอ่านเอกสารนี้' using errcode = 'P0001';
  end if;
  if x.status <> 'pending' then
    return jsonb_build_object('extraction_id', x.id, 'status', x.status, 'repeated', true);
  end if;
  if coalesce(p_input_tokens, 0) < 0 or coalesce(p_output_tokens, 0) < 0 or coalesce(p_cost_usd, 0) < 0 or p_cost_usd > 5 then
    raise exception 'ตัวเลขการใช้งานไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  if p_error is not null then
    update document_extractions_mf
    set status = 'failed', error = left(p_error, 500), input_tokens = p_input_tokens, output_tokens = p_output_tokens,
        est_cost_usd = coalesce(p_cost_usd, x.est_cost_usd)
    where id = x.id;
    return jsonb_build_object('extraction_id', x.id, 'status', 'failed');
  end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' or jsonb_typeof(p_result->'items') is distinct from 'array'
     or coalesce((p_result->>'mock')::boolean, false) then
    raise exception 'ผลการอ่านไม่ถูกต้อง (ต้องมี items)' using errcode = 'P0001';
  end if;
  if p_input_tokens is null or p_output_tokens is null or p_cost_usd is null then
    raise exception 'ต้องบันทึกจำนวน token และค่าใช้จ่ายของการอ่าน' using errcode = 'P0001';
  end if;
  update document_extractions_mf
  set status = 'extracted', result = p_result, input_tokens = p_input_tokens, output_tokens = p_output_tokens,
      est_cost_usd = p_cost_usd
  where id = x.id;
  return jsonb_build_object('extraction_id', x.id, 'status', 'extracted');
end $$;

create or replace function discard_ai_extraction(p_extraction_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x document_extractions_mf%rowtype;
begin
  perform mf_require_quotation_admin();
  select * into x from document_extractions_mf where id = p_extraction_id for update;
  if x.id is null or x.method <> 'ai' then
    raise exception 'ไม่พบผลการอ่าน' using errcode = 'P0001';
  end if;
  if x.status <> 'extracted' then
    raise exception 'ผลการอ่านนี้ใช้ไปแล้วหรือถูกยกเลิกแล้ว' using errcode = 'P0001';
  end if;
  update document_extractions_mf set status = 'discarded' where id = x.id;
  return jsonb_build_object('extraction_id', x.id, 'status', 'discarded');
end $$;

-- ---------------------------------------------------------------------------
-- 4) mock results: only in 'mock' mode (2C body, with the mode check narrowed from "not off" to "mock")
-- ---------------------------------------------------------------------------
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
  -- mock results are stored only by a test database in mock mode (never while real reading is on)
  if mf_ai_extract_mode() <> 'mock' then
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

-- ---------------------------------------------------------------------------
-- grants: signed-in callers only; every function checks admin + allowlist itself
-- ---------------------------------------------------------------------------
revoke all on function get_ai_reading_status() from public, anon;
revoke all on function set_ai_extract_mode(text, text) from public, anon;
revoke all on function ai_reserve_read(uuid, uuid, text, numeric, int) from public, anon;
revoke all on function ai_finish_read(uuid, jsonb, int, int, numeric, text) from public, anon;
revoke all on function discard_ai_extraction(uuid) from public, anon;
grant execute on function get_ai_reading_status() to authenticated;
grant execute on function set_ai_extract_mode(text, text) to authenticated;
grant execute on function ai_reserve_read(uuid, uuid, text, numeric, int) to authenticated;
grant execute on function ai_finish_read(uuid, jsonb, int, int, numeric, text) to authenticated;
grant execute on function discard_ai_extraction(uuid) to authenticated;

commit;
