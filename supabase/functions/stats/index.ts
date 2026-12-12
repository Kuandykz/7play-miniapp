// Статистика соревнований для профиля: вызовы и кубки отдельно, место в рейтинге Elo 1v1, бонусы за кубки.
// Отдельная маленькая функция, чтобы не трогать основной api.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT_TOKEN = Deno.env.get("BOT_TOKEN") ?? "";
const enc = new TextEncoder();

async function hmac(key: ArrayBuffer | Uint8Array, data: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}
async function tgId(raw: string): Promise<number | null> {
  if (!raw || !BOT_TOKEN) return null;
  const p = new URLSearchParams(raw);
  const hash = p.get("hash"); if (!hash) return null;
  p.delete("hash");
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
  const calc = [...new Uint8Array(await hmac(await hmac(enc.encode("WebAppData"), BOT_TOKEN), check))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (calc !== hash) return null;
  if (Date.now() / 1000 - Number(p.get("auth_date") || 0) > 86400) return null;
  try { return JSON.parse(p.get("user") || "{}").id ?? null; } catch { return null; }
}

const ORIGIN = "https://kuandykz.github.io";
const H = { "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", "content-type": "application/json" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: H });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: H });
  if (req.method !== "POST") return json({ ok: true, service: "7play-stats" });
  try {
    const body = await req.json().catch(() => ({}));
    const id = await tgId(String(body.initData ?? ""));
    if (!id) return json({ error: "auth" }, 401);
    const { data: me } = await db.from("players").select("id, club_id, banned").eq("tg_id", id).maybeSingle();
    if (!me || me.banned) return json({ error: "no_profile" }, 404);

    const { data: tm } = await db.from("team_members").select("team_id").eq("player_id", me.id).eq("accepted", true);
    const teams = (tm ?? []).map((r) => r.team_id as string);
    const inT = `team_a.in.(${teams.join(",")}),team_b.in.(${teams.join(",")})`;

    // Король вызовов месяца: таблица 1v1 или 2v2
    if (body.action === "kings") {
      const format = body.format === "2v2" ? "2v2" : "1v1";
      const [{ data: rows }, { data: st }] = await Promise.all([
        db.rpc("challenge_kings", { p_format: format }),
        db.from("settings").select("key, value").in("key", ["challenge_month_prizes", "test_mode"]),
      ]);
      const all = ((rows ?? []) as { place: number; team_id: string; name: string; wins: number; games: number }[])
        .map((r) => ({ place: r.place, name: r.name, wins: r.wins, games: r.games, me: teams.includes(r.team_id) }));
      return json({
        ok: true, format, rows: all.slice(0, 20), mine: all.find((r) => r.me) ?? null,
        prizes: st?.find((x) => x.key === "challenge_month_prizes")?.value ?? { places: [3000, 2000, 1000], min_wins: 3 },
        test: st?.find((x) => x.key === "test_mode")?.value !== false,
      });
    }

    const [ms, cupsPlayed, cupWins, prizes, top] = await Promise.all([
      teams.length ? db.from("matches").select("kind, winner").eq("status", "confirmed").eq("presence_ok", true).or(inT) : Promise.resolve({ data: [] }),
      teams.length ? db.from("cup_entries").select("cup_id", { count: "exact", head: true }).in("team_id", teams) : Promise.resolve({ count: 0 }),
      teams.length ? db.from("cup_entries").select("cup_id", { count: "exact", head: true }).in("team_id", teams).eq("place", 1) : Promise.resolve({ count: 0 }),
      db.from("prizes").select("amount, status").eq("player_id", me.id).in("kind", ["cup", "challenge_month"]).in("status", ["pending", "sent"]),
      db.rpc("leaderboard", { p_format: "1v1", p_division: null, p_limit: 1000 }),
    ]);

    const s = { challenge: { games: 0, wins: 0 }, cup: { games: 0, wins: 0, played: cupsPlayed.count ?? 0, won: cupWins.count ?? 0 } };
    for (const m of (ms.data ?? []) as { kind: string; winner: string }[]) {
      const k = m.kind === "cup" ? "cup" : "challenge";
      s[k].games++;
      if (teams.includes(m.winner)) s[k].wins++;
    }
    const rows = (top.data ?? []) as { player_id: string }[];
    const i = rows.findIndex((r) => r.player_id === me.id);
    return json({
      ok: true, stats: s,
      elo_place: { place: i >= 0 ? i + 1 : null, players: rows.length },
      bonuses: ((prizes.data ?? []) as { amount: number }[]).reduce((a, p) => a + Number(p.amount || 0), 0),
    });
  } catch (e) {
    console.error(e);
    return json({ error: "server" }, 500);
  }
});
