// integrations-status: chequeo en vivo de DexScreener, RugCheck, Groq, Supabase y cron.
// Requiere usuario logueado. No expone keys: solo dice si están configuradas y si responden.
import { adminClient, handle, json, requireUser } from "../_shared/http.ts";
import { groqConfigured, groqModel, groqDailyLimit } from "../_shared/groq.ts";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"; // token de referencia para el ping de RugCheck

async function timed(url: string, init?: RequestInit): Promise<{ ok: boolean; ms: number; error: string | null }> {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    await r.body?.cancel();
    return { ok: r.ok, ms: Date.now() - t0, error: r.ok ? null : `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: (e as Error).name === "AbortError" ? "timeout" : (e as Error).message };
  } finally { clearTimeout(t); }
}

Deno.serve(handle(async (req) => {
  const db = adminClient();
  await requireUser(req, db);
  const now = new Date().toISOString();

  const [dex, rug] = await Promise.all([
    timed("https://api.dexscreener.com/token-profiles/latest/v1"),
    timed(`https://api.rugcheck.xyz/v1/tokens/${JUP}/report/summary`),
  ]);
  let groq = { ok: false, ms: 0, error: "GROQ_API_KEY no configurada (opcional: sin IA se usan textos de código)" as string | null };
  if (groqConfigured()) groq = await timed("https://api.groq.com/openai/v1/models", { headers: { authorization: `Bearer ${Deno.env.get("GROQ_API_KEY")}` } });
  const { data: usage } = await db.from("ai_usage").select("requests").eq("day", now.slice(0, 10)).maybeSingle();

  const t0 = Date.now();
  const { error: dbErr } = await db.from("settings").select("user_id", { head: true, count: "exact" });
  const supa = { ok: !dbErr, ms: Date.now() - t0, error: dbErr?.message ?? null };

  const { data: cron } = await db.rpc("get_cron_status");
  const { data: lastRun } = await db.from("engine_runs").select("started_at,finished_at,ok,error,tokens_scanned,users_processed").order("started_at", { ascending: false }).limit(1).maybeSingle();
  const lastRunAge = lastRun ? (Date.now() - Date.parse(lastRun.started_at)) / 60000 : null;
  const cronOk = Boolean(cron?.installed && (cron.jobs ?? []).some((j: { jobname: string; active: boolean }) => j.jobname === "nexus-engine-tick" && j.active) && lastRunAge !== null && lastRunAge < 6);

  const rows = [
    { name: "dexscreener", ok: dex.ok, latency_ms: dex.ms, last_error: dex.error, details: { requisito: "Ninguno: API pública gratuita (≈60 req/min perfiles, 300 req/min pares)." } },
    { name: "rugcheck", ok: rug.ok, latency_ms: rug.ms, last_error: rug.error, details: { requisito: "Ninguno: API pública gratuita. Si falla, SECURITY reporta 'sin datos' y RISK bloquea." } },
    { name: "groq", ok: groq.ok, latency_ms: groq.ms, last_error: groq.error, details: { model: groqModel(), configured: groqConfigured(), used_today: usage?.requests ?? 0, daily_limit: groqDailyLimit(), requisito: "Secret GROQ_API_KEY en Supabase (supabase secrets set GROQ_API_KEY=...). Opcional." } },
    { name: "supabase", ok: supa.ok, latency_ms: supa.ms, last_error: supa.error, details: { requisito: "Proyecto Supabase con las migraciones aplicadas." } },
    { name: "cron", ok: cronOk, latency_ms: null, last_error: cronOk ? null : (!cron?.installed ? "pg_cron no instalado" : lastRunAge === null ? "el motor nunca corrió" : lastRunAge >= 6 ? `última corrida hace ${lastRunAge.toFixed(0)} min` : "job nexus-engine-tick inactivo"),
      details: { jobs: cron?.jobs ?? [], last_run: lastRun, requisito: "Secretos de Vault nexus_project_url y nexus_cron_secret + migración de cron + CRON_SECRET en las functions." } },
  ].map((r) => ({ ...r, last_checked_at: now, ...(r.ok ? { last_ok_at: now } : {}) }));
  await db.from("integration_status").upsert(rows);
  const { data: all } = await db.from("integration_status").select("*");
  return json({ checked_at: now, integrations: all });
}));
