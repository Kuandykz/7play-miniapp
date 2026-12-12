// 7PLAY Mini App — единая точка входа для экрана Mini App.
// Каждый запрос: POST { action, initData, ...параметры }.
// Подпись Telegram проверяется на каждом запросе; в базу ходим с service_role.
import { phoneFromContact, TgUser, userFromInitData } from "./tg.ts";
import { ApiError, db, Me } from "./shared.ts";
import { matchActions } from "./matches.ts";
import { ratingActions } from "./ratings.ts";
import { shopActions } from "./shop.ts";
import { disputeActions } from "./disputes.ts";
import { playerActions } from "./players.ts";
import { cupActions } from "./cups.ts";

const BOT_TOKEN = Deno.env.get("BOT_TOKEN") ?? "";

const ALLOWED_ORIGINS = ["https://kuandykz.github.io"];

function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
    "Vary": "Origin",
  };
}

// ---------- Дивизион по анкете: берём более высокий из двух показателей ----------
export function divisionFrom(premier: number | null, faceit: number | null): "start" | "mid" | "pro" {
  const rank = (d: string) => ({ start: 0, mid: 1, pro: 2 } as Record<string, number>)[d];
  const byFaceit = faceit == null ? "start" : faceit >= 8 ? "pro" : faceit >= 4 ? "mid" : "start";
  const byPremier = premier == null ? "start" : premier >= 15000 ? "pro" : premier >= 8000 ? "mid" : "start";
  return rank(byFaceit) >= rank(byPremier) ? byFaceit : byPremier;
}

const NICK_RE = /^[A-Za-zА-Яа-яЁё0-9_]{3,16}$/;
const FASTCUP_RE = /^https:\/\/([a-z0-9-]+\.)*fastcup\.net\/\S+$/i;
const STEAM_RE = /^https:\/\/steamcommunity\.com\/(id|profiles)\/[A-Za-z0-9_\-]+\/?$/i;

function intOrNull(v: unknown, min: number, max: number, field: string): number | null {
  if (v === null || v === undefined || v === "" || v === "нет") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new ApiError("bad_" + field, `Неверное значение: ${field}`);
  return n;
}

function cleanProfile(b: Record<string, unknown>, partial: boolean) {
  const out: Record<string, unknown> = {};
  if (!partial || b.nick !== undefined) {
    const nick = String(b.nick ?? "").trim();
    if (!NICK_RE.test(nick)) throw new ApiError("bad_nick", "Ник: 3–16 символов, буквы, цифры или _");
    out.nick = nick;
  }
  if (!partial || b.club_id !== undefined) {
    if (!["auel", "sul"].includes(String(b.club_id))) throw new ApiError("bad_club", "Выберите клуб");
    out.club_id = b.club_id;
  }
  if (!partial || b.fastcup_url !== undefined) {
    const u = String(b.fastcup_url ?? "").trim();
    if (u && !FASTCUP_RE.test(u)) throw new ApiError("bad_fastcup", "Нужна ссылка на ваш профиль FASTCUP (fastcup.net)");
    out.fastcup_url = u || null;
  }
  if (b.steam_url !== undefined) {
    const u = String(b.steam_url ?? "").trim();
    if (u && !STEAM_RE.test(u)) throw new ApiError("bad_steam", "Нужна ссылка на профиль Steam");
    out.steam_url = u || null;
  }
  if (!partial || b.premier !== undefined) out.premier = intOrNull(b.premier, 0, 40000, "premier");
  if (!partial || b.faceit_level !== undefined) out.faceit_level = intOrNull(b.faceit_level, 1, 10, "faceit");
  if (b.notify_nonurgent !== undefined) out.notify_nonurgent = !!b.notify_nonurgent;
  return out;
}

// ---------- Профиль в ответе (без телефона и служебных полей) ----------
async function profile(playerId: string) {
  const { data: p, error } = await db
    .from("players")
    .select("id, nick, club_id, fastcup_url, steam_url, premier, faceit_level, division, notify_nonurgent, created_at, phone, langame")
    .eq("id", playerId)
    .single();
  if (error) throw error;
  const { data: ratings } = await db.from("ratings").select("format, elo, games, wins, streak, best_streak").eq("player_id", playerId);
  const { phone, langame, ...pub } = p as Record<string, unknown>;
  const linked = Object.keys((langame as object) ?? {}).length > 0;
  return { ...pub, phone_linked: !!phone, langame_linked: linked, ratings: ratings ?? [], ladder: await ranks(), club: linked ? await clubStatus(playerId) : null };
}

