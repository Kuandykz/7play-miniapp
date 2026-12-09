// Магазин б/у оборудования клубов: витрина, бронь на 24 ч, оплата наличными при получении.
// Персонал (админы смены, управляющая) добавляет товары и отмечает продажу.
import { ApiError, db, Me, notify } from "./shared.ts";

const CATS = ["headset", "mouse", "keyboard", "monitor", "pc", "chair", "other"];
const CLUB_NAME: Record<string, string> = { auel: "Ауельбекова 41а", sul: "Сулейменова 23/5" };

type Staff = { role: "admin" | "manager"; club_id: string | null } | null;

async function staffOf(me: Me): Promise<Staff> {
  const { data } = await db.from("staff").select("role, club_id").eq("player_id", me.id).maybeSingle();
  return (data as Staff) ?? null;
}
async function needStaff(me: Me, club?: string) {
  const s = await staffOf(me);
  if (!s) throw new ApiError("forbidden", "Только для персонала клуба", 403);
  if (club && s.role === "admin" && s.club_id !== club) throw new ApiError("forbidden", "Это товар другого клуба", 403);
  return s;
}
async function setting(key: string, def: number) {
  const { data } = await db.from("settings").select("value").eq("key", key).maybeSingle();
  return Number(data?.value ?? def);
}
async function item(id: string) {
  const { data } = await db.from("shop_items").select("*").eq("id", id).maybeSingle();
  if (!data) throw new ApiError("no_item", "Товар не найден", 404);
  return data;
}
async function staffIds(club: string) {
  const { data } = await db.from("staff").select("player_id, role, club_id");
  return (data ?? []).filter((s) => s.role === "manager" || s.club_id === club).map((s) => s.player_id as string);
}
const money = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

function pub(i: any, meId: string) {
  return {
    id: i.id, club_id: i.club_id, category: i.category, title: i.title, condition: i.condition, price: i.price,
    photos: i.photos, status: i.status === "reserved" ? (i.reserved_by === meId ? "mine" : "reserved") : i.status,
    reserved_until: i.reserved_by === meId ? i.reserved_until : null,
  };
}

/** Фото из Mini App: dataURL JPEG/PNG/WebP (сжато на телефоне до ~1280 px). */
async function upload(dataUrl: string): Promise<string> {
  const m = /^data:(image\/(jpeg|png|webp));base64,(.+)$/.exec(dataUrl);
  if (!m) throw new ApiError("bad_photo", "Фото: JPEG, PNG или WebP");
  const bytes = Uint8Array.from(atob(m[3]), (c) => c.charCodeAt(0));
  if (bytes.length > 2 * 1024 * 1024) throw new ApiError("bad_photo", "Фото больше 2 МБ");
  const path = `${crypto.randomUUID()}.${m[2] === "jpeg" ? "jpg" : m[2]}`;
  const { error } = await db.storage.from("shop").upload(path, bytes, { contentType: m[1] });
  if (error) throw new ApiError("upload", "Не удалось загрузить фото, попробуйте ещё раз");
  return db.storage.from("shop").getPublicUrl(path).data.publicUrl;
}

