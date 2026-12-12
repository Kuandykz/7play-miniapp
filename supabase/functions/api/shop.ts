// Вход персонала по коду (staff_claim). Магазин б/у оборудования убран из приложения 11.12 — его код в истории git.
import { ApiError, db, Me } from "./shared.ts";

export const shopActions: Record<string, (me: Me, b: Record<string, unknown>) => Promise<unknown>> = {
  async staff_claim(me, b) {
    const code = String(b.code ?? "").trim().toUpperCase();
    const { data } = await db.from("settings").select("value").eq("key", "staff_codes").single();
    const codes = (data?.value ?? {}) as Record<string, string>;
    const key = Object.keys(codes).find((k) => codes[k] === code);
    if (!code || !key) throw new ApiError("bad_code", "Неверный код");
    const row = key === "manager" ? { player_id: me.id, role: "manager", club_id: null } : { player_id: me.id, role: "admin", club_id: key };
    await db.from("staff").upsert(row);
    return { staff: { role: row.role, club_id: row.club_id } };
  },
};
