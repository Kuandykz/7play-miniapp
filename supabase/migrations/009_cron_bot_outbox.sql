-- Отправка уведомлений бота каждую минуту (применено 09.12)
select cron.schedule('bot-outbox', '* * * * *', $$
  select net.http_post(url := 'https://hwmdagezwaiuloylppkg.supabase.co/functions/v1/bot-outbox',
    headers := jsonb_build_object('content-type','application/json','x-cron-secret', public.cron_secret()),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
$$);
