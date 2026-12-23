-- MINDFORM Cost Mapping & Estimated Profit — Phase 3A-1.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only. Requires Phase 2A-2D. Apply only after owner approval.
--
-- What it adds
--   * a PERMANENT id per sales line (quotation_lines_mf): quotation_items_mf rows are re-created on every draft save and
--     copied on every revision, so their own id can't carry costs.
--   * estimated project costs from five sources (supplier / stock / labour / transport / other), each linked to one, many
--     or no sales lines, and one function that computes everything the screen shows (get_project_costing).
-- Existing rows: quotation_items_mf.line_id is filled once. Nothing else is modified: no price, total, product, stock.
--
-- Rules
--   * total cost = SUM of the cost rows. Shares only split a row between sales lines (by weight, to the satang), so a cost
--     used by many lines is still counted once.
--   * every amount is before VAT, after discounts. Estimates only: no stock movement, no PO, no payment.
--   * products_mf.cost_thb is a REFERENCE (its rows mix VAT / import bases): the admin enters and confirms the cost used and
--     states VAT and import cost for each row. This migration and its functions never write products_mf.
--   * ADMIN ONLY like quotations: RLS + SELECT-only grants, writes through the functions below. No hard delete.

begin;

-- ---------------------------------------------------------------------------
-- 1) Permanent sales-line ids
-- ---------------------------------------------------------------------------
lock table quotation_items_mf in share row exclusive mode;

create table if not exists quotation_lines_mf (
  id         uuid primary key default gen_random_uuid(),
  series_id  uuid not null references quotation_series_mf(id) on delete restrict,
  created_at timestamptz not null default now()
);
create index if not exists quotation_lines_mf_series_idx on quotation_lines_mf (series_id);

alter table quotation_items_mf add column if not exists line_id uuid;
do $$
begin
  if exists (select 1 from quotation_items_mf where line_id is null) then
    -- lines of different revisions can't be matched without guessing: stop, and let a person decide
    if exists (select 1 from quotations_mf q where exists (select 1 from quotation_items_mf i where i.quotation_id = q.id and i.line_id is null)
                group by q.series_id having count(*) > 1) then
      raise exception 'Stopped: a quotation set has more than one revision; its lines must be matched by a person first.';
    end if;
    update quotation_items_mf set line_id = gen_random_uuid() where line_id is null;
    insert into quotation_lines_mf (id, series_id)
    select i.line_id, q.series_id from quotation_items_mf i join quotations_mf q on q.id = i.quotation_id
    on conflict (id) do nothing;
  end if;
end $$;
alter table quotation_items_mf alter column line_id set not null;
alter table quotation_items_mf drop constraint if exists quotation_items_mf_line_fk;
alter table quotation_items_mf add constraint quotation_items_mf_line_fk foreign key (line_id) references quotation_lines_mf(id) on delete restrict;
alter table quotation_items_mf drop constraint if exists quotation_items_mf_line_once;
alter table quotation_items_mf add constraint quotation_items_mf_line_once unique (quotation_id, line_id);
create index if not exists quotation_items_mf_line_idx on quotation_items_mf (line_id);

-- ---------------------------------------------------------------------------
-- 2) Cost tables
-- ---------------------------------------------------------------------------
create table if not exists project_costs_mf (
  id                     uuid primary key default gen_random_uuid(),
  project_id             uuid not null references projects_mf(id) on delete restrict,
  source_type            text not null check (source_type in ('supplier', 'stock', 'labour', 'transport', 'other')),
  supplier_quote_item_id uuid references supplier_quote_items_mf(id) on delete restrict,
  product_id             uuid references products_mf(id) on delete restrict,
  description            text not null check (btrim(description) <> ''),
  quantity               numeric(12,3) not null check (quantity > 0),
  unit                   text,
  unit_cost              numeric(14,2) not null check (unit_cost >= 0),        -- as entered / as quoted
  price_vat              text not null check (price_vat in ('excluded', 'included', 'none')),
  vat_rate               numeric(5,2) not null default 0 check (vat_rate >= 0 and vat_rate <= 100),
  -- included: in this price · separate: recorded as its own cost row · missing: still to be added · na: not an import
  import_cost            text not null check (import_cost in ('included', 'separate', 'missing', 'na')),
  ref_unit_cost          numeric(12,2),                                        -- products_mf.cost_thb when confirmed
  currency               text not null default 'THB' check (currency ~ '^[A-Z]{3}$'),
  fx_rate                numeric(14,6) not null default 1 check (fx_rate > 0), -- THB per 1 unit of currency
  fx_date                date,
  amount                 numeric(14,2) not null check (amount >= 0),           -- before VAT, in currency (computed here)
  amount_thb             numeric(14,2) not null check (amount_thb >= 0),       -- before VAT, THB (computed here)
  share_method           text not null default 'central' check (share_method in ('central', 'value', 'quantity', 'equal', 'custom')),
  note                   text,
  request_id             uuid,
  request_seq            int,
  version                int not null default 1,
  confirmed_by           uuid,          -- who confirmed the price basis / the match
  confirmed_at           timestamptz,
  created_by             uuid,
  created_at             timestamptz not null default now(),
  updated_by             uuid,
  updated_at             timestamptz not null default now(),
  removed_by             uuid,
  removed_at             timestamptz,
  removed_reason         text,
  constraint project_costs_mf_source_ck check (
    (source_type = 'supplier') = (supplier_quote_item_id is not null) and (source_type = 'stock') = (product_id is not null)),
  constraint project_costs_mf_stock_qty_ck check (source_type <> 'stock' or quantity = trunc(quantity)),
  constraint project_costs_mf_fx_ck check (case when currency = 'THB' then fx_rate = 1 and fx_date is null else fx_date is not null end),
  constraint project_costs_mf_vat_ck check (price_vat <> 'none' or vat_rate = 0),
  constraint project_costs_mf_confirm_ck check (source_type not in ('supplier', 'stock') or confirmed_at is not null),
  constraint project_costs_mf_removed_ck check (removed_at is null or btrim(coalesce(removed_reason, '')) <> ''),
  constraint project_costs_mf_request_uq unique (request_id, request_seq)
);
create index if not exists project_costs_mf_project_idx on project_costs_mf (project_id) where removed_at is null;
create index if not exists project_costs_mf_product_idx on project_costs_mf (product_id) where product_id is not null;
-- the guarantee against counting the same supplier line twice
create unique index if not exists project_costs_mf_supplier_item_once on project_costs_mf (supplier_quote_item_id)
  where removed_at is null and supplier_quote_item_id is not null;

