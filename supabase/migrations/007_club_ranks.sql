-- Уровни кэшбэка — как в Langame «Настройка групп гостей» (одинаковы в 1346 и 1581, сверено 09.12.2026)
insert into settings (key, value) values ('club_ranks', '[
 {"name":"Bronze","hours":6,"cashback":3},{"name":"Silver","hours":12,"cashback":5},{"name":"Gold","hours":25,"cashback":7},
 {"name":"Platinum","hours":40,"cashback":10},{"name":"Diamond","hours":60,"cashback":12},{"name":"Master","hours":90,"cashback":15},
 {"name":"Legend","hours":130,"cashback":20}]'::jsonb) on conflict (key) do update set value = excluded.value;
create or replace function player_club_hours(p_player uuid, p_month date default (now() at time zone interval '+05:00')::date)
returns table (club_id text, hours numeric) language sql stable security definer set search_path = public as $$
  select l.club_id, coalesce(h.hours, 0) from players p
  cross join lateral jsonb_each_text(p.langame) l(club_id, guest_id)
  left join club_hours(p_month) h on h.club_id = l.club_id and h.guest_id = l.guest_id::bigint
  where p.id = p_player $$;
revoke execute on function player_club_hours(uuid, date) from public, anon, authenticated;
grant execute on function player_club_hours(uuid, date) to service_role;
