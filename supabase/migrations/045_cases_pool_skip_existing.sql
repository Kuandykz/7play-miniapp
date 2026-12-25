-- 045 · 25.12 B198 (Штаб): обмен с таблицей видит не больше 1000 кодов (лимит выборки) и пытается вставить уже существующие;
-- из-за одного повтора вся пачка до 500 кодов отклонялась. Повторы пропускаем, новые коды вставляются. ПРИМЕНЕНО 25.12.
create or replace function public.cases_pool_skip_existing() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.cases_pool where code = new.code) then return null; end if;
  return new;
end $$;
revoke execute on function public.cases_pool_skip_existing() from public, anon, authenticated;
drop trigger if exists cases_pool_skip_existing on public.cases_pool;
create trigger cases_pool_skip_existing before insert on public.cases_pool for each row execute function public.cases_pool_skip_existing();
