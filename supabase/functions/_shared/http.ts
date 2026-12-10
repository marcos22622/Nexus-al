// Utilidades HTTP comunes: CORS, auth de usuario (JWT) y auth del cron (x-cron-secret).
import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2";

export const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": Deno.env.get("ALLOWED_ORIGIN") || "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "content-type": "application/json; charset=utf-8" } });
}

/** Cliente con service role: SOLO dentro de Edge Functions. Nunca en el frontend. */
export function adminClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY en el entorno de la función");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Valida el JWT del usuario que llama desde el frontend. */
export async function requireUser(req: Request, admin: SupabaseClient): Promise<User> {
  const auth = req.headers.get("authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Falta sesión");
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, "Sesión inválida o vencida");
  return data.user;
}

/** El cron llama con x-cron-secret (o el service role key como Bearer, útil para pruebas manuales). */
export function isCronCall(req: Request): boolean {
  const secret = Deno.env.get("CRON_SECRET");
  const h = req.headers.get("x-cron-secret");
  if (secret && h && timingSafeEqual(h, secret)) return true;
  const sr = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return Boolean(sr && bearer && timingSafeEqual(bearer, sr));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export class HttpError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

export function handle(fn: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    try {
      return await fn(req);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      console.error(e);
      return json({ error: (e as Error).message }, status);
    }
  };
}

export function dayKeyTz(tz: string, d = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch { return d.toISOString().slice(0, 10); }
}

/** Instante UTC en que empieza el día `key` (YYYY-MM-DD) en la zona `tz`. */
export function dayStartUtc(key: string, tz: string): Date {
  const guess = new Date(`${key}T00:00:00Z`);
  // offset de la zona en ese instante
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(guess);
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asLocal = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"));
  const offset = asLocal - guess.getTime();
  return new Date(guess.getTime() - offset);
}
