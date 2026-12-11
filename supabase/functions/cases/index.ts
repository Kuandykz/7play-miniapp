// Кейсы 7PLAY: колесо фортуны, кейсы новичка, утренний кейс, кейс за заказ с ПК.
// Перенос механики Apps Script (контроль.gs, CASES_) один в один; данные — Supabase.
// Вход: в Telegram — подписанный initData (телефон из профиля Mini App), в браузере ПК клуба — номер телефона (как раньше).
// POST { action: "state" | "play", club, phone? , initData?, kind? }
// POST { action: "sync", ... } — обмен с Apps Script (заголовок x-sync-secret): журнал, пул, бонус-вращения.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT_TOKEN = Deno.env.get("BOT_TOKEN") ?? "";
const DEMO = "77770000000";
const TEST = ["70000000000", "77000000000"];
const CLUB_NAME: Record<string, string> = { auel: "Ауельбекова 41а", sul: "Сулейменова 23/5" };
const BOT_USER = "kokshe_7play_bot";

type Cfg = {
  test: boolean; names: Record<string, string>; wheel: string[]; wheelW: Record<string, number>; nbW: Record<string, number>[];
  amW: Record<string, number>; shopW: Record<string, number>; morning: [number, number]; shopMin: number; nbCount: number; nbDays: number;
  topup: number; topupDays: number; sessMin: number; dayLimit: number; bigFrom: number; bigDays: number; jackpot: number;
};

