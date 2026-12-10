// Groq (endpoint compatible con OpenAI). Solo se usa para: explicar trades aprobados/cerrados, chat
// e informe diario. NUNCA en cada tick ni para decidir. Presupuesto diario global (ai_budget_take).
// Modelo por defecto: openai/gpt-oss-20b (plan gratis: 30 req/min, 1.000 req/día, 8K tokens/min).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { Explainer } from "./engine/types.ts";

const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";

export function groqConfigured(): boolean {
  return Boolean(Deno.env.get("GROQ_API_KEY"));
}
export function groqModel(): string {
  return Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-20b";
}
export function groqDailyLimit(): number {
  const n = Number(Deno.env.get("GROQ_DAILY_LIMIT") || 800);
  return Number.isFinite(n) && n > 0 ? n : 800;
}

export interface ChatMsg { role: "system" | "user" | "assistant"; content: string }

/** Devuelve el texto o null (sin key, sin presupuesto, error o timeout) para usar el fallback de código. */
export async function groqChat(db: SupabaseClient, messages: ChatMsg[], maxTokens = 500, timeoutMs = 20000): Promise<string | null> {
  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) return null;
  const { data: allowed, error } = await db.rpc("ai_budget_take", { p_limit: groqDailyLimit() });
  if (error || !allowed) return null;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const body: Record<string, unknown> = { model: groqModel(), messages, max_completion_tokens: maxTokens, temperature: 0.3 };
    if (groqModel().startsWith("openai/gpt-oss")) body.reasoning_effort = "low";
    const r = await fetch(ENDPOINT, {
      method: "POST", signal: ctrl.signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const txt = (await r.text()).slice(0, 300);
      await setGroqHealth(db, false, Date.now() - t0, `HTTP ${r.status}: ${txt}`);
      return null;
    }
    const j = await r.json();
    const out = String(j?.choices?.[0]?.message?.content ?? "").trim();
    await setGroqHealth(db, Boolean(out), Date.now() - t0, out ? null : "respuesta vacía");
    return out || null;
  } catch (e) {
    await setGroqHealth(db, false, Date.now() - t0, (e as Error).name === "AbortError" ? "timeout" : (e as Error).message);
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function setGroqHealth(db: SupabaseClient, ok: boolean, latency: number, err: string | null) {
  const row: Record<string, unknown> = { name: "groq", ok, latency_ms: latency, last_error: err, last_checked_at: new Date().toISOString(), details: { model: groqModel() } };
  if (ok) row.last_ok_at = new Date().toISOString();
  await db.from("integration_status").upsert(row);
}

const SYSTEM_EXPLAIN = "Sos NEXUS, el coordinador de un sistema de trading SIMULADO (paper trading) de tokens de Solana. " +
  "Escribí en español rioplatense, claro y breve (máx. 3 oraciones). Usá SOLO los datos que te paso; no inventes precios ni datos. " +
  "Las decisiones ya las tomó el código con reglas de riesgo: vos solo explicás por qué.";

export function groqExplainer(db: SupabaseClient): Explainer {
  return {
    async explain(kind, payload) {
      const prompt = kind === "entry"
        ? `Explicá por qué el sistema abrió esta posición simulada. Datos: ${JSON.stringify(payload)}`
        : `Explicá por qué el sistema cerró esta posición simulada y qué se aprende. Datos: ${JSON.stringify(payload)}`;
      return await groqChat(db, [{ role: "system", content: SYSTEM_EXPLAIN }, { role: "user", content: prompt }], 350, 12000);
    },
  };
}
