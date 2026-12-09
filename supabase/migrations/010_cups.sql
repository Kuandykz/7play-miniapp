-- Кубки на вылет (сетка 8): запись → автостарт → слоты → явка/техпоражение → сетка → призы.
-- Раунды: 1 — четвертьфинал, 2 — полуфинал, 3 — финал, 4 — матч за 3-е место. Окно раунда — 3 дня.

alter table cups add column if not exists note text;
alter table matches add column if not exists slots_by uuid references players(id);
alter table matches add column if not exists deadline timestamptz;

-- Явка с настраиваемым окном: игрок был в сессии в [p_at − p_back, p_at]
create or replace function team_presence(p_team uuid, p_at timestamptz, p_back interval) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(bool_and(exists (
    select 1 from players p
    cross join lateral jsonb_each_text(p.langame) l(club_id, guest_id)
    join lg_sessions s on s.club_id = l.club_id and s.guest_id = l.guest_id::bigint
    where p.id = tm.player_id
      and coalesce(s.packet, 0) not in (-1, -2)
      and s.start_at <= p_at and coalesce(s.stop_at, now()) >= p_at - p_back
  )), false)
  from team_members tm where tm.team_id = p_team and tm.accepted
$$;
revoke execute on function team_presence(uuid, timestamptz, interval) from public, anon, authenticated;

