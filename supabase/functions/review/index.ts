// Отзыв о визите из info.html: оценка 1–5 (SQL review_add), за подробный отзыв — вращение раз в 180 дней.
// Все отзывы забирает бот «Контроль» (Штаб, B176): POST {action:"pull", after}, заголовок x-bot-hash = SHA-256 токена бота.
// После записи отзыва — толчок веб-приложению Штаба (?rv=<hash>), чтобы он забрал отзыв сразу; запасной путь — его опрос раз в 30 минут.
import { createClient } from "npm:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("BOT_TOKEN") ?? "", enc = new TextEncoder();
const H = { "Access-Control-Allow-Origin": "https://kuandykz.github.io", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", "content-type": "application/json" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: H });
const HQ = "https://script.google.com/macros/s/AKfycbwUSXzrF3xN3Lhl_6MGv60C8_Zn1wwRnwquxZPacvCg6lYvWMypCda4aNZ0JpXE_P8aUw/exec";
async function botHash() { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(BOT)))].map((x) => x.toString(16).padStart(2, "0")).join(""); }
async function nudge() { try { await fetch(`${HQ}?rv=${await botHash()}`, { method: "POST", body: "{}", redirect: "manual", signal: AbortSignal.timeout(60000) }); } catch (e) { console.error("nudge", e); } }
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
    if (b.action === "pull") {
      if (!BOT || req.headers.get("x-bot-hash") !== await botHash()) return json({ error: "auth" }, 401);
      const { data, error } = await db.rpc("review_pull", { p_after: Number(b.after) || 0 });
      if (error) throw error;
      return json({ ok: true, rows: data });
    }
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
    // deno-lint-ignore no-explicit-any
    (globalThis as any).EdgeRuntime?.waitUntil(nudge());
    return json({ ok: true, id: data.id, spin: data.spin });
  } catch (e) { console.error(e); return json({ error: "server", message: "Не отправилось · попробуй ещё раз" }, 500); }
});
