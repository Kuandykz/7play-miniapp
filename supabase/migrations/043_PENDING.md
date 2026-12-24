# Миграция 043 — НЕ применена (24.12, ждёт подтверждения владельца)
- `spin_link(phone, chat)` — мгновенная привязка номера; `cases_bonus_guard` — обмен с таблицей не возвращает потраченное вращение.
- `outbox.photos`, `group_queue`, `group_send`, `guest_label`, `group_top_week` (вт 12:00), `group_promo` (ср 18:00, вс 14:00), `group_weekly` с картинкой.
- После применения: `INSTANT = true` в docs/cases.html. Функции cases-who v2 и bot-outbox v5 уже поддерживают новое.
