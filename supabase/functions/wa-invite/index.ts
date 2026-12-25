// B211: список для приглашения в бота через WhatsApp. Только для Apps Script: заголовок x-bot-hash = SHA-256 токена бота, поэтому verify_jwt выключен.
// Ответ: {list: [[телефон, клуб, сегмент]], free: {auel: {b500: n}, sul: {…}}}. Ничего не меняет.
import { createClient } from "jsr:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT_TOKEN = Deno.env.get("BOT_TOKEN") ?? "";
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
Deno.serve(async (req) => {
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });
  try {
    if (req.method !== "POST" || !BOT_TOKEN || req.headers.get("x-bot-hash") !== hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(BOT_TOKEN)))) return json({ err: "auth" }, 401);
    const list: unknown[] = [];
    for (let from = 0; from < 5000; from += 1000) {
      const { data, error } = await db.rpc("wa_bot_invite_list").range(from, from + 999);
      if (error) throw error;
      (data ?? []).forEach((r: any) => list.push([r.phone, r.club_id, r.segment]));
      if ((data ?? []).length < 1000) break;
    }
    const free: Record<string, Record<string, number>> = {};
    for (const club of ["auel", "sul"]) {
      free[club] = {};
      for (const nominal of ["b500", "b1000", "b2000"]) {
        const { count, error } = await db.from("cases_pool").select("code", { count: "exact", head: true }).eq("club_id", club).eq("nominal", nominal).eq("status", "free");
        if (error) throw error;
        free[club][nominal] = count ?? 0;
      }
    }
    return json({ list, free });
  } catch (e) {
    console.error("wa-invite", String((e as Error)?.message ?? e));
    return json({ err: "fail" }, 500);
  }
});
