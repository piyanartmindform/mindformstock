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

  select c.name, p.project_code into v_customer, v_code
    from projects_mf p join customers_mf c on c.id = p.customer_id
   where p.id = new.project_id;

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

commit;
