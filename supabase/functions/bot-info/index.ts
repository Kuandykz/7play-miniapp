// Справка бота @kokshe_7play_bot: меню и ответы о клубах. Тексты — docs/info.json (один источник с info.html).
// Штаб (контроль.gs) пересылает сюда апдейт, который сам не обработал:
//   POST {update}, заголовок x-bot-hash = SHA-256 (hex) от токена бота → {handled:true}
// Проверка: заголовок x-cron-secret + {q:"текст"} → ответ без отправки; {action:"status"|"menu_button"|"commands"}.
import { createClient } from "npm:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("BOT_TOKEN") ?? "";
const APP = "https://kuandykz.github.io/7play-miniapp/";
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });
type Btn = { t: string; url?: string; web?: string; go?: string };
type Topic = { k: string; b: string; re: string; text: string; kb: Btn[][] };
type Info = { menu: string[][]; hello: string; unknown: string; ask?: string; topics: Topic[] };
let cache: Info | null = null, at = 0;
async function info(): Promise<Info> {
  if (cache && Date.now() - at < 300e3) return cache;
  try {
    const r = await fetch(`${APP}info.json?${Math.floor(Date.now() / 3e5)}`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error("info.json " + r.status);
    cache = await r.json(); at = Date.now();
  } catch (e) { if (!cache) throw e; }
  return cache!;
}
const tg = async (m: string, b: unknown) => await (await fetch(`https://api.telegram.org/bot${BOT}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json();
async function hash() { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(BOT)))].map((x) => x.toString(16).padStart(2, "0")).join(""); }
const btn = (b: Btn) => b.go ? { text: b.t, callback_data: "i:" + b.go } : b.web ? { text: b.t, web_app: { url: b.web } } : { text: b.t, url: b.url };
const menuKb = (d: Info) => d.menu.map((r) => r.map((k) => ({ text: d.topics.find((t) => t.k === k)!.b, callback_data: "i:" + k })));
function reply(d: Info, k: string) {
  const t = d.topics.find((x) => x.k === k);
  if (t) return { text: t.text, kb: [...t.kb.map((r) => r.map(btn)), [{ text: "← Меню", callback_data: "i:menu" }]] };
  if (k === "menu") return { text: d.hello, kb: menuKb(d) };
  return { text: d.unknown, kb: [...d.topics.find((x) => x.k === "admin")!.kb.map((r) => r.map(btn)), [{ text: "← Меню", callback_data: "i:menu" }]] };
}
function match(d: Info, q: string): string {
  const s = q.toLowerCase().replace(/ё/g, "е").trim();
  const cmd = s.match(/^\/([a-z]+)/)?.[1];
  if (cmd) return d.topics.some((t) => t.k === cmd) ? cmd : "menu";
  if (/^(меню|привет|салам|здравств|добрый|хай|hi|hello|начать|старт)/.test(s) && s.length < 25) return "menu";
  const exact = d.topics.find((t) => t.b.toLowerCase() === s || t.b.toLowerCase().replace(/^\S+\s/, "") === s);
  if (exact) return exact.k;
  if (d.ask && new RegExp(d.ask, "i").test(s)) return "unknown"; // возраст, консоли — только живой ответ админа
  // больше совпавших слов — точнее тема; при равенстве важнее жалоба, работа, бронь
  const pr = ["review", "job", "book", "prizes", "new", "bar", "pc", "price", "promo", "where", "admin"];
  let best = "unknown", sc = 0;
  for (const k of pr) {
    const t = d.topics.find((x) => x.k === k); if (!t) continue;
    const n = new Set((s.match(new RegExp(t.re.replace(/\\b/g, "(?![а-яa-z])"), "gi")) ?? [])).size;
    if (n > sc) { sc = n; best = k; }
  }
  return best;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: true, service: "7play-bot-info" });
  try {
    const { data: cron } = await db.rpc("cron_secret");
    const own = !!cron && req.headers.get("x-cron-secret") === cron;
    const bot = BOT.length > 20 && req.headers.get("x-bot-hash") === await hash();
    if (!own && !bot) return json({ error: "forbidden" }, 403);
    const b = await req.json().catch(() => ({}));
    if (own) {
      if (b.action === "status") { const w = (await tg("getWebhookInfo", {})).result ?? {}; return json({ webhook_host: w.url ? new URL(w.url).host : null, pending: w.pending_update_count, allowed: w.allowed_updates, err: w.last_error_message, menu: (await tg("getChatMenuButton", {})).result, commands: (await tg("getMyCommands", {})).result, descr: (await tg("getMyDescription", {})).result, short: (await tg("getMyShortDescription", {})).result }); }
      if (b.action === "menu_button") return json(await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "Меню", web_app: { url: APP + "info.html" } } }));
      if (b.action === "commands") return json(await tg("setMyCommands", { scope: { type: "all_private_chats" }, commands: b.commands }));
      const d = await info();
      if (Array.isArray(b.qs)) return json(b.qs.map((q: string) => [q, match(d, q)]));
      return json({ key: match(d, String(b.q ?? "")), ...reply(d, match(d, String(b.q ?? ""))) });
    }
    const u = b.update ?? {}, d = await info();
    if (u.callback_query) {
      const c = u.callback_query, k = String(c.data ?? "");
      if (!k.startsWith("i:") || c.message?.chat?.type !== "private") return json({ handled: false });
      const r = reply(d, k.slice(2));
      tg("answerCallbackQuery", { callback_query_id: c.id }).catch(() => {});
      const e = await tg("editMessageText", { chat_id: c.message.chat.id, message_id: c.message.message_id, text: r.text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: r.kb } });
      if (!e.ok && !String(e.description).includes("not modified")) await tg("sendMessage", { chat_id: c.message.chat.id, text: r.text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: r.kb } });
      return json({ handled: true });
    }
    const m = u.message;
    if (!m?.text || m.chat?.type !== "private") return json({ handled: false });
    const k = match(d, m.text), r = reply(d, k);
    const s = await tg("sendMessage", { chat_id: m.chat.id, text: r.text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: r.kb } });
    // вопросы без ответа — чтобы дополнять справку; кто спросил, не храним, цифры вырезаем
    if (k === "unknown") await db.from("bot_questions").insert({ text: m.text.replace(/\d{5,}/g, "…").slice(0, 300) });
    return json({ handled: !!s.ok, key: k });
  } catch (e) { console.error(e); return json({ handled: false, error: "server" }, 500); }
});