export const shopActions: Record<string, (me: Me, b: Record<string, unknown>) => Promise<unknown>> = {
  // ---------- покупатель ----------
  async shop_list(me) {
    const { data } = await db.from("shop_items").select("*").in("status", ["available", "reserved"]).order("created_at", { ascending: false }).limit(200);
    const s = await staffOf(me);
    return { items: (data ?? []).map((i) => pub(i, me.id)), staff: s, hours: await setting("shop_reserve_hours", 24) };
  },

  async shop_reserve(me, b) {
    const i = await item(String(b.item_id));
    if (i.status !== "available") throw new ApiError("taken", "Этот товар уже забронировали");
    const max = await setting("shop_max_reserves", 2);
    const { count } = await db.from("shop_items").select("id", { count: "exact", head: true }).eq("status", "reserved").eq("reserved_by", me.id);
    if ((count ?? 0) >= max) throw new ApiError("limit", `Не больше ${max} броней одновременно — сначала забери или отмени`);
    const hours = await setting("shop_reserve_hours", 24);
    const until = new Date(Date.now() + hours * 3600e3).toISOString();
    const { data: upd } = await db.from("shop_items").update({ status: "reserved", reserved_by: me.id, reserved_until: until })
      .eq("id", i.id).eq("status", "available").select("id");
    if (!upd?.length) throw new ApiError("taken", "Этот товар только что забронировали");
    const { data: p } = await db.from("players").select("nick, phone, tg_username").eq("id", me.id).single();
    const contact = [p?.tg_username ? "@" + p.tg_username : null, p?.phone ? "+" + p.phone : null].filter(Boolean).join(", ") || "контакт не указан";
    await notify(await staffIds(i.club_id), `🛒 Бронь: «${i.title}» — ${money(i.price)} ₸ наличными.\nПокупатель: ${p?.nick} (${contact}).\nЗаберёт в течение ${hours} ч в клубе ${CLUB_NAME[i.club_id]}. Отметь «Продано» в Магазине, когда отдашь товар.`, "shop_staff");
    await notify([me.id], `Ты забронировал «${i.title}» за ${money(i.price)} ₸. Забери в клубе ${CLUB_NAME[i.club_id]} в течение ${hours} ч, оплата наличными у админа.`, "shop", false);
    return shopActions.shop_list(me, {});
  },

  async shop_cancel(me, b) {
    const i = await item(String(b.item_id));
    if (i.status !== "reserved" || i.reserved_by !== me.id) throw new ApiError("state", "Брони нет");
    await db.from("shop_items").update({ status: "available", reserved_by: null, reserved_until: null }).eq("id", i.id);
    await notify(await staffIds(i.club_id), `Бронь на «${i.title}» отменена покупателем — товар снова в продаже.`, "shop_staff", false);
    return shopActions.shop_list(me, {});
  },

  // ---------- персонал ----------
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

  async staff_items(me) {
    const s = await needStaff(me);
    let q = db.from("shop_items").select("*, buyer:players!shop_items_reserved_by_fkey(nick, phone, tg_username), seller:players!shop_items_sold_by_fkey(nick)")
      .order("created_at", { ascending: false }).limit(300);
    if (s!.role === "admin") q = q.eq("club_id", s!.club_id!);
    const { data, error } = await q;
    if (error) throw error;
    const items = data ?? [];
    const since = Date.now() - 30 * 864e5;
    const sold = items.filter((i: any) => i.status === "sold" && new Date(i.sold_at).getTime() >= since);
    return {
      staff: s, items,
      sold30: { count: sold.length, sum: sold.reduce((a: number, i: any) => a + (i.sold_price ?? 0), 0) },
    };
  },

  async staff_item_save(me, b) {
    const id = b.id ? String(b.id) : null;
    const prev = id ? await item(id) : null;
    const club = String(b.club_id ?? prev?.club_id ?? "");
    if (!["auel", "sul"].includes(club)) throw new ApiError("bad_club", "Выберите клуб");
    const s = await needStaff(me, club);
    if (prev) await needStaff(me, prev.club_id);
    const title = String(b.title ?? "").trim();
    if (title.length < 2 || title.length > 80) throw new ApiError("bad_title", "Название: 2–80 символов");
    const price = Number(b.price);
    if (!Number.isInteger(price) || price <= 0 || price > 5_000_000) throw new ApiError("bad_price", "Цена — целое число в тенге");
    const category = CATS.includes(String(b.category)) ? String(b.category) : "other";
    const keep = (Array.isArray(b.keep_photos) ? b.keep_photos : []).map(String).filter((u) => (prev?.photos ?? []).includes(u));
    const fresh = Array.isArray(b.new_photos) ? b.new_photos.slice(0, 5 - keep.length) : [];
    const photos = [...keep];
    for (const d of fresh) photos.push(await upload(String(d)));
    if (!photos.length) throw new ApiError("no_photo", "Добавьте хотя бы одно фото");
    const row = { club_id: club, category, title, condition: String(b.condition ?? "").trim().slice(0, 200) || null, price, photos };
    if (prev) {
      await db.from("shop_items").update(row).eq("id", prev.id);
    } else {
      const { error } = await db.from("shop_items").insert({ ...row, created_by: me.id });
      if (error) throw error;
      await db.from("feed").insert({ kind: "shop_item", payload: { title, price, club_id: club, photo: photos[0] } });
    }
    void s;
    return shopActions.staff_items(me, {});
  },

  async staff_sold(me, b) {
    const i = await item(String(b.item_id));
    await needStaff(me, i.club_id);
    if (!["reserved", "available"].includes(i.status)) throw new ApiError("state", "Товар уже продан или скрыт");
    await db.from("shop_items").update({ status: "sold", sold_by: me.id, sold_to: i.reserved_by, sold_price: i.price, sold_at: new Date().toISOString(), reserved_until: null }).eq("id", i.id);
    if (i.reserved_by) await notify([i.reserved_by], `Покупка «${i.title}» оформлена. Спасибо!`, undefined, false);
    return shopActions.staff_items(me, {});
  },

  async staff_release(me, b) {
    const i = await item(String(b.item_id));
    await needStaff(me, i.club_id);
    if (i.status !== "reserved") throw new ApiError("state", "Брони нет");
    await db.from("shop_items").update({ status: "available", reserved_by: null, reserved_until: null }).eq("id", i.id);
    if (i.reserved_by) await notify([i.reserved_by], `Бронь на «${i.title}» снята администратором клуба.`, "shop", false);
    return shopActions.staff_items(me, {});
  },

  async staff_hide(me, b) {
    const i = await item(String(b.item_id));
    await needStaff(me, i.club_id);
    if (i.status === "reserved" || i.status === "sold") throw new ApiError("state", "Сначала снимите бронь");
    await db.from("shop_items").update({ status: i.status === "hidden" ? "available" : "hidden" }).eq("id", i.id);
    return shopActions.staff_items(me, {});
  },
};
