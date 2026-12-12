// Вызовы 1v1 / 2v2 / 5v5, команды 2v2 и 5v5, чат матча, результат и подтверждение.
import { ApiError, db, DIV_ORDER, matchClub, Me, notify, staffFor } from "./shared.ts";

const FORMATS = ["1v1", "2v2", "5v5"];
const FASTCUP_RE = /^https:\/\/([a-z0-9-]+\.)*fastcup\.net\/\S+$/i;
const TEAM_SIZE: Record<string, number> = { "1v1": 1, "2v2": 2, "5v5": 5 };

type Team = { id: string; name: string; format: string; captain_id: string; solo: boolean; division: string; members: { id: string; nick: string; accepted: boolean }[] };

async function teams(ids: string[]): Promise<Record<string, Team>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return {};
  const { data: ts } = await db.from("teams").select("id, name, format, captain_id, solo").in("id", uniq);
  const { data: ms } = await db.from("team_members").select("team_id, accepted, players(id, nick, division)").in("team_id", uniq);
  const out: Record<string, Team> = {};
  for (const t of ts ?? []) out[t.id] = { ...t, division: "start", members: [] };
  for (const m of (ms ?? []) as any[]) {
    const t = out[m.team_id];
    if (!t || !m.players) continue;
    t.members.push({ id: m.players.id, nick: m.players.nick, accepted: m.accepted });
    if (m.accepted && DIV_ORDER[m.players.division] > DIV_ORDER[t.division]) t.division = m.players.division;
  }
  return out;
}
async function team(id: string) {
  const t = (await teams([id]))[id];
  if (!t) throw new ApiError("no_team", "Команда не найдена", 404);
  return t;
}
const full = (t: Team) => t.members.filter((m) => m.accepted).length === TEAM_SIZE[t.format];
const memberIds = (t: Team) => t.members.filter((m) => m.accepted).map((m) => m.id);

async function soloTeam(playerId: string) {
  const { data } = await db.from("teams").select("id").eq("captain_id", playerId).eq("format", "1v1").eq("solo", true).single();
  return data!.id as string;
}
/** Команда игрока в формате, где он капитан (для 2v2 — полная). */
async function myTeam(me: Me, format: string): Promise<Team> {
  if (format === "1v1") return team(await soloTeam(me.id));
  const { data } = await db.from("teams").select("id").eq("captain_id", me.id).eq("format", format).eq("solo", false);
  for (const r of data ?? []) {
    const t = await team(r.id);
    if (full(t)) return t;
  }
  throw new ApiError("no_team", `Для ${format} нужна своя полная команда — создай её в профиле: Команды ${format}`);
}
async function playerByNick(nick: string) {
  const { data } = await db.from("players").select("id, nick, division").eq("nick", nick.trim()).maybeSingle();
  if (!data) throw new ApiError("no_player", "Игрок с таким ником не найден", 404);
  return data;
}

async function matchRow(id: string) {
  const { data } = await db.from("matches").select("*").eq("id", id).maybeSingle();
  if (!data) throw new ApiError("no_match", "Матч не найден", 404);
  return data;
}
async function sysMsg(matchId: string, body: string) {
  await db.from("match_messages").insert({ match_id: matchId, player_id: null, body });
}
function side(m: any, ts: Record<string, Team>, me: Me): "a" | "b" | null {
  if (ts[m.team_a]?.members.some((x) => x.id === me.id && x.accepted)) return "a";
  if (m.team_b && ts[m.team_b]?.members.some((x) => x.id === me.id && x.accepted)) return "b";
  return null;
}
const isCaptain = (t: Team | undefined, me: Me) => !!t && t.captain_id === me.id;
const label = (t?: Team) => (t ? t.name : "—");

