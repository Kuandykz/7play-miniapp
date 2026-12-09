-- 013: Магазин б/у оборудования клубов (наушники, мышки и т.д.). Оплата наличными при получении в клубе.

-- Персонал: админы смены и управляющая. Роль получают по коду в Mini App.
create table if not exists staff (
  player_id  uuid primary key references players(id) on delete cascade,
  role       text not null check (role in ('admin','manager')),
  club_id    text references clubs(id),          -- для админа — его клуб; для управляющей null (все клубы)
  created_at timestamptz not null default now()
);
alter table staff enable row level security;

-- Коды доступа для персонала (только сервер).
insert into settings(key, value) values
  ('staff_codes', jsonb_build_object(
     'manager', upper(substr(md5(random()::text), 1, 6)),
     'auel',    upper(substr(md5(random()::text), 1, 6)),
     'sul',     upper(substr(md5(random()::text), 1, 6)))),
  ('shop_reserve_hours', '24'),
  ('shop_max_reserves', '2')
on conflict (key) do nothing;

create table if not exists shop_items (
  id             uuid primary key default gen_random_uuid(),
  club_id        text not null references clubs(id),
  category       text not null default 'other' check (category in ('headset','mouse','keyboard','monitor','pc','chair','other')),
  title          text not null check (char_length(title) between 2 and 80),
  condition      text,                                  -- «Отличное, 6 мес. в клубе»
  price          int  not null check (price > 0),
  photos         text[] not null default '{}',
  status         text not null default 'available' check (status in ('available','reserved','sold','hidden')),
  reserved_by    uuid references players(id),
  reserved_until timestamptz,
  sold_by        uuid references players(id),         -- админ, отметивший продажу
  sold_to        uuid references players(id),
  sold_price     int,
  sold_at        timestamptz,
  created_by     uuid references players(id),
  created_at     timestamptz not null default now()
);
create index if not exists shop_items_status on shop_items(status, club_id);
alter table shop_items enable row level security;

-- Фото: публичный бакет, загрузка только сервером.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shop', 'shop', true, 2097152, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

-- Снять просроченные брони (сначала уведомление покупателю, потом снятие).
create or replace function shop_release_expired() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into outbox(tg_id, text, urgent)
    select p.tg_id, 'Бронь на «' || i.title || '» снята: за 24 часа товар не забрали.', false
    from shop_items i join players p on p.id = i.reserved_by
    where i.status = 'reserved' and i.reserved_until < now();
  update shop_items set status = 'available', reserved_by = null, reserved_until = null
    where status = 'reserved' and reserved_until < now();
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function shop_release_expired() from public, anon, authenticated;
grant execute on function shop_release_expired() to service_role;
grant all on staff, shop_items to service_role;

select cron.unschedule('shop-release') where exists (select 1 from cron.job where jobname = 'shop-release');
select cron.schedule('shop-release', '*/5 * * * *', $$select shop_release_expired()$$);
