-- MINDFORM Documents — Phase 2B: original files per project (private storage) + Excel/CSV import to DRAFT quotations,
-- and the extraction record that Phase 2C (AI) will reuse.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only, additive. Requires Phase 1 + Phase 2A.
-- Does NOT modify or backfill existing rows, and does not touch the product-images / delivery-docs buckets or policies.
-- Apply only after owner approval (AGENTS.md §4.5).
--
-- Access model (same as 2A): documents, files and imports are ADMIN ONLY, enforced here, not only in the UI.
--   * tables: SELECT for allowlisted admins; no insert/update/delete grant to any client role
--   * bucket project-docs: PRIVATE, 20 MB, PDF/XLSX/CSV/JSON/JPG/PNG only; allowlisted admins may upload (insert) and
--     read (signed URLs); nobody may update (no overwrite) or delete (archive instead) through the API
--   * writes go through SECURITY DEFINER functions that check allowlist + admin first
--   * an import ALWAYS creates a draft (new set, or a new revision of an existing set); confirming stays manual
--
-- File path in the bucket: <project_id>/<sha256>.<ext>  -> the same file twice in one project is refused, and an
-- object can never be overwritten. The app re-hashes the stored object on the server (src/app/api/documents/register)
-- before it records it, so a file left behind by a dropped upload is recorded only if its bytes match its SHA-256.
--
-- Imports: the document row is locked for the whole import, so two imports of the same document run one after the
-- other (no deadlock, no half-made state); p_request_id makes a repeated call (retry after a dropped connection,
-- double submit) return the draft it already made. The totals printed in the source document are compared with the
-- totals the database computes; differences are stored with the extraction as warnings.

begin;

-- ---------------------------------------------------------------------------
-- 1) Tables
-- ---------------------------------------------------------------------------
create table if not exists project_documents_mf (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references projects_mf(id) on delete restrict,
  quotation_id    uuid references quotations_mf(id) on delete restrict,        -- optional: the quotation this file belongs to
  doc_type        text not null default 'sales_quote' check (doc_type in ('sales_quote', 'other')),
  file_kind       text not null check (file_kind in ('pdf', 'xlsx', 'csv', 'json', 'image')),
  mime_type       text not null check (mime_type in ('application/pdf',
                                                     'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                                                     'text/csv', 'application/json', 'image/jpeg', 'image/png')),
  file_name       text not null check (length(btrim(file_name)) between 1 and 255),
  size_bytes      bigint not null check (size_bytes > 0 and size_bytes <= 20971520),
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path    text not null unique,
  note            text,
  uploaded_by     uuid,
  created_at      timestamptz not null default now(),
  archived_at     timestamptz,
  archived_by     uuid,
  archive_reason  text,
  constraint project_documents_mf_same_file_uq unique (project_id, sha256),
  constraint project_documents_mf_archive_ck check ((archived_at is null) = (archive_reason is null))
);
create index if not exists project_documents_mf_project_idx on project_documents_mf (project_id, created_at desc);
create index if not exists project_documents_mf_quotation_idx on project_documents_mf (quotation_id) where quotation_id is not null;
create index if not exists project_documents_mf_sha_idx on project_documents_mf (sha256);

-- One row per reading of a document: Excel/CSV/JSON import now, AI extraction in Phase 2C.
create table if not exists document_extractions_mf (
  id              uuid primary key default gen_random_uuid(),
  document_id     uuid not null references project_documents_mf(id) on delete restrict,
  method          text not null check (method in ('excel', 'csv', 'json', 'ai')),
  status          text not null check (status in ('pending', 'extracted', 'applied', 'discarded', 'failed')),
  source          jsonb not null default '{}'::jsonb,   -- sheet, header row, column mapping (or AI prompt version)
  result          jsonb,                               -- normalised header + items that were read
  warnings        jsonb not null default '[]'::jsonb,
  error           text,
  quotation_id    uuid references quotations_mf(id) on delete restrict,  -- draft created from it
  model           text,                                -- Phase 2C only
  input_tokens    int,
  output_tokens   int,
  est_cost_usd    numeric(10,4),
  request_id      uuid unique,                         -- idempotency key of the import call
  created_by      uuid,
  created_at      timestamptz not null default now(),
  constraint document_extractions_mf_ai_fields_ck check (
    method = 'ai' or (model is null and input_tokens is null and output_tokens is null and est_cost_usd is null)),
  constraint document_extractions_mf_applied_ck check (status <> 'applied' or quotation_id is not null)
);
create index if not exists document_extractions_mf_document_idx on document_extractions_mf (document_id, created_at desc);
create index if not exists document_extractions_mf_quotation_idx on document_extractions_mf (quotation_id) where quotation_id is not null;

-- quotation history gains "imported" (superset of the 2A list; existing rows unaffected)
alter table quotation_events_mf drop constraint if exists quotation_events_mf_action_check;
alter table quotation_events_mf add constraint quotation_events_mf_action_check
  check (action in ('created','edited','confirmed','superseded','reconfirmed','voided','revision_created','imported'));

-- ---------------------------------------------------------------------------
-- 2) RLS + grants (same pattern as 2A)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['project_documents_mf', 'document_extractions_mf'] loop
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
-- 3) Private bucket + storage policies (project-docs only)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('project-docs', 'project-docs', false, 20971520,
        array['application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'text/csv', 'application/json', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists project_docs_admin_read on storage.objects;
drop policy if exists project_docs_admin_upload on storage.objects;
-- read (download / signed URL): allowlisted admins only
create policy project_docs_admin_read on storage.objects for select to authenticated
  using (bucket_id = 'project-docs' and public.mf_is_authorized() and public.is_admin_mf(auth.uid()));
-- upload: allowlisted admins only, only as <project uuid>/<sha256>.<allowed ext>
create policy project_docs_admin_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'project-docs' and public.mf_is_authorized() and public.is_admin_mf(auth.uid())
              and name ~ '^[0-9a-f-]{36}/[0-9a-f]{64}\.(pdf|xlsx|csv|json|jpg|png)$');
-- no update / delete policy for project-docs: files cannot be overwritten or removed through the API.

-- ---------------------------------------------------------------------------
-- 4) Functions
-- ---------------------------------------------------------------------------
create or replace function mf_document_kind(p_mime text) returns text
language sql immutable as $$
  select case p_mime
    when 'application/pdf' then 'pdf'
    when 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' then 'xlsx'
    when 'text/csv' then 'csv'
    when 'application/json' then 'json'
    when 'image/jpeg' then 'image'
    when 'image/png' then 'image'
  end $$;