const cors = (req: Request) => {
  const o = req.headers.get("origin") ?? "";
  return { "Access-Control-Allow-Origin": o.endsWith("github.io") || o.includes("langame") ? o : "https://kuandykz.github.io",
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, x-sync-secret", Vary: "Origin" };
};

function normPhone(p: unknown) {
  let d = String(p ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("8")) d = "7" + d.slice(1);
  if (d.length === 10) d = "7" + d;
  return /^7\d{10}$/.test(d) ? d : "";
}
const amt = (id: string) => Number(id.slice(1)) || 0;
function pick(w: Record<string, number>, skip?: (k: string) => boolean) {
  let keys = Object.keys(w);
  if (skip) { const f = keys.filter((k) => !skip(k)); if (f.length) keys = f; }
  const tot = keys.reduce((a, k) => a + w[k], 0);
  let r = Math.random() * tot;
  for (const k of keys) { r -= w[k]; if (r < 0) return k; }
  return keys[0];
}
const nbTable = (c: Cfg, n: number) => n >= c.nbCount ? c.nbW[2] : n % 2 === 0 ? c.nbW[1] : c.nbW[0];
const local = () => new Date(Date.now() + 5 * 3600e3);
const dayStart = () => { const d = local(); d.setUTCHours(0, 0, 0, 0); return new Date(d.getTime() - 5 * 3600e3); };
const ymd = (offset = 0) => new Date(local().getTime() + offset * 864e5).toISOString().slice(0, 10);
const months = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

async function cfg(): Promise<Cfg> {
  const { data } = await db.from("settings").select("value").eq("key", "cases_cfg").single();
  return data!.value as Cfg;
}

// ---------- Telegram initData → телефон игрока Mini App ----------
const enc = new TextEncoder();
async function hmac(key: ArrayBuffer | Uint8Array, data: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}
async function tgUser(raw: string): Promise<number | null> {
  if (!raw || !BOT_TOKEN) return null;
  const p = new URLSearchParams(raw); const hash = p.get("hash"); if (!hash) return null; p.delete("hash");
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const calc = [...new Uint8Array(await hmac(await hmac(enc.encode("WebAppData"), BOT_TOKEN), check))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (calc !== hash || Date.now() / 1000 - Number(p.get("auth_date") || 0) > 86400) return null;
  try { return JSON.parse(p.get("user") ?? "{}").id ?? null; } catch { return null; }
}

// ---------- свежие данные из Langame (пополнение/заказ только что — не ждать синхронизации 5 мин) ----------
const DOMAIN: Record<string, string> = { auel: "1346", sul: "1581" };
const lastFresh: Record<string, number> = {};
async function lgGet(club: string, path: string, params: Record<string, string | number>) {
  const key = Deno.env.get(`LANGAME_KEY_${club.toUpperCase()}`) ?? "";
  if (!key) return { data: [] as any[], pages: 1 };
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const r = await fetch(`https://${DOMAIN[club]}.langame.ru/public_api${path}?${qs}`, { headers: { "X-Request-Token": key, Accept: "application/json" }, signal: AbortSignal.timeout(4000) });
  if (!r.ok) return { data: [] as any[], pages: 1 };
  const j = await r.json();
  return { data: Array.isArray(j.data) ? j.data : [], pages: Number(j.total_pages) || 1 };
}
async function fresh(club: string) {
  if (Date.now() - (lastFresh[club] ?? 0) < 20000) return;
  lastFresh[club] = Date.now();
  const day = ymd();
  try {
    const tops: any[] = [];
    for (let page = 1, pages = 1; page <= Math.min(pages, 5); page++) {
      const r = await lgGet(club, "/balances/list", { date_from: day, date_to: day, page });
      pages = r.pages;
      for (const b of r.data) tops.push({ club_id: club, key: String(b.id ?? `${b.phone}|${b.amount}|${b.date ?? b.date_insert ?? ""}`), phone: normPhone(b.phone) || null, amount: Number(b.amount) || 0, at: String(b.date ?? b.date_insert ?? b.created_at ?? "").slice(0, 10) || day });
      if (!r.data.length) break;
    }
    if (tops.length) await db.from("lg_topups").upsert(tops);
    const map: Record<string, number> = {};
    for (let page = 1, pages = 1; page <= Math.min(pages, 8); page++) {
      const r = await lgGet(club, "/products/expense", { date_from: day, date_to: day, page });
      pages = r.pages;
      for (const x of r.data) {
        if (Number(x.cancel) === 1 || String(x.date).slice(0, 10) !== day) continue;
        const g = String(x.real_guest_id ?? "");
        if (!g || g === "0" || g === "null") continue;
        map[g] = (map[g] ?? 0) + (Number(x.price_sale) || 0) * (Number(x.count) || 1);
      }
      if (!r.data.length) break;
    }
    const rows = Object.entries(map).map(([g, t]) => ({ club_id: club, day, guest_id: Number(g), total: t }));
    if (rows.length) await db.from("lg_orders_day").upsert(rows);
  } catch (e) { console.error("fresh", club, e); }
}

// ---------- данные гостя ----------
async function guest(club: string, phone: string) {
  const { data } = await db.from("lg_guests").select("guest_id, date_insert").eq("club_id", club).eq("phone", phone).order("date_insert", { ascending: false }).limit(1);
  return data?.[0] ?? null;
}
async function used(phone: string, club: string, c: Cfg) {
  const d0 = dayStart();
  const from = new Date(d0.getTime() - Math.max(c.topupDays, c.bigDays) * 864e5).toISOString();
  const { data } = await db.from("cases_log").select("at, club_id, phone, kind, prize, mode").gte("at", from).neq("mode", "тест");
  const out = { wheelN: 0, nbN: 0, nbToday: false, dayToday: false, dayTotal: 0, bigRecent: false, tickets: 0 };
  const wheelFrom = d0.getTime() - (c.topupDays - 1) * 864e5, bigFrom = d0.getTime() - (c.bigDays - 1) * 864e5;
  for (const r of data ?? []) {
    const t = new Date(r.at).getTime();
    if (r.club_id === club && !TEST.includes(r.phone) && r.kind !== "Джекпот") {
      if (r.prize >= c.bigFrom) { if (t >= bigFrom) out.bigRecent = true; } else if (t >= d0.getTime()) out.dayTotal += r.prize;
    }
    if (r.phone !== phone) continue;
    if (r.kind === "Колесо" && r.club_id === club && t >= wheelFrom) out.wheelN++;
    else if (r.kind === "Новичок" && t >= d0.getTime()) out.nbToday = true;
    else if ((r.kind === "Утро" || r.kind === "Магазин") && t >= d0.getTime()) out.dayToday = true;
  }
  const { count } = await db.from("cases_log").select("id", { count: "exact", head: true }).eq("phone", phone).eq("kind", "Новичок");
  out.nbN = count ?? 0;
  const m0 = local(); m0.setUTCDate(1); m0.setUTCHours(0, 0, 0, 0);
  const { count: tk } = await db.from("cases_log").select("id", { count: "exact", head: true }).eq("phone", phone).neq("kind", "Джекпот").neq("mode", "тест").gte("at", new Date(m0.getTime() - 5 * 3600e3).toISOString());
  out.tickets = tk ?? 0;
  return out;
}
async function earnedSpins(club: string, phone: string, c: Cfg) {
  const { data } = await db.from("lg_topups").select("amount").eq("club_id", club).eq("phone", phone).gte("at", ymd(-(c.topupDays - 1))).gte("amount", c.topup);
  return (data ?? []).reduce((a, r) => a + Math.min(4, Math.floor(Number(r.amount) / c.topup)), 0);
}
async function sessMinToday(club: string, guestId: number) {
  const d0 = dayStart(), now = Date.now();
  const { data } = await db.from("lg_sessions").select("start_at, stop_at, packet").eq("club_id", club).eq("guest_id", guestId).gte("start_at", new Date(d0.getTime() - 864e5).toISOString());
  let min = 0;
  for (const s of data ?? []) {
    if (s.packet === -1 || s.packet === -2) continue;
    const st = new Date(s.start_at).getTime(); let en = s.stop_at ? new Date(s.stop_at).getTime() : now; if (en < st) en = now;
    const a = Math.max(st, d0.getTime()), b = Math.min(en, now); if (b > a) min += (b - a) / 6e4;
  }
  return Math.floor(min);
}
async function shopToday(club: string, guestId: number) {
  const { data } = await db.from("lg_orders_day").select("total").eq("club_id", club).eq("day", ymd()).eq("guest_id", guestId).maybeSingle();
  return Math.round(Number(data?.total) || 0);
}
async function nbState(club: string, phone: string, u: Awaited<ReturnType<typeof used>>, c: Cfg) {
  const g = await guest(club, phone);
  if (!g) return { on: false, why: "noacc" };
  const age = g.date_insert ? Math.floor((Date.now() - new Date(g.date_insert).getTime()) / 864e5) : -1;
  if (age < 0 || age >= c.nbDays) return { on: false, why: "old" };
  if (u.nbN >= c.nbCount) return { on: false, why: "done" };
  return { on: true, n: u.nbN, today: u.nbToday, sessMin: u.nbToday ? -1 : await sessMinToday(club, g.guest_id), need: c.sessMin, left: c.nbDays - age, guestId: g.guest_id };
}
async function dailyState(club: string, phone: string, u: Awaited<ReturnType<typeof used>>, nb: any, c: Cfg) {
  const h = local().getUTCHours();
  const out: any = { on: true, today: u.dayToday, morning: !nb.on && h >= c.morning[0] && h < c.morning[1], hour: h, from: c.morning[0], to: c.morning[1],
    sessMin: -1, need: c.sessMin, shop: -1, shopNeed: c.shopMin, amItems: Object.keys(c.amW), shopItems: Object.keys(c.shopW) };
  if (out.today) return out;
  const g = await guest(club, phone);
  if (!g) { out.on = false; return out; }
  if (out.morning) out.sessMin = await sessMinToday(club, g.guest_id);
  out.shop = await shopToday(club, g.guest_id);
  return out;
}
async function bonus(phone: string) {
  const { data } = await db.from("cases_bonus").select("status").eq("phone", phone).maybeSingle();
  if (data) return { linked: true, bonus: data.status === "доступно", user: BOT_USER };
  const { data: p } = await db.from("players").select("id").eq("phone", phone).maybeSingle();
  return p ? { linked: true, bonus: false, user: BOT_USER } : { linked: false, user: BOT_USER, url: `https://t.me/${BOT_USER}/app` };
}
async function myCodes(phone: string) {
  const { data } = await db.from("cases_log").select("code, prize, kind, at").eq("phone", phone).neq("mode", "тест").not("code", "is", null)
    .gte("at", new Date(Date.now() - 7 * 864e5).toISOString()).order("at", { ascending: false }).limit(3);
  return (data ?? []).map((r) => ({ c: r.code, v: r.prize, t: r.kind, tm: new Date(new Date(r.at).getTime() + 5 * 3600e3).toISOString().slice(11, 16) }));
}
// Лента выигрышей, которая мотивирует: только крупные (от 1 000) и призы с бара, по обоим клубам, + итоги месяца.
async function wins(_club: string) {
  const KIND: Record<string, string> = { "Новичок": "Кейс новичка", "Утро": "Утренний кейс", "Магазин": "Кейс за заказ", "Колесо": "Колесо", "Колесо (TG)": "Колесо" };
  const m0 = local(); m0.setUTCDate(1); m0.setUTCHours(0, 0, 0, 0);
  const from = new Date(m0.getTime() - 5 * 3600e3).toISOString();
  const { data } = await db.from("cases_log").select("at, club_id, phone, kind, prize, money").neq("mode", "тест").gte("at", from).order("at", { ascending: false }).limit(2000);
  const rows = (data ?? []).filter((r) => !TEST.includes(r.phone) && KIND[r.kind]);
  let total = 0, bar = 0, best: any = null;
  for (const r of rows) { if (r.money) bar++; else { total += r.prize; if (!best || r.prize > best.prize) best = r; } }
  const m30 = Date.now() - 30 * 864e5;
  let list = rows.filter((r) => r.money || r.prize >= 1000);
  if (list.length < 6) {
    const { data: more } = await db.from("cases_log").select("at, club_id, phone, kind, prize, money").neq("mode", "тест").gte("at", new Date(m30).toISOString()).lt("at", from).or("money.eq.true,prize.gte.1000").order("at", { ascending: false }).limit(10);
    list = list.concat((more ?? []).filter((r) => !TEST.includes(r.phone) && KIND[r.kind]));
  }
  const pack = (r: any) => ({ p: r.phone.slice(-4), t: KIND[r.kind], v: r.prize, m: r.money, club: r.club_id, at: r.at });
  return { total, bar, best: best && pack(best), list: list.slice(0, 6).map(pack) };
}
async function jpWin(phone: string) {
  const { data } = await db.from("cases_jackpot").select("code, month, drawn_at").eq("phone", phone).order("drawn_at", { ascending: false }).limit(1);
  const r = data?.[0];
  return r && Date.now() - new Date(r.drawn_at!).getTime() < 30 * 864e5 ? { code: r.code, month: r.month } : null;
}

async function state(phone: string, club: string) {
  // страница открывается быстро: ждём свежие данные не дольше 1,5 с, остальное догрузится в фоне
  const f = fresh(club);
  await Promise.race([f, new Promise((r) => setTimeout(r, 1500))]);
  // @ts-ignore EdgeRuntime есть в Supabase Edge
  try { EdgeRuntime.waitUntil(f); } catch (_) { /* */ }
  const c = await cfg();
  const u = await used(phone, club, c);
  const earned = await earnedSpins(club, phone, c);
  const nb = await nbState(club, phone, u, c);
  if (nb.on) (nb as any).items = Object.keys(nbTable(c, (nb as any).n + 1));
  const cs = await dailyState(club, phone, u, nb, c);
  const jd = local();
  return {
    phone, club, wheelLeft: Math.max(0, earned - u.wheelN), nb, cs, codes: await myCodes(phone), wins: await wins(club), tickets: u.tickets,
    jackpot: c.jackpot, jpWin: await jpWin(phone), jpDate: "1 " + months[(jd.getUTCMonth() + 1) % 12], test: c.test, tg: await bonus(phone),
    wheel: c.wheel, names: c.names,
  };
}

async function play(phone: string, club: string, kind: string) {
  await fresh(club);
  const c = await cfg();
  if (!["wheel", "nb", "am", "shop"].includes(kind)) return { err: "Этот кейс больше не доступен — обнови страницу" };
  const u = await used(phone, club, c);
  let table = c.wheelW, type = "Колесо", limit = 0;
  if (kind === "wheel") {
    const earned = await earnedSpins(club, phone, c);
    if (earned - u.wheelN <= 0) {
      const b = await bonus(phone);
      if (!b.bonus) return { err: "Пополни от 5 000 ₸ — и крути" };
      type = "Колесо (TG)";
    } else limit = c.topupDays * 100 + earned;
  } else if (kind === "nb") {
    const nb: any = await nbState(club, phone, u, c);
    if (!nb.on) return { err: "Кейсы новичка — для новых гостей в первые " + c.nbDays + " дней" };
    if (nb.today) return { err: "Сегодня кейс уже открыт · следующий — в следующий визит" };
    if (nb.sessMin < nb.need) return { err: `Кейс откроется после ${nb.need} минут игры · осталось ${nb.need - nb.sessMin} мин` };
    table = nbTable(c, nb.n + 1); type = "Новичок";
  } else {
    const nb = await nbState(club, phone, u, c);
    const cs = await dailyState(club, phone, u, nb, c);
    if (cs.today) return { err: "Сегодня кейс уже открыт · следующий — завтра" };
    if (kind === "am") {
      if (nb.on) return { err: "Пока ты новичок — открывай кейсы новичка" };
      if (!cs.morning) return { err: `Утренний кейс — с ${String(cs.from).padStart(2, "0")}:00 до ${cs.to}:00` };
      if (cs.sessMin < cs.need) return { err: `Кейс откроется после ${cs.need} минут игры · осталось ${cs.need - Math.max(0, cs.sessMin)} мин` };
      table = c.amW; type = "Утро";
    } else {
      if (cs.shop < cs.shopNeed) return { err: `Закажи в магазине с ПК ещё на ${cs.shopNeed - Math.max(0, cs.shop)} ₸ — и кейс твой` };
      table = c.shopW; type = "Магазин";
    }
  }
  let id = pick(table);
  if (amt(id) >= c.bigFrom && u.bigRecent) id = pick(table, (k) => amt(k) >= c.bigFrom);
  if (amt(id) < c.bigFrom && u.dayTotal + amt(id) > c.dayLimit) {
    const low = Object.keys(table).sort((a, b) => amt(a) - amt(b)).slice(0, 2);
    id = pick(table, (k) => !low.includes(k));
  }
  // Номинал закончился в пуле — выбираем другой (право на открытие не тратится: cases_issue ничего не записал).
  const empty = new Set<string>();
  let r: any;
  for (let t = 0; t < 4; t++) {
    const { data, error } = await db.rpc("cases_issue", { p_phone: phone, p_club: club, p_kind: type, p_nominal: id, p_prize: amt(id), p_money: id[0] === "m", p_limit: limit, p_mode: c.test ? "тест" : "" });
    if (error) throw error;
    r = data;
    if (!r.empty) break;
    empty.add(id);
    const rest = Object.keys(table).filter((k) => !empty.has(k) && amt(k) <= Math.max(amt(id), 1000));
    if (!rest.length) break;
    id = pick(Object.fromEntries(rest.map((k) => [k, table[k]])));
  }
  if (r.err) return { err: r.err };
  const val = amt(id), money = id[0] === "m";
  let sector = -1;
  if (kind === "wheel") { const idx: number[] = []; c.wheel.forEach((x, i) => { if (x === id) idx.push(i); }); sector = idx[Math.floor(Math.random() * idx.length)]; }
  if (!c.test && val >= 1000) await postWin(club, phone, val, money, type);
  return { ok: true, id, val, money, name: c.names[id] ?? "", sector, code: r.code, test: c.test, tgUsed: type === "Колесо (TG)" };
}

async function postWin(club: string, phone: string, val: number, money: boolean, type: string) {
  const { data } = await db.from("settings").select("value").eq("key", "group_topics").maybeSingle();
  const g = data?.value as { chat_id?: number; top?: number } | undefined;
  if (!g?.chat_id || !BOT_TOKEN) return;
  const text = `🔥 Крупный выигрыш!\nГость …${phone.slice(-4)} забрал ${String(val).replace(/\B(?=(\d{3})+(?!\d))/g, " ")}${money ? " ₸" : " бонусов"} — ${type === "Новичок" ? "кейс новичка" : "колесо фортуны"}, ${CLUB_NAME[club]}.\n\nТвой ход: баннер с колесом на ПК в клубе 🎁`;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: g.chat_id, message_thread_id: g.top, text }) }).catch(() => {});
}