-- which sales lines share a cost; no row = project overhead ("ส่วนกลาง")
create table if not exists project_cost_shares_mf (
  cost_id uuid not null references project_costs_mf(id) on delete restrict,
  line_id uuid not null references quotation_lines_mf(id) on delete restrict,
  weight  numeric(18,6) not null check (weight > 0),
  primary key (cost_id, line_id)
);
create index if not exists project_cost_shares_mf_line_idx on project_cost_shares_mf (line_id);

-- "all costs of this sales line are in", and the line as it was then: a later revision that changes it asks for a re-check
create table if not exists project_cost_checks_mf (
  line_id        uuid primary key references quotation_lines_mf(id) on delete restrict,
  is_complete    boolean not null,
  no_cost_reason text,
  item_code      text,
  description    text not null,
  unit           text,
  quantity       numeric(12,3) not null,
  line_total     numeric(14,2) not null,
  checked_by     uuid,
  checked_at     timestamptz not null default now(),
  cost_changed_at timestamptz                    -- a cost of this line was added / edited / removed / moved after the check
);

create table if not exists project_cost_events_mf (
  id         bigint generated always as identity primary key,
  project_id uuid not null references projects_mf(id) on delete restrict,
  cost_id    uuid references project_costs_mf(id) on delete restrict,
  line_id    uuid references quotation_lines_mf(id) on delete restrict,
  action     text not null check (action in ('added', 'edited', 'removed', 'line_completed', 'line_reopened',
                                            'central_changed', 'central_confirmed')),
  actor      uuid,
  at         timestamptz not null default now(),
  detail     jsonb not null default '{}'::jsonb
);
create index if not exists project_cost_events_mf_project_idx on project_cost_events_mf (project_id, at desc);

-- RLS + grants (same pattern as 2A-2D)
do $$
declare t text;
begin
  foreach t in array array['quotation_lines_mf', 'project_costs_mf', 'project_cost_shares_mf', 'project_cost_checks_mf', 'project_cost_events_mf'] loop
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
-- 3) Existing functions: keep the line id; protect a supplier price that costs use
-- ---------------------------------------------------------------------------
create or replace function mf_quotation_put_items(p_id uuid, p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  n int;
  r record;
  p record;
  v_qty numeric;
  v_disc numeric;
  v_series uuid;
  v_line uuid;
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
  -- Permanent line ids (Phase 3A): costs hang on them. A client that predates them sends no line_id key at all;
  -- once this set's lines carry costs or checks, saving such a payload would orphan them, so it is refused.
  select series_id into v_series from quotations_mf where id = p_id;
  if not exists (select 1 from jsonb_array_elements(p_items) e where jsonb_typeof(e) = 'object' and e ? 'line_id')
     and exists (select 1 from quotation_lines_mf l where l.series_id = v_series
                    and (exists (select 1 from project_cost_shares_mf s where s.line_id = l.id)
                      or exists (select 1 from project_cost_checks_mf k where k.line_id = l.id))) then
    raise exception 'ชุดนี้มีต้นทุนผูกกับรายการแล้ว แต่ข้อมูลที่ส่งมาไม่มีรหัสรายการ (หน้าจอเป็นเวอร์ชันเก่า) — ไม่ได้บันทึก กรุณาโหลดหน้าใหม่แล้วบันทึกอีกครั้ง'
      using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) e where nullif(e->>'line_id', '') is not null
              group by e->>'line_id' having count(*) > 1) then
    raise exception 'รายการเดิมหนึ่งรายการถูกจับคู่กับหลายบรรทัด — เลือกได้บรรทัดเดียว' using errcode = 'P0001';
  end if;
  delete from quotation_items_mf where quotation_id = p_id;
  for r in
    select x.*, o.ord
      from jsonb_array_elements(p_items) with ordinality as o(e, ord),
           jsonb_to_record(o.e) as x(item_code text, description text, group_name text, unit text,
                                     quantity numeric, unit_price numeric, discount_amount numeric, product_id uuid,
                                     material_unit_price numeric, labour_unit_price numeric, line_id uuid)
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
    if r.line_id is null then
      insert into quotation_lines_mf (series_id) values (v_series) returning id into v_line;
    else
      select id into v_line from quotation_lines_mf where id = r.line_id and series_id = v_series;
      if v_line is null then
        raise exception 'รายการที่ % อ้างรายการเดิมที่ไม่ได้อยู่ในชุดใบเสนอราคานี้', r.ord using errcode = 'P0001';
      end if;
    end if;
    insert into quotation_items_mf (quotation_id, line_no, item_code, description, group_name, unit,
                                    quantity, unit_price, discount_amount, line_total, product_id,
                                    material_unit_price, labour_unit_price, line_id)
    values (p_id, r.ord, nullif(btrim(coalesce(r.item_code, '')), ''), btrim(r.description),
            nullif(btrim(coalesce(r.group_name, '')), ''), nullif(btrim(coalesce(r.unit, '')), ''),
            v_qty, p.unit_price, v_disc, round(v_qty * p.unit_price, 2) - v_disc, r.product_id,
            p.material, p.labour, v_line);
  end loop;
  select count(*) into n from quotation_items_mf where quotation_id = p_id;
  return n;
