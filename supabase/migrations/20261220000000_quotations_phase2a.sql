-- MINDFORM Quotations — Phase 2A: manual quotations per project, sets + revisions, confirmed value.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only, additive. Requires Phase 1 (projects_mf).
-- Does NOT modify or backfill any existing row. Apply only after owner approval (AGENTS.md §4.5).
--
-- Access model: quotations, prices and history are ADMIN ONLY, enforced here (RLS + functions), not only in the UI.
--   * tables: SELECT for allowlisted admins; NO insert/update/delete grant to any client role
--   * every write goes through the SECURITY DEFINER functions below, which check allowlist + admin first,
--     compute totals server-side, keep confirmed/superseded/void rows immutable and write the history.
--
-- Value rule: project value = SUM over quotation sets of the confirmed revision's subtotal
--   (before VAT, after line and document discounts). One confirmed revision per set (unique index),
--   so an older revision can never be counted together with its replacement.

begin;

-- ---------------------------------------------------------------------------
-- 1) Tables
-- ---------------------------------------------------------------------------

-- A quotation set ("ชุด"): main job, a separate category, an additional job... Each set has its own revisions.
create table if not exists quotation_series_mf (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references projects_mf(id) on delete restrict,
  name        text not null check (btrim(name) <> ''),
  created_by  uuid,
  created_at  timestamptz not null default now()
);
create unique index if not exists quotation_series_mf_project_name_uq on quotation_series_mf (project_id, lower(name));

-- One row = one revision of a set.
create table if not exists quotations_mf (
  id              uuid primary key default gen_random_uuid(),
  series_id       uuid not null references quotation_series_mf(id) on delete restrict,
  project_id      uuid not null references projects_mf(id) on delete restrict,   -- copy of the set's project
  revision_no     int  not null default 0 check (revision_no >= 0),
  supersedes_id   uuid references quotations_mf(id) on delete restrict,          -- revision this one was copied from
  doc_no          text not null check (btrim(doc_no) <> ''),                     -- number printed on the document
  doc_date        date,
  valid_until     date,
  status          text not null default 'draft' check (status in ('draft','confirmed','superseded','void')),
  currency        text not null default 'THB' check (currency = 'THB'),
  vat_mode        text not null default 'exclusive' check (vat_mode in ('exclusive','inclusive','none')),
  vat_rate        numeric(5,2)  not null default 7 check (vat_rate >= 0 and vat_rate <= 100),
  discount_amount numeric(14,2) not null default 0 check (discount_amount >= 0),  -- document-level discount
  -- computed by mf_quotation_recalc(), never sent by a client
  gross_amount    numeric(14,2) not null default 0,   -- sum of line totals (after line discounts)
  subtotal        numeric(14,2) not null default 0,   -- value before VAT, after all discounts  <- project value
  vat_amount      numeric(14,2) not null default 0,
  total           numeric(14,2) not null default 0,
  notes           text,
  void_reason     text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_by      uuid,
  updated_at      timestamptz not null default now(),
  confirmed_by    uuid,
  confirmed_at    timestamptz,
  voided_by       uuid,
  voided_at       timestamptz,
  constraint quotations_mf_series_rev_uq unique (series_id, revision_no),
  constraint quotations_mf_dates_check check (doc_date is null or valid_until is null or valid_until >= doc_date),
  constraint quotations_mf_void_reason_check check (status <> 'void' or btrim(coalesce(void_reason, '')) <> '')
);
create index if not exists quotations_mf_project_idx on quotations_mf (project_id);
-- the guarantee against double counting: at most ONE confirmed revision per set
create unique index if not exists quotations_mf_one_confirmed_per_series on quotations_mf (series_id) where status = 'confirmed';
-- at most one open draft per set (edit it, or confirm/void it, before starting another revision)
create unique index if not exists quotations_mf_one_draft_per_series on quotations_mf (series_id) where status = 'draft';
-- A document number belongs to ONE set (all its revisions share it). Not a unique index because revisions of the
-- same set repeat the number; enforced in save_quotation_draft under an advisory lock on the number.
create index if not exists quotations_mf_doc_no_idx on quotations_mf (lower(btrim(doc_no)));

