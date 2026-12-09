-- 7PLAY Mini App — схема базы, этап 1 (09.12.2026)
-- Доступ: браузер (anon) к таблицам НЕ ходит. Всё через Edge Function "api",
-- которая проверяет подпись Telegram initData и работает с service_role.
-- Поэтому RLS включён везде и политик для anon нет (запрещено всё).

create extension if not exists citext;

-- ---------- Справочники ----------
create table clubs (
  id    text primary key,            -- 'auel' | 'sul'
  name  text not null,
  booking_url text                   -- ссылка на онлайн-бронь Langame
);
insert into clubs (id, name) values
  ('auel', 'Ауельбекова 41а'),
  ('sul',  'Сулейменова 23/5');

create table settings (
  key   text primary key,
  value jsonb not null
);
insert into settings (key, value) values
  ('cup_prizes', '{"1v1":[10000,5000,2500],"2v2":[8000,4000,2000],"5v5":[5000,3000,1500]}'),
  ('cup_month_limit', '250000'),
  ('top_month_prizes', '{"places":[10000,7000,5000],"rush":7000}'),
  ('elo_k', '32'),
  ('confirm_timeout_hours', '2'),
  ('dispute_escalate_hours', '2'),
  ('no_show_minutes', '15'),
  ('rated_vs_same_per_day', '2'),
  ('cups_per_week_per_bucket', '2');

-- ---------- Игроки ----------
create table players (
  id            uuid primary key default gen_random_uuid(),
  tg_id         bigint unique not null,
  tg_username   text,
  nick          citext unique not null check (char_length(nick) between 3 and 16 and nick ~ '^[A-Za-zА-Яа-яЁё0-9_]+$'),
  club_id       text not null references clubs(id),
  phone         text unique,                 -- привязка к Langame (кнопка «Поделиться контактом»)
  langame       jsonb not null default '{}', -- {"auel": guest_id, "sul": guest_id}
  fastcup_url   text,
  steam_url     text,
  premier       int,                         -- рейтинг CS2 Premier, null = нет
  faceit_level  int check (faceit_level between 1 and 10),
  division      text not null default 'start' check (division in ('start','mid','pro')),
  notify_nonurgent boolean not null default true,
  no_shows_month int not null default 0,
  cup_ban_until date,
  banned        boolean not null default false,
  created_at    timestamptz not null default now()
);

-- Elo отдельно по форматам
create table ratings (
  player_id uuid references players(id) on delete cascade,
  format    text check (format in ('1v1','2v2','5v5')),
  elo       int not null default 1000,
  games     int not null default 0,
  wins      int not null default 0,
  streak    int not null default 0,          -- текущая серия побед
  best_streak int not null default 0,
  primary key (player_id, format)
);

