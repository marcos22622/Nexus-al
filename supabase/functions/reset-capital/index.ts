// reset-capital: reinicia el capital virtual. Requiere {"confirm":"REINICIAR"}.
// Cierra (sin registrar trade) las posiciones abiertas, vuelve el cash al capital inicial de Configuración,
// incrementa el "epoch" (el historial anterior queda guardado pero separado) y detiene el sistema.
import { adminClient, handle, HttpError, json, requireUser } from "../_shared/http.ts";

Deno.serve(handle(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Usá POST");
  const db = adminClient();
  const user = await requireUser(req, db);
  const body = await req.json().catch(() => ({}));
  if (body?.confirm !== "REINICIAR") throw new HttpError(400, 'Confirmación requerida: enviá {"confirm":"REINICIAR"}');

  const { data: s, error: se } = await db.from("settings").select("initial_capital").eq("user_id", user.id).single();
  if (se || !s) throw new HttpError(404, "No encontré tu configuración");
  const { data: pf } = await db.from("portfolios").select("epoch,reset_count").eq("user_id", user.id).single();
  const capital = Number(s.initial_capital);

  const { count } = await db.from("positions").delete({ count: "exact" }).eq("user_id", user.id);
  await db.from("settings").update({ system_state: "stopped" }).eq("user_id", user.id);
  const { error } = await db.from("portfolios").update({
    cash_usd: capital, initial_capital: capital, realized_pnl: 0, day_key: null, day_start_equity: null, halted_day_key: null,
    epoch: Number(pf?.epoch ?? 1) + 1, reset_count: Number(pf?.reset_count ?? 0) + 1, last_reset_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }).eq("user_id", user.id);
  if (error) throw new Error(error.message);
  await db.from("agent_events").insert({ user_id: user.id, agent: "NEXUS", verdict: "info", explanation: `Capital virtual reiniciado a US$${capital.toFixed(2)}. ${count ?? 0} posiciones descartadas. Sistema detenido.` });
  return json({ ok: true, capital, discarded_positions: count ?? 0 });
}));
