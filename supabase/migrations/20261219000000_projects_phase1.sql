-- MINDFORM Projects — Phase 1: Project Master + optional project link on existing records
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only, additive.
-- Does NOT modify or backfill any existing row. Existing columns (customer_name, project_name) are kept.
-- Apply only after owner approval (AGENTS.md §4.5).

begin;

-- ---------------------------------------------------------------------------
-- 1) Yearly running number counter -> PJ-2569-0001 (same pattern as DN numbers)
-- ---------------------------------------------------------------------------
create table if not exists project_counters_mf (
  year    int primary key,
  last_no int not null default 0
);
alter table project_counters_mf enable row level security;  -- no policy: written only by the trigger below
revoke all on project_counters_mf from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2) Project master
-- ---------------------------------------------------------------------------
create table if not exists projects_mf (
  id                   uuid primary key default gen_random_uuid(),
  project_code         text not null unique,
  customer_id          uuid not null references customers_mf(id) on delete restrict,
  name                 text not null check (btrim(name) <> ''),
  status               text not null default 'preparing'
                       check (status in ('preparing','in_progress','delivered','closed','cancelled')),
  start_date           date,
  target_delivery_date date,
  responsible_user_id  uuid references profiles_mf(id) on delete set null,
  notes                text,
  created_by           uuid,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint projects_mf_dates_check
    check (start_date is null or target_delivery_date is null or target_delivery_date >= start_date)
);
create index if not exists projects_mf_customer_idx on projects_mf (customer_id);
create index if not exists projects_mf_status_idx   on projects_mf (status);

-- Server-controlled fields: code, created_by, timestamps, trimmed name,
-- and customer cannot change once records are linked to the project.
create or replace function projects_mf_before_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  y int;
  n int;
begin
  new.name := btrim(new.name);
  new.notes := nullif(btrim(coalesce(new.notes, '')), '');

  if tg_op = 'INSERT' then
    y := extract(year from (now() at time zone 'Asia/Bangkok'))::int + 543;
    insert into project_counters_mf (year, last_no) values (y, 1)
    on conflict (year) do update set last_no = project_counters_mf.last_no + 1
    returning last_no into n;
    new.project_code := 'PJ-' || y || '-' || lpad(n::text, 4, '0');
    new.created_by   := auth.uid();
    new.created_at   := now();
    new.updated_at   := now();
    return new;
  end if;

  -- UPDATE
  new.id           := old.id;
  new.project_code := old.project_code;
  new.created_by   := old.created_by;
  new.created_at   := old.created_at;
  new.updated_at   := now();

  if new.customer_id is distinct from old.customer_id and (
       exists (select 1 from stock_out_expected_mf where project_id = old.id)
    or exists (select 1 from stock_out_mf          where project_id = old.id)
    or exists (select 1 from deliveries_mf         where project_id = old.id)
  ) then
    raise exception 'เปลี่ยนลูกค้าของโปรเจกต์ % ไม่ได้ เพราะมีรายการรอส่ง/ขายออก/รอบส่งเชื่อมอยู่แล้ว', old.project_code
      using errcode = 'P0001',
            hint = 'ยกเลิกการเชื่อมโปรเจกต์ในรายการเหล่านั้นก่อน หรือสร้างโปรเจกต์ใหม่สำหรับลูกค้าที่ถูกต้อง';
  end if;
  return new;
end $$;

drop trigger if exists projects_mf_before_write on projects_mf;
create trigger projects_mf_before_write
  before insert or update on projects_mf
  for each row execute function projects_mf_before_write();

revoke all on function projects_mf_before_write() from public, anon, authenticated;

-- RLS: allowlist (restrictive, like every other *_mf table) + read for authorized users,
-- create/update for admins only. No DELETE policy: projects are cancelled/closed, never deleted.
alter table projects_mf enable row level security;
drop policy if exists mf_m1_restrict        on projects_mf;
drop policy if exists projects_read         on projects_mf;
drop policy if exists projects_admin_insert on projects_mf;
drop policy if exists projects_admin_update on projects_mf;
create policy mf_m1_restrict on projects_mf as restrictive for all to authenticated
  using (mf_is_authorized()) with check (mf_is_authorized());
