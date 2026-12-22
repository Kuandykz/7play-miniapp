// Обмен промокодами со Штабом (Apps Script): B160 — коды для ДР, B159 — даты активации крупных призов.
// POST, заголовок x-sync-secret (тот же, что у синхронизации кейсов).
// { codes: [["123456","sul",500], ...] }                         — новые коды для ДР (336 ч)
// { activations: [["123456","sul","2026-12-22T18:55:19+05:00"], ...] } — когда гость активировал код из watch
// Ответ: watch — коды от 5 000 и коды ДР, по которым ждём дату активации; pool — остаток кодов ДР.
import { createClient } from "npm:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CLUBS = ["sul", "auel"], SUMS = [300, 500, 1000, 1500, 2000, 3000, 4000, 5000];
const tail = (p: unknown) => String(p ?? "").replace(/\D/g, "").slice(-10);
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });

type W = { code: string; club: string; phone: string; amount: number };
async function watch(): Promise<W[]> {
  const from = new Date(Date.now() - 60 * 864e5).toISOString();
  const [a, b, c, d] = await Promise.all([
    db.from("cases_log").select("code, club_id, phone, prize").gte("at", from).gte("prize", 5000).eq("money", false).neq("mode", "тест").not("code", "is", null),
    db.from("prizes").select("code, club_id, amount, players(phone)").gte("created_at", from).gte("amount", 5000).eq("status", "sent").not("code", "is", null),
    db.from("crm_pool").select("code, club_id, nominal, used_phone").gte("used_at", from),
    db.from("promo_activations").select("code"),
  ]);
  for (const r of [a, b, c, d]) if (r.error) throw r.error;
  const done = new Set((d.data ?? []).map((x) => x.code));
  return [
    ...(a.data ?? []).map((x) => ({ code: x.code, club: x.club_id, phone: tail(x.phone), amount: x.prize })),
    ...(b.data ?? []).map((x: any) => ({ code: x.code, club: x.club_id, phone: tail(x.players?.phone), amount: x.amount })),
    ...(c.data ?? []).map((x) => ({ code: x.code, club: x.club_id, phone: tail(x.used_phone), amount: x.nominal })),
  ].filter((x) => x.phone && !done.has(x.code));
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: true, service: "7play-promo-sync" });
  try {
    const { data: sec } = await db.from("settings").select("value").eq("key", "cases_sync_secret").maybeSingle();
    const secret = String(sec?.value ?? "");
    if (secret.length < 20 || req.headers.get("x-sync-secret") !== secret) return json({ error: "forbidden" }, 403);
    const b = await req.json().catch(() => ({}));
    const out: Record<string, unknown> = { ok: true };
    if (Array.isArray(b.codes)) {
      const rows = b.codes.map((r: unknown[]) => ({ code: String(r?.[0] ?? "").trim(), club_id: String(r?.[1] ?? ""), nominal: Number(r?.[2]) }))
        .filter((r: any) => r.code && CLUBS.includes(r.club_id) && SUMS.includes(r.nominal));
      const { error } = await db.from("crm_pool").upsert(rows, { onConflict: "code", ignoreDuplicates: true });
      if (error) throw error;
      out.codes_ok = rows.length; out.codes_bad = b.codes.length - rows.length;
    }
    let w = await watch();
    if (Array.isArray(b.activations)) {
      const by = new Map(w.map((x) => [x.code, x]));
      const { data: cfg } = await db.from("settings").select("value").eq("key", "cases_cfg").single();
      const days = Number((cfg?.value as any)?.burnDays) || 14;
      const rows = b.activations.flatMap((r: unknown[]) => {
        const x = by.get(String(r?.[0] ?? "")), at = new Date(String(r?.[2] ?? ""));
        return x && !isNaN(+at) ? [{ code: x.code, club_id: x.club, phone: x.phone, amount: x.amount, activated_at: at.toISOString(), burns_at: new Date(+at + days * 864e5).toISOString() }] : [];
      });
      if (rows.length) { const { error } = await db.from("promo_activations").upsert(rows, { onConflict: "code", ignoreDuplicates: true }); if (error) throw error; }
      out.activations_ok = rows.length;
      w = await watch();
    }
    out.watch = w.map((x) => [x.code, x.club]);
    const { data: free, error } = await db.from("crm_pool").select("club_id, nominal").is("used_at", null);
    if (error) throw error;
    const pool: Record<string, number> = {};
    for (const f of free ?? []) pool[`${f.club_id}_${f.nominal}`] = (pool[`${f.club_id}_${f.nominal}`] ?? 0) + 1;
    out.pool = pool;
    return json(out);
  } catch (e) { console.error(e); return json({ error: "server" }, 500); }
});

