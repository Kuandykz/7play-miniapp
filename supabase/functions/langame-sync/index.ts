// 7PLAY — синхронизация Langame → Supabase. Запускается по расписанию (pg_cron, каждые 5 минут).
// Каждый запуск за ~45 с:
//  1) сессии за вчера и сегодня (явка «в клубе сейчас», свежие часы) — каждый раз;
//  2) сессии текущего месяца — по кускам страниц, полный проход раз в 3 часа;
//  3) список гостей (телефон → guest_id) — по кускам, полный проход раз в сутки; затем привязка игроков.
// Ключи Langame: секреты LANGAME_KEY_AUEL, LANGAME_KEY_SUL. Домены — в таблице clubs.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const BUDGET_MS = 45_000;
let t0 = Date.now();
const left = () => BUDGET_MS - (Date.now() - t0);

type Club = { id: string; domain: string; key: string };

async function clubs(): Promise<Club[]> {
  const { data } = await db.from("clubs").select("id, langame_domain");
  return (data ?? [])
    .map((c) => ({ id: c.id, domain: c.langame_domain, key: Deno.env.get(`LANGAME_KEY_${c.id.toUpperCase()}`) ?? "" }))
    .filter((c) => c.domain && c.key);
}

async function lg(c: Club, path: string, params: Record<string, string | number>) {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const url = `https://${c.domain}.langame.ru/public_api${path}?${qs}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, { headers: { "X-Request-Token": c.key, Accept: "application/json" } });
    if (r.status === 429 || r.status >= 500) {
      await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
      continue;
    }
    if (r.status === 403) throw new Error(`${c.id}: 403 — ключ Langame не принят`);
    if (!r.ok) throw new Error(`${c.id}: HTTP ${r.status}`);
    const j = await r.json();
    if (j.status === false) throw new Error(`${c.id}: status=false ${JSON.stringify(j).slice(0, 200)}`);
    return { data: Array.isArray(j.data) ? j.data : [], pages: Number(j.total_pages) || 1 };
  }
  throw new Error(`${c.id}: Langame не отвечает`);
}

// Langame отдаёт местное время клуба (UTC+5) без зоны
function ts(s: unknown): string | null {
  const m = String(s ?? "").match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? "00"}:${m[5] ?? "00"}:${m[6] ?? "00"}+05:00`;
}
function phone(p: unknown): string | null {
  let d = String(p ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("8")) d = "7" + d.slice(1);
  if (d.length === 10) d = "7" + d;
  return d.length === 11 && d.startsWith("7") ? d : null;
}
function ymd(offsetDays = 0): string {
  const d = new Date(Date.now() + 5 * 3600e3 + offsetDays * 864e5);
  return d.toISOString().slice(0, 10);
}

async function saveSessions(c: Club, rows: any[]) {
  const seen = new Set<number>();
  const out = [];
  for (const s of rows) {
    const id = Number(s.id), gid = Number(s.guest_id), st = ts(s.date_start);
    if (!id || !gid || !st || seen.has(id)) continue;
    seen.add(id);
    out.push({
      club_id: c.id, session_id: id, guest_id: gid, start_at: st,
      stop_at: s.date_stop ? ts(s.date_stop) : null, packet: s.packet == null ? null : Number(s.packet),
      synced_at: new Date().toISOString(),
    });
  }
  for (let i = 0; i < out.length; i += 500) {
    const { error } = await db.from("lg_sessions").upsert(out.slice(i, i + 500));
    if (error) throw error;
  }
  return out.length;
}

async function syncRecent(c: Club) {
  let page = 1, pages = 1, n = 0;
  do {
    const r = await lg(c, "/guests/sessions", { date_from: ymd(-1), date_to: ymd(0), page });
    n += await saveSessions(c, r.data);
    pages = r.pages;
    if (!r.data.length) break;
    page++;
  } while (page <= pages && left() > 5000);
  return n;
}