function view(m: any, ts: Record<string, Team>, me: Me) {
  const s = side(m, ts, me);
  const capA = isCaptain(ts[m.team_a], me), capB = isCaptain(ts[m.team_b], me);
  const myCap = (s === "a" && capA) || (s === "b" && capB);
  return {
    id: m.id, format: m.format, kind: m.kind, status: m.status, note: m.note,
    a: ts[m.team_a] ? { name: ts[m.team_a].name, division: ts[m.team_a].division, members: ts[m.team_a].members.filter((x) => x.accepted).map((x) => x.nick) } : null,
    b: ts[m.team_b] ? { name: ts[m.team_b].name, division: ts[m.team_b].division, members: ts[m.team_b].members.filter((x) => x.accepted).map((x) => x.nick) } : null,
    open_division: m.open_division, scheduled_at: m.scheduled_at, created_at: m.created_at,
    room: m.fastcup_room_url, match_url: m.fastcup_match_url, score_a: m.score_a, score_b: m.score_b,
    winner: m.winner ? (m.winner === m.team_a ? "a" : "b") : null, rated: m.rated, presence_ok: m.presence_ok,
    my_side: s,
    cup: m.kind === "cup" ? { id: m.cup_id, round: m.cup_round, deadline: m.deadline, slots: m.slots } : null,
    can: {
      accept: m.kind !== "cup" && ((m.status === "pending" && capB) || (m.status === "open" && !s)),
      decline: m.kind !== "cup" && m.status === "pending" && capB,
      cancel: m.kind !== "cup" && ["open", "pending"].includes(m.status) && capA,
      slots: m.kind === "cup" && m.status === "pending" && capA && !m.slots,
      pick: m.kind === "cup" && m.status === "pending" && capB && !!m.slots,
      room: m.status === "accepted" && myCap,
      report: m.status === "accepted" && myCap && (m.kind !== "cup" || Date.now() >= new Date(m.scheduled_at).getTime() - 10 * 60e3),
      confirm: m.status === "reported" && myCap && side(m, ts, { ...me, id: m.reported_by }) !== s,
      dispute: m.status === "reported" && myCap && side(m, ts, { ...me, id: m.reported_by }) !== s,
      chat: !!s,
    },
  };
}

/** Матчи играются на FASTCUP: без ссылки на профиль вызовы и кубки недоступны. */
async function needFastcup(ids: string[]) {
  const { data } = await db.from("players").select("nick, fastcup_url").in("id", ids);
  const miss = (data ?? []).filter((p) => !p.fastcup_url).map((p) => p.nick);
  if (miss.length) throw new ApiError("no_fastcup", `${miss.join(", ")}: добавь ссылку на профиль FASTCUP в профиле — матчи играем там`);
}

export { teams, team, myTeam, view, matchRow, sysMsg, memberIds, isCaptain, full, needFastcup };