create table if not exists quotation_items_mf (
  id              uuid primary key default gen_random_uuid(),   -- stable id: Phase 3 costs can point here
  quotation_id    uuid not null references quotations_mf(id) on delete restrict,
  line_no         int  not null check (line_no > 0),
  item_code       text,
  description     text not null check (btrim(description) <> ''),
  group_name      text,
  unit            text,
  quantity        numeric(12,3) not null check (quantity > 0),
  unit_price      numeric(14,2) not null check (unit_price >= 0),
  discount_amount numeric(14,2) not null default 0 check (discount_amount >= 0),
  line_total      numeric(14,2) not null check (line_total >= 0),
  product_id      uuid references products_mf(id) on delete restrict,   -- optional, chosen by hand only
  constraint quotation_items_mf_line_uq unique (quotation_id, line_no)
);
create index if not exists quotation_items_mf_product_idx on quotation_items_mf (product_id) where product_id is not null;

create table if not exists quotation_events_mf (
  id            bigint generated always as identity primary key,
  quotation_id  uuid not null references quotations_mf(id) on delete restrict,
  action        text not null check (action in ('created','edited','confirmed','superseded','reconfirmed','voided','revision_created')),
  actor         uuid,
  at            timestamptz not null default now(),
  detail        jsonb not null default '{}'::jsonb
);
create index if not exists quotation_events_mf_quotation_idx on quotation_events_mf (quotation_id, at);