// ---------- Ранг клуба: уровни кэшбэка по часам за месяц, уровень держится ещё месяц ----------
type Rank = { name: string; hours: number; cashback: number };
async function ranks(): Promise<Rank[]> {
  const { data } = await db.from("settings").select("value").eq("key", "club_ranks").maybeSingle();
  return Array.isArray(data?.value) ? (data!.value as Rank[]).sort((a, b) => a.hours - b.hours) : [];
}
function rankFor(list: Rank[], h: number): number {
  let i = -1;
  list.forEach((r, k) => { if (h >= r.hours) i = k; });
  return i;
}
function kzDate(monthsBack = 0): string {
  const d = new Date(Date.now() + 5 * 3600e3);
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - monthsBack);
  return d.toISOString().slice(0, 10);
}
async function clubStatus(playerId: string) {
  // Кэшбэк Langame считается по каждому клубу отдельно: показываем лучший клуб игрока.
  const [{ data: now }, { data: prev }, { data: inClub }, list] = await Promise.all([
    db.rpc("player_club_hours", { p_player: playerId, p_month: kzDate(0) }),
    db.rpc("player_club_hours", { p_player: playerId, p_month: kzDate(1) }),
    db.rpc("player_in_club", { p_player: playerId }),
    ranks(),
  ]);
  const prevBy = Object.fromEntries(((prev ?? []) as { club_id: string; hours: number }[]).map((r) => [r.club_id, Number(r.hours)]));
  const rows = ((now ?? []) as { club_id: string; hours: number }[]).map((r) => {
    const h = Number(r.hours), ph = prevBy[r.club_id] ?? 0;
    const iNow = rankFor(list, h), iHeld = Math.max(iNow, rankFor(list, ph));
    return { club_id: r.club_id, h, iNow, iHeld };
  });
  const total = Math.round(rows.reduce((a, r) => a + r.h, 0) * 10) / 10;
  if (!rows.length || !list.length) return { hours_month: total, hours_total: total, in_club: inClub ?? null, rank: null, next: null };
  rows.sort((x, y) => y.iHeld - x.iHeld || y.h - x.h);
  const best = rows[0];
  const next = list[best.iNow + 1] ?? null;
  return {
    rank_club: best.club_id,
    hours_month: best.h, hours_total: total, in_club: inClub ?? null,
    rank: best.iHeld >= 0 ? list[best.iHeld] : null,
    rank_held_from_prev: best.iHeld > best.iNow,
    next: next ? { ...next, left: Math.max(0, Math.round((next.hours - best.h) * 10) / 10) } : null,
  };
}

async function playerByTg(tgId: number) {
  const { data } = await db.from("players").select("id, banned").eq("tg_id", tgId).maybeSingle();
  return data;
}

// ---------- Действия ----------
type Ctx = { tg: TgUser; body: Record<string, unknown> };

