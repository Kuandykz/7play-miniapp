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
