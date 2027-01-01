-- MINDFORM Purchasing — Phase 3B-1: suppliers, purchase orders, committed cost.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only. Requires 20261230000000_cost_budget. Apply only after owner approval.
--
-- Rules
--   * a purchase order (PO) line buys part of a counted cost, or something outside the plan (with a reason). An issued line moves its
--     share of the plan from "not bought" to "committed" by QUANTITY (plan_quantity), never by comparing amounts. A draft counts nothing.
--   * an issued PO is changed only as a revision (a copy of every revision is kept), by cancelling the rest of a line, or voided as a whole.
--   * a PO number made here is never used twice, also not after a void. A PO that already has a document points to ONE original
--     (supplier_documents_mf), and an original has at most one PO in force in the whole system.
--   * a cost can't leave the plan (other option, removed, set changed) while a PO in force points to it: its lines are moved in the
--     same command. Checked by the database at the end of the transaction, whichever function or API made the change.
--   * nothing here receives goods or changes stock (3B-2), and there are no supplier bills yet (3B-3).
--   * existing rows are not changed. The app version before this one keeps working.
--
-- Lock order: request → project → costs → project document → supplier document → PO → PO lines → PO counter.

begin;

-- ---------------------------------------------------------------------------
-- 1) Tables
-- ---------------------------------------------------------------------------
create table if not exists request_log_mf (
  request_id uuid primary key,            -- one per confirmed click
  fn         text not null,
  actor      uuid not null,
  payload    text not null,               -- md5 of what was sent
  result     jsonb,
  created_at timestamptz not null default now()
);

create table if not exists suppliers_mf (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (btrim(name) <> ''),
  tax_id       text check (tax_id ~ '^[0-9A-Za-z-]{5,20}$'),
  branch       text not null default '',  -- '' or '00000' style number, as printed on the tax invoice
  address      text,
  contact_name text,
  phone        text,
  email        text,
  is_active    boolean not null default true,
  version      int not null default 1,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_by   uuid,
  updated_at   timestamptz not null default now()
);
create unique index if not exists suppliers_mf_tax_uq on suppliers_mf (tax_id, branch) where tax_id is not null;

-- the original paper of a supplier, once in the whole system
create table if not exists supplier_documents_mf (
  id          uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references suppliers_mf(id) on delete restrict,
  kind        text not null check (kind in ('po', 'bill', 'credit')),
  doc_no      text not null check (btrim(doc_no) <> ''),
  doc_date    date not null,
  currency    text not null check (currency ~ '^[A-Z]{3}$'),
  total       numeric(14,2) not null check (total >= 0),          -- grand total as printed
  document_id uuid references project_documents_mf(id) on delete restrict,
  sha256      text,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  voided_by   uuid,
  voided_at   timestamptz,
  void_reason text,
  constraint supplier_documents_mf_ref_uq unique (id, supplier_id, kind),
  constraint supplier_documents_mf_file_ck check ((document_id is null) = (sha256 is null)),
  constraint supplier_documents_mf_void_ck check (voided_at is null or btrim(coalesce(void_reason, '')) <> '')
);
create unique index if not exists supplier_documents_mf_no_uq on supplier_documents_mf (supplier_id, kind, lower(regexp_replace(doc_no, '\s', '', 'g'))) where voided_at is null;
create unique index if not exists supplier_documents_mf_file_uq on supplier_documents_mf (sha256) where voided_at is null;

-- every file an original ever had: the file of an earlier revision is still that paper, so it can't back another PO
create table if not exists supplier_document_files_mf (
  supplier_document_id uuid not null references supplier_documents_mf(id) on delete restrict,
  sha256      text not null,
  document_id uuid not null references project_documents_mf(id) on delete restrict,
  active      boolean not null default true,  -- false once the original is void
  created_by  uuid,
  created_at  timestamptz not null default now(),
  primary key (supplier_document_id, sha256)
);
create unique index if not exists supplier_document_files_mf_sha_uq on supplier_document_files_mf (sha256) where active;
create index if not exists supplier_document_files_mf_document_idx on supplier_document_files_mf (document_id);

create table if not exists purchase_counters_mf (
  year    int primary key,
  last_no int not null
);

create table if not exists purchase_orders_mf (
  id                 uuid primary key default gen_random_uuid(),
  project_id         uuid not null references projects_mf(id) on delete restrict,
  supplier_id        uuid not null references suppliers_mf(id) on delete restrict,
  supplier_snapshot  jsonb,                                     -- the supplier as it was when issued / revised
  origin             text not null check (origin in ('system', 'external')),
  status             text not null default 'draft' check (status in ('draft', 'issued', 'void')),
  doc_no             text,                                      -- system: made when issued. external: only while a draft
  doc_date           date,
  document_id        uuid references project_documents_mf(id) on delete restrict, -- external draft
  source_total       numeric(14,2) check (source_total >= 0),   -- external draft: grand total as printed
  source_document_id uuid,                                      -- external, once issued
  source_kind        text not null default 'po' check (source_kind = 'po'),
  expected_date      date,
  delivery_place     text,
  note               text,
  currency           text not null default 'THB' check (currency ~ '^[A-Z]{3}$'),
  fx_rate            numeric(14,6) not null default 1 check (fx_rate > 0),
  fx_date            date,
  vat_mode           text not null default 'exclusive' check (vat_mode in ('exclusive', 'inclusive', 'none')),
  vat_rate           numeric(5,2) not null default 7 check (vat_rate >= 0 and vat_rate <= 100),
  discount_amount    numeric(14,2) not null default 0 check (discount_amount >= 0),
  gross_amount       numeric(14,2) not null default 0,          -- computed here, for the quantities still in force
  subtotal           numeric(14,2) not null default 0,          -- before VAT, after discount
  vat_amount         numeric(14,2) not null default 0,
  total              numeric(14,2) not null default 0,          -- subtotal + VAT
  reason             text,                                      -- why it was issued although something needed a reason
  revision_no        int not null default 0,
  version            int not null default 1,
  created_by         uuid,
  created_at         timestamptz not null default now(),
  updated_by         uuid,
  updated_at         timestamptz not null default now(),
  issued_by          uuid,
  issued_at          timestamptz,
  voided_by          uuid,
  voided_at          timestamptz,
  void_reason        text,
  constraint purchase_orders_mf_project_uq unique (id, project_id),
  constraint purchase_orders_mf_source_fk foreign key (source_document_id, supplier_id, source_kind)
    references supplier_documents_mf (id, supplier_id, kind) on delete restrict,
  constraint purchase_orders_mf_status_ck check (
    case status when 'draft' then issued_at is null when 'issued' then issued_at is not null else voided_at is not null end
    and (issued_at is null or supplier_snapshot is not null)),
  constraint purchase_orders_mf_origin_ck check (
    case when origin = 'system'
      then source_document_id is null and document_id is null and source_total is null
           and (doc_no is not null) = (issued_at is not null) and (issued_at is null or doc_date is not null)
      else (source_document_id is not null) = (issued_at is not null)
           and (issued_at is null or (doc_no is null and doc_date is null and document_id is null and source_total is null)) end),
  constraint purchase_orders_mf_fx_ck check (case when currency = 'THB' then fx_rate = 1 and fx_date is null else fx_date is not null end),
  constraint purchase_orders_mf_vat_ck check (vat_mode <> 'none' or vat_rate = 0),
  constraint purchase_orders_mf_amounts_ck check (gross_amount >= subtotal and subtotal >= 0 and vat_amount >= 0 and total = subtotal + vat_amount)
);
create index if not exists purchase_orders_mf_project_idx on purchase_orders_mf (project_id);
create index if not exists purchase_orders_mf_supplier_idx on purchase_orders_mf (supplier_id);
create unique index if not exists purchase_orders_mf_no_uq on purchase_orders_mf (doc_no) where origin = 'system'; -- void ones too
create unique index if not exists purchase_orders_mf_source_uq on purchase_orders_mf (source_document_id)
  where source_document_id is not null and status <> 'void';

alter table project_costs_mf drop constraint if exists project_costs_mf_project_uq cascade; -- cascade: only the FK re-added below
alter table project_costs_mf add constraint project_costs_mf_project_uq unique (id, project_id);

create table if not exists purchase_order_lines_mf (
  id                 uuid primary key default gen_random_uuid(),
  po_id              uuid not null,
  project_id         uuid not null,
  line_no            int not null,
  cost_id            uuid,                                       -- null = outside the plan
  outside_reason     text,
  basis              text not null default 'quantity' check (basis in ('quantity', 'amount')), -- amount: a lump sum, quantity = contract value
  description        text not null check (btrim(description) <> ''),
  unit               text,
  quantity           numeric(14,3) not null check (quantity > 0),
  cancelled_quantity numeric(14,3) not null default 0 check (cancelled_quantity >= 0),
  plan_quantity      numeric(14,3) check (plan_quantity > 0),    -- how much of the cost (in ITS unit) the whole line covers
  unit_price         numeric(14,2) not null check (unit_price >= 0),
  line_total         numeric(14,2) not null default 0,           -- computed here, for the ordered quantity
  net                numeric(14,2) not null default 0,           -- before VAT after its share of the discount
  net_thb            numeric(14,2) not null default 0,
  route              text not null default 'site' check (route in ('stock', 'site', 'service')),
  constraint purchase_order_lines_mf_po_fk foreign key (po_id, project_id) references purchase_orders_mf (id, project_id) on delete restrict,
  constraint purchase_order_lines_mf_cost_fk foreign key (cost_id, project_id) references project_costs_mf (id, project_id) on delete restrict,
  constraint purchase_order_lines_mf_cancel_ck check (cancelled_quantity <= quantity),
  constraint purchase_order_lines_mf_plan_ck check (case when cost_id is null then plan_quantity is null and btrim(coalesce(outside_reason, '')) <> ''
                                                         else plan_quantity is not null and outside_reason is null end),
  constraint purchase_order_lines_mf_lump_ck check (basis = 'quantity' or (unit_price = 1 and route <> 'stock' and quantity = round(quantity, 2)))
);
do $$
begin -- a re-run: the constraint above dropped it
  if not exists (select 1 from pg_constraint where conname = 'purchase_order_lines_mf_cost_fk') then
    alter table purchase_order_lines_mf add constraint purchase_order_lines_mf_cost_fk foreign key (cost_id, project_id) references project_costs_mf (id, project_id) on delete restrict;
  end if;
