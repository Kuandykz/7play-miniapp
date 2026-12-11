// Публичный профиль игрока, «В клубе сейчас», бан (управляющая).
import { ApiError, db, Me } from "./shared.ts";

const CLUB_SHORT: Record<string, string> = { auel: "Ауельбекова", sul: "Сулейменова" };

async function rankOf(playerId: string) {
  const d = new Date(Date.now() + 5 * 3600e3); d.setUTCDate(1);
  const month = d.toISOString().slice(0, 10);
  const { data: rows } = await db.rpc("player_club_hours", { p_player: playerId, p_month: month });
  const { data: s } = await db.from("settings").select("value").eq("key", "club_ranks").maybeSingle();
  const ranks = ((s?.value ?? []) as { name: string; hours: number; cashback: number }[]).sort((a, b) => a.hours - b.hours);
  const h = Math.max(0, ...((rows ?? []) as any[]).map((r) => Number(r.hours)));
  let rank: string | null = null;
  for (const r of ranks) if (h >= r.hours) rank = r.name;
  return { rank, hours_month: Math.round(h * 10) / 10 };
}

export const playerActions: Record<string, (me: Me, b: Record<string, unknown>) => Promise<unknown>> = {
  // Кто из игроков сейчас в клубе — чтобы сразу бросить вызов.
  async players_online(me) {
    const { data } = await db.rpc("players_online");
    const rows = ((data ?? []) as any[]).filter((r) => r.player_id !== me.id)
      .map((r) => ({ nick: r.nick, division: r.division, club_id: r.club_id, since: r.since, elo: r.elo, can_play: r.has_fastcup }));
    rows.sort((a, b) => Number(b.club_id === me.club_id) - Number(a.club_id === me.club_id) || b.elo - a.elo);
    return { players: rows };
  },

  // Публичный профиль по нику: ранг клуба, Elo, статистика, последние матчи.
  async player_get(me, b) {
    const nick = String(b.nick ?? "").trim();
    const { data: p } = await db.from("players").select("id, nick, club_id, division, fastcup_url, created_at, banned").eq("nick", nick).maybeSingle();
    if (!p || p.banned) throw new ApiError("no_player", "Игрок не найден", 404);
    const [{ data: ratings }, rank, { data: inClub }, { data: tm }] = await Promise.all([
      db.from("ratings").select("format, elo, games, wins, streak, best_streak").eq("player_id", p.id),
      rankOf(p.id),
      db.rpc("player_in_club", { p_player: p.id }),
      db.from("team_members").select("team_id").eq("player_id", p.id).eq("accepted", true),
    ]);
    const teamIds = (tm ?? []).map((r) => r.team_id);
    const { data: ms } = teamIds.length
      ? await db.from("matches").select("id, format, kind, team_a, team_b, score_a, score_b, winner, confirmed_at")
          .eq("status", "confirmed").eq("presence_ok", true).or(`team_a.in.(${teamIds.join(",")}),team_b.in.(${teamIds.join(",")})`)
          .order("confirmed_at", { ascending: false }).limit(10)
      : { data: [] as any[] };
    const ids = [...new Set((ms ?? []).flatMap((m) => [m.team_a, m.team_b]))];
    const { data: tn } = ids.length ? await db.from("teams").select("id, name").in("id", ids) : { data: [] as any[] };
    const name = Object.fromEntries((tn ?? []).map((t) => [t.id, t.name]));
    const { count: cupWins } = teamIds.length
      ? await db.from("cup_entries").select("cup_id", { count: "exact", head: true }).in("team_id", teamIds).eq("place", 1)
      : { count: 0 };
    return {
      player: {
        nick: p.nick, club: CLUB_SHORT[p.club_id], division: p.division, since: p.created_at, me: p.id === me.id,
        in_club: inClub ? CLUB_SHORT[inClub as string] : null, rank: rank.rank, hours_month: rank.hours_month,
        ratings: ratings ?? [], cup_wins: cupWins ?? 0, has_fastcup: !!p.fastcup_url,
        matches: (ms ?? []).map((m) => {
          const mine = teamIds.includes(m.team_a) ? "a" : "b";
          return { format: m.format, kind: m.kind, at: m.confirmed_at, win: (m.winner === m.team_a) === (mine === "a"),
            vs: name[mine === "a" ? m.team_b : m.team_a], score: mine === "a" ? `${m.score_a}:${m.score_b}` : `${m.score_b}:${m.score_a}` };
        }),
      },
    };
  },

  // Бан/разбан игрока — только управляющая.
  async staff_ban(me, b) {
    const { data: s } = await db.from("staff").select("role").eq("player_id", me.id).maybeSingle();
    if (s?.role !== "manager") throw new ApiError("forbidden", "Только управляющая", 403);
    const nick = String(b.nick ?? "").trim();
    const { data: p } = await db.from("players").select("id, banned").eq("nick", nick).maybeSingle();
    if (!p) throw new ApiError("no_player", "Игрок не найден", 404);
    if (p.id === me.id) throw new ApiError("self", "Нельзя заблокировать себя");
    await db.from("players").update({ banned: !!b.ban }).eq("id", p.id);
    return { nick, banned: !!b.ban };
  },
};
