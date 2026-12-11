// Общие объекты для действий api.
import { createClient } from "npm:@supabase/supabase-js@2";

export const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

export class ApiError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

export type Me = { id: string; nick: string; division: string; club_id: string; tg_id: number };

export const DIV_ORDER: Record<string, number> = { start: 0, mid: 1, pro: 2 };

/** Сообщение в бот (очередь outbox; отправку делает функция bot-outbox). */
export async function notify(playerIds: string[], text: string, startapp?: string, urgent = true) {
  if (!playerIds.length) return;
  const { data } = await db.from("players").select("tg_id, notify_nonurgent").in("id", playerIds);
  const rows = (data ?? [])
    .filter((p) => urgent || p.notify_nonurgent)
    .map((p) => ({ tg_id: p.tg_id, text, urgent, button: startapp ? { text: "Открыть", startapp } : null }));
  if (rows.length) await db.from("outbox").insert(rows);
}

/** Клуб матча: где играли (club_a), иначе клуб капитана команды A. */
export async function matchClub(m: { club_a?: string | null; team_a: string }): Promise<string> {
  if (m.club_a) return m.club_a;
  const { data } = await db.from("teams").select("players!teams_captain_id_fkey(club_id)").eq("id", m.team_a).maybeSingle();
  return (data as any)?.players?.club_id ?? "auel";
}

/** Персонал для уведомления: админы клуба (+ управляющая, если withManager). */
export async function staffFor(club: string, withManager: boolean): Promise<string[]> {
  const { data } = await db.from("staff").select("player_id, role, club_id");
  return (data ?? []).filter((s) => (s.role === "admin" && s.club_id === club) || (withManager && s.role === "manager")).map((s) => s.player_id as string);
}
