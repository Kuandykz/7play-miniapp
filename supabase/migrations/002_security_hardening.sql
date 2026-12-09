-- Замечания проверки безопасности Supabase (09.12.2026)
create schema if not exists extensions;
alter extension citext set schema extensions;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