export const matchActions: Record<string, (me: Me, b: Record<string, unknown>) => Promise<unknown>> = {
  // ---------- поиск соперника ----------
  async players_search(me, b) {
    const q = String(b.q ?? "").trim();
    if (q.length < 2) return { players: [] };
    const { data } = await db.from("players").select("nick, division, club_id").ilike("nick", `${q.replace(/[%_]/g, "")}%`).neq("id", me.id).eq("banned", false).limit(10);
    return { players: data ?? [] };
  },

  // ---------- команды 2v2 и 5v5 ----------
  async team_list(me) {
    const { data } = await db.from("team_members").select("team_id, accepted, teams!inner(solo)").eq("player_id", me.id).eq("teams.solo", false);
    const ts = await teams((data ?? []).map((r: any) => r.team_id));
    return {
      teams: Object.values(ts).map((t) => ({ id: t.id, name: t.name, format: t.format, division: t.division, captain: t.captain_id === me.id, full: full(t),
        members: t.members.map((m) => ({ nick: m.nick, accepted: m.accepted })),
        invited: !t.members.find((m) => m.id === me.id)?.accepted })),
    };
  },
  async team_create(me, b) {
    const name = String(b.name ?? "").trim();
    if (!/^[A-Za-zА-Яа-яЁё0-9_ .\-]{3,20}$/.test(name)) throw new ApiError("bad_name", "Название: 3–20 символов");
    const format = b.format === "5v5" ? "5v5" : "2v2";
    const { count } = await db.from("teams").select("id", { count: "exact", head: true }).eq("captain_id", me.id).eq("format", format).eq("solo", false);
    if ((count ?? 0) >= 1) throw new ApiError("has_team", `У тебя уже есть команда ${format}`);
    const { data: t, error } = await db.from("teams").insert({ format, name, captain_id: me.id }).select("id").single();
    if (error) throw error;
    await db.from("team_members").insert({ team_id: t.id, player_id: me.id, accepted: true });
    return matchActions.team_list(me, {});
  },
  async team_invite(me, b) {
    const t = await team(String(b.team_id));
    if (!isCaptain(t, me)) throw new ApiError("not_captain", "Приглашать может только капитан");
    if (t.members.length >= TEAM_SIZE[t.format]) throw new ApiError("team_full", "В команде нет мест");
    const p = await playerByNick(String(b.nick ?? ""));
    if (p.id === me.id) throw new ApiError("self", "Нельзя пригласить себя");
    const { error } = await db.from("team_members").insert({ team_id: t.id, player_id: p.id, accepted: false });
    if (error) throw new ApiError("already", "Игрок уже приглашён");
    await notify([p.id], `${me.nick} зовёт тебя в команду «${t.name}» (${t.format})`, "teams");
    return matchActions.team_list(me, {});
  },
  async team_respond(me, b) {
    const t = await team(String(b.team_id));
    if (!t.members.some((m) => m.id === me.id)) throw new ApiError("no_invite", "Приглашения нет", 404);
    if (b.accept) {
      await db.from("team_members").update({ accepted: true }).eq("team_id", t.id).eq("player_id", me.id);
      await notify([t.captain_id], `${me.nick} вступил в команду «${t.name}»`, "teams", false);
    } else {
      await db.from("team_members").delete().eq("team_id", t.id).eq("player_id", me.id);
    }
    return matchActions.team_list(me, {});
  },
  async team_leave(me, b) {
    const t = await team(String(b.team_id));
    if (isCaptain(t, me)) {
      const { count } = await db.from("matches").select("id", { count: "exact", head: true }).or(`team_a.eq.${t.id},team_b.eq.${t.id}`);
      if ((count ?? 0) > 0) throw new ApiError("has_matches", "У команды есть матчи — её нельзя удалить, можно заменить напарника");
      await db.from("teams").delete().eq("id", t.id);
    } else {
      await db.from("team_members").delete().eq("team_id", t.id).eq("player_id", me.id);
    }
    return matchActions.team_list(me, {});
  },

  // ---------- вызовы ----------
  async challenge_create(me, b) {
    const format = String(b.format ?? "1v1");
    if (!FORMATS.includes(format)) throw new ApiError("bad_format", "Формат: 1v1, 2v2 или 5v5");
    const mine = await myTeam(me, format);
    await needFastcup(memberIds(mine));
    let when: string | null = null;
    if (b.when) {
      const d = new Date(String(b.when));
      if (isNaN(+d) || +d < Date.now() - 10 * 60e3 || +d > Date.now() + 7 * 864e5) throw new ApiError("bad_time", "Время — в ближайшие 7 дней");
      when = d.toISOString();
    }
    const row: Record<string, unknown> = { format, kind: "challenge", team_a: mine.id, created_by: me.id, scheduled_at: when, club_a: me.club_id };
    let opp: Team | null = null;
    if (b.opponent) {
      const p = await playerByNick(String(b.opponent));
      if (memberIds(mine).includes(p.id)) throw new ApiError("self", "Нельзя вызвать свою команду");
      if (format === "1v1") opp = await team(await soloTeam(p.id));
      else {
        const { data } = await db.from("teams").select("id").eq("captain_id", p.id).eq("format", format).eq("solo", false);
        for (const r of data ?? []) { const t = await team(r.id); if (full(t)) { opp = t; break; } }
        if (!opp) throw new ApiError("no_opp_team", `У ${p.nick} нет полной команды ${format}`);
      }
      const { count } = await db.from("matches").select("id", { count: "exact", head: true })
        .in("status", ["pending", "accepted", "reported"]).eq("team_a", mine.id).eq("team_b", opp.id);
      if ((count ?? 0) > 0) throw new ApiError("dup", "С этим соперником уже есть активный вызов");
      Object.assign(row, { team_b: opp.id, status: "pending" });
    } else {
      const { count } = await db.from("matches").select("id", { count: "exact", head: true }).eq("status", "open").eq("team_a", mine.id);
      if ((count ?? 0) >= 1) throw new ApiError("dup", "У тебя уже висит открытый вызов");
      Object.assign(row, { status: "open", open_division: mine.division });
    }
    const { data: m, error } = await db.from("matches").insert(row).select("*").single();
    if (error) throw error;
    const t = when ? new Date(when).toLocaleString("ru-RU", { timeZone: "Asia/Almaty", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "сейчас";
    await sysMsg(m.id, `Вызов ${format}: ${mine.name}${opp ? " → " + opp.name : " (открытый)"}, время: ${t}`);
    if (opp) await notify([opp.captain_id], `${mine.name} вызывает тебя на ${format} (${t}). Принять?`, `match_${m.id}`);
    else await db.from("feed").insert({ kind: "open_challenge", payload: { match_id: m.id, team: mine.name, format, division: mine.division, when } });
    return { match: view(m, await teams([m.team_a, m.team_b]), me) };
  },

  async challenge_accept(me, b) {
    const m = await matchRow(String(b.match_id));
    if (m.status === "pending") {
      const opp = await team(m.team_b);
      if (!isCaptain(opp, me)) throw new ApiError("not_captain", "Принять может капитан вызванной команды");
      await needFastcup(memberIds(opp));
    } else if (m.status === "open") {
      const mine = await myTeam(me, m.format);
      if (mine.id === m.team_a) throw new ApiError("self", "Это твой вызов");
      await needFastcup(memberIds(mine));
      const a = await team(m.team_a);
      if (Math.abs(DIV_ORDER[a.division] - DIV_ORDER[mine.division]) > 1) throw new ApiError("division", "Этот вызов для другого дивизиона");
      const { data: upd } = await db.from("matches").update({ team_b: mine.id, status: "pending" }).eq("id", m.id).eq("status", "open").select("id");
      if (!upd?.length) throw new ApiError("taken", "Вызов уже принял кто-то другой");
    } else throw new ApiError("state", "Вызов уже неактуален");
    const { data: acc } = await db.from("matches").update({ status: "accepted", accepted_at: new Date().toISOString(), club_b: me.club_id })
      .eq("id", m.id).eq("status", "pending").select("*").single();
    const ts = await teams([acc.team_a, acc.team_b]);
    await sysMsg(m.id, `${ts[acc.team_b].name} принял вызов. Капитан ${ts[acc.team_a].name}: создай комнату на FASTCUP и кинь ссылку сюда.`);
    await notify([ts[acc.team_a].captain_id], `${ts[acc.team_b].name} принял твой вызов ${acc.format}! Создай комнату на FASTCUP.`, `match_${m.id}`);
    // Матч на будущее время: просим забронировать ПК и напоминаем за час.
    if (acc.scheduled_at && new Date(acc.scheduled_at).getTime() > Date.now() + 30 * 60e3) {
      const at = new Date(acc.scheduled_at);
      const fmt = at.toLocaleString("ru-RU", { timeZone: "Asia/Almaty", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      const all = [...memberIds(ts[acc.team_a]), ...memberIds(ts[acc.team_b])];
      await notify(all, `📅 Матч ${ts[acc.team_a].name} vs ${ts[acc.team_b].name}: ${fmt}. Забронируй ПК заранее — кнопка «Забронировать» в матче.`, `match_${m.id}`);
      const remind = new Date(at.getTime() - 60 * 60e3);
      if (remind.getTime() > Date.now()) {
        const { data: tg } = await db.from("players").select("tg_id").in("id", all);
        await db.from("outbox").insert((tg ?? []).map((p) => ({ tg_id: p.tg_id, text: `⏰ Через час матч: ${ts[acc.team_a].name} vs ${ts[acc.team_b].name}. ПК забронирован?`, urgent: true, send_after: remind.toISOString(), button: { text: "Открыть матч", startapp: `match_${m.id}` } })));
      }
    }
    return { match: view(acc, ts, me) };
  },

  async challenge_decline(me, b) {
    const m = await matchRow(String(b.match_id));
    const ts = await teams([m.team_a, m.team_b]);
    const capA = isCaptain(ts[m.team_a], me), capB = isCaptain(ts[m.team_b], me);
    if (!((["open", "pending"].includes(m.status) && capA) || (m.status === "pending" && capB))) throw new ApiError("state", "Отменить уже нельзя");
    const { data: c } = await db.from("matches").update({ status: "cancelled", note: capA ? "Отменён автором" : "Соперник отказался" }).eq("id", m.id).select("*").single();
    if (capB) await notify([ts[m.team_a].captain_id], `${ts[m.team_b].name} отказался от вызова`, `match_${m.id}`, false);
    return { match: view(c, ts, me) };
  },

  async matches_list(me) {
    const { data: tm } = await db.from("team_members").select("team_id").eq("player_id", me.id).eq("accepted", true);
    const myTeams = (tm ?? []).map((r) => r.team_id);
    const { data: mine } = myTeams.length
      ? await db.from("matches").select("*").or(`team_a.in.(${myTeams.join(",")}),team_b.in.(${myTeams.join(",")})`)
          .order("created_at", { ascending: false }).limit(30)
      : { data: [] as any[] };
    const { data: open } = await db.from("matches").select("*").eq("status", "open").order("created_at", { ascending: false }).limit(30);
    const ts = await teams([...(mine ?? []), ...(open ?? [])].flatMap((m) => [m.team_a, m.team_b]));
    const myDiv = DIV_ORDER[me.division];
    return {
      mine: (mine ?? []).map((m) => view(m, ts, me)),
      open: (open ?? []).filter((m) => !myTeams.includes(m.team_a) && Math.abs(DIV_ORDER[ts[m.team_a]?.division ?? "start"] - myDiv) <= 1).map((m) => view(m, ts, me)),
    };
  },

  async match_get(me, b) {
    const m = await matchRow(String(b.match_id));
    const ts = await teams([m.team_a, m.team_b]);
    const v = view(m, ts, me);
    let messages: unknown[] = [];
    if (v.my_side) {
      const after = Number(b.after ?? 0);
      const { data } = await db.from("match_messages").select("id, body, created_at, players(nick)").eq("match_id", m.id).gt("id", after).order("id").limit(200);
      messages = (data ?? []).map((x: any) => ({ id: x.id, body: x.body, at: x.created_at, nick: x.players?.nick ?? null }));
    }
    return { match: v, messages };
  },

  async match_message(me, b) {
    const m = await matchRow(String(b.match_id));
    const ts = await teams([m.team_a, m.team_b]);
    if (!side(m, ts, me)) throw new ApiError("forbidden", "Чат только для участников матча", 403);
    const body = String(b.body ?? "").trim().slice(0, 1000);
    if (!body) return { ok: true };
    await db.from("match_messages").insert({ match_id: m.id, player_id: me.id, body });
    return matchActions.match_get(me, { match_id: m.id, after: b.after });
  },

  async match_room(me, b) {
    const m = await matchRow(String(b.match_id));
    const ts = await teams([m.team_a, m.team_b]);
    if (!view(m, ts, me).can.room) throw new ApiError("forbidden", "Ссылку на комнату даёт капитан", 403);
    const url = String(b.url ?? "").trim();
    if (!FASTCUP_RE.test(url)) throw new ApiError("bad_url", "Нужна ссылка FASTCUP");
    await db.from("matches").update({ fastcup_room_url: url, room_by: me.id }).eq("id", m.id);
    await sysMsg(m.id, `Комната FASTCUP: ${url}`);
    const other = side(m, ts, me) === "a" ? ts[m.team_b] : ts[m.team_a];
    await notify(memberIds(other), `Комната для матча готова — заходи на FASTCUP`, `match_${m.id}`);
    return matchActions.match_get(me, { match_id: m.id });
  },

  async match_report(me, b) {
    const m = await matchRow(String(b.match_id));
    const ts = await teams([m.team_a, m.team_b]);
    if (!view(m, ts, me).can.report) throw new ApiError("forbidden", "Результат сообщает капитан после начала матча", 403);
    const url = String(b.url ?? "").trim();
    if (!FASTCUP_RE.test(url)) throw new ApiError("bad_url", "Нужна ссылка на матч FASTCUP");
    const sa = Number(b.score_a), sb = Number(b.score_b);
    if (![sa, sb].every((x) => Number.isInteger(x) && x >= 0 && x <= 50) || sa === sb) throw new ApiError("bad_score", "Счёт: целые числа, без ничьей");
    const winner = sa > sb ? m.team_a : m.team_b;
    await db.from("matches").update({ status: "reported", score_a: sa, score_b: sb, winner, fastcup_match_url: url, reported_by: me.id, reported_at: new Date().toISOString() }).eq("id", m.id).eq("status", "accepted");
    await sysMsg(m.id, `${me.nick} сообщил результат ${ts[m.team_a].name} ${sa}:${sb} ${ts[m.team_b].name}. Соперник: подтверди или оспорь. Через 2 часа без ответа результат засчитается.`);
    const other = side(m, ts, me) === "a" ? ts[m.team_b] : ts[m.team_a];
    await notify([other.captain_id], `${me.nick} сообщил результат ${sa}:${sb}. Подтвердить / Оспорить`, `match_${m.id}`);
    return matchActions.match_get(me, { match_id: m.id });
  },

  async match_confirm(me, b) {
    const m = await matchRow(String(b.match_id));
    const ts = await teams([m.team_a, m.team_b]);
    if (!view(m, ts, me).can.confirm) throw new ApiError("forbidden", "Подтверждает капитан соперника", 403);
    const { data: res } = await db.rpc("confirm_match", { p_match: m.id });
    const after = await matchRow(m.id);
    await sysMsg(m.id, res === "confirmed" ? (after.rated ? "Результат подтверждён, рейтинг обновлён." : `Результат подтверждён. ${after.note ?? ""}`) : (after.note ?? "Матч не засчитан"));
    if (res === "confirmed") await db.from("feed").insert({ kind: "match", payload: { match_id: m.id, format: m.format, a: ts[m.team_a].name, b: ts[m.team_b].name, score: `${m.score_a}:${m.score_b}`, winner: m.winner === m.team_a ? ts[m.team_a].name : ts[m.team_b].name } });
    return matchActions.match_get(me, { match_id: m.id });
  },

  async match_dispute(me, b) {
    const m = await matchRow(String(b.match_id));
    const ts = await teams([m.team_a, m.team_b]);
    if (!view(m, ts, me).can.dispute) throw new ApiError("forbidden", "Оспорить может капитан соперника", 403);
    const reason = String(b.reason ?? "").trim().slice(0, 500);
    await db.from("matches").update({ status: "disputed" }).eq("id", m.id).eq("status", "reported");
    const { data: d } = await db.from("disputes").insert({ match_id: m.id, opened_by: me.id, reason }).select("id").single();
    await sysMsg(m.id, `${me.nick} оспорил результат${reason ? ": " + reason : ""}. Решит администратор смены.`);
    const club = await matchClub(m);
    let admins = await staffFor(club, false);
    if (!admins.length) { admins = await staffFor(club, true); await db.from("disputes").update({ level: "dayana" }).eq("id", d!.id); }
    await notify(admins, `⚖️ Спор: ${ts[m.team_a].name} ${m.score_a ?? "?"}:${m.score_b ?? "?"} ${ts[m.team_b].name} (${m.kind === "cup" ? "кубок " : ""}${m.format}).\nОспорил ${me.nick}${reason ? ": «" + reason + "»" : ""}.\nПосмотри матч на FASTCUP и реши. Через 2 ч без решения спор уйдёт управляющей.`, `dispute_${d!.id}`);
    return matchActions.match_get(me, { match_id: m.id });
  },
};
