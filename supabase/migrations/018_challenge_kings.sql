-- 018: «Король вызовов месяца» — призы за победы в вызовах (решение Куандыка 12.12.2026).
-- Считаются: вызовы (не кубки), подтверждённые, все в клубе (presence_ok), рейтинговые.
-- Против одного соперника в зачёт идёт не больше 1 матча в день. В призы — от min_wins побед.
-- Общий зачёт по двум клубам, 1v1 и 2v2 отдельно; в 2v2 приз получает каждый игрок команды.

insert into settings(key, value) values ('challenge_month_prizes', '{"places":[3000,2000,1000],"min_wins":3}')
on conflict (key) do nothing;

alter table prizes drop constraint if exists prizes_kind_check;
alter table prizes add constraint prizes_kind_check check (kind in ('cup','top_month','rush_month','weekly_tasks','challenge_month'));

create or replace function challenge_kings(p_format text, p_month date default (now() at time zone interval '+05:00')::date)
returns table (place bigint, team_id uuid, name text, wins int, games int)
language sql stable security definer set search_path = public as $$
  with m as (
    select team_a, team_b, winner, (confirmed_at at time zone interval '+05:00')::date as day
    from matches
    where kind = 'challenge' and format = p_format and status = 'confirmed'
      and coalesce(presence_ok, false) and rated and winner is not null and team_b is not null
      and (confirmed_at at time zone interval '+05:00')::date >= date_trunc('month', p_month)::date
      and (confirmed_at at time zone interval '+05:00')::date < (date_trunc('month', p_month) + interval '1 month')::date
  ), sides as (
    select team_a as team, team_b as opp, day, winner = team_a as won from m
    union all
    select team_b, team_a, day, winner = team_b from m
  ), per_day as (            -- один соперник в день = максимум одна игра и одна победа
    select team, opp, day, bool_or(won) as won from sides group by 1, 2, 3
  ), agg as (
    select team, count(*) filter (where won)::int as wins, count(*)::int as games from per_day group by team
  )
  select row_number() over (order by a.wins desc, a.games asc, t.created_at), t.id, t.name::text, a.wins, a.games
  from agg a join teams t on t.id = a.team
  where a.wins > 0
    and not exists (select 1 from team_members tm join players p on p.id = tm.player_id
                    where tm.team_id = t.id and tm.accepted and p.banned)
  order by a.wins desc, a.games asc, t.created_at
$$;

create or replace function challenge_kings_award(p_month date) returns int
language plpgsql security definer set search_path = public as $$
declare
  mo date := date_trunc('month', p_month)::date;
  pr jsonb := (select value from settings where key = 'challenge_month_prizes');
  minw int := coalesce((pr ->> 'min_wins')::int, 3);
  f text; r record; pl record; n int := 0;
begin
  if exists (select 1 from prizes where kind = 'challenge_month' and month = mo) then return 0; end if;
  foreach f in array array['1v1','2v2'] loop
    for r in select * from challenge_kings(f, mo) k where k.wins >= minw order by k.place limit 3 loop
      for pl in select p.id, p.club_id from team_members tm join players p on p.id = tm.player_id
                where tm.team_id = r.team_id and tm.accepted loop
        insert into prizes(kind, player_id, club_id, amount, month, ref_id)
          values ('challenge_month', pl.id, pl.club_id, (pr -> 'places' ->> (r.place::int - 1))::int, mo, r.team_id);
        n := n + 1;
      end loop;
    end loop;
    insert into feed(kind, payload) values ('challenge_month', jsonb_build_object('format', f, 'month', mo,
      'top', (select jsonb_agg(jsonb_build_object('name', k.name, 'wins', k.wins))
              from (select * from challenge_kings(f, mo) x where x.wins >= minw order by x.place limit 3) k)));
  end loop;
  return n;
end $$;

-- Текст уведомления о призе: добавлен «Король вызовов»
create or replace function prizes_after_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare t text; what text;
begin
  what := case new.kind
    when 'cup' then 'кубок'
    when 'top_month' then 'Топ месяца'
    when 'rush_month' then 'рывок месяца'
    when 'challenge_month' then '👑 Король вызовов месяца'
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

-- 1-го числа в 12:05 по Кокшетау — итоги прошлого месяца
select cron.unschedule('challenge-kings-award') where exists (select 1 from cron.job where jobname = 'challenge-kings-award');
select cron.schedule('challenge-kings-award', '5 7 1 * *',
  $$select challenge_kings_award(((now() at time zone interval '+05:00') - interval '1 month')::date)$$);

revoke execute on function challenge_kings(text, date), challenge_kings_award(date) from public, anon, authenticated;
grant execute on function challenge_kings(text, date), challenge_kings_award(date) to service_role;