end $$;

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
                                  material_unit_price, labour_unit_price, line_id)
  select v_new, line_no, item_code, description, group_name, unit, quantity, unit_price, discount_amount, line_total, product_id,
         material_unit_price, labour_unit_price, line_id
    from quotation_items_mf where quotation_id = src.id order by line_no;
  perform mf_quotation_recalc(v_new);

  insert into quotation_events_mf (quotation_id, action, actor, detail)
  values (v_new, 'revision_created', auth.uid(), jsonb_build_object('from', src.id, 'from_revision', src.revision_no));
  return jsonb_build_object('id', v_new, 'revision_no', v_rev);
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
  -- save_project_costs locks this row FOR SHARE first, so a cost can't slip in between this check and the update
  if exists (select 1 from project_costs_mf c join supplier_quote_items_mf i on i.id = c.supplier_quote_item_id
              where i.supplier_quote_id = p_id and c.removed_at is null) then
    raise exception 'ยกเลิกไม่ได้: มีต้นทุนของโปรเจกต์ใช้ราคานี้อยู่' using errcode = 'P0001',
      hint = 'นำต้นทุนที่ใช้ราคานี้ออกก่อน ที่แท็บ "ต้นทุนและกำไร"';
  end if;
  update supplier_quotes_mf set status = 'void', void_reason = btrim(p_reason), voided_by = auth.uid(), voided_at = now(),
                                updated_by = auth.uid(), updated_at = now()
   where id = p_id;
  insert into supplier_quote_events_mf (supplier_quote_id, action, actor, detail)
  values (p_id, 'voided', auth.uid(), jsonb_build_object('reason', btrim(p_reason), 'from', v_status));
  return jsonb_build_object('id', p_id, 'status', 'void');
end $$;

-- ---------------------------------------------------------------------------
-- 4) Internal calculation helpers (not callable by clients)
-- ---------------------------------------------------------------------------

-- Splitting money exactly: part i = round(total * running weight) - round(total * previous running weight).
-- The parts always add up to the total. src/lib/costing.ts does the same for the live preview.

-- the project's current sales lines (confirmed revision of every set) with their value before VAT after ALL discounts
create or replace function mf_project_sales_lines(p_project uuid)
returns table (line_id uuid, series_id uuid, series_name text, quotation_id uuid, doc_no text, revision_no int, line_no int,
               item_code text, description text, group_name text, unit text, quantity numeric, unit_price numeric,
               labour_unit_price numeric, line_total numeric, revenue numeric)
language sql stable security definer set search_path = public as $$
  select x.line_id, x.series_id, x.name, x.quotation_id, x.doc_no, x.revision_no, x.line_no, x.item_code, x.description, x.group_name,
         x.unit, x.quantity, x.unit_price, x.labour_unit_price, x.line_total,
         case when x.gross_amount = 0 then 0::numeric
              else round(x.cum * x.subtotal / x.gross_amount, 2) - round((x.cum - x.line_total) * x.subtotal / x.gross_amount, 2) end
    from (select i.*, q.series_id, s.name, q.doc_no, q.revision_no, q.subtotal, q.gross_amount,
                 sum(i.line_total) over (partition by i.quotation_id order by i.line_no) as cum
            from quotations_mf q
            join quotation_series_mf s on s.id = q.series_id
            join quotation_items_mf i on i.quotation_id = q.id
           where q.project_id = p_project and q.status = 'confirmed') x
$$;

