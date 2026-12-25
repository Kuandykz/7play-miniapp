# Миграции 043 и 044 — применены 25.12.2026
Полный SQL: таблица supabase_migrations.schema_migrations в проекте Supabase.
- `spin_link(phone, chat)` — мгновенная привязка номера; `cases_bonus_guard` — обмен с таблицей не возвращает потраченное вращение.
- `outbox.photos`, `group_queue`, `group_send`, `guest_label`, `group_top_week` (вт 12:00), `group_promo` (ср 18:00, вс 14:00), `group_weekly` с картинкой (пн 12:00).
- 044: гость без имени и ника в группе — «Игрок», без цифр телефона.
- 045 (25.12): внутренние функции закрыты для anon и authenticated, доступ только у service_role и планировщика. Новым функциям сразу делать `revoke execute ... from public, anon, authenticated`.
- 046 (25.12): посты о выигрышах — ник, «Имя Ф.» или «Гость», без цифр телефона (`cases_group_post`).
- 047 (25.12): Топ месяца в приложении — без цифр телефона (`top_month_all.phone4` пустой). Долг: функция `cases` ещё отдаёт неиспользуемое поле `wins` с последними цифрами — убрать при следующем деплое.
