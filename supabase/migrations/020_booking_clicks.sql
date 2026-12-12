-- 020 (12.12): учёт нажатий «Забронировать ПК» в приложении
create table if not exists booking_clicks (
  id bigint generated always as identity primary key,
  player_id uuid references players(id),
  club_id text references clubs(id),
  src text,
  at timestamptz not null default now()
);
create index if not exists booking_clicks_at on booking_clicks(at);
alter table booking_clicks enable row level security;
