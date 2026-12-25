// Кейсы 7PLAY в Telegram: кто открыл страницу (22.12, B165) и мгновенная привязка номера (24.12, B157).
// {initData} → номер самого гостя и клуб последнего визита.
// {action:"link", initData, contact} → contact — подписанный ответ Telegram requestContact: сразу открываем вращение.
// {action:"bot_link", phone, chat_id}, заголовок x-bot-hash = SHA-256 токена бота → то же из контроль.gs, когда номером поделились в чате.
// Без верной подписи ничего не отдаёт, поэтому verify_jwt выключен.
import { createClient } from "jsr:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT_TOKEN = Deno.env.get("BOT_TOKEN") ?? "";
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function hmac(key: ArrayBuffer | Uint8Array, data: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}
// Подпись Telegram одинаковая у initData и у ответа requestContact
async function signed(raw: string, maxAge: number): Promise<URLSearchParams | null> {
  if (!raw || !BOT_TOKEN) return null;
  const p = new URLSearchParams(raw); const hash = p.get("hash"); if (!hash) return null; p.delete("hash");
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  if (hex(await hmac(await hmac(enc.encode("WebAppData"), BOT_TOKEN), check)) !== hash) return null;
  return Date.now() / 1000 - Number(p.get("auth_date") || 0) > maxAge ? null : p;
}
async function tgUser(raw: string): Promise<number | null> {
  const p = await signed(raw, 86400);
  try { return p ? JSON.parse(p.get("user") ?? "{}").id ?? null : null; } catch { return null; }
}
function normPhone(v: unknown) {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("8")) d = "7" + d.slice(1);
  if (d.length === 10) d = "7" + d;
  return /^7\d{10}$/.test(d) ? d : "";
}
async function lastClub(phone: string) {
  const { data: gs } = await db.from("lg_guests").select("club_id, guest_id").eq("phone", phone).limit(10);
  let club = "", last = "";
  for (const g of gs ?? []) {
    const { data: s } = await db.from("lg_sessions").select("start_at").eq("club_id", g.club_id).eq("guest_id", g.guest_id).order("start_at", { ascending: false }).limit(1);
    const at = String(s?.[0]?.start_at ?? "0");
    if (at > last) { last = at; club = g.club_id; }
  }
  return club;
}
async function link(phone: string, chat: number) {
  const { data, error } = await db.rpc("spin_link", { p_phone: phone, p_chat: chat });
  if (error) throw error;
  return data.ready ? { ...data, club: await lastClub(phone) } : data;
}
Deno.serve(async (req) => {
  const h = { "Access-Control-Allow-Origin": "https://kuandykz.github.io", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", Vary: "Origin" };
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...h, "content-type": "application/json" } });
  try {
    const b = await req.json().catch(() => ({}));
    if (b.action === "bot_link") {
      if (!BOT_TOKEN || req.headers.get("x-bot-hash") !== hex(await crypto.subtle.digest("SHA-256", enc.encode(BOT_TOKEN)))) return json({ err: "auth" }, 401);
      return json(await link(normPhone(b.phone), Number(b.chat_id)));
    }
    const tg = await tgUser(String(b.initData ?? ""));
    if (!tg) return json({ err: "auth" }, 401);
    if (b.action === "link") {
      const c = await signed(String(b.contact ?? ""), 600);
      let u: { user_id?: number; phone_number?: string } = {};
      try { u = JSON.parse(c?.get("contact") ?? "{}"); } catch { /* не контакт */ }
      if (!c || Number(u.user_id) !== Number(tg)) { console.error("link: подпись или чужой контакт", !!c); return json({ err: "contact" }); }
      return json(await link(normPhone(u.phone_number), tg));
    }
    const { data: p } = await db.from("players").select("phone").eq("tg_id", tg).maybeSingle();
    const { data: rows } = await db.from("cases_bonus").select("phone, status").eq("chat_id", tg).order("updated_at", { ascending: false }).limit(5);
    const list = rows ?? [];
    const phone = p?.phone || (list.find((r) => r.status === "доступно") ?? list[0])?.phone || "";
    if (!phone) return json({ phone: "", ready: false });
    let ready = list.some((r) => r.phone === phone);
    if (!ready) { const { data: own } = await db.from("cases_bonus").select("phone").eq("phone", phone).maybeSingle(); ready = !!own; }
    return json({ phone, ready, club: await lastClub(phone) });
  } catch (e) { console.error(e); return json({ err: "server" }, 500); }
});
