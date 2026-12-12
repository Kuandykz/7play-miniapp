// Статистика соревнований для профиля: вызовы и кубки отдельно, место в рейтинге Elo 1v1, бонусы за кубки.
// Отдельная маленькая функция, чтобы не трогать основной api.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT_TOKEN = Deno.env.get("BOT_TOKEN") ?? "";
const enc = new TextEncoder();

async function hmac(key: ArrayBuffer | Uint8Array, data: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}
async function tgId(raw: string): Promise<number | null> {
  if (!raw || !BOT_TOKEN) return null;
  const p = new URLSearchParams(raw);
  const hash = p.get("hash"); if (!hash) return null;
  p.delete("hash");
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
  const calc = [...new Uint8Array(await hmac(await hmac(enc.encode("WebAppData"), BOT_TOKEN), check))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (calc !== hash) return null;
  if (Date.now() / 1000 - Number(p.get("auth_date") || 0) > 86400) return null;
  try { return JSON.parse(p.get("user") || "{}").id ?? null; } catch { return null; }
}

// «Имя Ф.» из поля fio Langame: там «Фамилия Имя». Битую кодировку (Ð…) чиним, заглушки вроде «Заполнить» отбрасываем.
const BAD = /^(заполнить|заполни|гость|клиент|игрок|user|guest|test|тест|нет|имя|фамилия|null|undefined)$/i;
function fixEnc(v: string): string {
  if (!/[ÐÑÃ][\u0080-\u00BF]/.test(v)) return v;
  // по словам: слово, которое не декодируется (байты потеряны), выбрасываем
  return v.split(/\s+/).map((x) => {
    if (!/[ÐÑÃ]/.test(x)) return x;
    try { return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from([...x].map((c) => c.charCodeAt(0) & 255))); } catch { return ""; }
  }).join(" ");
}
function shortName(fio: string | null): string {
  const raw = fixEnc(String(fio ?? "")).split(/\s+/);
  const surnameIsPlaceholder = raw.length > 1 && BAD.test(raw[0]);
  const w = raw.filter((x) => /^[A-Za-zА-Яа-яЁёӘәҒғҚқҢңӨөҰұҮүҺһІі-]{2,}$/.test(x) && !BAD.test(x));
  if (!w.length) return "";
  const cap = (x: string) => x[0].toUpperCase() + x.slice(1).toLowerCase();
  if (w.length === 1) return cap(w[0]).slice(0, 16);
  if (surnameIsPlaceholder) return cap(w[0]).slice(0, 16);
  // Фамилия идёт первой: показываем «Имя Ф.»
  return (cap(w[1]) + " " + w[0][0].toUpperCase() + ".").slice(0, 16);
}