create policy projects_read on projects_mf for select to authenticated using (true);
create policy projects_admin_insert on projects_mf for insert to authenticated
  with check (is_admin_mf(auth.uid()));
create policy projects_admin_update on projects_mf for update to authenticated
  using (is_admin_mf(auth.uid())) with check (is_admin_mf(auth.uid()));

revoke all on projects_mf from anon;
revoke all on projects_mf from authenticated;
grant select, insert, update on projects_mf to authenticated;

-- Display names for "ผู้รับผิดชอบ". profiles_mf RLS lets staff read only their own row,
-- so this returns ONLY id + full_name (no role, no email) and ONLY to allowlisted users.
create or replace function mf_user_directory() returns table (id uuid, full_name text)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name from profiles_mf p where mf_is_authorized() order by p.full_name nulls last
$$;
revoke all on function mf_user_directory() from public, anon;
grant execute on function mf_user_directory() to authenticated;

-- ---------------------------------------------------------------------------
-- 3) Optional project link on existing operational records (nullable, no backfill)
-- ---------------------------------------------------------------------------
alter table stock_out_expected_mf add column if not exists project_id uuid references projects_mf(id) on delete restrict;
alter table stock_out_mf          add column if not exists project_id uuid references projects_mf(id) on delete restrict;
alter table deliveries_mf         add column if not exists project_id uuid references projects_mf(id) on delete restrict;

create index if not exists stock_out_expected_mf_project_idx on stock_out_expected_mf (project_id) where project_id is not null;
create index if not exists stock_out_mf_project_idx          on stock_out_mf          (project_id) where project_id is not null;
create index if not exists deliveries_mf_project_idx         on deliveries_mf         (project_id) where project_id is not null;

-- A linked record must belong to the project's customer. Enforced in the DB, not only in the UI.
-- Also blocks moving a linked record to another customer (e.g. via rename_customer_project).
create or replace function mf_check_project_customer() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_customer_id uuid;
  v_customer text;
  v_code     text;
begin
  if new.project_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.project_id is not distinct from old.project_id
     and new.customer_name is not distinct from old.customer_name then
    return new;
  end if;

  -- FOR SHARE: a concurrent change of the project's customer, or a customer rename, waits for this
  -- transaction (and vice versa), so the check can't pass on a value that is being changed.
  -- (project row first, on its own, so after a wait we re-read its current customer)
  select p.customer_id, p.project_code into v_customer_id, v_code
    from projects_mf p where p.id = new.project_id for share;
  select c.name into v_customer from customers_mf c where c.id = v_customer_id for share;

  if v_code is null then
    raise exception 'ไม่พบโปรเจกต์ที่เลือก' using errcode = 'P0001';
  end if;

  if new.customer_name is distinct from v_customer then
    raise exception 'รายการนี้เชื่อมกับโปรเจกต์ % ของลูกค้า "%" จึงใช้กับลูกค้า "%" ไม่ได้', v_code, v_customer, new.customer_name
      using errcode = 'P0001',
            hint = 'ถ้าต้องการย้ายลูกค้า ให้ยกเลิกการเชื่อมโปรเจกต์ในรายการนั้นก่อน หรือเลือกโปรเจกต์ของลูกค้าใหม่';
  end if;
  return new;
end $$;

revoke all on function mf_check_project_customer() from public, anon, authenticated;

drop trigger if exists stock_out_expected_mf_project_check on stock_out_expected_mf;
create trigger stock_out_expected_mf_project_check
  before insert or update of project_id, customer_name on stock_out_expected_mf
  for each row execute function mf_check_project_customer();

drop trigger if exists stock_out_mf_project_check on stock_out_mf;
create trigger stock_out_mf_project_check
  before insert or update of project_id, customer_name on stock_out_mf
  for each row execute function mf_check_project_customer();

drop trigger if exists deliveries_mf_project_check on deliveries_mf;
create trigger deliveries_mf_project_check
  before insert or update of project_id, customer_name on deliveries_mf
  for each row execute function mf_check_project_customer();