const actions: Record<string, (c: Ctx) => Promise<unknown>> = {
  // Кто я: профиль или null (тогда экран показывает анкету)
  async me({ tg }) {
    const p = await playerByTg(tg.id);
    return { tg: { id: tg.id, username: tg.username, first_name: tg.first_name }, player: p ? await profile(p.id) : null };
  },

  // Анкета при первом входе
  async register({ tg, body }) {
    if (await playerByTg(tg.id)) throw new ApiError("exists", "Профиль уже создан");
    const f = cleanProfile(body, false);
    f.division = divisionFrom(f.premier as number | null, f.faceit_level as number | null);
    const { data: p, error } = await db
      .from("players")
      .insert({ ...f, tg_id: tg.id, tg_username: tg.username ?? null })
      .select("id")
      .single();
    if (error) {
      if (error.code === "23505") throw new ApiError("nick_taken", "Этот ник уже занят");
      throw error;
    }
    // Команда-одиночка для 1v1 и стартовый рейтинг по всем форматам
    const { data: solo, error: e2 } = await db
      .from("teams")
      .insert({ format: "1v1", name: f.nick, captain_id: p.id, solo: true })
      .select("id")
      .single();
    if (e2) throw e2;
    await db.from("team_members").insert({ team_id: solo.id, player_id: p.id, accepted: true });
    await db.from("ratings").insert(["1v1", "2v2", "5v5"].map((format) => ({ player_id: p.id, format })));
    await db.from("feed").insert({ kind: "new_player", payload: { nick: f.nick, club_id: f.club_id } });
    return { player: await profile(p.id) };
  },

  // Правка анкеты. Дивизион по анкете можно только повысить (защита от «смурфа»).
  async update_profile({ tg, body }) {
    const me = await playerByTg(tg.id);
    if (!me) throw new ApiError("no_profile", "Сначала создайте профиль", 404);
    const f = cleanProfile(body, true);
    if ("premier" in f || "faceit_level" in f) {
      const { data: cur } = await db.from("players").select("premier, faceit_level, division").eq("id", me.id).single();
      const premier = "premier" in f ? f.premier : cur!.premier;
      const faceit = "faceit_level" in f ? f.faceit_level : cur!.faceit_level;
      const next = divisionFrom(premier as number | null, faceit as number | null);
      const order = ["start", "mid", "pro"];
      if (order.indexOf(next) > order.indexOf(cur!.division)) f.division = next;
    }
    const { error } = await db.from("players").update(f).eq("id", me.id);
    if (error) {
      if (error.code === "23505") throw new ApiError("nick_taken", "Этот ник уже занят");
      throw error;
    }
    if (f.nick) await db.from("teams").update({ name: f.nick }).eq("captain_id", me.id).eq("solo", true);
    return { player: await profile(me.id) };
  },

  // Привязка телефона: подписанный ответ WebApp.requestContact
  async link_phone({ tg, body }) {
    const me = await playerByTg(tg.id);
    if (!me) throw new ApiError("no_profile", "Сначала создайте профиль", 404);
    const phone = await phoneFromContact(String(body.contact ?? ""), BOT_TOKEN, tg.id);
    if (!phone) throw new ApiError("bad_contact", "Не удалось подтвердить номер. Нажмите «Поделиться контактом» ещё раз");
    const { error } = await db.from("players").update({ phone }).eq("id", me.id);
    if (error) {
      if (error.code === "23505") throw new ApiError("phone_taken", "Этот номер уже привязан к другому профилю");
      throw error;
    }
    await db.rpc("link_players_langame"); // сразу, если гость уже есть в копии базы Langame
    return { player: await profile(me.id) };
  },

  // Проверка ника до отправки анкеты
  async nick_free({ body }) {
    const nick = String(body.nick ?? "").trim();
    if (!NICK_RE.test(nick)) return { free: false, reason: "format" };
    const { data } = await db.from("players").select("id").eq("nick", nick).maybeSingle();
    return { free: !data };
  },
};

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { ...h, "content-type": "application/json" } });
  if (req.method === "GET") return json({ ok: true, service: "7play-api", bot_token_set: BOT_TOKEN.length > 20 });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const tg = await userFromInitData(String(body.initData ?? ""), BOT_TOKEN);
    if (!tg) return json({ error: "auth", message: "Откройте приложение через бота 7PLAY в Telegram" }, 401);
    const p = await playerByTg(tg.id);
    if (p?.banned) return json({ error: "banned", message: "Доступ ограничен. Обратитесь к администратору клуба" }, 403);
    const action = String(body.action);
    const ext = matchActions[action] ?? cupActions[action] ?? ratingActions[action] ?? shopActions[action] ?? disputeActions[action] ?? playerActions[action];
    if (ext) {
      if (!p) return json({ error: "no_profile", message: "Сначала создайте профиль" }, 404);
      const { data: me } = await db.from("players").select("id, nick, division, club_id, tg_id").eq("id", p.id).single();
      return json({ ok: true, ...(await ext(me as Me, body) as object) });
    }
    const fn = actions[action];
    if (!fn) return json({ error: "action" }, 400);
    return json({ ok: true, ...(await fn({ tg, body }) as object) });
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.code, message: e.message }, e.status);
    console.error(e);
    return json({ error: "server", message: "Ошибка сервера, попробуйте ещё раз" }, 500);
  }
});