// ---------- обмен с Apps Script ----------
async function sync(b: any) {
  const out: any = {};
  // 1) пул: новые коды из таблицы (пополнение пула), выданные в таблице — помечаем
  if (Array.isArray(b.pool)) {
    const rows = b.pool.filter((r: any[]) => r[0] && r[2]).map((r: any[]) => ({ code: String(r[0]), status: r[1] === "выдан" ? "issued" : "free", nominal: String(r[2]), club_id: r[3] === "sul" ? "sul" : "auel" }));
    const { data: have } = await db.from("cases_pool").select("code, status");
    const st = new Map((have ?? []).map((x) => [x.code, x.status]));
    const ins = rows.filter((r: any) => !st.has(r.code));
    const iss = rows.filter((r: any) => r.status === "issued" && st.get(r.code) === "free").map((r: any) => r.code);
    for (let i = 0; i < ins.length; i += 500) await db.from("cases_pool").insert(ins.slice(i, i + 500));
    for (let i = 0; i < iss.length; i += 200) await db.from("cases_pool").update({ status: "issued" }).in("code", iss.slice(i, i + 200));
    out.pool_new = ins.length; out.pool_marked = iss.length;
  }
  // 2) журнал из таблицы (перенос истории: 1 раз)
  if (Array.isArray(b.log)) {
    const rows = b.log.map((r: any[]) => {
      const m = String(r[0]).match(/(\d+)\.(\d+)\.(\d+)\s+(\d+):(\d+):?(\d+)?/);
      const at = m ? `${m[3]}-${m[2]}-${m[1]}T${m[4].padStart(2, "0")}:${m[5]}:${m[6] ?? "00"}+05:00` : new Date().toISOString();
      return { at, club_id: r[1] === "sul" ? "sul" : "auel", phone: String(r[2]), kind: String(r[3]), prize: Number(String(r[4]).replace(/\D/g, "")) || 0,
        code: r[5] ? String(r[5]) : null, mode: String(r[6] ?? ""), money: r[7] === "деньги", src: "sheet" };
    });
    const { count } = await db.from("cases_log").select("id", { count: "exact", head: true }).eq("src", "sheet");
    if (!count) for (let i = 0; i < rows.length; i += 500) await db.from("cases_log").insert(rows.slice(i, i + 500));
    out.log_imported = count ? 0 : rows.length;
  }
  // 3) бонус-вращения: сначала отдаём использованные у нас, потом принимаем состояние таблицы
  const since = b.bonus_since ? new Date(b.bonus_since).toISOString() : new Date(Date.now() - 864e5).toISOString();
  const { data: usedB } = await db.from("cases_bonus").select("phone, updated_at").eq("status", "использовано").gte("updated_at", since);
  out.bonus_used = (usedB ?? []).map((x) => x.phone);
  if (Array.isArray(b.bonus)) {
    const usedNow = new Set(out.bonus_used);
    const rows = b.bonus.filter((r: any[]) => normPhone(r[0]) && r[2] === "подписан" && !usedNow.has(normPhone(r[0])))
      .map((r: any[]) => ({ phone: normPhone(r[0]), status: r[1] === "доступно" ? "доступно" : "использовано", chat_id: Number(r[3]) || null, updated_at: new Date().toISOString() }));
    for (let i = 0; i < rows.length; i += 500) await db.from("cases_bonus").upsert(rows.slice(i, i + 500));
    out.bonus_rows = rows.length;
  }
  // 4) новые открытия у нас → в таблицу «Кейсы: открытия» (сводка, пульт, джекпот остаются в Apps Script)
  const after = Number(b.log_after_id) || 0;
  const { data: news } = await db.from("cases_log").select("id, at, club_id, phone, kind, prize, code, mode, money").eq("src", "supabase").gt("id", after).order("id").limit(500);
  out.log = (news ?? []).map((r) => [r.id, new Date(new Date(r.at).getTime() + 5 * 3600e3).toISOString().replace(/^(\d+)-(\d+)-(\d+)T(\d+:\d+:\d+).*/, "$3.$2.$1 $4"), r.club_id, r.phone, r.kind, r.prize, r.code, r.mode, r.money ? "деньги" : "бонусы"]);
  out.now = new Date().toISOString();
  return out;
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...h, "content-type": "application/json" } });
  if (req.method !== "POST") return json({ ok: true, service: "7play-cases" });
  try {
    const b = await req.json().catch(() => ({}));
    if (b.action === "sync") {
      const { data: sec } = await db.from("settings").select("value").eq("key", "cases_sync_secret").maybeSingle();
      const secret = String(sec?.value ?? "");
      if (secret.length < 20 || req.headers.get("x-sync-secret") !== secret) return json({ error: "forbidden" }, 403);
      return json(await sync(b));
    }
    const club = b.club === "sul" ? "sul" : "auel";
    let phone = "";
    const tg = await tgUser(String(b.initData ?? ""));
    if (tg) {
      const { data: p } = await db.from("players").select("phone").eq("tg_id", tg).maybeSingle();
      phone = p?.phone ?? "";
      if (!phone) return json({ err: "Привяжи номер в профиле приложения — так мы найдём твой аккаунт в клубе", need_phone: true });
    } else phone = normPhone(b.phone);
    if (!phone) return json({ err: "Введи номер, на который зарегистрирован аккаунт в клубе" });
    if (TEST.includes(phone)) return json({ err: "Тестовый номер отключён — войди под своим номером" });
    if (phone === DEMO) return json({ err: "Демо-режим доступен на старой странице" });
    if (b.action === "state") return json(await state(phone, club));
    if (b.action === "play") return json(await play(phone, club, String(b.kind)));
    return json({ err: "action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ err: "Ошибка сервера — попробуй ещё раз" }, 500);
  }
});
