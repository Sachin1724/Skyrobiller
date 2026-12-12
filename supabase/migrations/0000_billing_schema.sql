-- Skyro Biller shares the Supabase project with the Skyrostore backend (Medusa), whose tables live in public.
-- Every billing object lives in its own schema, and the API serves only this schema, so the anon key shipped
-- inside the Biller installer can never reach a store table. Each later migration starts with
-- `set search_path = billing`.
create schema if not exists billing;
grant usage on schema billing to anon, authenticated, service_role;

-- What Supabase grants on public by default, minus anon: row-level security on every table decides the rest.
alter default privileges for role postgres in schema billing grant select, insert, update, delete on tables to authenticated, service_role;
alter default privileges for role postgres in schema billing grant usage, select on sequences to authenticated, service_role;
alter default privileges for role postgres in schema billing grant execute on functions to service_role;

-- The API (PostgREST) serves billing only; the store is reached through its own backend, never through this API.
alter role authenticator set pgrst.db_schemas = 'billing';
notify pgrst, 'reload config';
