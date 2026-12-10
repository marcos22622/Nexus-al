// Implementación de EngineStore sobre Supabase (service role). Las operaciones que mueven cash
// usan RPCs transaccionales (engine_open_position / engine_close_position).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { AgentEvent, EngineStore, IntegrationHealth, Portfolio, Position, SecurityReport, Settings, TradeRecord, UserContext } from "./engine/types.ts";
import { groqDailyLimit } from "./groq.ts";

const N = (v: unknown) => (v === null || v === undefined ? v : Number(v));
function numify<T>(row: Record<string, unknown>, keys: string[]): T {
  const o: Record<string, unknown> = { ...row };
  for (const k of keys) if (k in o) o[k] = N(o[k]);
  return o as T;
}
const SETTINGS_NUM = ["initial_capital","risk_per_trade_pct","max_daily_loss_pct","max_open_positions","stop_loss_pct","take_profit_pct","trailing_activation_pct","trailing_stop_pct","time_stop_minutes","dex_fee_pct","network_fee_usd","latency_slippage_pct","max_price_impact_pct","max_liquidity_share_pct","min_liquidity_usd","min_volume_h1_usd","min_pair_age_minutes","max_pair_age_hours","min_security_score","approve_threshold","min_position_usd"];
const PF_NUM = ["cash_usd","initial_capital","realized_pnl","day_start_equity","epoch"];
const POS_NUM = ["epoch","entry_price","effective_entry_price","qty","capital_used","entry_fees_usd","entry_slippage_usd","entry_liquidity_usd","stop_price","take_profit_price","highest_price","last_price","last_liquidity_usd"];

export class SupabaseStore implements EngineStore {
  constructor(private db: SupabaseClient) {}

  private async q<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
    const { data, error } = await p;
    if (error) throw new Error(error.message);
    return data as T;
  }

  async getUsersToProcess(): Promise<UserContext[]> {
    const positions = await this.q<Record<string, unknown>[]>(this.db.from("positions").select("*"));
    const withPos = new Set(positions.map((p) => String(p.user_id)));
    const settings = await this.q<Record<string, unknown>[]>(this.db.from("settings").select("*"));
    const active = settings.filter((s) => s.system_state !== "stopped" || withPos.has(String(s.user_id)));
    if (!active.length) return [];
    const ids = active.map((s) => String(s.user_id));
    const pfs = await this.q<Record<string, unknown>[]>(this.db.from("portfolios").select("*").in("user_id", ids));
    const since = new Date(Date.now() - 3600_000).toISOString();
    const recent = await this.q<Record<string, unknown>[]>(this.db.from("trades").select("user_id,token_address").in("user_id", ids).gte("closed_at", since));
    return active.flatMap((s) => {
      const pf = pfs.find((p) => p.user_id === s.user_id);
      if (!pf) return [];
      return [{
        settings: numify<Settings>(s, SETTINGS_NUM),
        portfolio: numify<Portfolio>(pf, PF_NUM),
        openPositions: positions.filter((p) => p.user_id === s.user_id).map((p) => numify<Position>(p, POS_NUM)),
        recentlyClosed: recent.filter((t) => t.user_id === s.user_id).map((t) => String(t.token_address)),
      }];
    });
  }

  async getSecurityCache(tokenAddress: string, maxAgeMs: number): Promise<SecurityReport | null> {
    const { data } = await this.db.from("token_security_cache").select("report,fetched_at").eq("token_address", tokenAddress).maybeSingle();
    if (!data || Date.now() - Date.parse(String(data.fetched_at)) > maxAgeMs) return null;
    return data.report as SecurityReport;
  }
  async setSecurityCache(r: SecurityReport): Promise<void> {
    await this.db.from("token_security_cache").upsert({ token_address: r.token_address, report: r, fetched_at: r.fetched_at });
  }
  async openPosition(pos: Omit<Position, "id">, cashDelta: number): Promise<Position> {
    const row = await this.q<Record<string, unknown>>(this.db.rpc("engine_open_position", { p: pos, cash_delta: cashDelta }));
    return numify<Position>(row, POS_NUM);
  }
  async closePosition(positionId: string, trade: TradeRecord, cashDelta: number): Promise<void> {
    await this.q(this.db.rpc("engine_close_position", { p_position_id: positionId, t: trade, cash_delta: cashDelta }));
  }
  async updatePositionMarks(updates: Array<{ id: string; last_price: number | null; last_liquidity_usd: number | null; highest_price: number; last_price_at: string | null }>): Promise<void> {
    for (const u of updates) {
      const { id, ...rest } = u;
      await this.db.from("positions").update(rest).eq("id", id);
    }
  }
  async updatePortfolio(userId: string, patch: Partial<Portfolio>): Promise<void> {
    await this.q(this.db.from("portfolios").update({ ...patch, updated_at: new Date().toISOString() }).eq("user_id", userId));
  }
  async insertEvents(events: AgentEvent[]): Promise<void> {
    if (!events.length) return;
    await this.q(this.db.from("agent_events").insert(events));
  }
  async maybeInsertSnapshot(userId: string, epoch: number, equity: number, cash: number, pv: number): Promise<void> {
    await this.q(this.db.rpc("engine_snapshot", { p_user: userId, p_epoch: epoch, p_equity: equity, p_cash: cash, p_pv: pv, p_min_minutes: 10 }));
  }
  async setIntegration(h: IntegrationHealth): Promise<void> {
    const now = new Date().toISOString();
    const row: Record<string, unknown> = { name: h.name, ok: h.ok, latency_ms: h.latency_ms ?? null, last_error: h.error ?? null, last_checked_at: now, details: h.details ?? null };
    if (h.ok) row.last_ok_at = now;
    await this.db.from("integration_status").upsert(row);
  }
  async aiBudgetTake(): Promise<boolean> {
    const { data } = await this.db.rpc("ai_budget_take", { p_limit: groqDailyLimit() });
    return Boolean(data);
  }
}
