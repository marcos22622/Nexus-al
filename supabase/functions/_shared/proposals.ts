// Propuestas de cambio de reglas: la IA (o el informe diario) solo PROPONE; el usuario aprueba en Configuración.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export const PROPOSABLE: Record<string, [number, number]> = {
  risk_per_trade_pct: [0.1, 5], max_daily_loss_pct: [0.5, 20], max_open_positions: [1, 10], stop_loss_pct: [1, 50],
  take_profit_pct: [2, 500], trailing_activation_pct: [1, 500], trailing_stop_pct: [1, 50], time_stop_minutes: [10, 10080],
  max_price_impact_pct: [0.05, 10], max_liquidity_share_pct: [0.01, 10], min_liquidity_usd: [1000, 1e9], min_volume_h1_usd: [0, 1e9],
  min_pair_age_minutes: [0, 100000], max_pair_age_hours: [1, 8760], min_security_score: [0, 100], approve_threshold: [0, 100],
};

export async function createProposal(db: SupabaseClient, userId: string, param: string, value: number, rationale: string, current: unknown, source: string): Promise<boolean> {
  const b = PROPOSABLE[param];
  if (!b || !Number.isFinite(value) || value < b[0] || value > b[1]) return false;
  if (String(current) === String(value)) return false;
  // Evitar duplicados pendientes del mismo parámetro
  const { data: dup } = await db.from("rule_proposals").select("id").eq("user_id", userId).eq("param", param).eq("status", "pending").limit(1);
  if (dup?.length) return false;
  const { error } = await db.from("rule_proposals").insert({ user_id: userId, param, current_value: String(current ?? ""), proposed_value: String(value), rationale: rationale.slice(0, 500), source });
  return !error;
}

/** Extrae una línea `PROPUESTA: {...}` de la respuesta de la IA. */
export function extractProposal(text: string): { clean: string; proposal: { param: string; value: number; motivo: string } | null } {
  const m = text.match(/PROPUESTA:\s*(\{[^\n]*\})/);
  if (!m) return { clean: text, proposal: null };
  try {
    const o = JSON.parse(m[1]);
    return { clean: text.replace(m[0], "").trim(), proposal: { param: String(o.param), value: Number(o.value), motivo: String(o.motivo ?? "") } };
  } catch {
    return { clean: text.replace(m[0], "").trim(), proposal: null };
  }
}
