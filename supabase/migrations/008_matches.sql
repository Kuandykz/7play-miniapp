-- Вызовы: явка по Langame, автоподтверждение результата, лимит рейтинговых матчей.

alter table matches add column if not exists note text;          -- почему матч не засчитан и т.п.
alter table matches add column if not exists accepted_at timestamptz;
alter table matches add column if not exists room_by uuid references players(id);

-- Все игроки команды были в сессии Langame 7PLAY в окне [p_at − 3 ч, p_at]
create or replace function team_presence(p_team uuid, p_at timestamptz) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(bool_and(exists (
    select 1 from players p
    cross join lateral jsonb_each_text(p.langame) l(club_id, guest_id)
    join lg_sessions s on s.club_id = l.club_id and s.guest_id = l.guest_id::bigint
    where p.id = tm.player_id
      and coalesce(s.packet, 0) not in (-1, -2)
      and s.start_at <= p_at and coalesce(s.stop_at, now()) >= p_at - interval '3 hours'
  )), false)
  from team_members tm where tm.team_id = p_team and tm.accepted
$$;

-- Подтверждение матча: явка → рейтинг (не больше N рейтинговых матчей тех же соперников в день) → Elo.
create or replace function confirm_match(p_match uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  m matches%rowtype;
  lim int := coalesce((select value::int from settings where key = 'rated_vs_same_per_day'), 2);
  same int; ok boolean;
begin
  select * into m from matches where id = p_match for update;
  if m.status <> 'reported' then return m.status; end if;
  ok := team_presence(m.team_a, coalesce(m.reported_at, now())) and team_presence(m.team_b, coalesce(m.reported_at, now()));
  select count(*) into same from matches
   where id <> m.id and status = 'confirmed' and rated and presence_ok
     and ((team_a = m.team_a and team_b = m.team_b) or (team_a = m.team_b and team_b = m.team_a))
     and confirmed_at > date_trunc('day', now() at time zone interval '+05:00') at time zone interval '+05:00';
  update matches set status = 'confirmed', confirmed_at = now(), presence_ok = ok, presence_checked_at = now(),
    rated = ok and same < lim and m.rated,
    note = case when not ok then 'Не засчитан: кто-то из игроков не был в клубе 7PLAY'
                when same >= lim then 'Без рейтинга: лимит рейтинговых матчей с этим соперником на сегодня' end
  where id = m.id;
  if ok then perform apply_elo(m.id); end if;
  return case when ok then 'confirmed' else 'not_counted' end;
end $$;

-- Молчание 2 часа после результата = согласие (запускается pg_cron).
create or replace function auto_confirm_matches() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
  h int := coalesce((select value::int from settings where key = 'confirm_timeout_hours'), 2);
begin
  for r in select id from matches where status = 'reported' and reported_at < now() - make_interval(hours => h) loop
    perform confirm_match(r.id); n := n + 1;
  end loop;
  -- непринятые вызовы старше суток отменяются
  update matches set status = 'cancelled', note = 'Вызов не приняли за 24 часа'
   where status in ('open','pending') and kind = 'challenge' and created_at < now() - interval '24 hours';
  return n;
end $$;

-- apply_elo: при rated=false матч не меняет Elo, но считается в статистике; при неявке не вызывается.
revoke execute on function team_presence(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function confirm_match(uuid) from public, anon, authenticated;
revoke execute on function auto_confirm_matches() from public, anon, authenticated;
grant execute on function team_presence(uuid, timestamptz) to service_role;
grant execute on function confirm_match(uuid) to service_role;
grant execute on function auto_confirm_matches() to service_role;

select cron.schedule('auto-confirm-matches', '*/5 * * * *', $$ select public.auto_confirm_matches(); $$);