-- Сюда кубковый матч уходит, если команда не явилась / не уложилась в окно раунда
create or replace function cup_forfeit(p_match uuid, p_loser uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare m matches%rowtype;
begin
  select * into m from matches where id = p_match for update;
  if m.status in ('confirmed','forfeit','cancelled') then return; end if;
  update matches set status = 'forfeit', winner = case when p_loser = team_a then team_b else team_a end,
    note = p_reason, confirmed_at = now(), rated = false where id = p_match;
  insert into match_messages(match_id, player_id, body) values (p_match, null, 'Техническое поражение: ' || p_reason);
  perform cup_advance(m.cup_id);
end $$;

-- Неявки: +1 игрокам команды; 3 за месяц → запрет на кубки до конца месяца
create or replace function cup_no_show(p_team uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update players p set no_shows_month = no_shows_month + 1,
    cup_ban_until = case when no_shows_month + 1 >= 3
      then (date_trunc('month', now() at time zone interval '+05:00') + interval '1 month - 1 day')::date else cup_ban_until end
  from team_members tm where tm.team_id = p_team and tm.accepted and tm.player_id = p.id;
end $$;

-- Создать матч сетки
create or replace function cup_make_match(c cups, rnd int, slot int, ta uuid, tb uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare id uuid; cap uuid;
begin
  select captain_id into cap from teams where teams.id = ta;
  insert into matches(format, kind, cup_id, cup_round, cup_slot, team_a, team_b, status, created_by, deadline)
  values (c.format, 'cup', c.id, rnd, slot, ta, tb, 'pending', cap, now() + interval '3 days')
  returning matches.id into id;
  insert into match_messages(match_id, player_id, body) values (id, null,
    'Матч кубка. Капитан ' || (select name from teams where teams.id = ta) || ': предложи 3 слота, соперник выберет один. На раунд — 3 дня.');
  return id;
end $$;

-- Старт кубка, когда набралось 8: резерв фонда, жеребьёвка, 4 четвертьфинала
create or replace function cup_try_start(p_cup uuid) returns text
language plpgsql security definer set search_path = public as $$
declare c cups%rowtype; n int; t uuid[];
begin
  select * into c from cups where id = p_cup for update;
  if c.status <> 'registering' then return c.status; end if;
  select count(*) into n from cup_entries where cup_id = c.id;
  if n < c.size then return 'waiting'; end if;
  if not reserve_cup_fund(c.id) then
    update cups set note = 'Лимит призов на этот месяц исчерпан — кубок стартует 1-го числа' where id = c.id;
    return 'limit';
  end if;
  select array_agg(team_id order by random()) into t from cup_entries where cup_id = c.id;
  for i in 1..array_length(t, 1) loop update cup_entries set seed = i where cup_id = c.id and team_id = t[i]; end loop;
  select * into c from cups where id = p_cup;
  update cups set round_deadline = now() + interval '3 days', note = null where id = c.id;
  perform cup_make_match(c, 1, 1, t[1], t[8]);
  perform cup_make_match(c, 1, 2, t[4], t[5]);
  perform cup_make_match(c, 1, 3, t[3], t[6]);
  perform cup_make_match(c, 1, 4, t[2], t[7]);
  insert into feed(kind, payload) values ('cup_start', jsonb_build_object('cup_id', c.id, 'format', c.format, 'division', c.division));
  return 'started';
end $$;

-- Продвижение по сетке после каждого завершённого матча
create or replace function cup_advance(p_cup uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c cups%rowtype; r int; open_cnt int; w uuid[]; l uuid[]; fin matches%rowtype; thr matches%rowtype;
  per int[]; mult int;
begin
  select * into c from cups where id = p_cup for update;
  if c.status <> 'running' then return; end if;
  select count(*) into open_cnt from matches where cup_id = c.id and cup_round = c.round and status not in ('confirmed','forfeit');
  if c.round = 3 then
    select count(*) into open_cnt from matches where cup_id = c.id and cup_round in (3,4) and status not in ('confirmed','forfeit');
  end if;
  if open_cnt > 0 then return; end if;

  select array_agg(winner order by cup_slot), array_agg(case when winner = team_a then team_b else team_a end order by cup_slot)
    into w, l from matches where cup_id = c.id and cup_round = c.round;

  if c.round = 1 then
    update cups set round = 2, round_deadline = now() + interval '3 days' where id = c.id;
    perform cup_make_match(c, 2, 1, w[1], w[2]);
    perform cup_make_match(c, 2, 2, w[3], w[4]);
  elsif c.round = 2 then
    update cups set round = 3, round_deadline = now() + interval '3 days' where id = c.id;
    perform cup_make_match(c, 3, 1, w[1], w[2]);
    perform cup_make_match(c, 4, 1, l[1], l[2]);
  else
    select * into fin from matches where cup_id = c.id and cup_round = 3;
    select * into thr from matches where cup_id = c.id and cup_round = 4;
    update cup_entries set place = 1 where cup_id = c.id and team_id = fin.winner;
    update cup_entries set place = 2 where cup_id = c.id and team_id = case when fin.winner = fin.team_a then fin.team_b else fin.team_a end;
    update cup_entries set place = 3 where cup_id = c.id and team_id = thr.winner;
    update cup_entries set place = 4 where cup_id = c.id and team_id = case when thr.winner = thr.team_a then thr.team_b else thr.team_a end;
    update cups set status = 'finished', finished_at = now() where id = c.id;
    -- призы: каждому игроку команды, клуб — клуб игрока
    select array(select jsonb_array_elements_text(value -> c.format)::int) into per from settings where key = 'cup_prizes';
    insert into prizes(kind, player_id, club_id, amount, ref_id)
      select 'cup', tm.player_id, p.club_id, per[e.place], c.id
      from cup_entries e join team_members tm on tm.team_id = e.team_id and tm.accepted join players p on p.id = tm.player_id
      where e.cup_id = c.id and e.place between 1 and 3;
    -- победитель Старт/Средний поднимается на дивизион выше
    update players p set division = case p.division when 'start' then 'mid' when 'mid' then 'pro' else p.division end
      from team_members tm where tm.team_id = fin.winner and tm.accepted and tm.player_id = p.id and c.division in ('start','mid')
        and p.division = c.division;
    insert into feed(kind, payload) values ('cup_finish', jsonb_build_object('cup_id', c.id, 'format', c.format, 'division', c.division,
      'winner', (select name from teams where id = fin.winner)));
  end if;
end $$;

-- Подтверждение матча: для кубка неявка одной стороны = её поражение
create or replace function confirm_match(p_match uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  m matches%rowtype;
  lim int := coalesce((select value::int from settings where key = 'rated_vs_same_per_day'), 2);
  same int; ok boolean; pa boolean; pb boolean;
begin
  select * into m from matches where id = p_match for update;
  if m.status <> 'reported' then return m.status; end if;
  pa := team_presence(m.team_a, coalesce(m.reported_at, now()));
  pb := team_presence(m.team_b, coalesce(m.reported_at, now()));
  ok := pa and pb;
  if m.kind = 'cup' and not ok then
    if pa <> pb then
      perform cup_forfeit(m.id, case when pa then m.team_b else m.team_a end, 'команда играла не из клуба 7PLAY');
      return 'forfeit';
    end if;
    -- обе не из клуба: результат остаётся, без рейтинга, с пометкой для админа
  end if;
  select count(*) into same from matches
   where id <> m.id and status = 'confirmed' and rated and presence_ok
     and ((team_a = m.team_a and team_b = m.team_b) or (team_a = m.team_b and team_b = m.team_a))
     and confirmed_at > date_trunc('day', now() at time zone interval '+05:00') at time zone interval '+05:00';
  update matches set status = 'confirmed', confirmed_at = now(), presence_ok = ok, presence_checked_at = now(),
    rated = ok and same < lim and m.rated,
    note = case when not ok and m.kind = 'cup' then 'Обе команды играли не из клуба — проверит администратор'
                when not ok then 'Не засчитан: кто-то из игроков не был в клубе 7PLAY'
                when same >= lim then 'Без рейтинга: лимит рейтинговых матчей с этим соперником на сегодня' end
  where id = m.id;
  if ok then perform apply_elo(m.id); end if;
  if m.kind = 'cup' then perform cup_advance(m.cup_id); end if;
  return case when ok or m.kind = 'cup' then 'confirmed' else 'not_counted' end;
end $$;

-- Всегда держим открытую запись: 1v1 и 2v2 × Старт/Средний/Про, не больше 2 кубков на «корзину» в неделю
create or replace function cups_ensure() returns void
language plpgsql security definer set search_path = public as $$
declare f text; d text; per_week int := coalesce((select value::int from settings where key = 'cups_per_week_per_bucket'), 2);
  wk timestamptz := date_trunc('week', now() at time zone interval '+05:00') at time zone interval '+05:00';
begin
  foreach f in array array['1v1','2v2'] loop
    foreach d in array array['start','mid','pro'] loop
      if not exists (select 1 from cups where format = f and division = d and status = 'registering')
         and (select count(*) from cups where format = f and division = d and created_at >= wk) < per_week then
        insert into cups(format, division) values (f, d);
      end if;
    end loop;
  end loop;
end $$;

-- Таймеры кубков (pg_cron каждые 5 минут)
create or replace function cups_tick() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; pa boolean; pb boolean; noshow int := coalesce((select value::int from settings where key = 'no_show_minutes'), 15);
begin
  -- 1) окно раунда вышло: кто не сделал свой шаг — тот проиграл
  for r in select * from matches where kind = 'cup' and status = 'pending' and deadline < now() loop
    if r.slots is null then perform cup_forfeit(r.id, r.team_a, 'капитан не предложил слоты за 3 дня');
    else perform cup_forfeit(r.id, r.team_b, 'соперник не выбрал слот за 3 дня'); end if;
    n := n + 1;
  end loop;
  -- 2) явка: через 15 минут после начала проверяем сессии Langame
  for r in select * from matches where kind = 'cup' and status = 'accepted' and scheduled_at + make_interval(mins => noshow) < now()
           and presence_checked_at is null loop
    -- в клубе в момент «начало + 15 мин» или в последние 45 минут до него
    pa := team_presence(r.team_a, r.scheduled_at + make_interval(mins => noshow), interval '45 minutes');
    pb := team_presence(r.team_b, r.scheduled_at + make_interval(mins => noshow), interval '45 minutes');
    update matches set presence_checked_at = now(), presence_ok = (pa and pb) where id = r.id;
    if pa and not pb then perform cup_no_show(r.team_b); perform cup_forfeit(r.id, r.team_b, 'неявка (нет сессии в клубе через 15 минут)');
    elsif pb and not pa then perform cup_no_show(r.team_a); perform cup_forfeit(r.id, r.team_a, 'неявка (нет сессии в клубе через 15 минут)');
    elsif not pa and not pb then
      perform cup_no_show(r.team_a); perform cup_no_show(r.team_b);
      -- обе не пришли: проходит команда с лучшим посевом
      perform cup_forfeit(r.id, (select case when ea.seed <= eb.seed then r.team_b else r.team_a end
        from cup_entries ea, cup_entries eb where ea.cup_id = r.cup_id and ea.team_id = r.team_a and eb.cup_id = r.cup_id and eb.team_id = r.team_b),
        'неявка обеих команд — проходит команда с лучшим посевом');
    end if;
    n := n + 1;
  end loop;
  -- 3) кубки, ждущие лимита, пробуем стартовать (с 1-го числа лимит обнуляется)
  for r in select id from cups where status = 'registering' and note is not null loop perform cup_try_start(r.id); end loop;
  -- 4) неявки обнуляются с 1-го числа
  update players set no_shows_month = 0 where no_shows_month > 0
    and extract(day from now() at time zone interval '+05:00') = 1 and extract(hour from now() at time zone interval '+05:00') = 0;
  perform cups_ensure();
  return n;
end $$;

revoke execute on function cup_forfeit(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function cup_no_show(uuid) from public, anon, authenticated;
revoke execute on function cup_make_match(cups, int, int, uuid, uuid) from public, anon, authenticated;
revoke execute on function cup_try_start(uuid) from public, anon, authenticated;
revoke execute on function cup_advance(uuid) from public, anon, authenticated;
revoke execute on function cups_ensure() from public, anon, authenticated;
revoke execute on function cups_tick() from public, anon, authenticated;
grant execute on function cup_try_start(uuid), cup_forfeit(uuid, uuid, text), cups_ensure(), cups_tick(), confirm_match(uuid) to service_role;

select cups_ensure();
select cron.schedule('cups-tick', '*/5 * * * *', $$ select public.cups_tick(); $$);