-- ---------------------------------------------------------------------------
-- 4) One project per chain: expected item -> actual stock-out -> delivery round.
--    NULL = "not linked" and must also match (legacy rows stay valid: all NULL).
-- ---------------------------------------------------------------------------

-- 4a) An actual stock-out made from an expected item has the expected item's project.
create or replace function mf_check_stock_out_expected_project() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_expected_project uuid;
begin
  if new.stock_out_expected_id is null then
    return new;
  end if;
  -- FOR SHARE: blocks a concurrent project change on the expected item until we commit (see 4c)
  select project_id into v_expected_project from stock_out_expected_mf where id = new.stock_out_expected_id for share;
  if new.project_id is distinct from v_expected_project then
    raise exception 'โปรเจกต์ของรายการขายออกต้องตรงกับรายการรอส่งที่ใช้ตัดสต็อก'
      using errcode = 'P0001',
            hint = 'แก้โปรเจกต์ที่รายการรอส่งแทน (ระบบจะใช้โปรเจกต์เดียวกันให้อัตโนมัติ)';
  end if;
  return new;
end $$;
revoke all on function mf_check_stock_out_expected_project() from public, anon, authenticated;

drop trigger if exists stock_out_mf_expected_project_check on stock_out_mf;
create trigger stock_out_mf_expected_project_check
  before insert or update of project_id, stock_out_expected_id on stock_out_mf
  for each row execute function mf_check_stock_out_expected_project();

-- 4b) A delivery line taken from an expected item belongs to a round of the same project.
create or replace function mf_check_delivery_item_project() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_expected_project uuid;
  v_delivery_project uuid;
begin
  if new.expected_id is null then
    return new;  -- custom (non-stock) lines are not tied to an expected item
  end if;
  -- FOR SHARE on both rows: concurrent project changes on the expected item or the round wait (see 4c/4d)
  select project_id into v_expected_project from stock_out_expected_mf where id = new.expected_id for share;
  select project_id into v_delivery_project from deliveries_mf where id = new.delivery_id for share;
  if v_expected_project is distinct from v_delivery_project then
    raise exception 'รายการรอส่งนี้อยู่คนละโปรเจกต์กับรอบส่ง จึงเพิ่มในรอบส่งนี้ไม่ได้'
      using errcode = 'P0001',
            hint = 'สร้างรอบส่งจากโปรเจกต์ของรายการนั้น หรือแก้โปรเจกต์ของรายการรอส่งให้ถูกต้องก่อน';
  end if;
  return new;
end $$;
revoke all on function mf_check_delivery_item_project() from public, anon, authenticated;

drop trigger if exists delivery_items_mf_project_check on delivery_items_mf;
create trigger delivery_items_mf_project_check
  before insert or update of expected_id, delivery_id on delivery_items_mf
  for each row execute function mf_check_delivery_item_project();

-- 4c) Once an expected item is used (stock-out or delivery line), its project can't change,
--     otherwise the chain would split across projects.
create or replace function mf_lock_expected_project() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.project_id is not distinct from old.project_id then
    return new;
  end if;
  if exists (select 1 from stock_out_mf where stock_out_expected_id = old.id)
     or exists (select 1 from delivery_items_mf where expected_id = old.id) then
    raise exception 'เปลี่ยนโปรเจกต์ของรายการรอส่งนี้ไม่ได้ เพราะมีการขายออกหรืออยู่ในรอบส่งแล้ว'
      using errcode = 'P0001',
            hint = 'ถ้าเลือกโปรเจกต์ผิด ให้สร้างรายการรอส่งใหม่ในโปรเจกต์ที่ถูกต้อง';
  end if;
  return new;
end $$;
revoke all on function mf_lock_expected_project() from public, anon, authenticated;

drop trigger if exists stock_out_expected_mf_project_lock on stock_out_expected_mf;
create trigger stock_out_expected_mf_project_lock
  before update of project_id on stock_out_expected_mf
  for each row execute function mf_lock_expected_project();

