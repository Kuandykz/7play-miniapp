-- Кейсы 7PLAY в Supabase (перенос с Apps Script). Применено через коннектор 11.12.2026.
create table if not exists cases_pool (
  code       text primary key,
  status     text not null default 'free' check (status in ('free','issued')),
  phone      text,
  prize      int,
  kind       text,
  issued_at  timestamptz,
  nominal    text not null,          -- b50 / m650 / j20000 …
  club_id    text not null references clubs(id)
);
create index if not exists cases_pool_free on cases_pool(club_id, nominal) where status = 'free';

create table if not exists cases_log (
  id       bigint generated always as identity primary key,
  at       timestamptz not null default now(),
  club_id  text not null,
  phone    text not null,
  kind     text not null,            -- Колесо / Колесо (TG) / Новичок / Утро / Магазин / Джекпот
  prize    int not null,
  code     text,
  mode     text,                     -- '' боевой, 'тест'
  money    boolean not null default false,
  src      text not null default 'supabase'   -- 'sheet' — перенесено из Apps Script
);
create index if not exists cases_log_phone on cases_log(phone, at desc);
create index if not exists cases_log_club_at on cases_log(club_id, at desc);

-- Бонус-вращения (подписка на бота, оценка визита): одно «доступно» за раз.
create table if not exists cases_bonus (
  phone   text primary key,
  status  text not null check (status in ('доступно','использовано')),
  chat_id bigint,
  updated_at timestamptz not null default now()
);

-- Пополнения (Langame /balances/list) и заказы с ПК (/products/expense) — для условий кейсов.
create table if not exists lg_topups (
  club_id text not null, key text not null, phone text, amount numeric, at date,
  primary key (club_id, key)
);
create index if not exists lg_topups_phone on lg_topups(phone, at);
create table if not exists lg_orders_day (
  club_id text not null, day date not null, guest_id bigint not null, total numeric not null,
  primary key (club_id, day, guest_id)
);

create table if not exists cases_jackpot (
  id bigint generated always as identity primary key,
  month date not null, club_id text not null, phone text, code text, tickets int, drawn_at timestamptz default now(),
  unique (month, club_id)
);

alter table cases_pool enable row level security;
alter table cases_log enable row level security;
alter table cases_bonus enable row level security;
alter table lg_topups enable row level security;
alter table lg_orders_day enable row level security;
alter table cases_jackpot enable row level security;
grant all on cases_pool, cases_log, cases_bonus, lg_topups, lg_orders_day, cases_jackpot to service_role;

insert into settings(key, value) values ('cases_cfg', '{
  "test": false,
  "names": {"m650": "Сникерс", "m950": "Gorilla"},
  "wheel": ["b50","b100","m650","b200","b15000","b50","b500","m950","b100","b1000","b5000","b2000"],
  "wheelW": {"b50":49,"b100":25,"b200":12,"m650":4,"m950":3,"b500":4,"b1000":1.8,"b2000":0.8,"b5000":0.3,"b15000":0.1},
  "nbW": [{"b50":45,"b100":30,"b200":15,"b300":7,"b500":2.5,"b1000":0.5},
          {"b100":35,"b200":30,"b300":18,"b500":10,"b1000":5,"b3000":1.5,"b5000":0.5},
          {"b300":35,"b500":30,"b1000":20,"b2000":10,"b5000":4,"b10000":1}],
  "amW": {"b50":50,"b100":30,"b200":12,"b500":6,"b1000":1.8,"b3000":0.2},
  "shopW": {"b50":35,"b100":35,"b200":17,"b500":10,"b1000":2.7,"b5000":0.3},
  "morning": [8, 15], "shopMin": 1400, "nbCount": 8, "nbDays": 30, "topup": 5000, "topupDays": 3,
  "sessMin": 60, "dayLimit": 7000, "bigFrom": 5000, "bigDays": 7, "jackpot": 20000
}'::jsonb) on conflict (key) do nothing;

-- Секрет обмена с Apps Script (заголовок x-sync-secret) — генерируется в БД, в чат не попадает.
insert into settings(key, value) values ('cases_sync_secret', to_jsonb(encode(gen_random_bytes(24), 'hex'))) on conflict (key) do nothing;

-- Выдать код из пула и записать открытие — атомарно, с повторной проверкой права (блокировка по телефону).
-- p_limit для колеса = topupDays*100 + заработанные вращения.
create or replace function cases_issue(p_phone text, p_club text, p_kind text, p_nominal text, p_prize int, p_money boolean,
                                       p_limit int, p_mode text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare d0 timestamptz := date_trunc('day', now() at time zone interval '+05:00') at time zone interval '+05:00';
        used int; c text;
begin
  perform pg_advisory_xact_lock(hashtext('cases_' || p_phone));
  if p_kind = 'Колесо' then
    select count(*) into used from cases_log where phone = p_phone and club_id = p_club and kind = 'Колесо'
      and at >= d0 - make_interval(days => p_limit / 100 - 1) and mode <> 'тест';
    if used >= p_limit % 100 then return jsonb_build_object('err', 'Вращений не осталось — пополни от 5 000 ₸'); end if;
  elsif p_kind = 'Новичок' then
    if exists (select 1 from cases_log where phone = p_phone and kind = 'Новичок' and at >= d0) then
      return jsonb_build_object('err', 'Сегодня кейс уже открыт · следующий — в следующий визит'); end if;
  elsif p_kind in ('Утро','Магазин') then
    if exists (select 1 from cases_log where phone = p_phone and kind in ('Утро','Магазин') and at >= d0) then
      return jsonb_build_object('err', 'Сегодня кейс уже открыт · следующий — завтра'); end if;
  elsif p_kind = 'Колесо (TG)' then
    update cases_bonus set status = 'использовано', updated_at = now() where phone = p_phone and status = 'доступно';
    if not found then return jsonb_build_object('err', 'Бонусное вращение уже использовано'); end if;
  end if;
  select code into c from cases_pool where status = 'free' and club_id = p_club and nominal = p_nominal
    order by code limit 1 for update skip locked;
  if c is null then return jsonb_build_object('err', 'Этот приз временно закончился — мы уже пополняем. Попробуй через час: вращение и кейс сохранены.', 'empty', p_nominal); end if;
  update cases_pool set status = 'issued', phone = p_phone, prize = p_prize, kind = p_kind, issued_at = now() where code = c;
  insert into cases_log(club_id, phone, kind, prize, code, mode, money) values (p_club, p_phone, p_kind, p_prize, c, p_mode, p_money);
  return jsonb_build_object('ok', true, 'code', c);
end $$;
revoke execute on function cases_issue(text, text, text, text, int, boolean, int, text) from public, anon, authenticated;
grant execute on function cases_issue(text, text, text, text, int, boolean, int, text) to service_role;
