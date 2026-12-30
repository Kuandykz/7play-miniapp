// Отправка уведомлений Mini App от бота @kokshe_7play_bot (очередь outbox). pg_cron каждую минуту.
// Код самого бота не трогаем: только отправка через Bot API.
// Правила ТЗ: с 22:00 до 9:00 (Кокшетау) — только срочные; не больше 3 несрочных в день на игрока.
// photos: имена файлов из docs/img; 1 — фото с подписью, 2+ — альбом (в альбоме Telegram не даёт кнопок); один .mp4 — вертикальное видео с подписью (до 20 МБ).
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("BOT_TOKEN") ?? "";
const APP = "https://kuandykz.github.io/7play-miniapp/";

Deno.serve(async (req) => {
  const { data: secret } = await db.rpc("cron_secret");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return new Response("forbidden", { status: 403 });

  const hour = (new Date().getUTCHours() + 5) % 24;
  const night = hour >= 22 || hour < 9;
  let q = db.from("outbox").select("*").is("sent_at", null).lte("send_after", new Date().toISOString()).order("id").limit(40);
  if (night) q = q.eq("urgent", true);
  const { data: rows } = await q;
  let sent = 0, failed = 0;
  const dayStart = new Date(Date.now() + 5 * 3600e3); dayStart.setUTCHours(0, 0, 0, 0);
  const since = new Date(+dayStart - 5 * 3600e3).toISOString();

  for (const m of rows ?? []) {
    if (!m.urgent) {
      const { count } = await db.from("outbox").select("id", { count: "exact", head: true })
        .eq("tg_id", m.tg_id).eq("urgent", false).gte("sent_at", since);
      if ((count ?? 0) >= 3) { await db.from("outbox").update({ send_after: new Date(Date.now() + 12 * 3600e3).toISOString() }).eq("id", m.id); continue; }
    }
    const photos = ((m.photos ?? []) as string[]).map((f) => f.startsWith("http") ? f : `${APP}img/${f}`);
    const body: Record<string, unknown> = { chat_id: m.tg_id };
    let method = "sendMessage";
    if (photos.length > 1) { method = "sendMediaGroup"; body.media = photos.map((u, i) => ({ type: "photo", media: u, ...(i ? {} : { caption: m.text }) })); }
    else if (photos[0]?.endsWith(".mp4")) { method = "sendVideo"; body.video = photos[0]; body.caption = m.text; body.supports_streaming = true; body.width = 1080; body.height = 1920; }
    else if (photos.length) { method = "sendPhoto"; body.photo = photos[0]; body.caption = m.text; }
    else { body.text = m.text; body.disable_web_page_preview = true; }
    if (m.thread_id) body.message_thread_id = m.thread_id;
    // web_app — только в личке и только для наших страниц; в группах Telegram разрешает лишь обычные ссылки
    if (method !== "sendMediaGroup") {
      if (m.button?.url) body.reply_markup = { inline_keyboard: [[Number(m.tg_id) > 0 && String(m.button.url).startsWith(APP) ? { text: m.button.text ?? "Открыть", web_app: { url: m.button.url } } : { text: m.button.text ?? "Открыть", url: m.button.url }]] };
      else if (m.button?.startapp) body.reply_markup = { inline_keyboard: [[{ text: m.button.text ?? "Открыть", web_app: { url: `${APP}?startapp=${encodeURIComponent(m.button.startapp)}` } }]] };
    }
    const r = await fetch(`https://api.telegram.org/bot${BOT}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (j.ok) { sent++; await db.from("outbox").update({ sent_at: new Date().toISOString(), error: null }).eq("id", m.id); }
    else {
      failed++;
      // 403 — игрок не запускал бота или заблокировал: больше не пытаемся
      const final = r.status === 403 || r.status === 400;
      await db.from("outbox").update({ error: String(j.description ?? r.status).slice(0, 200), ...(final ? { sent_at: new Date().toISOString() } : { send_after: new Date(Date.now() + 5 * 60e3).toISOString() }) }).eq("id", m.id);
    }
  }
  return Response.json({ ok: true, sent, failed, night });
});