-- one supplier line before VAT after its share of the bill discount, in the quote's currency (full quantity)
create or replace function mf_supplier_item_net(p_item uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select case when q.gross_amount = 0 then 0::numeric
              else round(x.cum * q.subtotal / q.gross_amount, 2) - round((x.cum - x.line_total) * q.subtotal / q.gross_amount, 2) end
    from supplier_quote_items_mf me
    join supplier_quotes_mf q on q.id = me.supplier_quote_id
    join lateral (select i.id, i.line_total, sum(i.line_total) over (order by i.line_no) as cum
                    from supplier_quote_items_mf i where i.supplier_quote_id = q.id) x on x.id = me.id
   where me.id = p_item
$$;

-- every counted cost of a project split over its sales lines
create or replace function mf_project_cost_split(p_project uuid)
returns table (cost_id uuid, line_id uuid, weight numeric, amount_thb numeric)
language sql stable security definer set search_path = public as $$
  select x.cost_id, x.line_id, x.weight,
         round(x.amount_thb * x.cum / x.total, 2) - round(x.amount_thb * (x.cum - x.weight) / x.total, 2)
    from (select s.cost_id, s.line_id, s.weight, c.amount_thb,
                 sum(s.weight) over (partition by s.cost_id order by s.line_id) as cum,
                 sum(s.weight) over (partition by s.cost_id) as total
            from project_costs_mf c join project_cost_shares_mf s on s.cost_id = c.id
           where c.project_id = p_project and c.removed_at is null) x
$$;

-- a plain number from a client payload, or a clear message (no exponent, sign, NaN or overflow reaches a cast)
create or replace function mf_cost_number(p text, p_label text, p_dp int) returns numeric
language plpgsql immutable set search_path = public as $$
begin
  if btrim(coalesce(p, '')) !~ '^[0-9]{1,9}(\.[0-9]{1,12})?$' then
    raise exception '% ต้องเป็นตัวเลขไม่ติดลบ (ได้รับ "%")', p_label, left(coalesce(p, ''), 30) using errcode = 'P0001';
  end if;
  return round(btrim(p)::numeric, p_dp);
end $$;

create or replace function mf_project_cost_snapshot(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(c) - array['request_id', 'request_seq', 'project_id'] || jsonb_build_object('shares',
           coalesce((select jsonb_object_agg(s.line_id, s.weight) from project_cost_shares_mf s where s.cost_id = c.id), '{}'::jsonb))
    from project_costs_mf c where c.id = p_id
$$;

-- Validate one cost and insert it (p_id null) or update it. The source of an existing cost can't change (remove + add).
create or replace function mf_put_project_cost(p_project uuid, p_id uuid, c jsonb, p_request uuid, p_seq int) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  old project_costs_mf%rowtype;
  n project_costs_mf%rowtype;
  si record;
  pr record;
  v_line_net numeric;
begin
  if p_id is not null then
    select * into old from project_costs_mf where id = p_id;
    n := old;
  else
    n.source_type := c->>'source_type';
    n.supplier_quote_item_id := nullif(c->>'supplier_quote_item_id', '')::uuid;
    n.product_id := nullif(c->>'product_id', '')::uuid;
  end if;
  if n.source_type is null or n.source_type not in ('supplier', 'stock', 'labour', 'transport', 'other') then
    raise exception 'แหล่งต้นทุนไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  n.note := nullif(btrim(coalesce(c->>'note', '')), '');
  n.quantity := mf_cost_number(c->>'quantity', 'จำนวน', 3);
  if n.quantity <= 0 then
    raise exception 'จำนวนต้องมากกว่า 0' using errcode = 'P0001';
  end if;
  n.currency := 'THB'; n.fx_rate := 1; n.fx_date := null; n.ref_unit_cost := null;
  n.confirmed_by := null; n.confirmed_at := null;
  if n.source_type in ('supplier', 'stock') then
    if coalesce(c->>'confirmed', '') <> 'true' then
      raise exception '%', case when n.source_type = 'supplier' then 'ต้องยืนยันว่าตรวจการจับคู่รายการ Supplier แล้ว'
                                else 'ต้องยืนยันราคาทุนที่ใช้ รวมถึง VAT และค่านำเข้า' end using errcode = 'P0001';
    end if;
    n.confirmed_by := auth.uid(); n.confirmed_at := now();
    n.import_cost := c->>'import_cost';
    if n.import_cost is null or n.import_cost not in ('included', 'separate', 'missing', 'na') then
      raise exception 'ต้องระบุว่าราคานี้รวมค่านำเข้าแล้วหรือไม่' using errcode = 'P0001';
    end if;
  else
    n.import_cost := 'na';
  end if;

  if n.source_type = 'supplier' then
    -- FOR SHARE: a cancel of this supplier price waits for us, and we wait for one already running
    select i.*, q.status, q.project_id, q.currency, q.vat_mode, q.vat_rate into si
      from supplier_quote_items_mf i join supplier_quotes_mf q on q.id = i.supplier_quote_id
     where i.id = n.supplier_quote_item_id for share of q;
    if si.id is null or si.project_id <> p_project then
      raise exception 'รายการ Supplier นี้ไม่ได้อยู่ในโปรเจกต์นี้' using errcode = 'P0001';
    end if;
    if si.status <> 'recorded' then
      raise exception 'ใช้ได้เฉพาะราคา Supplier ที่ตรวจและบันทึกแล้ว' using errcode = 'P0001';
    end if;
    if exists (select 1 from project_costs_mf x where x.supplier_quote_item_id = si.id and x.removed_at is null and x.id is distinct from p_id) then
      raise exception 'รายการ Supplier "%" ถูกใช้เป็นต้นทุนแล้ว ใช้ซ้ำไม่ได้', left(si.description, 80) using errcode = 'P0001',
        hint = 'ถ้าใช้กับหลายรายการขาย ให้แก้ต้นทุนเดิมแล้วเลือกรายการขายเพิ่ม';
    end if;
    if n.quantity > si.quantity then
      raise exception 'จำนวนที่ใช้ (%) มากกว่าจำนวนในใบ Supplier (%)', n.quantity, si.quantity using errcode = 'P0001';
    end if;
    n.description := si.description; n.unit := si.unit; n.unit_cost := si.unit_price;
    n.price_vat := case si.vat_mode when 'exclusive' then 'excluded' when 'inclusive' then 'included' else 'none' end;
    n.vat_rate := case si.vat_mode when 'none' then 0 else si.vat_rate end;
    v_line_net := mf_supplier_item_net(si.id);
    n.amount := round(v_line_net * n.quantity / si.quantity, 2);
    n.currency := si.currency;
    if n.currency <> 'THB' then
      n.fx_rate := mf_cost_number(c->>'fx_rate', 'อัตราแลกเปลี่ยน ' || n.currency, 6);
      if n.fx_rate <= 0 then
        raise exception 'อัตราแลกเปลี่ยนต้องมากกว่า 0' using errcode = 'P0001';
      end if;
      if coalesce(c->>'fx_date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
        raise exception 'ต้องระบุวันที่ของอัตราแลกเปลี่ยน' using errcode = 'P0001';
      end if;
      n.fx_date := (c->>'fx_date')::date;
    end if;
  else
    if n.source_type = 'stock' then
      select p.id, p.name, p.cost_thb into pr from products_mf p where p.id = n.product_id;
      if pr.id is null then
        raise exception 'ไม่พบสินค้า' using errcode = 'P0001';
      end if;
      if n.quantity <> trunc(n.quantity) then
        raise exception 'จำนวนสินค้าจากสต็อกต้องเป็นจำนวนเต็ม' using errcode = 'P0001';
      end if;
      n.ref_unit_cost := pr.cost_thb; -- reference only: the cost used is the one typed and confirmed
    end if;
    n.description := btrim(coalesce(c->>'description', ''));
    if n.description = '' then
      raise exception 'ต้องระบุรายละเอียดต้นทุน' using errcode = 'P0001';
    end if;
    n.unit := nullif(btrim(coalesce(c->>'unit', '')), '');
    n.unit_cost := mf_cost_number(c->>'unit_cost', 'ต้นทุนต่อหน่วย', 2);
    n.price_vat := c->>'price_vat';
    if n.price_vat is null or n.price_vat not in ('excluded', 'included', 'none') then
      raise exception 'ต้องระบุว่าราคานี้รวม VAT หรือไม่' using errcode = 'P0001';
    end if;
    n.vat_rate := case when n.price_vat = 'none' then 0 else mf_cost_number(c->>'vat_rate', 'อัตรา VAT', 2) end;
    if n.vat_rate > 100 then
      raise exception 'อัตรา VAT ต้องไม่เกิน 100' using errcode = 'P0001';
    end if;
    if n.quantity * n.unit_cost > 99999999999 then
      raise exception 'มูลค่าต้นทุนสูงเกินไป ตรวจจำนวนและราคา' using errcode = 'P0001';
    end if;
    n.amount := round(n.quantity * n.unit_cost, 2);
    if n.price_vat = 'included' then
      n.amount := round(n.amount * 100 / (100 + n.vat_rate), 2);
    end if;
  end if;
  if n.amount * n.fx_rate > 99999999999 then
    raise exception 'มูลค่าต้นทุนสูงเกินไป ตรวจจำนวน ราคา และอัตราแลกเปลี่ยน' using errcode = 'P0001';
  end if;
  n.amount_thb := round(n.amount * n.fx_rate, 2);

  if p_id is null then
    insert into project_costs_mf (project_id, source_type, supplier_quote_item_id, product_id, description, quantity, unit, unit_cost,
                                  price_vat, vat_rate, import_cost, ref_unit_cost, currency, fx_rate, fx_date, amount, amount_thb, note,
                                  request_id, request_seq, confirmed_by, confirmed_at, created_by, updated_by)
    values (p_project, n.source_type, n.supplier_quote_item_id, n.product_id, n.description, n.quantity, n.unit, n.unit_cost,
            n.price_vat, n.vat_rate, n.import_cost, n.ref_unit_cost, n.currency, n.fx_rate, n.fx_date, n.amount, n.amount_thb, n.note,
            p_request, p_seq, n.confirmed_by, n.confirmed_at, auth.uid(), auth.uid())
    returning id into n.id;
  else
    update project_costs_mf
       set description = n.description, quantity = n.quantity, unit = n.unit, unit_cost = n.unit_cost, price_vat = n.price_vat,
           vat_rate = n.vat_rate, import_cost = n.import_cost, ref_unit_cost = n.ref_unit_cost, currency = n.currency,
           fx_rate = n.fx_rate, fx_date = n.fx_date, amount = n.amount, amount_thb = n.amount_thb, note = n.note,
           confirmed_by = n.confirmed_by, confirmed_at = n.confirmed_at,
           version = version + 1, updated_by = auth.uid(), updated_at = now()
     where id = p_id;
  end if;
  return n.id;
end $$;

-- Replace a cost's sales lines. p_shares: [{line_id, weight?}]; [] = project overhead. Weights for value / quantity / equal
-- are taken from the database; only 'custom' uses the client's.
create or replace function mf_put_cost_shares(p_project uuid, p_cost uuid, p_method text, p_shares jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_n int;
  v_prev uuid[];
  v_weight numeric;
begin
  if p_shares is null or jsonb_typeof(p_shares) <> 'array' then
    raise exception 'ต้องระบุว่าต้นทุนนี้ใช้กับรายการขายใด หรือเป็นส่วนกลาง' using errcode = 'P0001';
  end if;
  v_n := jsonb_array_length(p_shares);
  if v_n = 0 and p_method is distinct from 'central' then
    raise exception 'ยังไม่ได้เลือกรายการขาย (ถ้าไม่ผูกกับรายการใด ให้เลือก "ส่วนกลางของโปรเจกต์")' using errcode = 'P0001';
  end if;
  if v_n > 0 and (p_method is null or p_method not in ('value', 'quantity', 'equal', 'custom')) then
    raise exception 'วิธีแบ่งต้นทุนไม่ถูกต้อง' using errcode = 'P0001';
  end if;
  if (select count(distinct e->>'line_id') from jsonb_array_elements(p_shares) e) <> v_n then
    raise exception 'รายการขายซ้ำกัน' using errcode = 'P0001';
  end if;

  select coalesce(array_agg(line_id), '{}') into v_prev from project_cost_shares_mf where cost_id = p_cost;
  delete from project_cost_shares_mf where cost_id = p_cost;
  for r in
    select (e->>'line_id')::uuid as line_id, e->>'weight' as weight, s.line_id as current_line, s.revenue, s.quantity
      from jsonb_array_elements(p_shares) e
      left join mf_project_sales_lines(p_project) s on s.line_id = (e->>'line_id')::uuid
  loop
    -- a line dropped by a later revision may stay on the cost it already had (flagged on screen), never be newly chosen
    if r.current_line is null and (r.line_id is null or not (r.line_id = any (v_prev))) then
      raise exception 'รายการขายที่เลือกไม่อยู่ในใบเสนอราคาที่ลูกค้ายืนยันของโปรเจกต์นี้' using errcode = 'P0001',
        hint = 'อาจมีการยืนยันฉบับใหม่ระหว่างนี้ กรุณาโหลดหน้าใหม่';
    end if;
    v_weight := case
      when v_n = 1 or p_method = 'equal' then 1
      when p_method = 'custom' then mf_cost_number(r.weight, 'สัดส่วน', 6)
      when p_method = 'value' then r.revenue
      else r.quantity end;
    if v_weight is null or v_weight <= 0 then
      raise exception '%', case p_method
        when 'custom' then 'สัดส่วนต้องมากกว่า 0 ทุกรายการที่เลือก'
        else 'แบ่งด้วยวิธีนี้ไม่ได้ เพราะมีรายการที่มูลค่าเป็น 0 หรือไม่อยู่ในฉบับปัจจุบัน ให้เลือกวิธีอื่น' end using errcode = 'P0001';
    end if;
    insert into project_cost_shares_mf (cost_id, line_id, weight) values (p_cost, r.line_id, v_weight);
  end loop;
  update project_costs_mf set share_method = case when v_n = 0 then 'central' else p_method end where id = p_cost;
end $$;

-- "Complete" is a person's statement about the costs they saw, so any change of a cost ends it for everything that cost
-- touches: each sales line sharing it, or the project's overhead. Called with the project locked: before AND after an edit
-- (old and new lines), after an add, on a removal.
create or replace function mf_cost_touched(p_project uuid, p_cost uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  with k as (
    update project_cost_checks_mf set cost_changed_at = now()
     where is_complete and cost_changed_at is null
       and line_id in (select line_id from project_cost_shares_mf where cost_id = p_cost)
    returning line_id)
  insert into project_cost_events_mf (project_id, line_id, action, actor, detail)
  select p_project, line_id, 'line_reopened', auth.uid(), jsonb_build_object('cost_id', p_cost) from k;
  if (select share_method from project_costs_mf where id = p_cost) = 'central' and not mf_central_pending(p_project) then
    insert into project_cost_events_mf (project_id, action, actor, detail)
    values (p_project, 'central_changed', auth.uid(), jsonb_build_object('cost_id', p_cost));
  end if;
end $$;

-- overhead changed since it was last confirmed (a project that never had overhead has nothing to confirm)
create or replace function mf_central_pending(p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select action = 'central_changed' from project_cost_events_mf
                    where project_id = p_project and action in ('central_changed', 'central_confirmed') order by id desc limit 1), false)
$$;

-- the last cost change of a project: a confirmation made from an older screen is refused
create or replace function mf_cost_revision(p_project uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(max(id), 0) from project_cost_events_mf where project_id = p_project and cost_id is not null
$$;

-- ---------------------------------------------------------------------------
-- 5) Client functions (admin only)
-- ---------------------------------------------------------------------------

-- Add one or more costs that go to the same sales line(s), all or nothing. Several supplier lines -> one sales line is the
-- normal case. Sending the same p_request_id again returns the rows already made.
create or replace function save_project_costs(p_project_id uuid, p_costs jsonb, p_method text, p_shares jsonb, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[];
  v_id uuid;
  r record;
begin
  perform mf_require_quotation_admin();
  if p_request_id is null then
    raise exception 'ไม่มีรหัสคำขอ กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  perform 1 from projects_mf where id = p_project_id for no key update; -- one cost change at a time per project
  if not found then
    raise exception 'ไม่พบโปรเจกต์' using errcode = 'P0001';
  end if;
  select array_agg(id order by request_seq) into v_ids from project_costs_mf where request_id = p_request_id and project_id = p_project_id;
  if v_ids is not null then
    return jsonb_build_object('ids', to_jsonb(v_ids), 'repeated', true);
  end if;
  if p_costs is null or jsonb_typeof(p_costs) <> 'array' or jsonb_array_length(p_costs) not between 1 and 200 then
    raise exception 'ต้องเลือกต้นทุนอย่างน้อย 1 รายการ (ไม่เกิน 200)' using errcode = 'P0001';
  end if;
  for r in select e, ord from jsonb_array_elements(p_costs) with ordinality as o(e, ord) loop
    v_id := mf_put_project_cost(p_project_id, null, r.e, p_request_id, r.ord::int);
    perform mf_put_cost_shares(p_project_id, v_id, p_method, p_shares);
    perform mf_cost_touched(p_project_id, v_id);
    insert into project_cost_events_mf (project_id, cost_id, action, actor, detail)
    values (p_project_id, v_id, 'added', auth.uid(), jsonb_build_object('after', mf_project_cost_snapshot(v_id)));
    v_ids := v_ids || v_id;
  end loop;
  return jsonb_build_object('ids', to_jsonb(v_ids), 'repeated', false);
end $$;

-- p_version: the version the admin was looking at; a change made meanwhile by someone else is never overwritten
create or replace function update_project_cost(p_id uuid, p_version int, p_cost jsonb, p_method text, p_shares jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c project_costs_mf%rowtype;
  v_before jsonb;
begin
  perform mf_require_quotation_admin();
  select * into c from project_costs_mf where id = p_id;
  if c.id is null then
    raise exception 'ไม่พบต้นทุนนี้' using errcode = 'P0001';
  end if;
  perform 1 from projects_mf where id = c.project_id for no key update;
  select * into c from project_costs_mf where id = p_id; -- read again after the lock
  if c.removed_at is not null then
    raise exception 'ต้นทุนนี้ถูกนำออกแล้ว' using errcode = 'P0001';
  end if;
  if c.version is distinct from p_version then
    raise exception 'ต้นทุนนี้ถูกแก้ไขไปแล้วระหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่ก่อนแก้' using errcode = 'P0001';
  end if;
  v_before := mf_project_cost_snapshot(p_id);
  perform mf_cost_touched(c.project_id, p_id); -- where it was
  perform mf_put_project_cost(c.project_id, p_id, p_cost, null, null);
  perform mf_put_cost_shares(c.project_id, p_id, p_method, p_shares);
  perform mf_cost_touched(c.project_id, p_id); -- where it is now
  insert into project_cost_events_mf (project_id, cost_id, action, actor, detail)
  values (c.project_id, p_id, 'edited', auth.uid(), jsonb_build_object('before', v_before, 'after', mf_project_cost_snapshot(p_id)));
  return jsonb_build_object('id', p_id, 'version', c.version + 1);
end $$;

create or replace function remove_project_cost(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c project_costs_mf%rowtype;
begin
  perform mf_require_quotation_admin();
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'ต้องระบุเหตุผลที่นำต้นทุนออก' using errcode = 'P0001';
  end if;
  select * into c from project_costs_mf where id = p_id;
  if c.id is null then
    raise exception 'ไม่พบต้นทุนนี้' using errcode = 'P0001';
  end if;
  perform 1 from projects_mf where id = c.project_id for no key update;
  update project_costs_mf set removed_at = now(), removed_by = auth.uid(), removed_reason = btrim(p_reason),
                              version = version + 1, updated_by = auth.uid(), updated_at = now()
   where id = p_id and removed_at is null;
  if not found then
    raise exception 'ต้นทุนนี้ถูกนำออกแล้ว' using errcode = 'P0001';
  end if;
  perform mf_cost_touched(c.project_id, p_id);
  insert into project_cost_events_mf (project_id, cost_id, action, actor, detail)
  values (c.project_id, p_id, 'removed', auth.uid(), jsonb_build_object('reason', btrim(p_reason), 'amount_thb', c.amount_thb));
  return jsonb_build_object('id', p_id);
end $$;

-- "ต้นทุนครบแล้ว" for one sales line. p_quotation_id / p_cost_revision: the quotation revision and the costs on screen;
-- refused if either changed since.
create or replace function set_cost_line_check(p_project_id uuid, p_line_id uuid, p_quotation_id uuid, p_cost_revision bigint, p_complete boolean, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_has_cost boolean;
begin
  perform mf_require_quotation_admin();
  if p_complete is null then
    raise exception 'ข้อมูลไม่ครบ' using errcode = 'P0001';
  end if;
  perform 1 from projects_mf where id = p_project_id for no key update;
  select * into s from mf_project_sales_lines(p_project_id) x where x.line_id = p_line_id;
  if s.line_id is null or s.quotation_id is distinct from p_quotation_id then
    raise exception 'ใบเสนอราคาที่ยืนยันเปลี่ยนไปแล้ว กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  if p_complete and p_cost_revision is distinct from mf_cost_revision(p_project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  v_has_cost := exists (select 1 from project_cost_shares_mf h join project_costs_mf c on c.id = h.cost_id
                         where h.line_id = p_line_id and c.removed_at is null);
  if p_complete and not v_has_cost and v_reason is null then
    raise exception 'รายการนี้ยังไม่มีต้นทุน ต้องระบุเหตุผลก่อนทำเครื่องหมายว่าครบ' using errcode = 'P0001';
  end if;
  insert into project_cost_checks_mf as k (line_id, is_complete, no_cost_reason, item_code, description, unit, quantity, line_total, checked_by, checked_at)
  values (p_line_id, p_complete, case when p_complete and not v_has_cost then v_reason end, s.item_code, s.description, s.unit, s.quantity, s.line_total, auth.uid(), now())
  on conflict (line_id) do update
    set is_complete = excluded.is_complete, no_cost_reason = excluded.no_cost_reason, item_code = excluded.item_code,
        description = excluded.description, unit = excluded.unit, quantity = excluded.quantity, line_total = excluded.line_total,
        checked_by = excluded.checked_by, checked_at = excluded.checked_at, cost_changed_at = null;
  insert into project_cost_events_mf (project_id, line_id, action, actor, detail)
  values (p_project_id, p_line_id, case when p_complete then 'line_completed' else 'line_reopened' end, auth.uid(),
          jsonb_strip_nulls(jsonb_build_object('quotation_id', s.quotation_id, 'description', s.description, 'quantity', s.quantity,
                                               'line_total', s.line_total, 'reason', v_reason)));
  return jsonb_build_object('line_id', p_line_id, 'is_complete', p_complete);
end $$;

-- "ส่วนกลางครบแล้ว": asked for after any change of the project's overhead costs
create or replace function confirm_central_costs(p_project_id uuid, p_cost_revision bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform mf_require_quotation_admin();
  perform 1 from projects_mf where id = p_project_id for no key update;
  if p_cost_revision is distinct from mf_cost_revision(p_project_id) then
    raise exception 'ต้นทุนของโปรเจกต์นี้เปลี่ยนไประหว่างที่เปิดหน้าอยู่ กรุณาโหลดหน้าใหม่แล้วตรวจอีกครั้ง' using errcode = 'P0001';
  end if;
  if mf_central_pending(p_project_id) then
    insert into project_cost_events_mf (project_id, action, actor, detail)
    values (p_project_id, 'central_confirmed', auth.uid(), jsonb_build_object('amount_thb',
      (select coalesce(sum(amount_thb), 0) from project_costs_mf where project_id = p_project_id and removed_at is null and share_method = 'central')));
  end if;
  return jsonb_build_object('project_id', p_project_id);
end $$;

-- Everything the cost screens show, computed in one place.
create or replace function get_project_costing(p_project_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_revenue numeric;
  v_total numeric;
  v_central numeric;
  v_orphan numeric;
  v_lines jsonb;
  v_costs jsonb;
  v_warn jsonb;
  v_n int;
  v_done int;
  v_missing int;
  v_central_pending boolean := mf_central_pending(p_project_id);
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  perform mf_require_quotation_admin();
  select value_before_vat into v_revenue from project_values_mf where project_id = p_project_id; -- the same number as everywhere else
  select coalesce(sum(amount_thb), 0), coalesce(sum(amount_thb) filter (where share_method = 'central'), 0),
         count(*) filter (where import_cost = 'missing')
    into v_total, v_central, v_missing
    from project_costs_mf where project_id = p_project_id and removed_at is null;

  with s as (select * from mf_project_sales_lines(p_project_id)),
       x as (select * from mf_project_cost_split(p_project_id)),
       l as (
         select s.*, coalesce(t.cost, 0) as cost, coalesce(t.n, 0) as cost_count, k.no_cost_reason, k.checked_at,
                k.cost_changed_at is not null as cost_changed,
                k.quantity as old_quantity, k.line_total as old_line_total,
                case
                  when k.line_id is null or not k.is_complete then case when t.n is null then 'none' else 'open' end
                  when (k.item_code, k.description, k.unit, k.quantity, k.line_total)
                       is distinct from (s.item_code, s.description, s.unit, s.quantity, s.line_total) then 'stale'
                  when k.cost_changed_at is not null or (t.n is null and k.no_cost_reason is null) -- its costs changed after the check
                    then case when t.n is null then 'none' else 'stale' end
                  else 'complete' end as status
           from s
           left join (select line_id, sum(amount_thb) as cost, count(*) as n from x group by line_id) t on t.line_id = s.line_id
           left join project_cost_checks_mf k on k.line_id = s.line_id)
  select coalesce(jsonb_agg(to_jsonb(l) || jsonb_build_object('profit', l.revenue - l.cost) order by l.series_name, l.series_id, l.line_no), '[]'::jsonb),
         count(*), count(*) filter (where l.status = 'complete')
    into v_lines, v_n, v_done from l;

  with x as (select * from mf_project_cost_split(p_project_id)),
       s as (select line_id from mf_project_sales_lines(p_project_id)),
       y as (select x.*, s.line_id is null as orphan from x left join s using (line_id))
  select coalesce(jsonb_agg(
           (to_jsonb(c) - array['request_id', 'request_seq', 'project_id', 'removed_at', 'removed_by', 'removed_reason'])
           || jsonb_build_object(
                'supplier_quote_id', q.id, 'supplier_name', q.supplier_name, 'supplier_doc_no', q.doc_no, 'supplier_valid_until', q.valid_until,
                'supplier_item_code', i.item_code, 'supplier_group', i.group_name, 'supplier_quantity', i.quantity,
                'product_name', p.name, 'product_model', p.model, 'product_cost_now', p.cost_thb,
                'shares', coalesce((select jsonb_agg(jsonb_build_object('line_id', y.line_id, 'weight', y.weight, 'amount_thb', y.amount_thb, 'orphan', y.orphan)
                                      || case when y.orphan then (select jsonb_build_object('item_code', o.item_code, 'description', o.description)
                                                                    from quotation_items_mf o join quotations_mf oq on oq.id = o.quotation_id
                                                                   where o.line_id = y.line_id order by oq.revision_no desc limit 1) else '{}'::jsonb end
                                      order by y.line_id)
                                    from y where y.cost_id = c.id), '[]'::jsonb))
           order by c.created_at, c.request_seq, c.id), '[]'::jsonb),
         (select coalesce(sum(y.amount_thb) filter (where y.orphan), 0) from y)
    into v_costs, v_orphan
    from project_costs_mf c
    left join supplier_quote_items_mf i on i.id = c.supplier_quote_item_id
    left join supplier_quotes_mf q on q.id = i.supplier_quote_id
    left join products_mf p on p.id = c.product_id
   where c.project_id = p_project_id and c.removed_at is null;

  -- things a person should look at (possible double counting / gaps). Warnings only: some jobs really buy from two sources.
  with c as (select pc.*, i.supplier_quote_id, q.supplier_name, q.doc_no, q.valid_until, p.cost_thb, h.line_id
               from project_costs_mf pc
               left join supplier_quote_items_mf i on i.id = pc.supplier_quote_item_id
               left join supplier_quotes_mf q on q.id = i.supplier_quote_id
               left join products_mf p on p.id = pc.product_id
               left join project_cost_shares_mf h on h.cost_id = pc.id
              where pc.project_id = p_project_id and pc.removed_at is null),
       w as (
         select 1 as ord, 'orphan' as code, null::uuid as line_id, c.id as cost_id, null::text as detail
           from c where c.line_id is not null and c.line_id not in (select line_id from mf_project_sales_lines(p_project_id)) group by c.id
         union all
         select 2, 'import_missing', null, c.id, null from c where c.import_cost = 'missing' group by c.id
         union all
         select 3, 'multi_supplier', c.line_id, null, string_agg(distinct c.supplier_name || coalesce(' ' || c.doc_no, ''), ', ')
           from c where c.source_type = 'supplier' and c.line_id is not null group by c.line_id having count(distinct c.supplier_quote_id) > 1
         union all
         select 4, 'stock_and_supplier', c.line_id, null, null
           from c where c.line_id is not null group by c.line_id having bool_or(c.source_type = 'stock') and bool_or(c.source_type = 'supplier')
         union all
         select 5, 'same_product', null, min(c.id::text)::uuid, min(c.description)
           from c where c.source_type = 'stock' group by c.product_id having count(distinct c.id) > 1
         union all
         select 6, 'transport_twice', null, min(c.id::text)::uuid, min(c.description)
           from c where c.source_type = 'supplier' and c.description ~* '(ขนส่ง|จัดส่ง|freight|shipping|transport|delivery)'
            and exists (select 1 from c t where t.source_type = 'transport') having count(*) > 0
         union all
         select 7, 'labour_missing', s.line_id, null, null
           from mf_project_sales_lines(p_project_id) s where s.labour_unit_price > 0
            and exists (select 1 from c where c.line_id = s.line_id)
            and not exists (select 1 from c where c.line_id = s.line_id and c.source_type = 'labour')
            and not exists (select 1 from c where c.source_type = 'labour' and c.share_method = 'central')
         union all
         select 8, 'stock_price_changed', null, c.id, null
           from c where c.source_type = 'stock' and c.ref_unit_cost is distinct from c.cost_thb group by c.id
         union all
         select 9, 'supplier_expired', null, min(c.id::text)::uuid, c.supplier_name || coalesce(' ' || c.doc_no, '')
           from c where c.valid_until < v_today group by c.supplier_quote_id, c.supplier_name, c.doc_no)
  select coalesce(jsonb_agg(jsonb_build_object('code', code, 'line_id', line_id, 'cost_id', cost_id, 'detail', detail) order by ord, line_id, cost_id), '[]'::jsonb)
    into v_warn from w;

  return jsonb_build_object(
    'revenue', v_revenue, 'total_cost', v_total, 'central_cost', v_central, 'orphan_cost', v_orphan,
    'profit', v_revenue - v_total,
    'profit_pct', case when v_revenue > 0 then round((v_revenue - v_total) * 100 / v_revenue, 1) end,
    'line_count', v_n, 'complete_count', v_done,
    'is_complete', v_n > 0 and v_done = v_n and v_orphan = 0 and v_missing = 0 and not v_central_pending,
    'central_pending', v_central_pending, 'cost_revision', mf_cost_revision(p_project_id),
    'lines', v_lines, 'costs', v_costs, 'warnings', v_warn);
end $$;

-- Recorded supplier prices of a project to pick costs from: value before VAT per line, and the cost already using it.
create or replace function get_cost_supplier_items(p_project_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform mf_require_quotation_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object(
            'id', i.id, 'supplier_quote_id', q.id, 'supplier_name', q.supplier_name, 'doc_no', q.doc_no, 'doc_date', q.doc_date,
            'valid_until', q.valid_until, 'currency', q.currency, 'vat_mode', q.vat_mode, 'item_code', i.item_code,
            'group_name', i.group_name, 'description', i.description, 'quantity', i.quantity, 'unit', i.unit, 'unit_price', i.unit_price,
            'net', mf_supplier_item_net(i.id), 'used_by', c.id)
            order by q.recorded_at, q.id, i.line_no), '[]'::jsonb)
            from supplier_quotes_mf q
            join supplier_quote_items_mf i on i.supplier_quote_id = q.id
            left join project_costs_mf c on c.supplier_quote_item_id = i.id and c.removed_at is null
           where q.project_id = p_project_id and q.status = 'recorded');
end $$;

do $$
declare f text;
begin
  foreach f in array array['mf_project_sales_lines(uuid)', 'mf_supplier_item_net(uuid)', 'mf_project_cost_split(uuid)', 'mf_cost_number(text, text, int)',
      'mf_project_cost_snapshot(uuid)', 'mf_put_project_cost(uuid, uuid, jsonb, uuid, int)', 'mf_put_cost_shares(uuid, uuid, text, jsonb)',
      'mf_cost_touched(uuid, uuid)', 'mf_central_pending(uuid)', 'mf_cost_revision(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['save_project_costs(uuid, jsonb, text, jsonb, uuid)', 'update_project_cost(uuid, int, jsonb, text, jsonb)',
      'remove_project_cost(uuid, text)', 'set_cost_line_check(uuid, uuid, uuid, bigint, boolean, text)', 'confirm_central_costs(uuid, bigint)', 'get_project_costing(uuid)', 'get_cost_supplier_items(uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;
