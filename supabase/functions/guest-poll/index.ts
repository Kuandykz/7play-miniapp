// Вопрос гостю после вращения или кейса (B230, решение Куандыка 28.12): один ответ на гостя, ответил — больше не спрашиваем.
// {action:"get", phone} → {id, question, options} или {}; {action:"answer", id, phone, option, note?, club}.
// Спрашиваем только тех, кто уже открывал колесо или кейс. Номера наружу не отдаём.
import { createClient } from "npm:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
Deno.serve(async (req) => {
  const h = { "Access-Control-Allow-Origin": "https://kuandykz.github.io", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", Vary: "Origin" };
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...h, "content-type": "application/json" } });
  try {
    const b = await req.json().catch(() => ({}));
    const phone = String(b.phone ?? "");
    if (!/^7\d{10}$/.test(phone)) return json({});
    const now = new Date().toISOString();
    const { data: p } = await db.from("guest_polls").select("id, question, options").eq("active", true).gt("close_at", now).order("id").limit(1).maybeSingle();
    if (!p) return json({});
    const { data: a } = await db.from("guest_poll_answers").select("poll_id").eq("poll_id", p.id).eq("phone", phone).maybeSingle();
    const { data: l } = await db.from("cases_log").select("id").eq("phone", phone).limit(1);
    if (a || !l?.length) return json({});
    if (b.action === "get") return json(p);
    const o = Number(b.option);
    if (b.action !== "answer" || Number(b.id) !== p.id || !Number.isInteger(o) || o < 0 || o >= p.options.length) return json({ err: "answer" }, 400);
    const { error } = await db.from("guest_poll_answers").insert({ poll_id: p.id, phone, option: o, note: String(b.note ?? "").trim().slice(0, 200) || null, club_id: b.club === "sul" ? "sul" : "auel" });
    if (error && error.code !== "23505") throw error; // 23505 — уже ответил
    return json({ ok: true });
  } catch (e) { console.error(e); return json({ err: "server" }, 500); }
});