-- 4d) A round's project can't change while it holds lines from expected items of another project.
create or replace function mf_lock_delivery_project() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.project_id is not distinct from old.project_id then
    return new;
  end if;
  if exists (
    select 1 from delivery_items_mf i join stock_out_expected_mf e on e.id = i.expected_id
     where i.delivery_id = old.id and e.project_id is distinct from new.project_id
  ) then
    raise exception 'เปลี่ยนโปรเจกต์ของรอบส่ง % ไม่ได้ เพราะมีรายการจากโปรเจกต์อื่นอยู่ในรอบ', old.doc_no
      using errcode = 'P0001',
            hint = 'ย้ายรายการเหล่านั้นออกจากรอบส่งก่อน';
  end if;
  return new;
end $$;
revoke all on function mf_lock_delivery_project() from public, anon, authenticated;

drop trigger if exists deliveries_mf_project_lock on deliveries_mf;
create trigger deliveries_mf_project_lock
  before update of project_id on deliveries_mf
  for each row execute function mf_lock_delivery_project();

-- ---------------------------------------------------------------------------
-- 5) Renames: atomic and project-scoped
-- ---------------------------------------------------------------------------

-- 5a) Customer rename in ONE transaction (customer row + every text copy). Replaces the app's
--     previous two separate calls (update customers_mf, then rename_customer_references), which
--     could leave the customer renamed but its history under the old name if the 2nd call failed.
create or replace function rename_customer(p_customer_id uuid, p_new_name text) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_old text;
  v_new text := btrim(coalesce(p_new_name, ''));
begin
  if v_new = '' then
    raise exception 'ต้องมีชื่อลูกค้า' using errcode = 'P0001';
  end if;
  select name into v_old from customers_mf where id = p_customer_id for update;
  if v_old is null then
    raise exception 'ไม่พบลูกค้า หรือไม่มีสิทธิ์แก้ไข' using errcode = 'P0001';
  end if;
  if v_old = v_new then
    return jsonb_build_object('renamed', false);
  end if;
  update customers_mf set name = v_new where id = p_customer_id;   -- unique(name) -> 23505 if taken
  return jsonb_build_object('renamed', true) || rename_customer_references(v_old, v_new);
end $$;
revoke all on function rename_customer(uuid, text) from public, anon;
grant execute on function rename_customer(uuid, text) to authenticated;

-- 5b) rename_customer_project (stock-out edit "เปลี่ยนที่อื่นด้วย") renames by customer + project TEXT.
--     Same body as before, plus: rows linked to a project (and QR codes of linked sales/expected
--     items) are left alone, so a legacy text rename can't relabel or move a different project that
--     happens to have the same name. A real customer rename (customer_renamed) still updates all rows.
create or replace function rename_customer_project(p_old_customer text, p_old_project text, p_new_customer text, p_new_project text)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_old_project text := coalesce(p_old_project, '');
  v_new_project text := nullif(btrim(coalesce(p_new_project, '')), '');
  v_current     text := p_old_customer;
  v_customer_renamed boolean := false;
  n_expected int := 0;
  n_stock_out int := 0;
  n_qr int := 0;
  n_deliveries int := 0;
  n int;
begin
  if btrim(coalesce(p_new_customer, '')) = '' then
    raise exception 'ต้องมีชื่อลูกค้า';
  end if;

  if p_old_customer <> p_new_customer
     and exists (select 1 from customers_mf where name = p_old_customer)
     and not exists (select 1 from customers_mf where name = p_new_customer) then
    update customers_mf set name = p_new_customer where name = p_old_customer;
    perform rename_customer_references(p_old_customer, p_new_customer);
    v_customer_renamed := true;
    v_current := p_new_customer;
  end if;

  if v_current <> p_new_customer or v_old_project <> coalesce(v_new_project, '') then
    update stock_out_expected_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project and project_id is null;
    get diagnostics n = row_count; n_expected := n_expected + n;

    update stock_out_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project and project_id is null;
    get diagnostics n = row_count; n_stock_out := n_stock_out + n;

    update qr_codes_mf q set customer_name = p_new_customer, project_name = v_new_project
     where q.customer_name = v_current and coalesce(q.project_name, '') = v_old_project
       and not exists (select 1 from stock_out_mf s where s.id = q.stock_out_id and s.project_id is not null)
       and not exists (select 1 from stock_out_expected_mf e where e.id = q.stock_out_expected_id and e.project_id is not null);
    get diagnostics n = row_count; n_qr := n_qr + n;

    update deliveries_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project and project_id is null;
    get diagnostics n = row_count; n_deliveries := n_deliveries + n;
  end if;

  return jsonb_build_object(
    'customer_renamed', v_customer_renamed,
    'expected', n_expected, 'stock_out', n_stock_out, 'qr_codes', n_qr, 'deliveries', n_deliveries
  );
