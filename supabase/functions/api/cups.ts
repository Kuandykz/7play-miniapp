// Кубки: список, сетка, запись/выход, слоты (капитан A предлагает 3, капитан B выбирает).
import { ApiError, db, Me, notify } from "./shared.ts";
import { isCaptain, matchActions, matchRow, memberIds, myTeam, needFastcup, sysMsg, teams, view } from "./matches.ts";

const ROUND = ["", "1/4 финала", "Полуфинал", "Финал", "За 3-е место"];

async function prizesFor(format: string): Promise<number[]> {
  const { data } = await db.from("settings").select("value").eq("key", "cup_prizes").single();
  return (data?.value?.[format] ?? []) as number[];
}

export const cupActions: Record<string, (me: Me, b: Record<string, unknown>) => Promise<unknown>> = {
  async cups_list(me) {
    const { data: cups } = await db.from("cups").select("*").in("status", ["registering", "running", "finished"])
      .order("created_at", { ascending: false }).limit(40);
    const ids = (cups ?? []).map((c) => c.id);
    const { data: entries } = ids.length ? await db.from("cup_entries").select("cup_id, team_id, place").in("cup_id", ids) : { data: [] as any[] };
    const { data: tm } = await db.from("team_members").select("team_id").eq("player_id", me.id).eq("accepted", true);
    const mine = new Set((tm ?? []).map((r) => r.team_id));
    const ts = await teams((entries ?? []).filter((e) => e.place === 1).map((e) => e.team_id));
    const out: any[] = [];
    for (const c of cups ?? []) {
      const es = (entries ?? []).filter((e) => e.cup_id === c.id);
      if (c.status === "finished" && out.filter((x) => x.status === "finished").length >= 6) continue;
      out.push({
        id: c.id, format: c.format, division: c.division, status: c.status, round: c.round, note: c.note,
        players: es.length, size: c.size, joined: es.some((e) => mine.has(e.team_id)),
        prizes: await prizesFor(c.format),
        winner: c.status === "finished" ? ts[es.find((e) => e.place === 1)?.team_id ?? ""]?.name ?? null : null,
      });
    }
    return { cups: out, my_division: me.division };
  },

  async cup_get(me, b) {
    const { data: c } = await db.from("cups").select("*").eq("id", String(b.cup_id)).maybeSingle();
    if (!c) throw new ApiError("no_cup", "Кубок не найден", 404);
    const { data: es } = await db.from("cup_entries").select("team_id, seed, place").eq("cup_id", c.id);
    const { data: ms } = await db.from("matches").select("*").eq("cup_id", c.id).order("cup_round").order("cup_slot");
    const ts = await teams([...(es ?? []).map((e) => e.team_id), ...(ms ?? []).flatMap((m) => [m.team_a, m.team_b])]);
    return {
      cup: { id: c.id, format: c.format, division: c.division, status: c.status, round: c.round, note: c.note, size: c.size,
        prizes: await prizesFor(c.format), round_deadline: c.round_deadline },
      entries: (es ?? []).map((e) => ({ name: ts[e.team_id]?.name, members: ts[e.team_id]?.members.filter((m) => m.accepted).map((m) => m.nick), place: e.place, mine: ts[e.team_id]?.members.some((m) => m.id === me.id) })),
      matches: (ms ?? []).map((m) => ({ ...view(m, ts, me), round_name: ROUND[m.cup_round] })),
    };
  },

  async cup_join(me, b) {
    const { data: c } = await db.from("cups").select("*").eq("id", String(b.cup_id)).maybeSingle();
    if (!c || c.status !== "registering") throw new ApiError("closed", "Запись в этот кубок закрыта");
    const t = await myTeam(me, c.format);
    if (t.division !== c.division) throw new ApiError("division", "Этот кубок для другого дивизиона — запишись в свой");
    await needFastcup(memberIds(t));
    const { data: ps } = await db.from("players").select("nick, langame, cup_ban_until").in("id", memberIds(t));
    const today = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
    for (const p of ps ?? []) {
      if (!p.langame || !Object.keys(p.langame).length) throw new ApiError("no_langame", `${p.nick}: привяжи номер телефона в профиле — без него не проверить явку в клуб`);
      if (p.cup_ban_until && p.cup_ban_until >= today) throw new ApiError("banned", `${p.nick}: 3 неявки за месяц — кубки закрыты до конца месяца`);
    }
    const { data: busy } = await db.from("cup_entries").select("cup_id, cups!inner(status, format)").eq("team_id", t.id).in("cups.status", ["registering", "running"]);
    if ((busy ?? []).length) throw new ApiError("busy", "Ты уже участвуешь в кубке этого формата");
    const { error } = await db.from("cup_entries").insert({ cup_id: c.id, team_id: t.id });
    if (error) throw new ApiError("join", "Не удалось записаться, попробуй ещё раз");
    const { data: res } = await db.rpc("cup_try_start", { p_cup: c.id });
    if (res === "started") {
      const { data: es } = await db.from("cup_entries").select("team_id").eq("cup_id", c.id);
      const all = await teams((es ?? []).map((e) => e.team_id));
      await notify(Object.values(all).flatMap(memberIds), `Кубок ${c.format} набран! Сетка готова — смотри соперника и договаривайся о слоте.`, `cup_${c.id}`);
    }
    return cupActions.cup_get(me, { cup_id: c.id });
  },

  async cup_leave(me, b) {
    const { data: c } = await db.from("cups").select("*").eq("id", String(b.cup_id)).maybeSingle();
    if (!c || c.status !== "registering") throw new ApiError("closed", "Кубок уже начался — выйти нельзя");
    const t = await myTeam(me, c.format);
    await db.from("cup_entries").delete().eq("cup_id", c.id).eq("team_id", t.id);
    return cupActions.cup_get(me, { cup_id: c.id });
  },

  // Капитан A предлагает 3 слота (ISO), не раньше чем через 1 час и до конца окна раунда
  async cup_slots(me, b) {
    const m = await matchRow(String(b.match_id));
    const ts = await teams([m.team_a, m.team_b]);
    if (!view(m, ts, me).can.slots) throw new ApiError("forbidden", "Слоты предлагает капитан первой команды", 403);
    const raw = Array.isArray(b.slots) ? b.slots : [];
    const slots = [...new Set(raw.map((x) => new Date(String(x)).toISOString()))].sort();
    if (slots.length !== 3) throw new ApiError("slots", "Нужно 3 разных слота");
    const dl = new Date(m.deadline).getTime();
    for (const s of slots) {
      const t = new Date(s).getTime();
      if (t < Date.now() + 60 * 60e3 || t > dl) throw new ApiError("slots", "Слоты — не раньше чем через час и до конца раунда");
    }
    await db.from("matches").update({ slots, slots_by: me.id }).eq("id", m.id);
    const fmt = (s: string) => new Date(s).toLocaleString("ru-RU", { timeZone: "Asia/Almaty", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    await sysMsg(m.id, `Слоты: ${slots.map(fmt).join(" · ")}. Капитан ${ts[m.team_b].name}, выбери один.`);
    await notify([ts[m.team_b].captain_id], `Матч кубка: ${ts[m.team_a].name} предложил 3 слота — выбери удобный`, `match_${m.id}`);
    return matchActions.match_get(me, { match_id: m.id });
  },

  async cup_pick(me, b) {
    const m = await matchRow(String(b.match_id));
    const ts = await teams([m.team_a, m.team_b]);
    if (!view(m, ts, me).can.pick) throw new ApiError("forbidden", "Слот выбирает капитан второй команды", 403);
    const slot = new Date(String(b.slot)).toISOString();
    if (!(m.slots ?? []).map((x: string) => new Date(x).toISOString()).includes(slot)) throw new ApiError("slot", "Выбери один из предложенных слотов");
    await db.from("matches").update({ status: "accepted", scheduled_at: slot, accepted_at: new Date().toISOString() }).eq("id", m.id).eq("status", "pending");
    const fmt = new Date(slot).toLocaleString("ru-RU", { timeZone: "Asia/Almaty", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    await sysMsg(m.id, `Матч назначен: ${fmt}. Забронируйте ПК. Через 15 минут после начала без сессии в клубе — техническое поражение.`);
    const all = [...memberIds(ts[m.team_a]), ...memberIds(ts[m.team_b])];
    await notify(all, `Матч кубка назначен: ${fmt}. Забронируй ПК в Langame.`, `match_${m.id}`);
    // напоминание за час
    const remind = new Date(new Date(slot).getTime() - 60 * 60e3).toISOString();
    const { data: tg } = await db.from("players").select("tg_id").in("id", all);
    await db.from("outbox").insert((tg ?? []).map((p) => ({ tg_id: p.tg_id, text: `Через час матч кубка: ${ts[m.team_a].name} vs ${ts[m.team_b].name}`, urgent: true, send_after: remind, button: { text: "Открыть матч", startapp: `match_${m.id}` } })));
    return matchActions.match_get(me, { match_id: m.id });
  },
};
