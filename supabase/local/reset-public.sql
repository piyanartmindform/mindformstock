-- LOCAL only (scripts/local-test/setup-local-db.mjs): fresh public schema before loading the dumped structure.
set client_min_messages = warning;
drop schema if exists public cascade;
create schema public;
grant usage on schema public to anon, authenticated, service_role;
