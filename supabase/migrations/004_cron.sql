-- Секрет расписания в Vault + вызов langame-sync каждые 5 минут (применено через коннектор 09.12)
create extension if not exists pg_cron;
create extension if not exists pg_net;
select vault.create_secret(encode(gen_random_bytes(24), 'hex'), 'cron_secret', 'Доступ pg_cron к Edge Functions 7PLAY');
create or replace function cron_secret() returns text
language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret' limit 1
$$;
revoke execute on function cron_secret() from public, anon, authenticated;
grant execute on function cron_secret() to service_role;
select cron.schedule('langame-sync', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://hwmdagezwaiuloylppkg.supabase.co/functions/v1/langame-sync',
    headers := jsonb_build_object('content-type','application/json','x-cron-secret', public.cron_secret()),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
$$);
grant execute on function link_players_langame() to service_role;
grant execute on function club_hours(date) to service_role;
grant execute on function player_month_hours(uuid, date) to service_role;
grant execute on function player_in_club(uuid) to service_role;
grant execute on function apply_elo(uuid) to service_role;
grant execute on function reserve_cup_fund(uuid) to service_role;
