# 7PLAY Mini App

Telegram Mini App для гостей клубов 7PLAY (Кокшетау): вызовы и кубки CS2 1v1 / 2v2 / 5v5, рейтинг Elo, «Топ месяца», призы промокодами.

ТЗ: https://claude.ai/artifact/RhEGJbKfQDHS3jcQuVerck

## Устройство
- `web/` — экран Mini App (HTML/JS, Telegram WebApp SDK), хостинг GitHub Pages.
- `supabase/migrations/` — схема базы (Supabase, проект `7play`, Frankfurt).
- `supabase/functions/` — серверная логика (Edge Functions): вход по Telegram initData, вызовы, кубки, мост Langame.

## Правила
- Ключи (бот, Supabase service role, Langame) — только в Supabase Secrets. В репозитории секретов нет.
- Браузер к таблицам напрямую не ходит: RLS включён везде, всё через Edge Function `api`.
- Код бота @kokshe_7play_bot здесь не меняется.
