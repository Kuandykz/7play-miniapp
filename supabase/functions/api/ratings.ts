// Рейтинг Elo, «Топ месяца» по клубу и мои призы.
import { db, Me } from "./shared.ts";

const localMonth = () => {
  const d = new Date(Date.now() + 5 * 3600_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
};

export const ratingActions: Record<string, (me: Me, b: Record<string, unknown>) => Promise<unknown>> = {
  async leaderboard(me, b) {
    const format = ["1v1", "2v2", "5v5"].includes(String(b.format)) ? String(b.format) : "1v1";
    const division = ["start", "mid", "pro"].includes(String(b.division)) ? String(b.division) : null;
    const { data } = await db.rpc("leaderboard", { p_format: format, p_division: division, p_limit: 1000 });
    const all = (data ?? []) as any[];
    const mine = all.find((r) => r.player_id === me.id) ?? null;
    return {
      format, division,
      rows: all.slice(0, 50).map((r) => ({ ...r, me: r.player_id === me.id })),
      mine,
    };
  },

  async top_month(me, b) {
    const club = ["auel", "sul"].includes(String(b.club)) ? String(b.club) : me.club_id;
    const { data: s } = await db.from("settings").select("key, value").in("key", ["top_month_prizes", "test_mode"]);
    const prizes = s?.find((x) => x.key === "top_month_prizes")?.value ?? { places: [10000, 7000, 5000], rush: 7000 };
    const test = s?.find((x) => x.key === "test_mode")?.value !== false;
    const { data } = await db.rpc("top_month", { p_club: club, p_month: localMonth() });
    const all = ((data ?? []) as any[]).map((r, i) => ({ ...r, place: i + 1, me: r.player_id === me.id }));
    const rush = all.slice(3).filter((r) => r.rush > 0).sort((a, b) => b.rush - a.rush)[0] ?? null;
    const mine = all.find((r) => r.me) ?? null;
    const third = all[2]?.hours ?? 0;
    return {
      club, month: localMonth(), prizes, test,
      rows: all.slice(0, 20), rush, mine,
      to_top3: mine && mine.place > 3 ? Math.max(0, Math.round((third - mine.hours + 0.1) * 10) / 10) : null,
      players: all.length,
    };
  },

  async my_prizes(me) {
    const { data } = await db.from("prizes").select("id, kind, amount, club_id, month, status, code, created_at")
      .eq("player_id", me.id).order("created_at", { ascending: false }).limit(30);
    return { prizes: data ?? [] };
  },
};