async function state(club: string, kind: string) {
  const { data } = await db.from("lg_sync").select("*").eq("club_id", club).eq("kind", kind).single();
  return data!;
}
async function setState(club: string, kind: string, patch: Record<string, unknown>) {
  await db.from("lg_sync").update({ ...patch, last_run: new Date().toISOString() }).eq("club_id", club).eq("kind", kind);
}

// Постраничный проход, продолжается со следующего запуска. Пауза после полного прохода — restMs.
async function resumable(c: Club, kind: string, restMs: number, fetchPage: (p: number) => Promise<{ data: any[]; pages: number }>, save: (rows: any[]) => Promise<number>) {
  const st = await state(c.id, kind);
  if (st.next_page === 1 && st.last_full && Date.now() - new Date(st.last_full).getTime() < restMs) return 0;
  let page = st.next_page, pages = st.pages ?? 1, n = 0;
  try {
    while (left() > 8000) {
      const r = await fetchPage(page);
      n += await save(r.data);
      pages = r.pages;
      if (!r.data.length || page >= pages) {
        await setState(c.id, kind, { next_page: 1, pages, last_full: new Date().toISOString(), last_error: null });
        return n;
      }
      page++;
    }
    await setState(c.id, kind, { next_page: page, pages, last_error: null });
  } catch (e) {
    await setState(c.id, kind, { next_page: page, last_error: String((e as Error).message ?? e).slice(0, 300) });
    throw e;
  }
  return n;
}

// ФИО гостя из Langame (для «Топа месяца»: показываем «Имя Ф.»)
function guestName(g: any): string | null {
  const fio = g.fio ?? g.full_name ?? g.fullname ?? [g.surname ?? g.last_name ?? g.lastname, g.name ?? g.first_name ?? g.firstname, g.patronymic ?? g.middle_name].filter(Boolean).join(" ");
  const v = String(fio ?? "").trim();
  return v ? v.slice(0, 80) : null;
}
let keysLogged = false;
async function saveGuests(c: Club, rows: any[]) {
  if (!keysLogged && rows[0]) { keysLogged = true; console.log("guest keys:", Object.keys(rows[0]).join(",")); }
  const out = rows
    .filter((g) => Number(g.guest_id ?? g.id))
    .map((g) => ({
      club_id: c.id, guest_id: Number(g.guest_id ?? g.id), phone: phone(g.phone),
      name: guestName(g),
      date_insert: ts(g.date_insert), synced_at: new Date().toISOString(),
    }));
  for (let i = 0; i < out.length; i += 500) {
    const { error } = await db.from("lg_guests").upsert(out.slice(i, i + 500));
    if (error) throw error;
  }
  return out.length;
}

// Кейсы: пополнения за последние 3 дня (колесо: 1 вращение за каждые 5 000 в одном пополнении).
async function syncTopups(c: Club) {
  let page = 1, pages = 1, n = 0;
  do {
    const r = await lg(c, "/balances/list", { date_from: ymd(-2), date_to: ymd(0), page });
    const out = r.data.map((b: any) => {
      const at = String(b.date ?? b.date_insert ?? b.created_at ?? "").slice(0, 10) || ymd(0);
      return { club_id: c.id, key: String(b.id ?? `${b.phone}|${b.amount}|${b.date ?? b.date_insert ?? ""}`), phone: phone(b.phone), amount: Number(b.amount) || 0, at };
    });
    if (out.length) { const { error } = await db.from("lg_topups").upsert(out); if (error) throw error; }
    n += out.length; pages = r.pages;
    if (!r.data.length) break;
    page++;
  } while (page <= pages && left() > 5000);
  return n;
}
// Кейсы: заказы с ПК за сегодня (покупки, привязанные к аккаунту гостя).
async function syncOrders(c: Club) {
  const day = ymd(0), map: Record<string, number> = {};
  let page = 1, pages = 1;
  do {
    const r = await lg(c, "/products/expense", { date_from: day, date_to: day, page });
    for (const x of r.data) {
      if (Number(x.cancel) === 1 || String(x.date).slice(0, 10) !== day) continue;
      const g = String(x.real_guest_id ?? "");
      if (!g || g === "0" || g === "null") continue;
      map[g] = (map[g] ?? 0) + (Number(x.price_sale) || 0) * (Number(x.count) || 1);
    }
    pages = r.pages;
    if (!r.data.length) break;
    page++;
  } while (page <= pages && left() > 5000);
  const out = Object.entries(map).map(([g, t]) => ({ club_id: c.id, day, guest_id: Number(g), total: Math.round(t) }));
  if (out.length) { const { error } = await db.from("lg_orders_day").upsert(out); if (error) throw error; }
  return out.length;
}
// Новые гости (для кейсов новичка) — первая и последняя страница списка каждый запуск.
async function syncGuestsTail(c: Club) {
  const first = await lg(c, "/guests/list", { page: 1 });
  let n = await saveGuests(c, first.data);
  if (first.pages > 1) { const last = await lg(c, "/guests/list", { page: first.pages }); n += await saveGuests(c, last.data); }
  return n;
}

