// Споры: персонал видит открытые споры своего клуба и решает — победа А / победа Б / переиграть.
// Админ — споры своего клуба на уровне «admin»; управляющая — все споры.
import { ApiError, db, matchClub, Me, notify } from "./shared.ts";
import { memberIds, teams } from "./matches.ts";

async function staffOf(me: Me) {
  const { data } = await db.from("staff").select("role, club_id").eq("player_id", me.id).maybeSingle();
  if (!data) throw new ApiError("forbidden", "Только для персонала клуба", 403);
  return data as { role: "admin" | "manager"; club_id: string | null };
}

export const disputeActions: Record<string, (me: Me, b: Record<string, unknown>) => Promise<unknown>> = {
  async staff_disputes(me) {
    const s = await staffOf(me);
    const { data: ds } = await db.from("disputes").select("*").is("resolved_at", null).order("created_at");
    const out: any[] = [];
    for (const d of ds ?? []) {
      const { data: m } = await db.from("matches").select("*").eq("id", d.match_id).single();
      if (!m) continue;
      const club = await matchClub(m);
      if (s.role === "admin" && (club !== s.club_id || d.level !== "admin")) continue;
      const ts = await teams([m.team_a, m.team_b]);
      const { data: msgs } = await db.from("match_messages").select("body, created_at, players(nick)").eq("match_id", m.id).order("id", { ascending: false }).limit(15);
      const { data: op } = await db.from("players").select("nick").eq("id", d.opened_by).maybeSingle();
      const { data: rp } = m.reported_by ? await db.from("players").select("nick").eq("id", m.reported_by).maybeSingle() : { data: null };
      out.push({
        id: d.id, level: d.level, reason: d.reason, created_at: d.created_at, club,
        opened_by: op?.nick, reported_by: rp?.nick,
        match: { id: m.id, kind: m.kind, format: m.format, score_a: m.score_a, score_b: m.score_b, match_url: m.fastcup_match_url,
          a: { name: ts[m.team_a]?.name, members: ts[m.team_a]?.members.filter((x) => x.accepted).map((x) => x.nick) },
          b: { name: ts[m.team_b]?.name, members: ts[m.team_b]?.members.filter((x) => x.accepted).map((x) => x.nick) } },
        chat: (msgs ?? []).reverse().map((x: any) => ({ nick: x.players?.nick ?? null, body: x.body, at: x.created_at })),
      });
    }
    return { staff: s, disputes: out };
  },

  async staff_resolve(me, b) {
    const s = await staffOf(me);
    const id = Number(b.dispute_id);
    const res = String(b.resolution);
    if (!["win_a", "win_b", "replay"].includes(res)) throw new ApiError("bad", "Выберите решение");
    const { data: d } = await db.from("disputes").select("*").eq("id", id).maybeSingle();
    if (!d) throw new ApiError("no_dispute", "Спор не найден", 404);
    if (d.resolved_at) throw new ApiError("already", "Спор уже решён");
    const { data: m } = await db.from("matches").select("*").eq("id", d.match_id).single();
    if (s.role === "admin" && (await matchClub(m) !== s.club_id || d.level !== "admin")) throw new ApiError("forbidden", "Этот спор решает управляющая", 403);
    const { data: r, error } = await db.rpc("resolve_dispute", { p_dispute: id, p_res: res, p_by: me.id });
    if (error) throw error;
    const ts = await teams([m.team_a, m.team_b]);
    const text = res === "replay"
      ? `⚖️ Решение по спору ${ts[m.team_a].name} vs ${ts[m.team_b].name}: переиграть. Договоритесь о времени в чате матча.`
      : `⚖️ Решение по спору ${ts[m.team_a].name} vs ${ts[m.team_b].name}: победа ${res === "win_a" ? ts[m.team_a].name : ts[m.team_b].name}.` +
        (r === "not_counted" ? " Матч без рейтинга: кто-то из игроков не был в клубе." : "");
    await notify([...memberIds(ts[m.team_a]), ...memberIds(ts[m.team_b])], text, `match_${m.id}`);
    return disputeActions.staff_disputes(me, {});
  },
};