create or replace function mf_document_ext(p_mime text) returns text
language sql immutable as $$
  select case p_mime
    when 'application/pdf' then 'pdf'
    when 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' then 'xlsx'
    when 'text/csv' then 'csv'
    when 'application/json' then 'json'
    when 'image/jpeg' then 'jpg'
    when 'image/png' then 'png'
  end $$;
revoke all on function mf_document_kind(text) from public, anon, authenticated;
revoke all on function mf_document_ext(text) from public, anon, authenticated;

-- Record an uploaded file. The file must already be in the bucket at <project>/<sha256>.<ext> with the same size.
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

-- Archive (instead of delete) and restore. The file stays in storage and in history.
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

create or replace function restore_project_document(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform mf_require_quotation_admin();
  update project_documents_mf set archived_at = null, archived_by = null, archive_reason = null
   where id = p_id and archived_at is not null;
  if not found then
    raise exception 'ไม่พบเอกสารที่เก็บถาวร' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', p_id);
end $$;

-- Link a document to a quotation of the same project (or unlink with null).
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

-- money as Thai readers expect it: 1,234.50
create or replace function mf_baht_text(p numeric) returns text
language sql immutable as $$ select to_char(p, 'FM999,999,999,999,990.00') $$;
revoke all on function mf_baht_text(numeric) from public, anon, authenticated;

-- Import a spreadsheet (already read and mapped in the browser) as a DRAFT:
--   p_base_quotation_id null -> new set named p_series_name (revision 0)
--   p_base_quotation_id set  -> new revision (draft) of that quotation's set, replacing the copied items
-- Uses the 2A functions for all quotation rules (validation, totals, numbers, locks, history).
-- p_document_totals: totals printed in the source document {subtotal, vat, total} (each optional, 2 dp), compared
-- here with the totals the database computed for the draft. p_request_id: idempotency key (see header).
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

revoke all on function register_project_document(uuid, text, text, bigint, text, text, uuid, text) from public, anon;
revoke all on function archive_project_document(uuid, text) from public, anon;
revoke all on function restore_project_document(uuid) from public, anon;
revoke all on function link_project_document(uuid, uuid) from public, anon;
revoke all on function import_quotation_from_document(uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid) from public, anon;
grant execute on function register_project_document(uuid, text, text, bigint, text, text, uuid, text) to authenticated;
grant execute on function archive_project_document(uuid, text) to authenticated;
grant execute on function restore_project_document(uuid) to authenticated;
grant execute on function link_project_document(uuid, uuid) to authenticated;
grant execute on function import_quotation_from_document(uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid) to authenticated;

commit;
