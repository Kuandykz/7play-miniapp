// Проверка подписи Telegram WebApp (initData и ответ requestContact).
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app

const enc = new TextEncoder();

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Возвращает поля подписанной строки или null, если подпись неверна/устарела. */
export async function verifySigned(
  raw: string,
  botToken: string,
  maxAgeSec = 86400,
): Promise<Record<string, string> | null> {
  if (!raw || !botToken) return null;
  const params = new URLSearchParams(raw);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const check = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const calc = hex(await hmac(secret, check));
  if (calc.length !== hash.length) return null;
  let diff = 0;
  for (let i = 0; i < calc.length; i++) diff |= calc.charCodeAt(i) ^ hash.charCodeAt(i);
  if (diff !== 0) return null;
  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Date.now() / 1000 - authDate > maxAgeSec) return null;
  return Object.fromEntries(params.entries());
}

export type TgUser = { id: number; username?: string; first_name?: string; last_name?: string };

export async function userFromInitData(initData: string, botToken: string): Promise<TgUser | null> {
  const f = await verifySigned(initData, botToken);
  if (!f?.user) return null;
  try {
    const u = JSON.parse(f.user);
    return typeof u.id === "number" ? u : null;
  } catch {
    return null;
  }
}

/** Телефон из подписанного ответа WebApp.requestContact; только если это контакт того же пользователя. */
export async function phoneFromContact(raw: string, botToken: string, tgId: number): Promise<string | null> {
  const f = await verifySigned(raw, botToken, 600);
  if (!f?.contact) return null;
  try {
    const c = JSON.parse(f.contact);
    if (c.user_id !== tgId || !c.phone_number) return null;
    return normPhone(String(c.phone_number));
  } catch {
    return null;
  }
}

/** Казахстанский номер к виду 7XXXXXXXXXX (как в Langame). */
export function normPhone(p: string): string | null {
  let d = p.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("8")) d = "7" + d.slice(1);
  if (d.length === 10) d = "7" + d;
  return d.length === 11 && d.startsWith("7") ? d : null;
}
