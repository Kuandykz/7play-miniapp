-- 014: Решение споров. Админ клуба (по коду персонала) решает: победа А / победа Б / переиграть.
-- Не решено за dispute_escalate_hours (2 ч) → спор переходит управляющей (level = 'dayana').

create or replace function resolve_dispute(p_dispute bigint, p_res text, p_by uuid) returns text
language plpgsql security definer set search_path = public as $$
declare d disputes%rowtype; m matches%rowtype; w uuid; res text;
begin
  if p_res not in ('win_a','win_b','replay') then raise exception 'bad resolution'; end if;
  select * into d from disputes where id = p_dispute for update;
  if not found or d.resolved_at is not null then return 'already'; end if;
  select * into m from matches where id = d.match_id for update;
  update disputes set resolution = p_res, resolved_by = p_by, resolved_at = now() where id = d.id;
  if m.status <> 'disputed' then return 'match_state'; end if;

  if p_res = 'replay' then
    update matches set status = 'accepted', score_a = null, score_b = null, winner = null,
      fastcup_match_url = null, reported_by = null, reported_at = null,
      note = 'Спор: администратор назначил переигровку'
    where id = m.id;
    insert into match_messages(match_id, player_id, body)
      values (m.id, null, 'Решение по спору: переиграть. Договоритесь о времени, капитан сообщит новый результат.');
    return 'replay';
  end if;

  w := case when p_res = 'win_a' then m.team_a else m.team_b end;
  -- счёт приводим в соответствие с решением (победитель — с бо́льшим счётом)
  update matches set winner = w, status = 'reported',
    score_a = case when (p_res = 'win_a') = (coalesce(score_a,1) > coalesce(score_b,0)) then score_a else score_b end,
    score_b = case when (p_res = 'win_a') = (coalesce(score_a,1) > coalesce(score_b,0)) then score_b else score_a end,
    reported_at = coalesce(reported_at, now())
  where id = m.id;
  res := confirm_match(m.id);
  insert into match_messages(match_id, player_id, body)
    values (m.id, null, 'Решение по спору: победа ' || (select name from teams where id = w) || '.');
  return res;
end $$;

-- Эскалация: не решено админом за N часов → управляющей.
create or replace function escalate_disputes() returns int
language plpgsql security definer set search_path = public as $$
declare n int; h int := coalesce((select value::int from settings where key = 'dispute_escalate_hours'), 2);
begin
  with up as (
    update disputes set level = 'dayana'
    where resolved_at is null and level = 'admin' and created_at < now() - make_interval(hours => h)
    returning id, match_id
  )
  insert into outbox(tg_id, text, button, urgent)
    select p.tg_id,
      '⚖️ Спор не решён админом за ' || h || ' ч — нужно твоё решение: ' ||
      (select ta.name || ' vs ' || tb.name from matches mm join teams ta on ta.id = mm.team_a join teams tb on tb.id = mm.team_b where mm.id = up.match_id),
      jsonb_build_object('text', 'Решить спор', 'startapp', 'dispute_' || up.id), true
    from up cross join staff s join players p on p.id = s.player_id
    where s.role = 'manager';
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function resolve_dispute(bigint, text, uuid), escalate_disputes() from public, anon, authenticated;
grant execute on function resolve_dispute(bigint, text, uuid), escalate_disputes() to service_role;

select cron.unschedule('disputes-escalate') where exists (select 1 from cron.job where jobname = 'disputes-escalate');
select cron.schedule('disputes-escalate', '*/5 * * * *', $$select escalate_disputes()$$);
