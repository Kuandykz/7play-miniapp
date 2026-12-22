// Отзыв о визите из info.html: оценка 1–5. 1–3 → управляющей (SQL review_add), 4–5 → страница предлагает 2ГИС.
import { createClient } from "npm:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("BOT_TOKEN") ?? "", enc = new TextEncoder();
const H = { "Access-Control-Allow-Origin": "https://kuandykz.github.io", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", "content-type": "application/json" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: H });
async function hmac(key: ArrayBuffer | Uint8Array, data: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}
async function tgUser(raw: string): Promise<{ id: number; first_name?: string; username?: string } | null> {
  if (!raw || !BOT) return null;
  const p = new URLSearchParams(raw), hash = p.get("hash"); if (!hash) return null;
  p.delete("hash");
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
  const calc = [...new Uint8Array(await hmac(await hmac(enc.encode("WebAppData"), BOT), check))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (calc !== hash || Date.now() / 1000 - Number(p.get("auth_date") || 0) > 86400) return null;
  try { const u = JSON.parse(p.get("user") || "{}"); return u.id ? u : null; } catch { return null; }
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: H });
  if (req.method !== "POST") return json({ ok: true, service: "7play-review" });
  try {
    const b = await req.json().catch(() => ({}));
    const u = await tgUser(String(b.initData ?? ""));
    if (!u) return json({ error: "auth", message: "Открой страницу через бота" }, 401);
    if (b.action === "gis") { await db.from("club_reviews").update({ gis_click: true }).eq("id", Number(b.id) || 0).eq("tg_id", u.id); return json({ ok: true }); }
    const rating = Math.round(Number(b.rating));
    if (!(rating >= 1 && rating <= 5)) return json({ error: "rating", message: "Поставь оценку от 1 до 5" }, 400);
    const tags = (Array.isArray(b.tags) ? b.tags : []).slice(0, 8).map((x: unknown) => String(x).slice(0, 30));
    const text = String(b.text ?? "").trim().slice(0, 1000);
    const { data, error } = await db.rpc("review_add", { p_tg: u.id, p_name: String(u.first_name ?? "").slice(0, 40), p_user: u.username ?? "", p_club: String(b.club ?? ""), p_rating: rating, p_tags: tags, p_text: text });
    if (error) throw error;
    if (data.error) return json({ error: data.error, message: data.error === "often" ? "Сегодня ты уже оценил этот клуб · спасибо" : "Выбери клуб" }, 400);
    return json({ ok: true, id: data.id });
  } catch (e) { console.error(e); return json({ error: "server", message: "Не отправилось · попробуй ещё раз" }, 500); }
});
