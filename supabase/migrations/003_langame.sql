-- Мост Langame: копия гостей (телефон → guest_id) и сессий текущего и прошлого месяца.
-- Пишет только Edge Function langame-sync (service_role). Браузер не читает.

alter table clubs add column if not exists langame_domain text;
update clubs set langame_domain = '1346' where id = 'auel';
update clubs set langame_domain = '1581' where id = 'sul';

create table lg_guests (
  club_id     text not null references clubs(id),
  guest_id    bigint not null,
  phone       text,
  date_insert timestamptz,
  synced_at   timestamptz not null default now(),
  primary key (club_id, guest_id)
);
create index lg_guests_phone on lg_guests(phone);

create table lg_sessions (
  club_id    text not null references clubs(id),
  session_id bigint not null,
  guest_id   bigint not null,
  start_at   timestamptz not null,
  stop_at    timestamptz,                 -- null = идёт сейчас
  packet     int,
  synced_at  timestamptz not null default now(),
  primary key (club_id, session_id)
);
create index lg_sessions_guest on lg_sessions(club_id, guest_id, start_at);
create index lg_sessions_open on lg_sessions(club_id) where stop_at is null;

create table lg_sync (
  club_id   text not null references clubs(id),
  kind      text not null,               -- 'guests' | 'sessions'
  next_page int not null default 1,
  pages     int,
  last_full timestamptz,
  last_run  timestamptz,
  last_error text,
  primary key (club_id, kind)
);
insert into lg_sync (club_id, kind) values ('auel','guests'),('sul','guests'),('auel','sessions'),('sul','sessions');

alter table lg_guests   enable row level security;
alter table lg_sessions enable row level security;
alter table lg_sync     enable row level security;

-- Привязка игроков к гостям Langame по телефону (во всех клубах).
create or replace function link_players_langame() returns int
language sql security definer set search_path = public as $$
  with m as (
    select p.id, jsonb_object_agg(g.club_id, g.guest_id) as lg
    from players p join lg_guests g on g.phone = p.phone
    where p.phone is not null
    group by p.id
  )
  , u as (update players p set langame = m.lg from m where p.id = m.id and p.langame is distinct from m.lg returning 1)
  select count(*)::int from u
$$;

-- Часы в клубе за месяц (пересечение сессий с месяцем, время Кокшетау UTC+5).
-- packet -1/-2 не считаем — как в кейсах.
create or replace function club_hours(p_month date default (now() at time zone interval '+05:00')::date)
returns table (club_id text, guest_id bigint, hours numeric)
language sql stable security definer set search_path = public as $$
  with b as (
    select (date_trunc('month', p_month::timestamp) at time zone interval '+05:00') as m0,
           ((date_trunc('month', p_month::timestamp) + interval '1 month') at time zone interval '+05:00') as m1
  )
  select s.club_id, s.guest_id,
         round(sum(extract(epoch from (least(coalesce(s.stop_at, now()), b.m1) - greatest(s.start_at, b.m0)))) / 3600.0, 1)
  from lg_sessions s, b
  where s.start_at < b.m1 and coalesce(s.stop_at, now()) > b.m0
    and coalesce(s.packet, 0) not in (-1, -2)
  group by s.club_id, s.guest_id
$$;

-- Часы игрока за месяц по всем клубам 7PLAY (для ранга клуба).
create or replace function player_month_hours(p_player uuid, p_month date default (now() at time zone interval '+05:00')::date)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(h.hours), 0)
  from players p
  cross join lateral jsonb_each_text(p.langame) l(club_id, guest_id)
  join club_hours(p_month) h on h.club_id = l.club_id and h.guest_id = l.guest_id::bigint
  where p.id = p_player
$$;

-- Игрок сейчас в сессии (в любом клубе 7PLAY): открытая сессия, синхронизированная не раньше 10 минут назад.
create or replace function player_in_club(p_player uuid) returns text
language sql stable security definer set search_path = public as $$
  select s.club_id
  from players p
  cross join lateral jsonb_each_text(p.langame) l(club_id, guest_id)
  join lg_sessions s on s.club_id = l.club_id and s.guest_id = l.guest_id::bigint
  where p.id = p_player and s.stop_at is null and s.synced_at > now() - interval '10 minutes'
  limit 1
$$;

revoke execute on function link_players_langame()         from public, anon, authenticated;
revoke execute on function club_hours(date)                from public, anon, authenticated;
revoke execute on function player_month_hours(uuid, date)  from public, anon, authenticated;
revoke execute on function player_in_club(uuid)           from public, anon, authenticated;