Deno.serve(async (req) => {
  t0 = Date.now();
  // Доступ: секрет расписания из Vault (заголовок x-cron-secret)
  const { data: secret } = await db.rpc("cron_secret");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return new Response("forbidden", { status: 403 });

  const report: Record<string, unknown> = {};
  const list = await clubs();
  if (!list.length) return Response.json({ ok: false, error: "Нет ключей Langame (LANGAME_KEY_AUEL / LANGAME_KEY_SUL)" });

  for (const c of list) {
    try { report[`${c.id}_recent`] = await syncRecent(c); } catch (e) { report[`${c.id}_recent_err`] = String(e); }
  }
  for (const c of list) {
    if (left() < 12000) break;
    try { report[`${c.id}_topups`] = await syncTopups(c); } catch (e) { report[`${c.id}_topups_err`] = String(e); }
    try { report[`${c.id}_orders`] = await syncOrders(c); } catch (e) { report[`${c.id}_orders_err`] = String(e); }
    try { report[`${c.id}_gtail`] = await syncGuestsTail(c); } catch (e) { report[`${c.id}_gtail_err`] = String(e); }
  }
  const m0 = ymd(0).slice(0, 8) + "01";
  for (const c of list) {
    if (left() < 10000) break;
    try {
      report[`${c.id}_month`] = await resumable(c, "sessions", 3 * 3600e3,
        (page) => lg(c, "/guests/sessions", { date_from: m0, date_to: ymd(0), page }), (rows) => saveSessions(c, rows));
    } catch (e) { report[`${c.id}_month_err`] = String(e); }
  }
  // Прошлый месяц — для правила «уровень держится ещё месяц» и «рывка месяца». Раз в сутки.
  const pm = new Date(Date.now() + 5 * 3600e3); pm.setUTCDate(1); pm.setUTCMonth(pm.getUTCMonth() - 1);
  const pm0 = pm.toISOString().slice(0, 10);
  const pm1 = new Date(Date.UTC(pm.getUTCFullYear(), pm.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  for (const c of list) {
    if (left() < 10000) break;
    try {
      report[`${c.id}_prev`] = await resumable(c, "sessions_prev", 24 * 3600e3,
        (page) => lg(c, "/guests/sessions", { date_from: pm0, date_to: pm1, page }), (rows) => saveSessions(c, rows));
    } catch (e) { report[`${c.id}_prev_err`] = String(e); }
  }
  for (const c of list) {
    if (left() < 10000) break;
    try {
      report[`${c.id}_guests`] = await resumable(c, "guests", 24 * 3600e3,
        (page) => lg(c, "/guests/list", { page }), (rows) => saveGuests(c, rows));
    } catch (e) { report[`${c.id}_guests_err`] = String(e); }
  }
  const { data: linked } = await db.rpc("link_players_langame");
  report.linked = linked;
  report.ms = Date.now() - t0;
  return Response.json({ ok: true, ...report });
});
