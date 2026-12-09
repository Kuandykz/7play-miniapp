-- Отправка уведомлений бота каждую минуту (применено 09.12)
select cron.schedule('bot-outbox', '* * * * *', $$
  select net.http_post(url := 'https://hwmdagezwaiuloylppkg.supabase.co/functions/v1/bot-outbox',
    headers := jsonb_build_object('content-type','application/json','x-cron-secret', public.cron_secret()),
    body := '{}'::jsonb, timeout_milliseconds := 30000);
$$);
-- Ссылки онлайн-брони Langame для гостей (от Куандыка 09.12)
update clubs set booking_url = 'https://booking.langame.ru/beq9AedN' where id = 'auel';
update clubs set booking_url = 'https://booking.langame.ru/16Xp6R9L' where id = 'sul';
