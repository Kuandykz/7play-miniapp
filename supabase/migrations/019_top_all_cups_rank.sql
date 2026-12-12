-- 019 (12.12): «Топ месяца» по всем гостям (top_month_all, с ФИО из lg_guests.name), рейтинг кубков (cup_leaders).
-- Применено через MCP; см. функции в базе. lg_guests.name заполняет langame-sync (guestName).
alter table lg_guests add column if not exists name text;
