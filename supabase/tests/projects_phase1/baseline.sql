-- Minimal stand-in for the live MINDFORM objects touched by the migration (columns/policies/functions
-- copied from read-only inspection of bttgvxzbggexjazgyuhy on 2026-12-19). Test-only.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase default: new public tables are granted to anon/authenticated
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.role() returns text language sql stable as
  $$ select case when auth.uid() is null then 'anon' else 'authenticated' end $$;
grant execute on all functions in schema auth to anon, authenticated, service_role;

create table mf_authorized_users (user_id uuid primary key, note text, added_at timestamptz not null default now());
revoke all on mf_authorized_users from anon, authenticated;
create table profiles_mf (id uuid primary key, role text not null, full_name text, created_at timestamptz default now());
create table customers_mf (
  id uuid primary key default gen_random_uuid(), name text not null unique, notes text, created_at timestamptz default now(),
  contact_person text, phone text, address text, tax_id text, customer_type text not null default 'juristic');
create table products_mf (id uuid primary key default gen_random_uuid(), name text not null, current_stock int not null default 0,
  updated_at timestamptz);
create table stock_out_expected_mf (
  id uuid primary key default gen_random_uuid(), product_id uuid not null references products_mf(id),
  expected_quantity int not null, sold_quantity int not null default 0, customer_name text not null, project_name text,
  status text not null default 'open', note text, created_by uuid, created_at timestamptz default now(), closed_at timestamptz);
create table stock_out_mf (
  id uuid primary key default gen_random_uuid(), product_id uuid not null references products_mf(id), quantity int not null,
  sold_date date not null default current_date, customer_name text not null, project_name text, price numeric, notes text,
  created_by uuid, created_at timestamptz default now(), stock_out_expected_id uuid references stock_out_expected_mf(id));
create table qr_codes_mf (
  code text primary key, customer_name text, project_name text,
  stock_out_id uuid references stock_out_mf(id), stock_out_expected_id uuid references stock_out_expected_mf(id) on delete set null);
create table deliveries_mf (
  id uuid primary key default gen_random_uuid(), doc_no text not null default gen_random_uuid()::text, customer_name text not null,
  project_name text, status text not null default 'confirmed', created_by uuid, created_at timestamptz not null default now());
create table delivery_items_mf (
  id uuid primary key default gen_random_uuid(), delivery_id uuid not null references deliveries_mf(id) on delete cascade,
  expected_id uuid references stock_out_expected_mf(id), product_id uuid references products_mf(id),
  quantity int not null, custom_name text, created_at timestamptz not null default now());

create function mf_is_authorized() returns boolean language sql stable security definer set search_path = public as
  $$ select exists (select 1 from public.mf_authorized_users where user_id = auth.uid()) $$;
create function is_admin_mf(uid uuid) returns boolean language sql stable security definer set search_path = public as
  $$ select exists (select 1 from profiles_mf where id = uid and role = 'admin') $$;
revoke all on function mf_is_authorized() from anon;