end $$;
create index if not exists purchase_order_lines_mf_po_idx on purchase_order_lines_mf (po_id);
create index if not exists purchase_order_lines_mf_cost_idx on purchase_order_lines_mf (cost_id) where cost_id is not null;

create table if not exists purchase_order_versions_mf (
  po_id       uuid not null references purchase_orders_mf(id) on delete restrict,
  revision_no int not null,
  snapshot    jsonb not null,             -- mf_po_json at that revision
  reason      text,
  created_by  uuid not null,
  created_at  timestamptz not null default now(),
  primary key (po_id, revision_no)
);

create table if not exists purchase_events_mf (
  id          bigint generated always as identity primary key,
  project_id  uuid references projects_mf(id) on delete restrict,
  po_id       uuid references purchase_orders_mf(id) on delete restrict,
  supplier_id uuid references suppliers_mf(id) on delete restrict,
  action      text not null,
  actor       uuid not null,
  at          timestamptz not null default now(),
  detail      jsonb not null default '{}'::jsonb
);
create index if not exists purchase_events_mf_po_idx on purchase_events_mf (po_id, at);

-- Rights: nobody but the functions below writes; the admin reads. New objects get rights for the API roles by default in this
-- project, so they are taken away here, in the same transaction (also from the service role, which row level security doesn't stop).
do $$
declare t text;
begin
  foreach t in array array['request_log_mf', 'purchase_counters_mf', 'supplier_document_files_mf', 'suppliers_mf', 'supplier_documents_mf', 'purchase_orders_mf',
                           'purchase_order_lines_mf', 'purchase_order_versions_mf', 'purchase_events_mf'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from public, anon, authenticated, service_role', t);
    execute format('drop policy if exists mf_m1_restrict on %I', t);
    execute format('drop policy if exists %I on %I', t || '_admin_read', t);
    if t not in ('request_log_mf', 'purchase_counters_mf', 'supplier_document_files_mf') then
      execute format('create policy mf_m1_restrict on %I as restrictive for all to authenticated using (mf_is_authorized()) with check (mf_is_authorized())', t);
      execute format('create policy %I on %I for select to authenticated using (is_admin_mf(auth.uid()))', t || '_admin_read', t);
      execute format('grant select on %I to authenticated', t);
    end if;
  end loop;
end $$;

-- History stays, whoever asks (also from the SQL editor)
create or replace function mf_purchase_history_frozen() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception 'ประวัติการซื้อแก้ไขหรือลบไม่ได้' using errcode = 'P0001';
end $$;
drop trigger if exists purchase_order_versions_mf_frozen on purchase_order_versions_mf;
create trigger purchase_order_versions_mf_frozen before update or delete or truncate on purchase_order_versions_mf
  for each statement execute function mf_purchase_history_frozen();
drop trigger if exists purchase_events_mf_frozen on purchase_events_mf;
create trigger purchase_events_mf_frozen before update or delete or truncate on purchase_events_mf
  for each statement execute function mf_purchase_history_frozen();

-- a PO is never deleted, and once issued keeps its number, supplier and lines; a void one never comes back
create or replace function mf_po_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if tg_table_name = 'purchase_order_lines_mf' then
      if (select issued_at from purchase_orders_mf where id = old.po_id) is null then
        return old; -- a line of a draft
      end if;
    end if;
    raise exception 'ใบสั่งซื้อลบไม่ได้ ให้ยกเลิกแทน' using errcode = 'P0001';
  end if;
  if old.status = 'void' or (old.issued_at is not null and
     (new.project_id, new.supplier_id, new.origin, new.doc_no, new.source_document_id, new.issued_at) is distinct from
     (old.project_id, old.supplier_id, old.origin, old.doc_no, old.source_document_id, old.issued_at)) then
    raise exception 'ใบสั่งซื้อที่ออกหรือยกเลิกแล้วเปลี่ยนเลขที่ Supplier หรือสถานะเดิมไม่ได้' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists purchase_orders_mf_guard on purchase_orders_mf;
create trigger purchase_orders_mf_guard before update or delete on purchase_orders_mf for each row execute function mf_po_guard();
drop trigger if exists purchase_order_lines_mf_guard on purchase_order_lines_mf;
create trigger purchase_order_lines_mf_guard before delete on purchase_order_lines_mf for each row execute function mf_po_guard();

-- ---------------------------------------------------------------------------
-- 2) Internal helpers
-- ---------------------------------------------------------------------------
create or replace function mf_require_purchasing_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not mf_is_authorized() or not is_admin_mf(auth.uid()) then
    raise exception 'งานจัดซื้อทำได้เฉพาะผู้ดูแลระบบ (Admin)' using errcode = '42501';
  end if;
end $$;

-- The same click sent again gets the first result back (null = a new request, go on). A request at the same moment waits here.
create or replace function mf_request_begin(p_request uuid, p_fn text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r request_log_mf%rowtype;
begin
  if p_request is null then
    raise exception 'ข้อมูลไม่ครบ (request_id)' using errcode = 'P0001';
  end if;
  insert into request_log_mf (request_id, fn, actor, payload) values (p_request, p_fn, auth.uid(), md5(p_payload::text)) on conflict do nothing;
  if found then
    return null;
  end if;
  select * into r from request_log_mf where request_id = p_request;
  if (r.fn, r.actor, r.payload) is distinct from (p_fn, auth.uid(), md5(p_payload::text)) or r.result is null then
    raise exception 'คำสั่งนี้ถูกส่งไปแล้วด้วยข้อมูลอื่น กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  return r.result || '{"repeated": true}'::jsonb;
end $$;
create or replace function mf_request_end(p_request uuid, p_result jsonb) returns jsonb
language sql security definer set search_path = public as $$
  update request_log_mf set result = p_result where request_id = p_request returning result
$$;

create or replace function mf_purchase_event(p_project uuid, p_po uuid, p_supplier uuid, p_action text, p_detail jsonb) returns void
language sql security definer set search_path = public as $$
  insert into purchase_events_mf (project_id, po_id, supplier_id, action, actor, detail) values (p_project, p_po, p_supplier, p_action, auth.uid(), coalesce(p_detail, '{}'::jsonb))
$$;

create or replace function mf_date(p text, p_label text) returns date
language plpgsql immutable set search_path = public as $$
begin
  if btrim(coalesce(p, '')) = '' then
    return null;
  end if;
  if p !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception '% ไม่ถูกต้อง', p_label using errcode = 'P0001';
  end if;
  return p::date;
exception when datetime_field_overflow then
  raise exception '% ไม่ถูกต้อง', p_label using errcode = 'P0001';
end $$;

-- PO number a person sees, wherever it is kept
create or replace function mf_po_no(p_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(p.doc_no, d.doc_no) from purchase_orders_mf p left join supplier_documents_mf d on d.id = p.source_document_id where p.id = p_id
$$;

create or replace function mf_supplier_snapshot(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', id, 'name', name, 'tax_id', tax_id, 'branch', branch, 'address', address, 'contact_name', contact_name, 'phone', phone, 'email', email)
    from suppliers_mf where id = p_id
$$;

-- one PO as shown, printed and kept per revision. Amounts of a line are for the quantity still in force.
-- A void PO shows its paper as it was in its last revision: the original may serve (and be corrected for) another PO by now.
create or replace function mf_po_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select (to_jsonb(p) - array['supplier_snapshot', 'source_kind']) || jsonb_build_object(
    'doc_no', coalesce(p.doc_no, d.doc_no), 'doc_date', coalesce(p.doc_date, d.doc_date),
    'document_id', coalesce(p.document_id, d.document_id), 'source_total', coalesce(p.source_total, d.total),
    'file_name', (select file_name from project_documents_mf where id = coalesce(p.document_id, d.document_id))) || coalesce((
      select jsonb_build_object('doc_no', v.snapshot->'doc_no', 'doc_date', v.snapshot->'doc_date', 'document_id', v.snapshot->'document_id',
                                'source_total', v.snapshot->'source_total', 'file_name', v.snapshot->'file_name')
        from purchase_order_versions_mf v where v.po_id = p.id and p.status = 'void' order by v.revision_no desc limit 1), '{}'::jsonb) || jsonb_build_object(
    'supplier', coalesce(p.supplier_snapshot, mf_supplier_snapshot(p.supplier_id)),
    'committed_thb', case when p.status = 'issued' then (select coalesce(sum(round(l.net_thb * (l.quantity - l.cancelled_quantity) / l.quantity, 2)), 0) from purchase_order_lines_mf l where l.po_id = p.id) else 0 end,
    'lines', (select coalesce(jsonb_agg(to_jsonb(l) - array['po_id', 'project_id'] || jsonb_build_object(
                'open_quantity', l.quantity - l.cancelled_quantity,
                'open_total', round(l.line_total * (l.quantity - l.cancelled_quantity) / l.quantity, 2),
                'open_thb', round(l.net_thb * (l.quantity - l.cancelled_quantity) / l.quantity, 2),
                'cost_description', c.description, 'cost_unit', c.unit) order by l.line_no, l.id), '[]'::jsonb)
                from purchase_order_lines_mf l left join project_costs_mf c on c.id = l.cost_id where l.po_id = p.id))
    from purchase_orders_mf p left join supplier_documents_mf d on d.id = p.source_document_id where p.id = p_id
$$;

-- how much of each cost is bought by the POs in force, in the cost's unit
create or replace function mf_purchase_usage(p_project uuid) returns table (cost_id uuid, used numeric, committed_thb numeric)
language sql stable security definer set search_path = public as $$
  select l.cost_id, sum(l.plan_quantity * (l.quantity - l.cancelled_quantity) / l.quantity), sum(round(l.net_thb * (l.quantity - l.cancelled_quantity) / l.quantity, 2))
    from purchase_orders_mf p join purchase_order_lines_mf l on l.po_id = p.id
   where p.project_id = p_project and p.status = 'issued' and l.cost_id is not null
   group by l.cost_id
$$;

-- Every PO line in force points to a cost that is counted in the plan. The detail lists the lines that don't, for the screen that moves them.
create or replace function mf_check_purchases(p_project uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  select jsonb_agg(jsonb_build_object('line_id', l.id, 'po_id', p.id, 'doc_no', mf_po_no(p.id), 'description', l.description, 'unit', l.unit,
           'quantity', l.quantity - l.cancelled_quantity, 'committed_thb', round(l.net_thb * (l.quantity - l.cancelled_quantity) / l.quantity, 2),
           'cost_id', l.cost_id, 'cost_description', c.description, 'cost_unit', c.unit, 'plan_quantity', l.plan_quantity) order by p.issued_at, l.line_no)
    into v
    from purchase_orders_mf p join purchase_order_lines_mf l on l.po_id = p.id join project_costs_mf c on c.id = l.cost_id
   where p.project_id = p_project and p.status = 'issued' and l.quantity > l.cancelled_quantity
     and l.cost_id not in (select mf_counted_costs(p_project));
  if v is not null then
    raise exception 'ต้นทุนนี้มีใบสั่งซื้อที่ใช้อยู่ (%) ต้องเลือกก่อนว่าจะย้ายไปต้นทุนไหน',
      (select string_agg(distinct x->>'doc_no', ', ') from jsonb_array_elements(v) x) using errcode = 'P0001', detail = v::text;
  end if;
end $$;
create or replace function mf_check_purchases_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform mf_check_purchases(new.project_id);
  return null;
end $$;
-- deferred: the move of the lines may come after the change of the cost, in the same transaction
drop trigger if exists project_costs_mf_purchases on project_costs_mf;
create constraint trigger project_costs_mf_purchases after update of removed_at, compare_set_id, option_no on project_costs_mf
  deferrable initially deferred for each row execute function mf_check_purchases_trg();
drop trigger if exists project_cost_sets_mf_purchases on project_cost_sets_mf;
create constraint trigger project_cost_sets_mf_purchases after update of chosen_option on project_cost_sets_mf
  deferrable initially deferred for each row execute function mf_check_purchases_trg();
drop trigger if exists purchase_orders_mf_purchases on purchase_orders_mf;
create constraint trigger purchase_orders_mf_purchases after insert or update of status on purchase_orders_mf
  deferrable initially deferred for each row execute function mf_check_purchases_trg();
drop trigger if exists purchase_order_lines_mf_purchases on purchase_order_lines_mf;
create constraint trigger purchase_order_lines_mf_purchases after insert or update of cost_id, quantity, cancelled_quantity on purchase_order_lines_mf
  deferrable initially deferred for each row execute function mf_check_purchases_trg();

-- the quantities already bought are in this unit
create or replace function mf_cost_unit_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.unit is distinct from old.unit and exists (select 1 from purchase_order_lines_mf l join purchase_orders_mf p on p.id = l.po_id
       where l.cost_id = new.id and p.status <> 'void' and l.quantity > l.cancelled_quantity) then
    raise exception 'เปลี่ยนหน่วยของ "%" ไม่ได้ เพราะมีใบสั่งซื้อหรือฉบับร่างที่ใช้หน่วยเดิมแล้ว', left(split_part(old.description, E'\n', 1), 80) using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists project_costs_mf_unit_guard on project_costs_mf;
create trigger project_costs_mf_unit_guard before update of unit on project_costs_mf for each row execute function mf_cost_unit_guard();

-- Amounts of a PO. Same rules as quotations: each line to 2 dp, the discount spread over the lines so they add up to the subtotal.
-- Lines: for the ordered quantity. Header: for what is still in force after cancellations (equal while nothing is cancelled).
-- Per line: gross -> after = its part after the discount -> net = its part before VAT. Each is a share of the running total of the
-- one before, in whole satang, so gross >= after >= net >= 0 on every line; the open part of each is rounded the same way, which
-- keeps that order. So whatever is cancelled, discount and VAT can't go below zero and net + VAT = total.
create or replace function mf_po_recalc(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  p purchase_orders_mf%rowtype;
  v_gross numeric;
  v_after numeric;
  v_sub numeric;
  v_open_gross numeric;
  v_open_sub numeric;
  v_open_after numeric;
  v_vat numeric;
begin
  select * into p from purchase_orders_mf where id = p_id;
  update purchase_order_lines_mf set line_total = round(quantity * unit_price, 2) where po_id = p_id;
  select coalesce(sum(line_total), 0) into v_gross from purchase_order_lines_mf where po_id = p_id;
  if v_gross * p.fx_rate > 99999999999 then
    raise exception 'มูลค่าใบสั่งซื้อสูงเกินไป ตรวจจำนวนและราคา' using errcode = 'P0001';
  end if;
  if p.discount_amount > v_gross then
    raise exception 'ส่วนลดท้ายเอกสาร (%) มากกว่ายอดรวมรายการ (%)', p.discount_amount, v_gross using errcode = 'P0001';
  end if;
  v_after := v_gross - p.discount_amount;
  v_sub := case when p.vat_mode = 'inclusive' then round(v_after * 100 / (100 + p.vat_rate), 2) else v_after end;
  with run as (select id, quantity, cancelled_quantity, line_total, sum(line_total) over (order by line_no, id) as cum from purchase_order_lines_mf where po_id = p_id),
       aft as (select *, case when v_gross = 0 then 0 else round(cum * v_after / v_gross, 2) end as after_to,
                      case when v_gross = 0 then 0 else round((cum - line_total) * v_after / v_gross, 2) end as after_from from run),
       x as (select *, after_to - after_from as after_line,
                    case when v_after = 0 then 0 else round(after_to * v_sub / v_after, 2) - round(after_from * v_sub / v_after, 2) end as net_line from aft),
       upd as (update purchase_order_lines_mf l set net = x.net_line, net_thb = round(x.net_line * p.fx_rate, 2) from x where l.id = x.id)
  select coalesce(sum(round(line_total * (quantity - cancelled_quantity) / quantity, 2)), 0),
         coalesce(sum(round(after_line * (quantity - cancelled_quantity) / quantity, 2)), 0),
         coalesce(sum(round(net_line * (quantity - cancelled_quantity) / quantity, 2)), 0)
    into v_open_gross, v_open_after, v_open_sub from x;
  v_vat := case p.vat_mode when 'exclusive' then round(v_open_sub * p.vat_rate / 100, 2) when 'inclusive' then v_open_after - v_open_sub else 0 end;
  update purchase_orders_mf set gross_amount = v_open_gross, subtotal = v_open_sub, vat_amount = v_vat, total = v_open_sub + v_vat where id = p_id;
end $$;

-- Write the header and the lines of a draft, or of the next revision of an issued PO (then supplier, origin, currency and the
-- lines themselves stay: a line is changed or cancelled, never taken out).
create or replace function mf_put_purchase_order(p_id uuid, h jsonb, p_lines jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  p purchase_orders_mf%rowtype;
  n purchase_orders_mf%rowtype;
  e jsonb;
  l purchase_order_lines_mf%rowtype;
  was purchase_order_lines_mf%rowtype; -- the line as it is stored
  c project_costs_mf%rowtype;
  v_no int := 0;
  v_ids uuid[] := '{}';
begin
  select * into p from purchase_orders_mf where id = p_id;
  n := p;
  n.expected_date := mf_date(h->>'expected_date', 'วันที่ต้องการของ');
  n.delivery_place := left(nullif(btrim(coalesce(h->>'delivery_place', '')), ''), 500);
  n.note := left(nullif(btrim(coalesce(h->>'note', '')), ''), 1000);
  if p.issued_at is not null and coalesce(h->>'currency', 'THB') <> p.currency then
    raise exception 'เปลี่ยนสกุลเงินของใบที่ออกแล้วไม่ได้ ให้ยกเลิกแล้วสร้างใหม่' using errcode = 'P0001';
  end if;
  n.currency := upper(btrim(coalesce(h->>'currency', 'THB')));
  if n.currency !~ '^[A-Z]{3}$' then
    raise exception 'สกุลเงินไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  if n.currency = 'THB' then
    n.fx_rate := 1; n.fx_date := null;
  else
    n.fx_rate := mf_cost_number(h->>'fx_rate', 'อัตราแลกเปลี่ยน ' || n.currency, 6);
    n.fx_date := mf_date(h->>'fx_date', 'วันที่ของอัตราแลกเปลี่ยน');
    if n.fx_rate <= 0 or n.fx_date is null then
      raise exception 'ต้องระบุอัตราแลกเปลี่ยนและวันที่ของอัตรา' using errcode = 'P0001';
    end if;
  end if;
  n.vat_mode := coalesce(h->>'vat_mode', 'exclusive');
  if n.vat_mode not in ('exclusive', 'inclusive', 'none') then
    raise exception 'รูปแบบ VAT ไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  n.vat_rate := case when n.vat_mode = 'none' then 0 else mf_cost_number(coalesce(h->>'vat_rate', '7'), 'อัตรา VAT', 2) end;
  if n.vat_rate > 100 then
    raise exception 'อัตรา VAT ต้องไม่เกิน 100' using errcode = 'P0001';
  end if;
  n.discount_amount := mf_cost_number(coalesce(nullif(h->>'discount_amount', ''), '0'), 'ส่วนลดท้ายเอกสาร', 2);
  if p.issued_at is null then
    n.doc_date := mf_date(h->>'doc_date', 'วันที่เอกสาร');
    if p.origin = 'external' then
      n.doc_no := left(nullif(btrim(coalesce(h->>'doc_no', '')), ''), 100);
      n.source_total := case when btrim(coalesce(h->>'source_total', '')) <> '' then mf_cost_number(h->>'source_total', 'ยอดรวมตามเอกสาร', 2) end;
      n.document_id := nullif(h->>'document_id', '')::uuid;
      if n.document_id is not null and not exists (select 1 from project_documents_mf where id = n.document_id and project_id = p.project_id) then
        raise exception 'เอกสารที่เลือกไม่ได้อยู่ในโปรเจกต์นี้' using errcode = 'P0001';
      end if;
    end if;
  elsif p.origin = 'system' then
    n.doc_date := coalesce(mf_date(h->>'doc_date', 'วันที่เอกสาร'), p.doc_date);
  end if;
  update purchase_orders_mf set expected_date = n.expected_date, delivery_place = n.delivery_place, note = n.note, currency = n.currency, fx_rate = n.fx_rate,
         fx_date = n.fx_date, vat_mode = n.vat_mode, vat_rate = n.vat_rate, discount_amount = n.discount_amount, doc_no = n.doc_no, doc_date = n.doc_date,
         source_total = n.source_total, document_id = n.document_id, version = version + 1, updated_by = auth.uid(), updated_at = now()
   where id = p_id;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'ใบสั่งซื้อต้องมีอย่างน้อย 1 รายการ' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_lines) > 200 then
    raise exception 'ใบสั่งซื้อมีได้ไม่เกิน 200 รายการ' using errcode = 'P0001';
  end if;
  for e in select x from jsonb_array_elements(p_lines) with ordinality t(x, i) order by i loop
    v_no := v_no + 1;
    l := null;
    if nullif(e->>'id', '') is not null then
      select * into l from purchase_order_lines_mf where id = (e->>'id')::uuid and po_id = p_id;
      if l.id is null or l.id = any (v_ids) then
        raise exception 'รายการในใบสั่งซื้อไม่ตรงกับที่บันทึกไว้ กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
      end if;
    end if;
    was := l;
    l.cost_id := nullif(e->>'cost_id', '')::uuid;
    l.outside_reason := case when l.cost_id is null then left(nullif(btrim(coalesce(e->>'outside_reason', '')), ''), 500) end;
    l.basis := coalesce(e->>'basis', 'quantity');
    l.route := coalesce(e->>'route', 'site');
    l.description := left(btrim(coalesce(e->>'description', '')), 2000);
    l.unit := left(nullif(btrim(coalesce(e->>'unit', '')), ''), 40);
    if l.description = '' then
      raise exception 'รายการที่ %: ต้องระบุรายละเอียด', v_no using errcode = 'P0001';
    end if;
    if l.basis not in ('quantity', 'amount') or l.route not in ('stock', 'site', 'service') then
      raise exception 'รายการที่ %: ข้อมูลไม่ถูกต้อง', v_no using errcode = 'P0001';
    end if;
    -- what was cancelled is a number of the old unit: in another unit it would be another quantity
    if was.cancelled_quantity > 0 and (l.basis <> was.basis or lower(btrim(coalesce(l.unit, ''))) <> lower(btrim(coalesce(was.unit, '')))) then
      raise exception 'รายการที่ %: เปลี่ยนหน่วยหรือวิธีคิดราคาไม่ได้ เพราะยกเลิกไปแล้ว % %', v_no, trim_scale(was.cancelled_quantity), coalesce(was.unit, '') using errcode = 'P0001',
        hint = 'ยกเลิกยอดค้างของรายการนี้ แล้วเพิ่มรายการใหม่ด้วยหน่วยใหม่';
    end if;
    if l.basis = 'amount' and l.route = 'stock' then
      raise exception 'รายการที่ %: งานเหมาส่งเข้าคลังไม่ได้', v_no using errcode = 'P0001';
    end if;
    l.quantity := mf_cost_number(e->>'quantity', format('รายการที่ %s: %s', v_no, case when l.basis = 'amount' then 'มูลค่างาน' else 'จำนวน' end), case when l.basis = 'amount' then 2 else 3 end);
    l.unit_price := case when l.basis = 'amount' then 1 else mf_cost_number(e->>'unit_price', format('รายการที่ %s: ราคาต่อหน่วย', v_no), 2) end;
    if l.quantity <= 0 then
      raise exception 'รายการที่ %: จำนวนต้องมากกว่า 0', v_no using errcode = 'P0001';
    end if;
    if l.quantity < coalesce(l.cancelled_quantity, 0) then
      raise exception 'รายการที่ %: จำนวนต้องไม่น้อยกว่าที่ยกเลิกไปแล้ว (%)', v_no, trim_scale(l.cancelled_quantity) using errcode = 'P0001';
    end if;
    if l.cost_id is null then
      l.plan_quantity := null;
      if l.outside_reason is null then
        raise exception 'รายการที่ %: รายการนอกแผนต้องมีเหตุผล', v_no using errcode = 'P0001';
      end if;
    else
      select * into c from project_costs_mf where id = l.cost_id and project_id = p.project_id and removed_at is null;
      if c.id is null then
        raise exception 'รายการที่ %: ไม่พบต้นทุนที่เลือก หรือถูกนำออกแล้ว', v_no using errcode = 'P0001';
      end if;
      l.plan_quantity := mf_cost_number(e->>'plan_quantity', format('รายการที่ %s: จำนวนตามแผนที่ครอบคลุม', v_no), 3);
      if l.plan_quantity <= 0 then
        raise exception 'รายการที่ %: จำนวนตามแผนที่ครอบคลุมต้องมากกว่า 0', v_no using errcode = 'P0001';
      end if;
      -- The same unit: the same quantity, whatever the caller confirms. The one exception is a line that a change of the plan moved
      -- here with another quantity (mf_move_purchases, only on an issued PO): its next revisions may keep or correct that.
      if l.basis = 'quantity' and lower(btrim(coalesce(l.unit, ''))) = lower(btrim(coalesce(c.unit, ''))) and l.plan_quantity <> l.quantity
         and (p.issued_at is not null and coalesce(e->>'factor_confirmed', '') = 'true' and was.basis = 'quantity' and was.cost_id = l.cost_id
                  and lower(btrim(coalesce(was.unit, ''))) = lower(btrim(coalesce(l.unit, ''))) and was.plan_quantity <> was.quantity) is not true then
        raise exception 'รายการที่ %: หน่วยเดียวกับแผน แต่จำนวนไม่เท่ากัน', v_no using errcode = 'P0001';
      end if;
      -- a different unit is never guessed, also when it is 1 to 1
      if l.basis = 'quantity' and coalesce(e->>'factor_confirmed', '') <> 'true'
         and lower(btrim(coalesce(l.unit, ''))) <> lower(btrim(coalesce(c.unit, ''))) then
        raise exception 'รายการที่ %: หน่วย "%" ไม่ตรงกับแผน "%" ต้องยืนยันว่าเท่ากับกี่หน่วยของแผน', v_no, coalesce(l.unit, '-'), coalesce(c.unit, '-') using errcode = 'P0001';
      end if;
    end if;
    if l.id is null then
      insert into purchase_order_lines_mf (po_id, project_id, line_no, cost_id, outside_reason, basis, description, unit, quantity, plan_quantity, unit_price, route)
      values (p_id, p.project_id, v_no, l.cost_id, l.outside_reason, l.basis, l.description, l.unit, l.quantity, l.plan_quantity, l.unit_price, l.route) returning id into l.id;
    else
      update purchase_order_lines_mf set line_no = v_no, cost_id = l.cost_id, outside_reason = l.outside_reason, basis = l.basis, description = l.description, unit = l.unit,
             quantity = l.quantity, plan_quantity = l.plan_quantity, unit_price = l.unit_price, route = l.route where id = l.id;
    end if;
    v_ids := v_ids || l.id;
  end loop;
  if p.issued_at is not null and exists (select 1 from purchase_order_lines_mf where po_id = p_id and not id = any (v_ids)) then
    raise exception 'นำรายการออกจากใบที่ออกแล้วไม่ได้ ให้ยกเลิกยอดค้างของรายการนั้นแทน' using errcode = 'P0001';
  end if;
  delete from purchase_order_lines_mf where po_id = p_id and not id = any (v_ids);
  perform mf_po_recalc(p_id);
end $$;

-- What needs a reason before this PO is issued or revised (it doesn't stop it)
create or replace function mf_po_issues(p_id uuid, p_source_total numeric) returns jsonb
language sql stable security definer set search_path = public as $$
  with p as (select * from purchase_orders_mf where id = p_id),
       l as (select x.*, x.quantity - x.cancelled_quantity as open from purchase_order_lines_mf x where x.po_id = p_id and x.quantity > x.cancelled_quantity),
       other as (select o.cost_id, sum(o.plan_quantity * (o.quantity - o.cancelled_quantity) / o.quantity) as used
                   from purchase_order_lines_mf o join purchase_orders_mf q on q.id = o.po_id
                  where q.project_id = (select project_id from p) and q.status = 'issued' and q.id <> p_id and o.cost_id is not null group by o.cost_id),
       own as (select cost_id, sum(plan_quantity * open / quantity) as used from l where cost_id is not null group by cost_id),
       w as (
         select 1 as ord, 0 as n, jsonb_build_object('code', 'no_budget') as x from p
          where not exists (select 1 from project_cost_budgets_mf b where b.project_id = p.project_id)
         union all
         select 2, row_number() over (order by c.description, c.id)::int, jsonb_build_object('code', 'over_plan', 'description', c.description, 'unit', c.unit,
                  'over', round(own.used + coalesce(other.used, 0) - c.quantity, 3))
           from own join project_costs_mf c on c.id = own.cost_id left join other on other.cost_id = own.cost_id
          where own.used + coalesce(other.used, 0) >= c.quantity + 0.0005
         union all -- the price in the plan is per unit with satang rounded away, so a difference up to that rounding is not "more expensive"
         select 3, l.line_no, jsonb_build_object('code', 'price_over', 'description', l.description,
                  'over', l.net_thb - round(c.amount_thb * l.plan_quantity / c.quantity, 2))
           from l join project_costs_mf c on c.id = l.cost_id cross join p
          where l.net_thb - round(c.amount_thb * l.plan_quantity / c.quantity, 2) > greatest(0.01, case when l.basis = 'quantity' then 0.005 * l.quantity * p.fx_rate else 0 end)
         union all
         select 4, 0, jsonb_build_object('code', 'source_total', 'system', p.total, 'document', p_source_total, 'currency', p.currency)
           from p where p.origin = 'external' and p_source_total is distinct from p.total)
  select coalesce(jsonb_agg(x order by ord, n), '[]'::jsonb) from w
$$;

-- an issued line must buy a cost that is counted now (a comparison without a choice counts nothing)
create or replace function mf_po_costs_ready(p_id uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  select string_agg(distinct split_part(c.description, E'\n', 1), ', ') into v
    from purchase_order_lines_mf l join project_costs_mf c on c.id = l.cost_id
   where l.po_id = p_id and l.quantity > l.cancelled_quantity and l.cost_id not in (select mf_counted_costs(l.project_id));
  if v is not null then
    raise exception 'ยังสั่งซื้อไม่ได้: % ยังไม่ถูกเลือกในชุดเทียบราคา หรือถูกนำออกจากต้นทุนแล้ว', v using errcode = 'P0001';
  end if;
end $$;

create or replace function mf_po_reason(p_issues jsonb, p_reason text) returns text
language plpgsql immutable set search_path = public as $$
declare v text := left(nullif(btrim(coalesce(p_reason, '')), ''), 1000);
begin
  if v is null and jsonb_array_length(p_issues) > 0 then
    raise exception 'กรุณาระบุเหตุผล เพราะมีเรื่องที่ต้องรับทราบก่อนสั่งซื้อ' using errcode = 'P0001';
  end if;
  return v;
end $$;

-- lock a project for a change of its purchases; the right is checked again, it may have been taken away while waiting
create or replace function mf_lock_purchasing(p_project uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  select status into v_status from projects_mf where id = p_project for no key update;
  if v_status is null then
    raise exception 'ไม่พบโปรเจกต์' using errcode = 'P0001';
  end if;
  perform mf_require_purchasing_admin();
end $$;

-- lock a PO (after its project and its original) and check it is still the one on the screen
create or replace function mf_lock_po(p_id uuid, p_version int) returns purchase_orders_mf
language plpgsql security definer set search_path = public as $$
declare p purchase_orders_mf%rowtype;
begin
  select * into p from purchase_orders_mf where id = p_id;
  if p.id is null then
    raise exception 'ไม่พบใบสั่งซื้อ' using errcode = 'P0001';
  end if;
  perform mf_lock_purchasing(p.project_id);
  select source_document_id into p.source_document_id from purchase_orders_mf where id = p_id; -- it may have been issued while we waited
  perform 1 from supplier_documents_mf where id = p.source_document_id for update;
  select * into p from purchase_orders_mf where id = p_id for update;
  if p.version is distinct from p_version then
    raise exception 'ใบสั่งซื้อนี้ถูกแก้ไขไปแล้วระหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  perform 1 from purchase_order_lines_mf where po_id = p_id order by id for update;
  return p;
end $$;

-- Change the type of a project file (its row is locked by the caller). The one place with the rules of a change, for the documents tab
-- and for a file that becomes the paper of a PO.
create or replace function mf_change_document_type(d project_documents_mf, p_doc_type text, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_used boolean;
  v_block text;
  v_cleared uuid;
  v_discarded int := 0;
  v_expired int := 0;
begin
  if mf_document_purchases(d.id) is not null then
    raise exception 'เปลี่ยนประเภทไม่ได้ เพราะใช้เป็นเอกสารของใบสั่งซื้อ %', mf_document_purchases(d.id) using errcode = 'P0001', hint = 'ยกเลิกใบสั่งซื้อนั้นก่อน แล้วจึงเปลี่ยนประเภท';
  end if;
  if p_doc_type in ('purchase_order', 'supplier_bill') and exists (select 1 from document_extractions_mf
       where document_id = d.id and method = 'ai' and status = 'pending' and created_at > now() - interval '15 minutes') then
    raise exception 'กำลังอ่านเอกสาร "%" ด้วย AI อยู่ รอให้อ่านเสร็จก่อน แล้วลองอีกครั้ง', d.file_name using errcode = 'P0001';
  end if;
  if p_doc_type in ('supplier_quote', 'purchase_order', 'supplier_bill') then
    -- sales quotations imported from or linked to this document must all be void
    select string_agg(distinct format('%s Rev.%s', q.doc_no, q.revision_no), ', ') into v_block
      from quotations_mf q
     where q.status <> 'void'
       and (q.id = d.quotation_id
            or q.id in (select x.quotation_id from document_extractions_mf x where x.document_id = d.id and x.quotation_id is not null));
    if v_block is not null then
      raise exception 'เปลี่ยนเป็นเอกสารฝั่งต้นทุนไม่ได้ เพราะยังมีใบเสนอราคาขายจากเอกสารนี้ที่ใช้งานอยู่: %', v_block
        using errcode = 'P0001', hint = 'ยกเลิกใบเสนอราคาขายนั้น (หรือยกเลิกการผูก) ก่อน แล้วจึงเปลี่ยนประเภท';
    end if;
  end if;
  if d.doc_type = 'supplier_quote' then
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

  if p_doc_type in ('supplier_quote', 'purchase_order', 'supplier_bill') and d.quotation_id is not null then
    v_cleared := d.quotation_id; -- void (checked above); the link stays in the history below
  end if;
  if p_doc_type in ('purchase_order', 'supplier_bill') then
    -- a read still pending here is older than 15 minutes (checked above): it is over, as in ai_reserve_read, and its reserve stays
    -- counted. ai_finish_read then refuses a late answer; one that was stored while this waited is set aside just below
    update document_extractions_mf set status = 'failed', error = 'หมดเวลา — ไม่ได้รับผลการอ่าน'
     where document_id = d.id and method = 'ai' and status = 'pending';
    get diagnostics v_expired = row_count;
  end if;
  update document_extractions_mf set status = 'discarded'
   where document_id = d.id and method = 'ai' and status = 'extracted';
  get diagnostics v_discarded = row_count;

  update project_documents_mf
     set doc_type = p_doc_type, quotation_id = case when v_cleared is null then quotation_id else null end
   where id = d.id;
  insert into project_document_events_mf (document_id, action, actor, detail)
  values (d.id, 'type_changed', auth.uid(),
          jsonb_strip_nulls(jsonb_build_object('from', d.doc_type, 'to', p_doc_type,
            'reason', nullif(btrim(coalesce(p_reason, '')), ''), 'unlinked_quotation_id', v_cleared,
            'discarded_reads', nullif(v_discarded, 0), 'expired_reads', nullif(v_expired, 0))));
end $$;

-- a purchase order or bill is never read by AI, whichever function asks (they hold the lock of the document's row)
create or replace function mf_ai_read_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from project_documents_mf where id = new.document_id and doc_type in ('purchase_order', 'supplier_bill')) then
    raise exception 'ใบสั่งซื้อและบิลเก็บเป็นไฟล์เท่านั้น อ่านด้วย AI ไม่ได้' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists document_extractions_mf_ai_guard on document_extractions_mf;
create trigger document_extractions_mf_ai_guard before insert on document_extractions_mf
  for each row when (new.method = 'ai') execute function mf_ai_read_guard();

-- a project file used as a PO: only a PO or "other" file of this project; "other" becomes a PO file, with history
create or replace function mf_po_file(p_document uuid, p_project uuid) returns text
language plpgsql security definer set search_path = public as $$
declare d project_documents_mf%rowtype;
begin
  if p_document is null then
    return null;
  end if;
  select * into d from project_documents_mf where id = p_document and project_id = p_project for update;
  if d.id is null or d.archived_at is not null then
    raise exception 'ไม่พบเอกสารที่เลือก หรือถูกเก็บถาวรแล้ว' using errcode = 'P0001';
  end if;
  if d.doc_type not in ('purchase_order', 'other') or d.quotation_id is not null then
    raise exception 'เอกสาร "%" ไม่ใช่ใบสั่งซื้อ', d.file_name using errcode = 'P0001', hint = 'เปลี่ยนประเภทเอกสารในแท็บเอกสารก่อน ถ้าเลือกประเภทผิด';
  end if;
  if d.doc_type = 'other' then
    perform mf_change_document_type(d, 'purchase_order', 'ใช้เป็นเอกสารของใบสั่งซื้อ');
  end if;
  return d.sha256;
end $$;

-- which POs in force use this project file, now or in an earlier revision
create or replace function mf_document_purchases(p_document uuid) returns text
language sql stable security definer set search_path = public as $$
  select string_agg(distinct d.doc_no, ', ') from supplier_document_files_mf f join supplier_documents_mf d on d.id = f.supplier_document_id join purchase_orders_mf p on p.source_document_id = d.id
   where f.document_id = p_document and d.voided_at is null and p.status <> 'void'
$$;

-- ---------------------------------------------------------------------------
-- 3) Functions for the app
-- ---------------------------------------------------------------------------
create or replace function save_supplier(p_id uuid, p_version int, p_supplier jsonb, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s suppliers_mf%rowtype;
  v_before jsonb;
  r jsonb;
begin
  perform mf_require_purchasing_admin();
  r := mf_request_begin(p_request_id, 'save_supplier', jsonb_build_array(p_id, p_version, p_supplier));
  if r is not null then return r; end if;
  if p_id is not null then
    select * into s from suppliers_mf where id = p_id for update;
    if s.id is null then
      raise exception 'ไม่พบ Supplier' using errcode = 'P0001';
    end if;
    if s.version is distinct from p_version then
      raise exception 'ข้อมูล Supplier นี้ถูกแก้ไปแล้วระหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
    end if;
    perform mf_require_purchasing_admin();
    v_before := to_jsonb(s);
  end if;
  s.name := left(btrim(regexp_replace(coalesce(p_supplier->>'name', ''), '\s+', ' ', 'g')), 200);
  s.tax_id := nullif(regexp_replace(coalesce(p_supplier->>'tax_id', ''), '\s', '', 'g'), '');
  s.branch := left(btrim(coalesce(p_supplier->>'branch', '')), 40);
  s.address := left(nullif(btrim(coalesce(p_supplier->>'address', '')), ''), 1000);
  s.contact_name := left(nullif(btrim(coalesce(p_supplier->>'contact_name', '')), ''), 200);
  s.phone := left(nullif(btrim(coalesce(p_supplier->>'phone', '')), ''), 100);
  s.email := left(nullif(btrim(coalesce(p_supplier->>'email', '')), ''), 200);
  s.is_active := coalesce((p_supplier->>'is_active')::boolean, true);
  if s.name = '' then
    raise exception 'ต้องระบุชื่อ Supplier' using errcode = 'P0001';
  end if;
  if s.tax_id !~ '^[0-9A-Za-z-]{5,20}$' then
    raise exception 'เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  begin
    if p_id is null then
      insert into suppliers_mf (name, tax_id, branch, address, contact_name, phone, email, is_active, created_by, updated_by)
      values (s.name, s.tax_id, s.branch, s.address, s.contact_name, s.phone, s.email, s.is_active, auth.uid(), auth.uid()) returning * into s;
    else
      update suppliers_mf set name = s.name, tax_id = s.tax_id, branch = s.branch, address = s.address, contact_name = s.contact_name, phone = s.phone,
             email = s.email, is_active = s.is_active, version = version + 1, updated_by = auth.uid(), updated_at = now() where id = p_id returning * into s;
    end if;
  exception when unique_violation then
    raise exception 'มี Supplier ที่ใช้เลขผู้เสียภาษีและสาขานี้แล้ว: %', (select name from suppliers_mf where tax_id = s.tax_id and branch = s.branch) using errcode = 'P0001';
  end;
  perform mf_purchase_event(null, null, s.id, case when p_id is null then 'supplier_added' else 'supplier_edited' end, jsonb_build_object('before', v_before, 'after', to_jsonb(s)));
  return mf_request_end(p_request_id, jsonb_build_object('id', s.id, 'version', s.version));
end $$;

-- Save a draft (new: p_id null). It counts nothing and takes no number.
create or replace function save_purchase_order(p_project_id uuid, p_id uuid, p_version int, p_po jsonb, p_lines jsonb, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p purchase_orders_mf%rowtype;
  v_id uuid := p_id;
  v_supplier uuid := nullif(p_po->>'supplier_id', '')::uuid;
  r jsonb;
begin
  perform mf_require_purchasing_admin();
  r := mf_request_begin(p_request_id, 'save_purchase_order', jsonb_build_array(p_project_id, p_id, p_version, p_po, p_lines));
  if r is not null then return r; end if;
  if p_id is null then
    perform mf_lock_purchasing(p_project_id);
  else
    p := mf_lock_po(p_id, p_version);
    if p.status <> 'draft' then
      raise exception 'ใบสั่งซื้อนี้ออกหรือยกเลิกไปแล้ว แก้แบบร่างไม่ได้' using errcode = 'P0001';
    end if;
    if p.project_id is distinct from p_project_id then
      raise exception 'ข้อมูลไม่ถูกต้อง' using errcode = 'P0001';
    end if;
  end if;
  if not exists (select 1 from suppliers_mf where id = v_supplier and (is_active or v_supplier = p.supplier_id)) then
    raise exception 'กรุณาเลือก Supplier' using errcode = 'P0001';
  end if;
  if coalesce(p_po->>'origin', '') not in ('system', 'external') then
    raise exception 'กรุณาเลือกว่าจะออกใบสั่งซื้อในระบบ หรือมีเอกสารแล้ว' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into purchase_orders_mf (project_id, supplier_id, origin, created_by, updated_by) values (p_project_id, v_supplier, p_po->>'origin', auth.uid(), auth.uid()) returning id into v_id;
  else
    update purchase_orders_mf set supplier_id = v_supplier, origin = p_po->>'origin', doc_no = null, document_id = null, source_total = null where id = p_id;
  end if;
  perform mf_put_purchase_order(v_id, p_po, p_lines);
  perform mf_purchase_event(p_project_id, v_id, null, 'draft_saved', null);
  return mf_request_end(p_request_id, jsonb_build_object('id', v_id, 'version', (select version from purchase_orders_mf where id = v_id)));
end $$;

create or replace function issue_purchase_order(p_id uuid, p_version int, p_reason text, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p purchase_orders_mf%rowtype;
  o supplier_documents_mf%rowtype;
  v_source uuid;
  v_sha text;
  v_no text;
  v_year int := extract(year from (now() at time zone 'Asia/Bangkok'))::int + 543;
  v_n int;
  v_issues jsonb;
  v_reason text;
  v_same int;
  v_used record;
  r jsonb;
begin
  perform mf_require_purchasing_admin();
  r := mf_request_begin(p_request_id, 'issue_purchase_order', jsonb_build_array(p_id, p_version, p_reason));
  if r is not null then return r; end if;
  -- the original is locked before the PO, so read the draft first; the project lock keeps it as it is
  select * into p from purchase_orders_mf where id = p_id;
  if p.id is null then
    raise exception 'ไม่พบใบสั่งซื้อ' using errcode = 'P0001';
  end if;
  perform mf_lock_purchasing(p.project_id);
  select * into p from purchase_orders_mf where id = p_id;
  if p.version is distinct from p_version then
    raise exception 'ใบสั่งซื้อนี้ถูกแก้ไขไปแล้วระหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  if p.status <> 'draft' then
    raise exception 'ใบสั่งซื้อนี้ออกหรือยกเลิกไปแล้ว' using errcode = 'P0001';
  end if;
  if (select status from projects_mf where id = p.project_id) = 'cancelled' then
    raise exception 'โปรเจกต์นี้ยกเลิกแล้ว ออกใบสั่งซื้อไม่ได้' using errcode = 'P0001';
  end if;
  if not (select is_active from suppliers_mf where id = p.supplier_id) then
    raise exception 'Supplier นี้ปิดใช้งานแล้ว' using errcode = 'P0001';
  end if;
  perform mf_po_costs_ready(p_id);
  v_issues := mf_po_issues(p_id, p.source_total);

  if p.origin = 'external' then
    if p.doc_no is null or p.doc_date is null or p.source_total is null then
      raise exception 'ใบสั่งซื้อที่มีเอกสารแล้ว ต้องมีเลขที่ วันที่ และยอดรวมตามเอกสาร' using errcode = 'P0001';
    end if;
    v_reason := mf_po_reason(v_issues, p_reason);
    v_sha := mf_po_file(p.document_id, p.project_id);
    for i in 1..5 loop -- again only when the same paper was recorded elsewhere at this very moment
      perform 1 from supplier_documents_mf d where d.voided_at is null and (d.id in (select f.supplier_document_id from supplier_document_files_mf f where f.sha256 = v_sha and f.active)
         or (d.supplier_id = p.supplier_id and d.kind = 'po' and lower(regexp_replace(d.doc_no, '\s', '', 'g')) = lower(regexp_replace(p.doc_no, '\s', '', 'g')))) order by d.id for update;
      v_same := 0;
      for o in select * from supplier_documents_mf d where d.voided_at is null and (d.id in (select f.supplier_document_id from supplier_document_files_mf f where f.sha256 = v_sha and f.active)
         or (d.supplier_id = p.supplier_id and d.kind = 'po' and lower(regexp_replace(d.doc_no, '\s', '', 'g')) = lower(regexp_replace(p.doc_no, '\s', '', 'g')))) order by d.id loop
        select x.id, j.project_code into v_used from purchase_orders_mf x join projects_mf j on j.id = x.project_id where x.source_document_id = o.id and x.status <> 'void';
        if v_used.id is not null or o.kind <> 'po' then
          raise exception 'เอกสารนี้ใช้แล้ว: เลขที่ % ในโปรเจกต์ %', o.doc_no, coalesce(v_used.project_code, '-') using errcode = 'P0001',
            hint = 'เอกสารหนึ่งใบใช้กับใบสั่งซื้อได้ใบเดียว ยกเลิกใบเดิมก่อนถ้าบันทึกผิด';
        end if;
        if (o.supplier_id, o.doc_no, o.doc_date, o.currency, o.total, o.document_id) is not distinct from (p.supplier_id, p.doc_no, p.doc_date, p.currency, p.source_total, p.document_id) then
          v_source := o.id; -- exactly the same paper, free again
        else
          update supplier_documents_mf set voided_at = now(), voided_by = auth.uid(), void_reason = 'บันทึกเอกสารนี้ใหม่ในใบสั่งซื้ออื่น' where id = o.id;
          update supplier_document_files_mf set active = false where supplier_document_id = o.id;
        end if;
        v_same := v_same + 1;
      end loop;
      exit when v_source is not null;
      begin
        insert into supplier_documents_mf (supplier_id, kind, doc_no, doc_date, currency, total, document_id, sha256, created_by)
        values (p.supplier_id, 'po', p.doc_no, p.doc_date, p.currency, p.source_total, p.document_id, v_sha, auth.uid()) returning id into v_source;
        if v_sha is not null then
          insert into supplier_document_files_mf (supplier_document_id, sha256, document_id, created_by) values (v_source, v_sha, p.document_id, auth.uid());
        end if;
      exception when unique_violation then
        v_source := null;
      end;
      exit when v_source is not null;
    end loop;
    if v_source is null then
      raise exception 'เอกสารนี้เพิ่งถูกบันทึกจากหน้าอื่น กรุณาลองอีกครั้ง' using errcode = 'P0001';
    end if;
  else
    v_reason := mf_po_reason(v_issues, p_reason);
  end if;

  perform 1 from purchase_orders_mf where id = p_id for update;
  if p.origin = 'system' then
    insert into purchase_counters_mf (year, last_no) values (v_year, 1) on conflict (year) do update set last_no = purchase_counters_mf.last_no + 1 returning last_no into v_n;
    v_no := 'PO-' || v_year || '-' || lpad(v_n::text, greatest(4, length(v_n::text)), '0');
  end if;
  update purchase_orders_mf set status = 'issued', doc_no = v_no, doc_date = case when origin = 'system' then coalesce(doc_date, (now() at time zone 'Asia/Bangkok')::date) end,
         document_id = null, source_total = null, source_document_id = v_source, supplier_snapshot = mf_supplier_snapshot(supplier_id), reason = v_reason,
         issued_by = auth.uid(), issued_at = now(), version = version + 1, updated_by = auth.uid(), updated_at = now() where id = p_id;
  insert into purchase_order_versions_mf (po_id, revision_no, snapshot, reason, created_by) values (p_id, 0, mf_po_json(p_id), v_reason, auth.uid());
  perform mf_purchase_event(p.project_id, p_id, null, 'issued', jsonb_build_object('reason', v_reason, 'issues', v_issues));
  return mf_request_end(p_request_id, jsonb_build_object('id', p_id, 'doc_no', mf_po_no(p_id), 'version', p.version + 1));
end $$;

-- The next revision of an issued PO: quantities, prices, conditions and new lines. For a PO with a document, also the corrected document.
create or replace function revise_purchase_order(p_id uuid, p_version int, p_po jsonb, p_lines jsonb, p_reason text, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p purchase_orders_mf%rowtype;
  o supplier_documents_mf%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_volatile text[] := array['version', 'updated_at', 'updated_by', 'revision_no', 'reason'];
  v_reason text := left(nullif(btrim(coalesce(p_reason, '')), ''), 1000);
  v_doc uuid := nullif(p_po->>'document_id', '')::uuid;
  v_sha text;
  v_date date;
  v_total numeric;
  v_issues jsonb;
  r jsonb;
begin
  perform mf_require_purchasing_admin();
  r := mf_request_begin(p_request_id, 'revise_purchase_order', jsonb_build_array(p_id, p_version, p_po, p_lines, p_reason));
  if r is not null then return r; end if;
  if v_reason is null then
    raise exception 'ต้องระบุเหตุผลที่แก้ใบสั่งซื้อ' using errcode = 'P0001';
  end if;
  select * into p from purchase_orders_mf where id = p_id;
  if p.id is null then
    raise exception 'ไม่พบใบสั่งซื้อ' using errcode = 'P0001';
  end if;
  perform mf_lock_purchasing(p.project_id);
  if p.origin = 'external' and v_doc is not null then
    v_sha := mf_po_file(v_doc, p.project_id); -- project document before supplier document
  end if;
  p := mf_lock_po(p_id, p_version);
  if p.status <> 'issued' then
    raise exception 'แก้เป็น Rev. ได้เฉพาะใบสั่งซื้อที่ออกแล้ว' using errcode = 'P0001';
  end if;
  v_before := mf_po_json(p_id);
  if p.origin = 'external' then
    select * into o from supplier_documents_mf where id = p.source_document_id;
    if btrim(coalesce(p_po->>'doc_no', '')) <> o.doc_no then
      raise exception 'เลขที่เอกสารเปลี่ยนไม่ได้ ถ้าเป็นเอกสารคนละใบให้ยกเลิกใบนี้แล้วสร้างใหม่' using errcode = 'P0001';
    end if;
    v_date := mf_date(p_po->>'doc_date', 'วันที่เอกสาร');
    v_total := mf_cost_number(p_po->>'source_total', 'ยอดรวมตามเอกสาร', 2);
    if v_date is null then
      raise exception 'ต้องระบุวันที่เอกสาร' using errcode = 'P0001';
    end if;
    begin
      update supplier_documents_mf set doc_date = v_date, total = v_total, document_id = v_doc, sha256 = v_sha where id = o.id;
      if v_sha is not null then -- the earlier files stay with this original
        insert into supplier_document_files_mf (supplier_document_id, sha256, document_id, created_by) values (o.id, v_sha, v_doc, auth.uid())
          on conflict (supplier_document_id, sha256) do nothing;
      end if;
    exception when unique_violation then
      raise exception 'ไฟล์ที่เลือกเป็นของเอกสาร Supplier ใบอื่นแล้ว' using errcode = 'P0001';
    end;
  end if;
  perform mf_put_purchase_order(p_id, p_po, p_lines);
  if not exists (select 1 from purchase_order_lines_mf where po_id = p_id and quantity > cancelled_quantity) then
    raise exception 'ไม่เหลือรายการที่สั่งอยู่ ให้ยกเลิกทั้งใบแทน' using errcode = 'P0001';
  end if;
  perform mf_po_costs_ready(p_id);
  v_after := mf_po_json(p_id);
  if v_before - v_volatile = v_after - v_volatile then
    raise exception 'ยังไม่มีอะไรเปลี่ยนจากฉบับเดิม' using errcode = 'P0001';
  end if;
  v_issues := mf_po_issues(p_id, v_total);
  update purchase_orders_mf set revision_no = revision_no + 1, supplier_snapshot = mf_supplier_snapshot(supplier_id) where id = p_id;
  insert into purchase_order_versions_mf (po_id, revision_no, snapshot, reason, created_by) values (p_id, p.revision_no + 1, mf_po_json(p_id), v_reason, auth.uid());
  perform mf_purchase_event(p.project_id, p_id, null, 'revised', jsonb_build_object('revision_no', p.revision_no + 1, 'reason', v_reason, 'issues', v_issues));
  return mf_request_end(p_request_id, jsonb_build_object('id', p_id, 'revision_no', p.revision_no + 1, 'version', p.version + 1));
end $$;

-- Give up part or all of what a line still has open. It goes back to "not bought"; the paper gets a new revision.
create or replace function cancel_po_remaining(p_line_id uuid, p_version int, p_quantity text, p_reason text, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p purchase_orders_mf%rowtype;
  l purchase_order_lines_mf%rowtype;
  v_q numeric;
  v_reason text := left(nullif(btrim(coalesce(p_reason, '')), ''), 1000);
  r jsonb;
begin
  perform mf_require_purchasing_admin();
  r := mf_request_begin(p_request_id, 'cancel_po_remaining', jsonb_build_array(p_line_id, p_version, p_quantity, p_reason));
  if r is not null then return r; end if;
  if v_reason is null then
    raise exception 'ต้องระบุเหตุผลที่ยกเลิกยอดค้าง' using errcode = 'P0001';
  end if;
  p := mf_lock_po((select po_id from purchase_order_lines_mf where id = p_line_id), p_version);
  if p.status <> 'issued' then
    raise exception 'ยกเลิกยอดค้างได้เฉพาะใบสั่งซื้อที่ออกแล้ว' using errcode = 'P0001';
  end if;
  select * into l from purchase_order_lines_mf where id = p_line_id;
  v_q := mf_cost_number(p_quantity, 'จำนวนที่ยกเลิก', case when l.basis = 'amount' then 2 else 3 end);
  if v_q <= 0 or v_q > l.quantity - l.cancelled_quantity then
    raise exception 'ยกเลิกได้ไม่เกินยอดค้าง (%)', trim_scale(l.quantity - l.cancelled_quantity) using errcode = 'P0001';
  end if;
  update purchase_order_lines_mf set cancelled_quantity = cancelled_quantity + v_q where id = p_line_id;
  if not exists (select 1 from purchase_order_lines_mf where po_id = p.id and quantity > cancelled_quantity) then
    raise exception 'ไม่เหลือรายการที่สั่งอยู่ ให้ยกเลิกทั้งใบแทน' using errcode = 'P0001';
  end if;
  perform mf_po_recalc(p.id);
  update purchase_orders_mf set revision_no = revision_no + 1, version = version + 1, updated_by = auth.uid(), updated_at = now() where id = p.id;
  insert into purchase_order_versions_mf (po_id, revision_no, snapshot, reason, created_by) values (p.id, p.revision_no + 1, mf_po_json(p.id), v_reason, auth.uid());
  perform mf_purchase_event(p.project_id, p.id, null, 'line_cancelled', jsonb_build_object('revision_no', p.revision_no + 1, 'line_id', l.id, 'description', l.description, 'quantity', v_q, 'unit', l.unit, 'reason', v_reason));
  return mf_request_end(p_request_id, jsonb_build_object('id', p.id, 'version', p.version + 1));
end $$;

create or replace function void_purchase_order(p_id uuid, p_version int, p_reason text, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p purchase_orders_mf%rowtype;
  v_reason text := left(nullif(btrim(coalesce(p_reason, '')), ''), 1000);
  r jsonb;
begin
  perform mf_require_purchasing_admin();
  r := mf_request_begin(p_request_id, 'void_purchase_order', jsonb_build_array(p_id, p_version, p_reason));
  if r is not null then return r; end if;
  p := mf_lock_po(p_id, p_version);
  if p.status = 'void' then
    raise exception 'ใบสั่งซื้อนี้ยกเลิกไปแล้ว' using errcode = 'P0001';
  end if;
  if p.status = 'issued' and v_reason is null then
    raise exception 'ต้องระบุเหตุผลที่ยกเลิกใบสั่งซื้อ' using errcode = 'P0001';
  end if;
  update purchase_orders_mf set status = 'void', voided_by = auth.uid(), voided_at = now(), void_reason = v_reason, version = version + 1, updated_by = auth.uid(), updated_at = now() where id = p_id;
  perform mf_purchase_event(p.project_id, p_id, null, 'voided', jsonb_build_object('reason', v_reason, 'from', p.status));
  return mf_request_end(p_request_id, jsonb_build_object('id', p_id, 'version', p.version + 1));
end $$;

-- After a cost left the plan: every PO line that pointed to it goes to a counted cost, or outside the plan with a reason.
-- p_moves: [{line_id, to_cost_id | null, plan_quantity, outside_reason}]
create or replace function mf_move_purchases(p_project uuid, p_moves jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  m jsonb;
  l purchase_order_lines_mf%rowtype;
  v_to uuid;
  v_plan numeric;
  v_why text;
begin
  perform mf_require_purchasing_admin();
  if p_moves is not null and jsonb_typeof(p_moves) <> 'array' then
    raise exception 'ข้อมูลการย้ายไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  perform 1 from purchase_orders_mf where id in (select x.po_id from purchase_order_lines_mf x join jsonb_array_elements(p_moves) e on x.id = (e->>'line_id')::uuid) order by id for update;
  for m in select x from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) x order by x->>'line_id' loop
    select x.* into l from purchase_order_lines_mf x join purchase_orders_mf p on p.id = x.po_id
     where x.id = (m->>'line_id')::uuid and x.project_id = p_project and p.status = 'issued' and x.quantity > x.cancelled_quantity for update of x;
    if l.id is null or l.cost_id is null or l.cost_id in (select mf_counted_costs(p_project)) then
      raise exception 'รายการที่ย้ายไม่ตรงกับใบสั่งซื้อล่าสุด กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
    end if;
    v_to := nullif(m->>'to_cost_id', '')::uuid;
    v_plan := null; v_why := null;
    if v_to is not null then
      if v_to not in (select mf_counted_costs(p_project)) then
        raise exception 'ต้องย้ายไปต้นทุนที่นับอยู่หลังเปลี่ยน' using errcode = 'P0001';
      end if;
      v_plan := mf_cost_number(m->>'plan_quantity', 'จำนวนตามแผนที่ครอบคลุม', 3);
      if v_plan <= 0 then
        raise exception 'จำนวนตามแผนที่ครอบคลุมต้องมากกว่า 0' using errcode = 'P0001';
      end if;
      v_plan := v_plan * l.quantity / (l.quantity - l.cancelled_quantity); -- entered for what is still open; kept for the whole line
    else
      v_why := left(nullif(btrim(coalesce(m->>'outside_reason', '')), ''), 500);
      if v_why is null then
        raise exception 'รายการนอกแผนต้องมีเหตุผล' using errcode = 'P0001';
      end if;
    end if;
    update purchase_order_lines_mf set cost_id = v_to, plan_quantity = v_plan, outside_reason = v_why where id = l.id;
    update purchase_orders_mf set version = version + 1, updated_by = auth.uid(), updated_at = now() where id = l.po_id;
    perform mf_purchase_event(p_project, l.po_id, null, 'line_moved', jsonb_build_object('line_id', l.id, 'description', l.description,
      'from_cost_id', l.cost_id, 'from', (select description from project_costs_mf where id = l.cost_id), 'from_plan_quantity', l.plan_quantity,
      'to_cost_id', v_to, 'to', (select description from project_costs_mf where id = v_to), 'to_plan_quantity', v_plan, 'outside_reason', v_why));
  end loop;
  perform mf_check_purchases(p_project); -- now, with the list of what is missing
end $$;

create or replace function move_purchases_and_choose_option(p_set_id uuid, p_cost_revision bigint, p_option int, p_moves jsonb, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform mf_require_purchasing_admin();
  r := mf_request_begin(p_request_id, 'move_purchases_and_choose_option', jsonb_build_array(p_set_id, p_cost_revision, p_option, p_moves));
  if r is not null then return r; end if;
  r := choose_cost_option(p_set_id, p_cost_revision, p_option);
  perform mf_move_purchases((select project_id from project_cost_sets_mf where id = p_set_id), p_moves);
  return mf_request_end(p_request_id, r);
end $$;

create or replace function move_purchases_and_remove_cost(p_id uuid, p_reason text, p_cost_revision bigint, p_moves jsonb, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform mf_require_purchasing_admin();
  r := mf_request_begin(p_request_id, 'move_purchases_and_remove_cost', jsonb_build_array(p_id, p_reason, p_cost_revision, p_moves));
  if r is not null then return r; end if;
  r := remove_project_cost(p_id, p_reason, p_cost_revision);
  perform mf_move_purchases((select project_id from project_costs_mf where id = p_id), p_moves);
  return mf_request_end(p_request_id, r);
end $$;

create or replace function move_purchases_and_save_cost_set(p_project_id uuid, p_set_id uuid, p_cost_revision bigint, p_name text, p_members jsonb, p_chosen int, p_moves jsonb, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform mf_require_purchasing_admin();
  r := mf_request_begin(p_request_id, 'move_purchases_and_save_cost_set', jsonb_build_array(p_project_id, p_set_id, p_cost_revision, p_name, p_members, p_chosen, p_moves));
  if r is not null then return r; end if;
  r := save_cost_set(p_project_id, p_set_id, p_cost_revision, p_name, p_members, p_chosen);
  perform mf_move_purchases(p_project_id, p_moves);
  return mf_request_end(p_request_id, r);
end $$;

-- The plan of a project against what was ordered. "remaining" is what is still to buy, at plan prices.
create or replace function get_project_purchasing(p_project_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_costs jsonb;
  v_orders jsonb;
  v_plan numeric;
  v_remaining numeric;
  v_committed numeric;
  v_outside numeric;
begin
  perform mf_require_purchasing_admin();
  with x as (
    select c.*, coalesce(u.used, 0) as used, coalesce(u.committed_thb, 0) as committed_thb,
           case when c.quantity - coalesce(u.used, 0) < 0.0005 then 0 else c.quantity - coalesce(u.used, 0) end as left_quantity,
           q.supplier_name, q.doc_no as supplier_doc_no, s.name as set_name
      from project_costs_mf c left join mf_purchase_usage(p_project_id) u on u.cost_id = c.id
      left join supplier_quote_items_mf i on i.id = c.supplier_quote_item_id left join supplier_quotes_mf q on q.id = i.supplier_quote_id
      left join project_cost_sets_mf s on s.id = c.compare_set_id
     where c.id in (select mf_counted_costs(p_project_id)))
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'source_type', source_type, 'description', description, 'unit', unit, 'quantity', quantity,
           'amount', amount, 'currency', currency, 'fx_rate', fx_rate, 'amount_thb', amount_thb, 'supplier_name', supplier_name, 'supplier_doc_no', supplier_doc_no, 'set_name', set_name,
           'used', round(used, 3), 'left_quantity', round(left_quantity, 3), 'over', case when used - quantity >= 0.0005 then round(used - quantity, 3) else 0 end,
           'remaining_thb', round(amount_thb * left_quantity / quantity, 2), 'committed_thb', committed_thb) order by created_at, request_seq, id), '[]'::jsonb),
         coalesce(sum(amount_thb), 0), coalesce(sum(round(amount_thb * left_quantity / quantity, 2)), 0)
    into v_costs, v_plan, v_remaining from x;
  select coalesce(jsonb_agg(x order by x->>'created_at' desc), '[]'::jsonb), coalesce(sum((x->>'committed_thb')::numeric), 0)
    into v_orders, v_committed
    from (select mf_po_json(id) as x from purchase_orders_mf where project_id = p_project_id) y;
  select coalesce(sum(round(l.net_thb * (l.quantity - l.cancelled_quantity) / l.quantity, 2)), 0) into v_outside
    from purchase_order_lines_mf l join purchase_orders_mf p on p.id = l.po_id where p.project_id = p_project_id and p.status = 'issued' and l.cost_id is null;
  return jsonb_build_object('plan_thb', v_plan, 'remaining_thb', v_remaining, 'committed_thb', v_committed, 'outside_thb', v_outside,
    'budget', (select jsonb_build_object('id', id, 'version', version, 'total_cost', total_cost) from project_cost_budgets_mf where project_id = p_project_id order by version desc limit 1),
    'undecided', (select count(*) from project_cost_sets_mf where project_id = p_project_id and closed_at is null and chosen_option is null),
    'costs', v_costs, 'orders', v_orders);
end $$;

-- One PO, and for a draft what needs a reason or stops it
create or replace function get_purchase_order(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  perform mf_require_purchasing_admin();
  v := mf_po_json(p_id);
  if v is null then
    return null;
  end if;
  return v || jsonb_build_object('issues', case when v->>'status' = 'draft' then mf_po_issues(p_id, (v->>'source_total')::numeric) else '[]'::jsonb end);
end $$;

-- ---------------------------------------------------------------------------
-- 4) Project files: two new types. Neither can be imported as a quotation or linked to a sales quotation.
--    The functions are the ones of 2B / 2C with only these rules added.
-- ---------------------------------------------------------------------------
alter table project_documents_mf drop constraint if exists project_documents_mf_doc_type_check;
alter table project_documents_mf add constraint project_documents_mf_doc_type_check
  check (doc_type in ('sales_quote', 'supplier_quote', 'purchase_order', 'supplier_bill', 'other'));
alter table project_documents_mf drop constraint if exists project_documents_mf_supplier_no_sales_link_ck;
alter table project_documents_mf add constraint project_documents_mf_supplier_no_sales_link_ck
  check (doc_type not in ('supplier_quote', 'purchase_order', 'supplier_bill') or quotation_id is null);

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
  if coalesce(nullif(p_doc_type, ''), 'sales_quote') not in ('sales_quote', 'supplier_quote', 'purchase_order', 'supplier_bill', 'other') then
    raise exception 'ประเภทเอกสารไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  if p_quotation_id is not null and p_doc_type in ('supplier_quote', 'purchase_order', 'supplier_bill') then
    raise exception 'เอกสารฝั่งต้นทุนผูกกับใบเสนอราคาขายไม่ได้' using errcode = 'P0001';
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
  perform 1 from project_documents_mf where id = p_id for update; -- a PO that takes this file now is seen below
  if mf_document_purchases(p_id) is not null then
    raise exception 'เก็บถาวรไม่ได้ เพราะใช้เป็นเอกสารของใบสั่งซื้อ %', mf_document_purchases(p_id) using errcode = 'P0001';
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
  if d.doc_type in ('purchase_order', 'supplier_bill') then
    raise exception 'ใบสั่งซื้อและบิล Supplier นำเข้าเป็นใบเสนอราคาไม่ได้' using errcode = 'P0001';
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
begin
  perform mf_require_quotation_admin();
  if p_doc_type is null or p_doc_type not in ('sales_quote', 'supplier_quote', 'purchase_order', 'supplier_bill', 'other') then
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

  perform mf_change_document_type(d, p_doc_type, p_reason);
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
  if p_quotation_id is not null and d.doc_type in ('supplier_quote', 'purchase_order', 'supplier_bill') then
    raise exception 'เอกสารฝั่งต้นทุนผูกกับใบเสนอราคาขายไม่ได้ (ต้นทุนไม่นับเป็นมูลค่างานขาย)' using errcode = 'P0001';
  end if;
  if p_quotation_id is not null and not exists (select 1 from quotations_mf where id = p_quotation_id and project_id = d.project_id) then
    raise exception 'ใบเสนอราคาที่เลือกไม่ได้อยู่ในโปรเจกต์นี้' using errcode = 'P0001';
  end if;
  update project_documents_mf set quotation_id = p_quotation_id where id = p_id;
  return jsonb_build_object('id', p_id);
end $$;

-- ---------------------------------------------------------------------------
-- 5) Rights on functions (every new one; the replaced ones keep theirs)
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['mf_purchase_history_frozen()',
                           'mf_po_guard()',
                           'mf_require_purchasing_admin()',
                           'mf_request_begin(uuid, text, jsonb)',
                           'mf_request_end(uuid, jsonb)',
                           'mf_purchase_event(uuid, uuid, uuid, text, jsonb)',
                           'mf_date(text, text)',
                           'mf_po_no(uuid)',
                           'mf_po_json(uuid)',
                           'mf_supplier_snapshot(uuid)',
                           'mf_purchase_usage(uuid)',
                           'mf_check_purchases(uuid)',
                           'mf_check_purchases_trg()',
                           'mf_cost_unit_guard()',
                           'mf_po_recalc(uuid)',
                           'mf_put_purchase_order(uuid, jsonb, jsonb)',
                           'mf_po_issues(uuid, numeric)',
                           'mf_po_costs_ready(uuid)',
                           'mf_po_reason(jsonb, text)',
                           'mf_lock_purchasing(uuid)',
                           'mf_lock_po(uuid, int)',
                           'mf_change_document_type(project_documents_mf, text, text)',
                           'mf_ai_read_guard()',
                           'mf_po_file(uuid, uuid)',
                           'mf_document_purchases(uuid)',
                           'mf_move_purchases(uuid, jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  foreach f in array array['save_supplier(uuid, int, jsonb, uuid)',
                           'save_purchase_order(uuid, uuid, int, jsonb, jsonb, uuid)',
                           'issue_purchase_order(uuid, int, text, uuid)',
                           'revise_purchase_order(uuid, int, jsonb, jsonb, text, uuid)',
                           'cancel_po_remaining(uuid, int, text, text, uuid)',
                           'void_purchase_order(uuid, int, text, uuid)',
                           'move_purchases_and_choose_option(uuid, bigint, int, jsonb, uuid)',
                           'move_purchases_and_remove_cost(uuid, text, bigint, jsonb, uuid)',
                           'move_purchases_and_save_cost_set(uuid, uuid, bigint, text, jsonb, int, jsonb, uuid)',
                           'get_project_purchasing(uuid)',
                           'get_purchase_order(uuid)'] loop
    execute format('revoke all on function %s from public, anon, service_role', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;