end $$;

-- 5c) Rename RPCs are for signed-in staff only. Live grants (2026-12-19) also allowed PUBLIC and anon
--     to execute them; they run as the caller so RLS already blocked anon writes, but there's no reason
--     for anon to reach them. `create or replace` keeps existing grants, so revoke explicitly.
revoke all on function rename_customer_project(text, text, text, text) from public, anon;
revoke all on function rename_customer_references(text, text) from public, anon;
grant execute on function rename_customer_project(text, text, text, text) to authenticated;
grant execute on function rename_customer_references(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6) Stock-out edit in ONE transaction: optional name propagation + the row + the stock adjustment.
--    Replaces three separate client calls (rename RPC, row update, decrement/increment_stock), any of
--    which could fail after the others had committed. SECURITY INVOKER: the caller's RLS applies to
--    every table touched, exactly as with the old client calls.
-- ---------------------------------------------------------------------------
create or replace function update_stock_out(
  p_id uuid,
  p_quantity int,
  p_sold_date date,
  p_customer_name text,
  p_project_name text,
  p_project_id uuid,
  p_price numeric,
  p_notes text,
  p_propagate boolean default false
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_old stock_out_mf%rowtype;
  v_customer text := btrim(coalesce(p_customer_name, ''));
  v_project text := nullif(btrim(coalesce(p_project_name, '')), '');
  v_diff int;
  v_renamed jsonb := null;
  v_rows int;
begin
  if p_quantity is null or p_quantity < 1 then
    raise exception 'จำนวนขายต้องมากกว่า 0' using errcode = 'P0001';
  end if;
  if v_customer = '' then
    raise exception 'ต้องมีชื่อลูกค้า' using errcode = 'P0001';
  end if;

  -- lock the row: two people editing the same sale are serialised, and the quantity difference is
  -- computed from the value actually stored, not from what the screen loaded earlier
  select * into v_old from stock_out_mf where id = p_id for update;
  if not found then
    raise exception 'ไม่พบรายการขายออก หรือไม่มีสิทธิ์แก้ไข' using errcode = 'P0001';
  end if;

  -- same rule as the screen: propagate only a real rename of an unlinked row, never a link change
  if p_propagate
     and v_old.project_id is null and p_project_id is null
     and (v_customer is distinct from v_old.customer_name or v_project is distinct from v_old.project_name) then
    v_renamed := rename_customer_project(v_old.customer_name, coalesce(v_old.project_name, ''), v_customer, coalesce(v_project, ''));
  end if;

  update stock_out_mf
     set quantity = p_quantity,
         sold_date = p_sold_date,
         customer_name = v_customer,
         project_name = v_project,
         project_id = p_project_id,
         price = p_price,
         notes = nullif(btrim(coalesce(p_notes, '')), '')
   where id = p_id;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'บันทึกไม่สำเร็จ ไม่มีสิทธิ์แก้ไขรายการนี้' using errcode = 'P0001';
  end if;

  -- stock: identical to the previous client behaviour (decrement_stock floors at 0)
  v_diff := p_quantity - v_old.quantity;
  if v_diff > 0 then
    perform decrement_stock(v_old.product_id, v_diff);
  elsif v_diff < 0 then
    perform increment_stock(v_old.product_id, -v_diff);
  end if;

  return jsonb_build_object('stock_change', -v_diff, 'renamed', v_renamed);
end $$;
revoke all on function update_stock_out(uuid, int, date, text, text, uuid, numeric, text, boolean) from public, anon;
grant execute on function update_stock_out(uuid, int, date, text, text, uuid, numeric, text, boolean) to authenticated;

commit;