-- ---------- Команды (1v1 — команда из одного игрока, так вся логика едина) ----------
create table teams (
  id         uuid primary key default gen_random_uuid(),
  format     text not null check (format in ('1v1','2v2','5v5')),
  name       text not null,
  captain_id uuid not null references players(id),
  solo       boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index teams_solo_one on teams(captain_id, format) where solo;

create table team_members (
  team_id   uuid references teams(id) on delete cascade,
  player_id uuid references players(id) on delete cascade,
  accepted  boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (team_id, player_id)
);

-- ---------- Кубки ----------
create table cups (
  id          uuid primary key default gen_random_uuid(),
  discipline  text not null default 'cs2',
  format      text not null check (format in ('1v1','2v2','5v5')),
  division    text not null check (division in ('start','mid','pro')),
  size        int  not null default 8,
  status      text not null default 'registering' check (status in ('registering','running','finished','cancelled')),
  prize_fund  int  not null default 0,       -- резерв при старте
  round       int  not null default 0,
  round_deadline timestamptz,
  created_at  timestamptz not null default now(),
  started_at  timestamptz,
  finished_at timestamptz
);

create table cup_entries (
  cup_id  uuid references cups(id) on delete cascade,
  team_id uuid references teams(id),
  seed    int,
  place   int,
  primary key (cup_id, team_id)
);

-- ---------- Матчи (вызовы и матчи кубков) ----------
create table matches (
  id           uuid primary key default gen_random_uuid(),
  discipline   text not null default 'cs2',
  format       text not null check (format in ('1v1','2v2','5v5')),
  kind         text not null check (kind in ('challenge','cup')),
  cup_id       uuid references cups(id),
  cup_round    int,                         -- 1 = четвертьфинал, 2 = полуфинал, 3 = финал, 4 = за 3-е место
  cup_slot     int,
  open_division text,                       -- открытый вызов: дивизион, видят свой и соседний
  team_a       uuid references teams(id),
  team_b       uuid references teams(id),   -- null у открытого вызова до принятия
  status       text not null default 'pending' check (status in
               ('open','pending','accepted','scheduled','reported','confirmed','disputed','forfeit','cancelled')),
  slots        timestamptz[],               -- кубок: 3 слота от капитана A
  scheduled_at timestamptz,                 -- null = «сейчас»
  club_a       text references clubs(id),
  club_b       text references clubs(id),
  presence_ok  boolean,                     -- все в сессии Langame в момент матча
  presence_checked_at timestamptz,
  fastcup_room_url  text,
  fastcup_match_url text,
  score_a      int,
  score_b      int,
  winner       uuid references teams(id),
  reported_by  uuid references players(id),
  reported_at  timestamptz,
  confirmed_at timestamptz,
  rated        boolean not null default true,
  created_by   uuid not null references players(id),
  created_at   timestamptz not null default now()
);
create index matches_status on matches(status);
create index matches_cup on matches(cup_id);

create table match_messages (
  id         bigint generated always as identity primary key,
  match_id   uuid not null references matches(id) on delete cascade,
  player_id  uuid references players(id),   -- null = системное сообщение
  body       text not null check (char_length(body) <= 1000),
  created_at timestamptz not null default now()
);
create index match_messages_match on match_messages(match_id, id);

create table elo_history (
  id        bigint generated always as identity primary key,
  match_id  uuid not null references matches(id),
  player_id uuid not null references players(id),
  format    text not null,
  before    int not null,
  after     int not null,
  created_at timestamptz not null default now()
);

-- ---------- Споры ----------
create table disputes (
  id          bigint generated always as identity primary key,
  match_id    uuid not null references matches(id),
  opened_by   uuid not null references players(id),
  reason      text,
  level       text not null default 'admin' check (level in ('admin','dayana')),
  resolution  text check (resolution in ('win_a','win_b','replay')),
  resolved_by text,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);

-- ---------- Часы и призы ----------
create table monthly_hours (
  player_id uuid references players(id) on delete cascade,
  club_id   text references clubs(id),
  month     date,                           -- первое число месяца
  hours     numeric(8,2) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (player_id, club_id, month)
);

-- Пул промокодов (создаются заранее в Langame, как в кейсах). Только сервер.
create table promo_pool (
  code      text primary key,
  nominal   int  not null,
  club_id   text not null references clubs(id),
  used_by   uuid references players(id),
  used_at   timestamptz
);

create table prizes (
  id         bigint generated always as identity primary key,
  kind       text not null check (kind in ('cup','top_month','rush_month','weekly_tasks')),
  player_id  uuid not null references players(id),
  club_id    text not null references clubs(id),
  amount     int  not null,
  code       text references promo_pool(code),
  ref_id     uuid,                          -- cup_id
  month      date not null default date_trunc('month', now())::date,
  status     text not null default 'pending' check (status in ('pending','sent','failed')),
  created_at timestamptz not null default now()
);

-- ---------- Уведомления (очередь для бота) ----------
create table outbox (
  id         bigint generated always as identity primary key,
  tg_id      bigint not null,
  text       text not null,
  button     jsonb,                         -- {"text":"Открыть","startapp":"match_<id>"}
  urgent     boolean not null default true,
  send_after timestamptz not null default now(),
  sent_at    timestamptz,
  error      text
);
create index outbox_pending on outbox(send_after) where sent_at is null;

create table feed (
  id         bigint generated always as identity primary key,
  kind       text not null,
  payload    jsonb not null,
  created_at timestamptz not null default now()
);

-- ---------- Elo ----------
-- Применяется после подтверждения матча. Команда = средний Elo участников,
-- каждый игрок получает одинаковое изменение.
create or replace function apply_elo(p_match uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  m matches%rowtype;
  k int := (select value::int from settings where key = 'elo_k');
  ra numeric; rb numeric; ea numeric; sa numeric; d int;
  pl record;
begin
  select * into m from matches where id = p_match for update;
  if m.status <> 'confirmed' or m.winner is null then
    raise exception 'match % not confirmed', p_match;
  end if;
  if exists (select 1 from elo_history where match_id = p_match) then return; end if;

  -- у каждого участника должна быть строка рейтинга
  insert into ratings(player_id, format)
    select tm.player_id, m.format from team_members tm
    where tm.team_id in (m.team_a, m.team_b) and tm.accepted
  on conflict do nothing;

  select avg(r.elo) into ra from ratings r join team_members tm on tm.player_id = r.player_id
    where tm.team_id = m.team_a and tm.accepted and r.format = m.format;
  select avg(r.elo) into rb from ratings r join team_members tm on tm.player_id = r.player_id
    where tm.team_id = m.team_b and tm.accepted and r.format = m.format;

  ea := 1 / (1 + power(10, (rb - ra) / 400));
  sa := case when m.winner = m.team_a then 1 else 0 end;
  d  := case when m.rated then round(k * (sa - ea)) else 0 end;

  for pl in
    select tm.player_id, (tm.team_id = m.team_a) as is_a, (tm.team_id = m.winner) as won
    from team_members tm where tm.team_id in (m.team_a, m.team_b) and tm.accepted
  loop
    insert into elo_history(match_id, player_id, format, before, after)
      select p_match, pl.player_id, m.format, r.elo, r.elo + case when pl.is_a then d else -d end
      from ratings r where r.player_id = pl.player_id and r.format = m.format;

    update ratings set
      elo   = elo + case when pl.is_a then d else -d end,
      games = games + 1,
      wins  = wins + case when pl.won then 1 else 0 end,
      streak = case when pl.won then streak + 1 else 0 end,
      best_streak = greatest(best_streak, case when pl.won then streak + 1 else 0 end)
    where player_id = pl.player_id and format = m.format;
  end loop;
end $$;

-- ---------- Лимит призов кубков ----------
-- Резервирует фонд кубка при старте; false = лимит месяца исчерпан.
create or replace function reserve_cup_fund(p_cup uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  c cups%rowtype;
  per int[]; players_per_team int; fund int; used int;
  lim int := (select value::int from settings where key = 'cup_month_limit');
begin
  select * into c from cups where id = p_cup for update;
  select array(select jsonb_array_elements_text(value -> c.format)::int)
    into per from settings where key = 'cup_prizes';
  players_per_team := case c.format when '1v1' then 1 when '2v2' then 2 else 5 end;
  fund := (per[1] + per[2] + per[3]) * players_per_team;

  perform pg_advisory_xact_lock(250000);
  select coalesce(sum(prize_fund), 0) into used from cups
    where status in ('running','finished')
      and date_trunc('month', started_at) = date_trunc('month', now());
  if used + fund > lim then return false; end if;

  update cups set prize_fund = fund, status = 'running', started_at = now(), round = 1
    where id = p_cup;
  return true;
end $$;

-- ---------- Безопасность ----------
-- RLS на всех таблицах, политик нет: anon/authenticated не видят ничего.
alter table clubs          enable row level security;
alter table settings       enable row level security;
alter table players        enable row level security;
alter table ratings        enable row level security;
alter table teams          enable row level security;
alter table team_members   enable row level security;
alter table cups           enable row level security;
alter table cup_entries    enable row level security;
alter table matches        enable row level security;
alter table match_messages enable row level security;
alter table elo_history    enable row level security;
alter table disputes       enable row level security;
alter table monthly_hours  enable row level security;
alter table promo_pool     enable row level security;
alter table prizes         enable row level security;
alter table outbox         enable row level security;
alter table feed           enable row level security;

revoke execute on function apply_elo(uuid)        from public, anon, authenticated;
revoke execute on function reserve_cup_fund(uuid) from public, anon, authenticated;
