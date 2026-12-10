// engine-tick: un ciclo del motor para todos los usuarios con el sistema activo.
// Lo llama pg_cron cada 2 minutos con el header x-cron-secret. Desplegar con --no-verify-jwt.
import { adminClient, handle, HttpError, isCronCall, json } from "../_shared/http.ts";
import { SupabaseStore } from "../_shared/supabase_store.ts";
import { groqConfigured, groqExplainer } from "../_shared/groq.ts";
import { runTick } from "../_shared/engine/nexus.ts";

Deno.serve(handle(async (req) => {
  if (!isCronCall(req)) throw new HttpError(401, "Solo el cron puede ejecutar el motor");
  const db = adminClient();
  const { data: runId, error: lockErr } = await db.rpc("engine_begin_run");
  if (lockErr) throw new Error(lockErr.message);
  if (!runId) return json({ skipped: true, reason: "otra corrida en curso" });

  const store = new SupabaseStore(db);
  try {
    const summary = await runTick(store, groqConfigured() ? groqExplainer(db) : null, {
      tickId: crypto.randomUUID(),
      log: (m) => console.log(m),
    });
    await db.from("engine_runs").update({
      finished_at: new Date().toISOString(), ok: true, users_processed: summary.users, tokens_scanned: summary.tokens_scanned,
      opened: summary.opened, closed: summary.closed,
    }).eq("id", runId);
    await store.setIntegration({ name: "cron", ok: true, details: { last_tick_users: summary.users, last_tick_events: summary.events } });
    await store.setIntegration({ name: "supabase", ok: true });
    return json({ ok: true, summary });
  } catch (e) {
    await db.from("engine_runs").update({ finished_at: new Date().toISOString(), ok: false, error: (e as Error).message }).eq("id", runId);
    throw e;
  }
}));
