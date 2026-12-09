-- 012: тестовый режим призов, «Топ месяца» (по клубу), рывок месяца, рейтинг Elo.

-- ---------- Тестовый режим ----------
-- true: призы фиксируются со статусом 'test', игроку уходит уведомление с пометкой «тест», промокоды не выдаются.
insert into settings(key, value) values ('test_mode', 'true') on conflict (key) do nothing;

alter table prizes drop constraint if exists prizes_status_check;
alter table prizes add constraint prizes_status_check check (status in ('pending','sent','failed','test'));

create or replace function prizes_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce((select value::boolean from settings where key = 'test_mode'), true) then
    new.status := 'test';
  end if;
  return new;
end $$;

create or replace function prizes_after_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text; what text;
begin
  what := case new.kind
    when 'cup' then 'кубок'
    when 'top_month' then 'Топ месяца'
    when 'rush_month' then 'рывок месяца'
    else 'задания недели' end;
  t := '🏆 Приз: ' || to_char(new.amount, 'FM999 999') || ' бонусов (' || what || ', клуб ' ||
       (select name from clubs where id = new.club_id) || ').';
  if new.status = 'test' then
    t := t || E'\n🧪 Тестовый режим: бонусы пока не начисляются.';
  else
    t := t || E'\nПромокод придёт отдельным сообщением.';
  end if;
  insert into outbox(tg_id, text, button, urgent)
    select p.tg_id, t, '{"text":"Открыть","startapp":"prizes"}'::jsonb, false from players p where p.id = new.player_id;
  return new;
end $$;

drop trigger if exists prizes_bi on prizes;
drop trigger if exists prizes_ai on prizes;
create trigger prizes_bi before insert on prizes for each row execute function prizes_before_insert();
create trigger prizes_ai after insert on prizes for each row execute function prizes_after_insert();

-- ---------- Топ месяца ----------
-- Часы игрока в конкретном клубе за месяц (только игроки Mini App с привязкой Langame).
create or replace function top_month(p_club text, p_month date default (now() at time zone interval '+05:00')::date)
returns table (player_id uuid, nick text, hours numeric, prev_hours numeric, rush numeric)
language sql stable security definer set search_path = public as $$
  with cur as (select guest_id, hours from club_hours(p_month) where club_id = p_club),
       prv as (select guest_id, hours from club_hours((date_trunc('month', p_month) - interval '1 month')::date) where club_id = p_club)
  select p.id, p.nick::text, coalesce(c.hours, 0), coalesce(v.hours, 0), coalesce(c.hours, 0) - coalesce(v.hours, 0)
  from players p
  join cur c on c.guest_id = (p.langame ->> p_club)::bigint
  left join prv v on v.guest_id = c.guest_id
  where p.langame ? p_club and not p.banned and c.hours > 0
  order by c.hours desc, p.created_at
$$;

-- Итоги месяца: места 1–3 и рывок (больше всех прибавил к прошлому месяцу, кроме призёров). Идемпотентно.
create or replace function top_month_award(p_month date) returns int
language plpgsql security definer set search_path = public as $$
declare
  m date := date_trunc('month', p_month)::date;
  pr jsonb := (select value from settings where key = 'top_month_prizes');
  c record; r record; i int; n int := 0; winners uuid[];
begin
  for c in select id, name from clubs loop
    if exists (select 1 from prizes where kind in ('top_month','rush_month') and club_id = c.id and month = m) then
      continue;
    end if;
    i := 0; winners := '{}';
    for r in select * from top_month(c.id, m) limit 3 loop
      i := i + 1;
      insert into prizes(kind, player_id, club_id, amount, month)
        values ('top_month', r.player_id, c.id, (pr -> 'places' ->> (i - 1))::int, m);
      winners := winners || r.player_id; n := n + 1;
    end loop;
    select * into r from top_month(c.id, m) t where t.player_id <> all(winners) and t.rush > 0
      order by t.rush desc limit 1;
    if found then
      insert into prizes(kind, player_id, club_id, amount, month) values ('rush_month', r.player_id, c.id, (pr ->> 'rush')::int, m);
      n := n + 1;
    end if;
    insert into feed(kind, payload) values ('top_month', jsonb_build_object('club', c.id, 'month', m,
      'top', (select jsonb_agg(jsonb_build_object('nick', t.nick, 'hours', t.hours)) from (select * from top_month(c.id, m) limit 3) t),
      'rush', (select jsonb_build_object('nick', x.nick, 'rush', x.rush) from top_month(c.id, m) x
               where x.player_id <> all(winners) and x.rush > 0 order by x.rush desc limit 1)));
  end loop;
  return n;
end $$;

-- 1-го числа в 12:00 по Кокшетау (07:00 UTC) — итоги прошлого месяца.
select cron.unschedule('top-month-award') where exists (select 1 from cron.job where jobname = 'top-month-award');
select cron.schedule('top-month-award', '0 7 1 * *',
  $$select top_month_award(((now() at time zone interval '+05:00') - interval '1 month')::date)$$);

-- ---------- Рейтинг Elo ----------
create or replace function leaderboard(p_format text, p_division text default null, p_limit int default 50)
returns table (place bigint, player_id uuid, nick text, club_id text, division text, elo int, games int, wins int)
language sql stable security definer set search_path = public as $$
  select row_number() over (order by r.elo desc, r.wins desc, p.created_at), p.id, p.nick::text, p.club_id, p.division,
         r.elo, r.games, r.wins
  from ratings r join players p on p.id = r.player_id
  where r.format = p_format and r.games > 0 and not p.banned and (p_division is null or p.division = p_division)
  order by r.elo desc, r.wins desc, p.created_at
  limit p_limit
$$;

revoke execute on function top_month(text, date), top_month_award(date), leaderboard(text, text, int),
  prizes_before_insert(), prizes_after_insert() from public, anon, authenticated;
grant execute on function top_month(text, date), top_month_award(date), leaderboard(text, text, int) to service_role;
