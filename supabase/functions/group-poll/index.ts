// Опросы в группе «7PLAY Кокшетау» (B230). Вызывает только база (x-cron-secret).
// {action:"check"} — сколько людей в группе и может ли бот закреплять.
// {action:"send", id} — анонимный опрос из group_polls, один ответ, закрепить без звука.
// {action:"close", id} — закрыть опрос, сохранить голоса, снять закреп.
import { createClient } from "npm:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("BOT_TOKEN") ?? "";
// deno-lint-ignore no-explicit-any
async function tg(method: string, body: unknown): Promise<any> {
  const r = await fetch(`https://api.telegram.org/bot${BOT}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return await r.json().catch(() => ({ ok: false, description: String(r.status) }));
}
Deno.serve(async (req) => {
  const { data: secret } = await db.rpc("cron_secret");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  const { data: s } = await db.from("settings").select("value").eq("key", "group").single();
  const chat = Number(s!.value.chat_id);
  const members = (await tg("getChatMemberCount", { chat_id: chat })).result ?? null;
  if (b.action === "check") {
    const me = (await tg("getMe", {})).result;
    const m = (await tg("getChatMember", { chat_id: chat, user_id: me?.id })).result;
    return Response.json({ members, status: m?.status, can_pin: m?.can_pin_messages ?? null });
  }
  const { data: p } = await db.from("group_polls").select("*").eq("id", b.id).single();
  if (b.action === "send") {
    // «sending» занимает опрос: повторный вызов не отправит второй раз
    const { data: got } = await db.from("group_polls").update({ status: "sending" }).eq("id", p.id).eq("status", "planned").select("id");
    if (!got?.length) return Response.json({ skip: p.status });
    const j = await tg("sendPoll", { chat_id: chat, message_thread_id: p.thread_id ?? undefined, question: p.question, options: p.options.map((text: string) => ({ text })), is_anonymous: true, allows_multiple_answers: false });
    if (!j.ok) { await db.from("group_polls").update({ status: "error", note: String(j.description).slice(0, 200) }).eq("id", p.id); return Response.json({ err: j.description }); }
    const pin = await tg("pinChatMessage", { chat_id: chat, message_id: j.result.message_id, disable_notification: true });
    await db.from("group_polls").update({ status: "open", message_id: j.result.message_id, sent_at: new Date().toISOString(), pinned: !!pin.ok, members, note: pin.ok ? null : String(pin.description).slice(0, 200) }).eq("id", p.id);
    return Response.json({ ok: true, pinned: !!pin.ok });
  }
  if (b.action === "close" && p.status === "open") {
    const j = await tg("stopPoll", { chat_id: chat, message_id: p.message_id });
    if (!j.ok) { await db.from("group_polls").update({ note: String(j.description).slice(0, 200) }).eq("id", p.id); return Response.json({ err: j.description }); }
    await tg("unpinChatMessage", { chat_id: chat, message_id: p.message_id });
    await db.from("group_polls").update({ status: "closed", closed_at: new Date().toISOString(), members, votes: j.result.total_voter_count, results: j.result.options.map((o: { text: string; voter_count: number }) => ({ text: o.text, votes: o.voter_count })) }).eq("id", p.id);
    return Response.json({ ok: true, votes: j.result.total_voter_count });
  }
  return Response.json({ skip: p?.status });
});
