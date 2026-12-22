// Отправка уведомлений Mini App от бота @kokshe_7play_bot (очередь outbox). pg_cron каждую минуту.
// Код самого бота не трогаем: только sendMessage через Bot API.
// Правила ТЗ: с 22:00 до 9:00 (Кокшетау) — только срочные; не больше 3 несрочных в день на игрока.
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
    const body: Record<string, unknown> = { chat_id: m.tg_id, text: m.text, disable_web_page_preview: true };
    // web_app — только в личке и только для наших страниц; в группах Telegram разрешает лишь обычные ссылки
    if (m.thread_id && !body.message_thread_id) body.message_thread_id = m.thread_id;
    if (m.button?.url) body.reply_markup = { inline_keyboard: [[Number(m.tg_id) > 0 && String(m.button.url).startsWith(APP) ? { text: m.button.text ?? "Открыть", web_app: { url: m.button.url } } : { text: m.button.text ?? "Открыть", url: m.button.url }]] };
    else if (m.button?.startapp) body.reply_markup = { inline_keyboard: [[{ text: m.button.text ?? "Открыть", web_app: { url: `${APP}?startapp=${encodeURIComponent(m.button.startapp)}` } }]] };
    const r = await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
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
