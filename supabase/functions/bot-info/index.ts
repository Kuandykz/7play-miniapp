// Справка бота @kokshe_7play_bot. Тексты — docs/info.json (один источник с info.html).
// Решение Куандыка 22.12: кнопки меню сразу открывают раздел в Mini App (web_app), в чат разделы и картинки не отправляем.
// Вопрос текстом → короткий ответ с кнопкой нужного раздела.
// Штаб (контроль.gs) пересылает сюда апдейт, который сам не обработал:
//   POST {update}, заголовок x-bot-hash = SHA-256 (hex) от токена бота → {handled:true}
// Проверка: заголовок x-cron-secret + {q:"текст"} → ответ без отправки; {action:"status"|"menu_button"|"commands"}.
import { createClient } from "npm:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("BOT_TOKEN") ?? "";
const APP = "https://kuandykz.github.io/7play-miniapp/";
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });
type Topic = { k: string; b: string; re: string };
type Info = { menu: string[][]; hello: string; unknown: string; ask?: string; imgv?: number; topics: Topic[] };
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
// Колесо и кейсы — своя страница (гостя и клуб узнаём по подписи Telegram), остальное — разделы info.html
const page = (d: Info, k: string) => k === "prizes" ? `${APP}cases.html?src=bot&v=3` : `${APP}info.html?s=${k}&v=${d.imgv ?? 1}`;
const open = (d: Info, k: string) => ({ text: d.topics.find((t) => t.k === k)!.b, web_app: { url: page(d, k) } });
const menuKb = (d: Info) => d.menu.map((r) => r.map((k) => open(d, k)));
function reply(d: Info, k: string) {
  const t = d.topics.find((x) => x.k === k);
  if (!t) return { text: k === "menu" ? d.hello : d.unknown, kb: menuKb(d) }; // не поняли вопрос — всё меню, в нём есть «Чат с админом»
  const kb: unknown[][] = [[open(d, k)]];
  if (k !== "admin") kb.push([open(d, "admin")]);
  return { text: `<b>${t.b}</b>\n\nНажми кнопку — откроется прямо здесь`, kb };
}
const send = (chat: number, r: { text: string; kb: unknown[][] }) => tg("sendMessage", { chat_id: chat, text: r.text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: r.kb } });
function match(d: Info, q: string): string {
  const s = q.toLowerCase().replace(/ё/g, "е").trim();
  const cmd = s.match(/^\/([a-z]+)/)?.[1];
  if (cmd) return d.topics.some((t) => t.k === cmd) ? cmd : "menu";
  if (/^(меню|привет|салам|здравств|добрый|хай|hi|hello|начать|старт|что (есть|умеешь|у вас))/.test(s) && s.length < 25) return "menu";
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
    if (u.callback_query) { // кнопки старых сообщений (до 22.12): меняем сообщение на новое меню
      const c = u.callback_query, k = String(c.data ?? "");
      if (!k.startsWith("i:") || c.message?.chat?.type !== "private") return json({ handled: false });
      const r = reply(d, "menu");
      tg("answerCallbackQuery", { callback_query_id: c.id, text: "Меню обновилось — нажми раздел ещё раз" }).catch(() => {});
      const e = await tg("editMessageText", { chat_id: c.message.chat.id, message_id: c.message.message_id, text: r.text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: r.kb } });
      if (!e.ok && !String(e.description).includes("not modified")) await send(c.message.chat.id, r);
      return json({ handled: true });
    }
    const m = u.message;
    if (!m?.text || m.chat?.type !== "private") return json({ handled: false });
    const k = match(d, m.text), s = await send(m.chat.id, reply(d, k));
    if (!s.ok) console.error("sendMessage", s.description);
    // вопросы без ответа — чтобы дополнять справку; кто спросил, не храним, цифры вырезаем
    if (k === "unknown") await db.from("bot_questions").insert({ text: m.text.replace(/\d{5,}/g, "…").slice(0, 300) });
    return json({ handled: !!s.ok, key: k });
  } catch (e) { console.error(e); return json({ handled: false, error: "server" }, 500); }
});
