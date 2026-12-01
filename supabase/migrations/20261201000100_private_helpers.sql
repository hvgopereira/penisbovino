-- Move internal helper functions out of the API-exposed "public" schema.
-- RLS policies reference functions by OID, so they keep working unchanged.
-- (Supabase advisor: *_security_definer_function_executable)

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated, service_role;

alter function public.is_admin() set schema private;
alter function public.owns_product(uuid) set schema private;