do $$
declare t text;
begin
  foreach t in array array['profiles_mf','customers_mf','products_mf','stock_out_expected_mf','stock_out_mf','qr_codes_mf','deliveries_mf','delivery_items_mf'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy mf_m1_restrict on %I as restrictive for all to authenticated using (mf_is_authorized()) with check (mf_is_authorized())', t);
  end loop;
end $$;
create policy profiles_admin on profiles_mf for all to authenticated using (is_admin_mf(auth.uid()));
create policy profiles_own on profiles_mf for select to authenticated using (id = auth.uid());
create policy "auth read" on customers_mf for select using (auth.role() = 'authenticated');
create policy "auth insert" on customers_mf for insert with check (auth.role() = 'authenticated');
create policy "auth update" on customers_mf for update using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');
create policy "auth delete" on customers_mf for delete using (auth.role() = 'authenticated');
create policy products_all on products_mf for all to authenticated using (true) with check (true);
create policy stock_out_expected_all on stock_out_expected_mf for all to authenticated using (true) with check (true);
create policy stock_out_all on stock_out_mf for all to authenticated using (true) with check (true);
create policy qr_all on qr_codes_mf for all to authenticated using (true) with check (true);
create policy deliveries_all on deliveries_mf for all to authenticated using (true) with check (true);
create policy delivery_items_all on delivery_items_mf for all to authenticated using (true) with check (true);

-- live bodies (copied 2026-12-19); live grants: PUBLIC, anon, authenticated, service_role
create function decrement_stock(p_id uuid, amount integer) returns void language sql as $$
  UPDATE products_mf SET current_stock = GREATEST(0, current_stock - amount), updated_at = NOW() WHERE id = p_id;
$$;
create function increment_stock(p_id uuid, amount integer) returns void language sql as $$
  UPDATE products_mf SET current_stock = current_stock + amount, updated_at = NOW() WHERE id = p_id;
$$;
grant execute on function decrement_stock(uuid, integer), increment_stock(uuid, integer) to anon, authenticated;
-- live bodies (copied)
create function rename_customer_references(p_old text, p_new text) returns jsonb language plpgsql set search_path = public as $$
declare n_expected int; n_stock_out int; n_qr int; n_deliveries int;
begin
  if btrim(coalesce(p_new, '')) = '' then raise exception 'ต้องมีชื่อลูกค้า'; end if;
  update stock_out_expected_mf set customer_name = p_new where customer_name = p_old; get diagnostics n_expected = row_count;
  update stock_out_mf set customer_name = p_new where customer_name = p_old; get diagnostics n_stock_out = row_count;
  update qr_codes_mf set customer_name = p_new where customer_name = p_old; get diagnostics n_qr = row_count;
  update deliveries_mf set customer_name = p_new where customer_name = p_old; get diagnostics n_deliveries = row_count;
  return jsonb_build_object('expected', n_expected, 'stock_out', n_stock_out, 'qr_codes', n_qr, 'deliveries', n_deliveries);
end $$;
create function rename_customer_project(p_old_customer text, p_old_project text, p_new_customer text, p_new_project text)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_old_project text := coalesce(p_old_project, ''); v_new_project text := nullif(btrim(coalesce(p_new_project, '')), '');
  v_current text := p_old_customer; v_customer_renamed boolean := false;
  n_expected int := 0; n_stock_out int := 0; n_qr int := 0; n_deliveries int := 0; n int;
begin
  if btrim(coalesce(p_new_customer, '')) = '' then raise exception 'ต้องมีชื่อลูกค้า'; end if;
  if p_old_customer <> p_new_customer and exists (select 1 from customers_mf where name = p_old_customer)
     and not exists (select 1 from customers_mf where name = p_new_customer) then
    update customers_mf set name = p_new_customer where name = p_old_customer;
    perform rename_customer_references(p_old_customer, p_new_customer);
    v_customer_renamed := true; v_current := p_new_customer;
  end if;
  if v_current <> p_new_customer or v_old_project <> coalesce(v_new_project, '') then
    update stock_out_expected_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project;
    get diagnostics n = row_count; n_expected := n_expected + n;
    update stock_out_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project;
    get diagnostics n = row_count; n_stock_out := n_stock_out + n;
    update qr_codes_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project;
    get diagnostics n = row_count; n_qr := n_qr + n;
    update deliveries_mf set customer_name = p_new_customer, project_name = v_new_project
     where customer_name = v_current and coalesce(project_name, '') = v_old_project;
    get diagnostics n = row_count; n_deliveries := n_deliveries + n;
  end if;
  return jsonb_build_object('customer_renamed', v_customer_renamed, 'expected', n_expected, 'stock_out', n_stock_out, 'qr_codes', n_qr, 'deliveries', n_deliveries);
end $$;

-- fixtures (fake)
insert into mf_authorized_users (user_id) values
  ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');
insert into profiles_mf (id, role, full_name) values
  ('00000000-0000-0000-0000-00000000000a', 'admin', 'Admin Test'),
  ('00000000-0000-0000-0000-00000000000b', 'staff', 'Staff Test'),
  ('00000000-0000-0000-0000-00000000000c', 'staff', 'Not Allowlisted');
insert into customers_mf (id, name) values
  ('11111111-0000-0000-0000-000000000001', 'ลูกค้า ก'),
  ('11111111-0000-0000-0000-000000000002', 'ลูกค้า ข');
insert into products_mf (id, name, current_stock) values ('22222222-0000-0000-0000-000000000001', 'โต๊ะทดสอบ', 50);
-- legacy rows (no project) that must keep working
insert into stock_out_expected_mf (product_id, expected_quantity, customer_name, project_name)
  values ('22222222-0000-0000-0000-000000000001', 5, 'ลูกค้า ก', 'ชั้น 5');
insert into stock_out_mf (product_id, quantity, customer_name, project_name)
  values ('22222222-0000-0000-0000-000000000001', 2, 'ลูกค้า ก', 'ชั้น 5');
insert into deliveries_mf (id, customer_name, project_name) values ('33333333-0000-0000-0000-000000000001', 'ลูกค้า ก', 'ชั้น 5');
-- legacy round line from the legacy expected item
insert into delivery_items_mf (delivery_id, expected_id, product_id, quantity)
  select '33333333-0000-0000-0000-000000000001', id, product_id, 2 from stock_out_expected_mf limit 1;