-- ---------------------------------------------------------------------------
-- 2) RLS + grants: read for allowlisted admins only, no direct writes for anyone
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['quotation_series_mf','quotations_mf','quotation_items_mf','quotation_events_mf'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists mf_m1_restrict on %I', t);
    execute format('drop policy if exists %I on %I', t || '_admin_read', t);
    execute format('create policy mf_m1_restrict on %I as restrictive for all to authenticated using (mf_is_authorized()) with check (mf_is_authorized())', t);
    execute format('create policy %I on %I for select to authenticated using (is_admin_mf(auth.uid()))', t || '_admin_read', t);
    execute format('revoke all on %I from public, anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
  end loop;
end $$;

-- Confirmed value per project. security_invoker: callers only see rows the RLS above lets them read,
-- so a non-admin gets NO row (not a zero).
create or replace view project_values_mf with (security_invoker = on) as
select q.project_id,
       count(*)::int        as confirmed_sets,
       sum(q.subtotal)      as value_before_vat,
       sum(q.vat_amount)    as vat_amount,
       sum(q.total)         as total
  from quotations_mf q
 where q.status = 'confirmed'
 group by q.project_id;
revoke all on project_values_mf from public, anon, authenticated;
grant select on project_values_mf to authenticated;

-- ---------------------------------------------------------------------------
-- 3) Internal helpers (not callable by clients)
-- ---------------------------------------------------------------------------
create or replace function mf_require_quotation_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not mf_is_authorized() or not is_admin_mf(auth.uid()) then
    raise exception 'ใบเสนอราคาจัดการได้เฉพาะผู้ดูแลระบบ (Admin)' using errcode = '42501';
  end if;
end $$;
revoke all on function mf_require_quotation_admin() from public, anon, authenticated;

-- Recompute a quotation's totals from its items. Rounding: each line to 2 dp, then the document.
-- Rounding is numeric round() = half away from zero; the form's preview (src/lib/quotations.ts) does the
-- same with exact integer arithmetic, checked against this function by supabase/tests/quotations_phase2a/rounding.mjs.
--   exclusive: subtotal = gross - discount;          vat = round(subtotal * rate / 100)
--   inclusive: total    = gross - discount;          subtotal = round(total * 100 / (100 + rate)); vat = total - subtotal
--   none:      subtotal = total = gross - discount;  vat = 0
create or replace function mf_quotation_recalc(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  q quotations_mf%rowtype;
  v_gross numeric(14,2);
  v_after numeric(14,2);
  v_sub numeric(14,2);
  v_vat numeric(14,2);
begin
  select * into q from quotations_mf where id = p_id;
  select coalesce(sum(line_total), 0) into v_gross from quotation_items_mf where quotation_id = p_id;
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
  update quotations_mf
     set gross_amount = v_gross, subtotal = v_sub, vat_amount = v_vat, total = v_sub + v_vat
   where id = p_id;
end $$;
revoke all on function mf_quotation_recalc(uuid) from public, anon, authenticated;

-- Replace a draft's items from a JSON array (whole list, in order).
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

create or replace function mf_quotation_snapshot(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'doc_no', q.doc_no, 'doc_date', q.doc_date, 'valid_until', q.valid_until,
    'vat_mode', q.vat_mode, 'vat_rate', q.vat_rate, 'discount_amount', q.discount_amount,
    'subtotal', q.subtotal, 'vat_amount', q.vat_amount, 'total', q.total,
    'items', (select count(*) from quotation_items_mf i where i.quotation_id = q.id))
  from quotations_mf q where q.id = p_id
$$;
revoke all on function mf_quotation_snapshot(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4) Client functions (admin only). Header + items are always saved in ONE transaction.
-- ---------------------------------------------------------------------------

-- Create a new set with its first draft (p_id null), or save an existing DRAFT.
-- p_header: {doc_no, doc_date, valid_until, vat_mode, vat_rate, discount_amount, notes}
-- p_items:  [{item_code, description, group_name, unit, quantity, unit_price, discount_amount, product_id}, ...]
create or replace function save_quotation_draft(
  p_id uuid, p_project_id uuid, p_series_name text, p_header jsonb, p_items jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := p_id;
  v_series uuid;
  v_project uuid;
  v_status text;
  v_before jsonb;
  v_clash record;
  v_doc_no text := btrim(coalesce(p_header->>'doc_no', ''));
  v_vat_mode text := coalesce(nullif(p_header->>'vat_mode', ''), 'exclusive');
  v_vat_raw text := btrim(coalesce(p_header->>'vat_rate', ''));
  v_vat_rate numeric;
begin
  perform mf_require_quotation_admin();

  if v_doc_no = '' then
    raise exception 'ต้องระบุเลขที่เอกสาร' using errcode = 'P0001';
  end if;
  -- checked here so a bad value gets a clear message, not a cast/constraint error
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

  if v_id is null then
    -- new set + revision 0
    if btrim(coalesce(p_series_name, '')) = '' then
      raise exception 'ต้องตั้งชื่อชุดใบเสนอราคา เช่น งานหลัก' using errcode = 'P0001';
    end if;
    select id into v_project from projects_mf where id = p_project_id for share;
    if v_project is null then
      raise exception 'ไม่พบโปรเจกต์' using errcode = 'P0001';
    end if;
    if exists (select 1 from quotation_series_mf where project_id = v_project and lower(name) = lower(btrim(p_series_name))) then
      raise exception 'โปรเจกต์นี้มีชุดชื่อ "%" แล้ว ให้สร้างฉบับแก้ไขในชุดเดิม หรือใช้ชื่ออื่น', btrim(p_series_name) using errcode = 'P0001';
    end if;
    insert into quotation_series_mf (project_id, name, created_by)
    values (v_project, btrim(p_series_name), auth.uid()) returning id into v_series;
    insert into quotations_mf (series_id, project_id, revision_no, doc_no, status, created_by, updated_by)
    values (v_series, v_project, 0, v_doc_no, 'draft', auth.uid(), auth.uid()) returning id into v_id;
  else
    select status, project_id, series_id into v_status, v_project, v_series from quotations_mf where id = v_id for update;
    if v_status is null then
      raise exception 'ไม่พบใบเสนอราคา' using errcode = 'P0001';
    end if;
    if v_status <> 'draft' then
      raise exception 'แก้ไขได้เฉพาะฉบับร่าง ฉบับที่ยืนยัน/ถูกแทนที่/ยกเลิกแล้วแก้ไม่ได้' using errcode = 'P0001',
        hint = 'กด "สร้างฉบับแก้ไข" เพื่อคัดลอกเป็นร่างใหม่';
    end if;
    v_before := mf_quotation_snapshot(v_id);
  end if;

  -- The number must not be used by any other set, in any project, in any status (void numbers stay used).
  -- Case/space-insensitive. The lock serialises two saves of the same number until commit.
  perform pg_advisory_xact_lock(hashtext('mindform.quotation_doc_no'), hashtext(lower(v_doc_no)));
  select s.name, p.project_code into v_clash
    from quotations_mf q
    join quotation_series_mf s on s.id = q.series_id
    join projects_mf p on p.id = q.project_id
   where lower(btrim(q.doc_no)) = lower(v_doc_no)
     and q.series_id <> v_series
   limit 1;
  if found then
    raise exception 'เลขที่เอกสาร "%" ถูกใช้แล้วในชุด "%" ของโปรเจกต์ %', v_doc_no, v_clash.name, v_clash.project_code
      using errcode = 'P0001',
            hint = 'ถ้าเป็นการแก้ไขใบเดิม ให้กด "สร้างฉบับแก้ไข" ในชุดนั้น ถ้าเป็นใบใหม่ให้ใช้เลขที่อื่น';
  end if;

  update quotations_mf
     set doc_no = v_doc_no,
         doc_date = nullif(p_header->>'doc_date', '')::date,
         valid_until = nullif(p_header->>'valid_until', '')::date,
         vat_mode = v_vat_mode,
         vat_rate = v_vat_rate,
         discount_amount = round(coalesce(nullif(p_header->>'discount_amount', '')::numeric, 0), 2),
         notes = nullif(btrim(coalesce(p_header->>'notes', '')), ''),
         updated_by = auth.uid(),
         updated_at = now()
   where id = v_id;

  perform mf_quotation_put_items(v_id, p_items);
  perform mf_quotation_recalc(v_id);

  insert into quotation_events_mf (quotation_id, action, actor, detail)
  values (v_id, case when p_id is null then 'created' else 'edited' end, auth.uid(),
          case when p_id is null then jsonb_build_object('after', mf_quotation_snapshot(v_id))
               else jsonb_build_object('before', v_before, 'after', mf_quotation_snapshot(v_id)) end);

  return jsonb_build_object('id', v_id);
end $$;
revoke all on function save_quotation_draft(uuid, uuid, text, jsonb, jsonb) from public, anon;
grant execute on function save_quotation_draft(uuid, uuid, text, jsonb, jsonb) to authenticated;

-- Mark a revision as the one the customer confirmed. The set's previously confirmed revision becomes
-- 'superseded' in the same transaction. Allowed from 'draft' or 'superseded' (re-adopting an older revision).
create or replace function confirm_quotation(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_series uuid;
  v_status text;
  v_prev uuid;
begin
  perform mf_require_quotation_admin();
  select series_id into v_series from quotations_mf where id = p_id;
  if v_series is null then
    raise exception 'ไม่พบใบเสนอราคา' using errcode = 'P0001';
  end if;
  -- serialise confirmations within a set
  perform 1 from quotation_series_mf where id = v_series for update;
  select status into v_status from quotations_mf where id = p_id for update;
  if v_status not in ('draft', 'superseded') then
    raise exception 'ยืนยันไม่ได้: ใบเสนอราคานี้สถานะ %', v_status using errcode = 'P0001';
  end if;
  if not exists (select 1 from quotation_items_mf where quotation_id = p_id) then
    raise exception 'ยืนยันไม่ได้: ยังไม่มีรายการ' using errcode = 'P0001';
  end if;

  select id into v_prev from quotations_mf where series_id = v_series and status = 'confirmed' for update;
  if v_prev is not null then
    update quotations_mf set status = 'superseded', updated_by = auth.uid(), updated_at = now() where id = v_prev;
    insert into quotation_events_mf (quotation_id, action, actor, detail)
    values (v_prev, 'superseded', auth.uid(), jsonb_build_object('by', p_id));
  end if;

  update quotations_mf
     set status = 'confirmed', confirmed_by = auth.uid(), confirmed_at = now(), updated_by = auth.uid(), updated_at = now()
   where id = p_id;
  insert into quotation_events_mf (quotation_id, action, actor, detail)
  values (p_id, case when v_status = 'superseded' then 'reconfirmed' else 'confirmed' end, auth.uid(),
          jsonb_build_object('replaces', v_prev, 'snapshot', mf_quotation_snapshot(p_id)));

  return jsonb_build_object('id', p_id, 'superseded', v_prev);
end $$;
revoke all on function confirm_quotation(uuid) from public, anon;
grant execute on function confirm_quotation(uuid) to authenticated;

-- Copy a confirmed/superseded revision into a new DRAFT (revision + 1) of the same set.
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

-- Cancel a draft or a confirmed revision. A reason is required and kept in the history.
-- Voiding the confirmed revision leaves the set with NO confirmed value until another is confirmed.
create or replace function void_quotation(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_series uuid;
  v_status text;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform mf_require_quotation_admin();
  if v_reason = '' then
    raise exception 'ต้องระบุเหตุผลในการยกเลิก' using errcode = 'P0001';
  end if;
  select series_id into v_series from quotations_mf where id = p_id;
  if v_series is null then
    raise exception 'ไม่พบใบเสนอราคา' using errcode = 'P0001';
  end if;
  perform 1 from quotation_series_mf where id = v_series for update;
  select status into v_status from quotations_mf where id = p_id for update;
  if v_status not in ('draft', 'confirmed') then
    raise exception 'ยกเลิกไม่ได้: ใบเสนอราคานี้สถานะ %', v_status using errcode = 'P0001';
  end if;
  update quotations_mf
     set status = 'void', void_reason = v_reason, voided_by = auth.uid(), voided_at = now(),
         updated_by = auth.uid(), updated_at = now()
   where id = p_id;
  insert into quotation_events_mf (quotation_id, action, actor, detail)
  values (p_id, 'voided', auth.uid(), jsonb_build_object('reason', v_reason, 'previous_status', v_status));
  return jsonb_build_object('id', p_id, 'previous_status', v_status);
end $$;
revoke all on function void_quotation(uuid, text) from public, anon;
grant execute on function void_quotation(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5) A project's customer can't change once it has quotations (they were issued to that customer).
--    Separate trigger: the Phase 1 projects_mf trigger is left untouched.
-- ---------------------------------------------------------------------------
create or replace function mf_lock_project_customer_quotations() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.customer_id is distinct from old.customer_id
     and exists (select 1 from quotations_mf where project_id = old.id and status <> 'void') then
    raise exception 'เปลี่ยนลูกค้าของโปรเจกต์ % ไม่ได้ เพราะมีใบเสนอราคาอยู่แล้ว', old.project_code
      using errcode = 'P0001',
            hint = 'ยกเลิกใบเสนอราคาของโปรเจกต์นี้ก่อน หรือสร้างโปรเจกต์ใหม่สำหรับลูกค้าที่ถูกต้อง';
  end if;
  return new;
end $$;
revoke all on function mf_lock_project_customer_quotations() from public, anon, authenticated;

drop trigger if exists projects_mf_quotation_customer_lock on projects_mf;
create trigger projects_mf_quotation_customer_lock
  before update of customer_id on projects_mf
  for each row execute function mf_lock_project_customer_quotations();

commit;