const ORIGIN = "https://kuandykz.github.io";
const H = { "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", "content-type": "application/json" };
const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: H });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: H });
  if (req.method !== "POST") return json({ ok: true, service: "7play-stats" });
  try {
    const body = await req.json().catch(() => ({}));
    const id = await tgId(String(body.initData ?? ""));
    if (!id) return json({ error: "auth" }, 401);
    const { data: me } = await db.from("players").select("id, club_id, banned").eq("tg_id", id).maybeSingle();
    if (!me || me.banned) return json({ error: "no_profile" }, 404);

    const { data: tm } = await db.from("team_members").select("team_id").eq("player_id", me.id).eq("accepted", true);
    const teams = (tm ?? []).map((r) => r.team_id as string);
    const inT = `team_a.in.(${teams.join(",")}),team_b.in.(${teams.join(",")})`;

    // Нажатие «Забронировать ПК» (учёт для цели по онлайн-броням)
    if (body.action === "book_click") {
      const club = body.club === "sul" ? "sul" : "auel";
      await db.from("booking_clicks").insert({ player_id: me.id, club_id: club, src: String(body.src ?? "").slice(0, 20) || null });
      return json({ ok: true });
    }

    // Бета-тест 12–21.12: запись в открытый кубок 1v1 (любой дивизион)
    if (body.action === "beta_cup_join") {
      const { data: c } = await db.from("cups").select("*").eq("id", String(body.cup_id)).maybeSingle();
      if (!c || c.division !== "all" || c.status !== "registering") return json({ error: "closed", message: "Запись в этот кубок закрыта" }, 400);
      const { data: p } = await db.from("players").select("nick, fastcup_url, langame, cup_ban_until").eq("id", me.id).single();
      if (!p?.fastcup_url) return json({ error: "no_fastcup", message: "Добавь ссылку на профиль FASTCUP в анкете — матчи играем там" }, 400);
      if (!p.langame || !Object.keys(p.langame).length) return json({ error: "no_langame", message: "Привяжи номер телефона в профиле — без него не проверить явку в клуб" }, 400);
      const today = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
      if (p.cup_ban_until && p.cup_ban_until >= today) return json({ error: "banned", message: "3 неявки за месяц — кубки закрыты до конца месяца" }, 400);
      const { data: solo } = await db.from("teams").select("id").eq("captain_id", me.id).eq("format", "1v1").eq("solo", true).single();
      const { data: busy } = await db.from("cup_entries").select("cup_id, cups!inner(status)").eq("team_id", solo!.id).in("cups.status", ["registering", "running"]);
      if ((busy ?? []).length) return json({ error: "busy", message: "Ты уже участвуешь в кубке 1v1" }, 400);
      const { error } = await db.from("cup_entries").insert({ cup_id: c.id, team_id: solo!.id });
      if (error) return json({ error: "join", message: "Не удалось записаться, попробуй ещё раз" }, 400);
      const { data: res } = await db.rpc("cup_try_start", { p_cup: c.id });
      if (res === "started") {
        const { data: es } = await db.from("cup_entries").select("teams(captain_id)").eq("cup_id", c.id);
        const ids = (es ?? []).map((e: any) => e.teams?.captain_id).filter(Boolean);
        const { data: ps } = await db.from("players").select("tg_id").in("id", ids);
        await db.from("outbox").insert((ps ?? []).map((x) => ({ tg_id: x.tg_id, urgent: true,
          text: "🏆 Бета-кубок 1v1 набран! Сетка готова — смотри соперника и договаривайся о слоте", button: { text: "Открыть", startapp: `cup_${c.id}` } })));
      }
      return json({ ok: true, started: res === "started" });
    }

    // Бета-тест: начисления бонусов — список для персонала и отметка «Начислено»
    if (body.action === "staff_payouts" || body.action === "staff_payout") {
      const { data: s } = await db.from("staff").select("role, club_id").eq("player_id", me.id).maybeSingle();
      if (!s) return json({ error: "forbidden" }, 403);
      if (body.action === "staff_payout") {
        const { data: pz } = await db.from("prizes").select("id, club_id, status, kind").eq("id", Number(body.prize_id)).maybeSingle();
        if (!pz || !["beta", "beta_cup"].includes(pz.kind)) return json({ error: "no_prize" }, 404);
        if (s.role === "admin" && pz.club_id !== s.club_id) return json({ error: "forbidden" }, 403);
        if (pz.status === "pending") await db.from("prizes").update({ status: "sent", sent_by: me.id, sent_at: new Date().toISOString() }).eq("id", pz.id);
      }
      let q = db.from("prizes").select("id, kind, amount, club_id, player_id, created_at, players(nick, phone)").in("kind", ["beta", "beta_cup"]).eq("status", "pending").order("id");
      if (s.role === "admin") q = q.eq("club_id", s.club_id);
      const { data } = await q;
      const pids = [...new Set((data ?? []).map((x: any) => x.player_id))];
      const { data: rv } = pids.length ? await db.from("beta_reviews").select("player_id").in("player_id", pids) : { data: [] as any[] };
      const ok = new Set((rv ?? []).map((r: any) => r.player_id));
      const rows = (data ?? []).filter((x: any) => ok.has(x.player_id));
      return json({ ok: true, waiting_review: (data ?? []).length - rows.length,
        payouts: rows.map((x: any) => ({ id: x.id, kind: x.kind, amount: x.amount, club_id: x.club_id, nick: x.players?.nick, phone: x.players?.phone })) });
    }

    // Обратная связь: отзыв / идея / проблема. Содержательная обратная связь открывает бета-бонусы
    if (body.action === "feedback") {
      const kind = ["review", "idea", "problem"].includes(String(body.kind)) ? String(body.kind) : "review";
      const rating = body.rating == null || body.rating === "" ? null : Math.round(Number(body.rating));
      const text = String(body.text ?? "").trim().replace(/\s+/g, " ").slice(0, 1500);
      if (kind === "review" && !(rating && rating >= 1 && rating <= 5)) return json({ error: "rating", message: "Поставь оценку от 1 до 5" }, 400);
      if (text.length < 10) return json({ error: "short", message: "Напиши пару слов подробнее" }, 400);
      await db.from("feedback").insert({ player_id: me.id, kind, rating: kind === "review" ? rating : null, body: text });
      let waiting = 0;
      if (text.length >= 25 && text.split(" ").length >= 4) {
        await db.from("beta_reviews").upsert({ player_id: me.id, rating: kind === "review" ? rating : null, body: text, updated_at: new Date().toISOString() });
        const { data: pz } = await db.from("prizes").select("amount").eq("player_id", me.id).in("kind", ["beta", "beta_cup"]).eq("status", "pending");
        waiting = ((pz ?? []) as { amount: number }[]).reduce((a, x) => a + Number(x.amount || 0), 0);
      }
      return json({ ok: true, waiting });
    }

    // Бета-тест: отзыв о приложении и клубе — после него админ начисляет бета-бонусы
    if (body.action === "beta_review") {
      const rating = Math.round(Number(body.rating));
      const text = String(body.text ?? "").trim().replace(/\s+/g, " ").slice(0, 1500);
      if (!(rating >= 1 && rating <= 5)) return json({ error: "rating", message: "Поставь оценку от 1 до 5" }, 400);
      if (text.length < 25 || text.split(" ").length < 4) return json({ error: "short", message: "Напиши подробнее · что понравилось и что неудобно" }, 400);
      await db.from("beta_reviews").upsert({ player_id: me.id, rating, body: text, updated_at: new Date().toISOString() });
      const { data: pz } = await db.from("prizes").select("amount").eq("player_id", me.id).in("kind", ["beta", "beta_cup"]).eq("status", "pending");
      return json({ ok: true, waiting: ((pz ?? []) as { amount: number }[]).reduce((a, x) => a + Number(x.amount || 0), 0) });
    }

    // «Топ месяца» по всем гостям клуба (имя — ник из приложения или последние 4 цифры номера)
    if (body.action === "top_all") {
      const club = body.club === "sul" ? "sul" : body.club === "auel" ? "auel" : me.club_id;
      const [{ data: rows }, { data: st }] = await Promise.all([
        db.rpc("top_month_all", { p_club: club }),
        db.from("settings").select("key, value").in("key", ["top_month_prizes", "test_mode"]),
      ]);
      const all = ((rows ?? []) as { place: number; hours: number; player_id: string | null; nick: string | null; phone4: string; fio: string | null }[])
        .map((r) => {
          const nm = shortName(r.fio);
          const name = r.nick || [nm || "Гость", r.phone4 ? `••${r.phone4}` : ""].filter(Boolean).join(" ");
          return { place: r.place, hours: Number(r.hours), name, app: !!r.player_id, me: r.player_id === me.id };
        });
      const mine = all.find((r) => r.me) ?? null;
      const third = all[2]?.hours ?? 0;
      return json({
        ok: true, club, rows: all.slice(0, 20), mine, players: all.length,
        to_top3: mine && mine.place > 3 ? Math.max(0, Math.round((third - mine.hours + 0.1) * 10) / 10) : null,
        prizes: st?.find((x) => x.key === "top_month_prizes")?.value ?? { places: [10000, 7000, 5000], rush: 7000 },
        test: st?.find((x) => x.key === "test_mode")?.value !== false,
      });
    }

    // Рейтинг кубков: победы в кубках → призовые места → выигранные матчи
    if (body.action === "cups_rank") {
      const { data: rows } = await db.rpc("cup_leaders", { p_format: ["2v2", "5v5"].includes(String(body.format)) ? String(body.format) : "1v1" });
      const all = ((rows ?? []) as { place: number; player_id: string; nick: string; club_id: string; titles: number; podiums: number; wins: number }[])
        .map((r) => ({ place: r.place, nick: r.nick, club_id: r.club_id, titles: r.titles, podiums: r.podiums, wins: r.wins, me: r.player_id === me.id }));
      return json({ ok: true, rows: all.slice(0, 30), mine: all.find((r) => r.me) ?? null });
    }

    // MVP месяца (1v1) / Лучший дуэт (2v2): таблица побед в вызовах
    if (body.action === "kings") {
      const format = ["2v2", "5v5"].includes(String(body.format)) ? String(body.format) : "1v1";
      const [{ data: rows }, { data: st }] = await Promise.all([
        db.rpc("challenge_kings", { p_format: format }),
        db.from("settings").select("key, value").in("key", ["challenge_month_prizes", "test_mode"]),
      ]);
      const list = ((rows ?? []) as { place: number; team_id: string; name: string; wins: number; games: number }[]).slice(0, 20);
      const { data: mem } = list.length && format !== "1v1"
        ? await db.from("team_members").select("team_id, players(nick)").in("team_id", list.map((r) => r.team_id)).eq("accepted", true)
        : { data: [] as any[] };
      const all = list.map((r) => ({ place: r.place, name: r.name, wins: r.wins, games: r.games, me: teams.includes(r.team_id),
        members: ((mem ?? []) as any[]).filter((m) => m.team_id === r.team_id).map((m) => m.players?.nick).filter(Boolean) }));
      return json({
        ok: true, format, rows: all.slice(0, 20), mine: all.find((r) => r.me) ?? null,
        prizes: st?.find((x) => x.key === "challenge_month_prizes")?.value ?? { places: [3000, 2000, 1000], min_wins: 3 },
        test: st?.find((x) => x.key === "test_mode")?.value !== false,
      });
    }

    const [ms, cupsPlayed, cupWins, prizes, top, rev] = await Promise.all([
      teams.length ? db.from("matches").select("kind, winner").eq("status", "confirmed").eq("presence_ok", true).or(inT) : Promise.resolve({ data: [] }),
      teams.length ? db.from("cup_entries").select("cup_id", { count: "exact", head: true }).in("team_id", teams) : Promise.resolve({ count: 0 }),
      teams.length ? db.from("cup_entries").select("cup_id", { count: "exact", head: true }).in("team_id", teams).eq("place", 1) : Promise.resolve({ count: 0 }),
      db.from("prizes").select("amount, status, kind").eq("player_id", me.id).in("kind", ["cup", "challenge_month", "beta", "beta_cup"]).in("status", ["pending", "sent"]),
      db.rpc("leaderboard", { p_format: "1v1", p_division: null, p_limit: 1000 }),
      db.from("beta_reviews").select("rating").eq("player_id", me.id).maybeSingle(),
    ]);

    const s = { challenge: { games: 0, wins: 0 }, cup: { games: 0, wins: 0, played: cupsPlayed.count ?? 0, won: cupWins.count ?? 0 } };
    for (const m of (ms.data ?? []) as { kind: string; winner: string }[]) {
      const k = m.kind === "cup" ? "cup" : "challenge";
      s[k].games++;
      if (teams.includes(m.winner)) s[k].wins++;
    }
    const rows = (top.data ?? []) as { player_id: string }[];
    const i = rows.findIndex((r) => r.player_id === me.id);
    return json({
      ok: true, stats: s,
      elo_place: { place: i >= 0 ? i + 1 : null, players: rows.length },
      bonuses: ((prizes.data ?? []) as { amount: number }[]).reduce((a, p) => a + Number(p.amount || 0), 0),
      beta: { reviewed: !!rev.data, waiting: ((prizes.data ?? []) as { amount: number; status: string; kind: string }[]).filter((p) => p.status === "pending" && p.kind?.startsWith("beta")).reduce((a, p) => a + Number(p.amount || 0), 0) },
    });
  } catch (e) {
    console.error(e);
    return json({ error: "server" }, 500);
  }
});
