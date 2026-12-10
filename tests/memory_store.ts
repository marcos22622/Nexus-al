// Store en memoria para probar el motor sin Supabase. Solo para tests locales.
import type { AgentEvent, EngineStore, IntegrationHealth, Portfolio, Position, SecurityReport, Settings, TradeRecord, UserContext } from "../supabase/functions/_shared/engine/types.ts";

export class MemoryStore implements EngineStore {
  settings = new Map<string, Settings>();
  portfolios = new Map<string, Portfolio>();
  positions: Position[] = [];
  trades: TradeRecord[] = [];
  events: AgentEvent[] = [];
  snapshots: Array<{ user_id: string; equity: number; cash: number; positions_value: number; ts: string }> = [];
  integrations = new Map<string, IntegrationHealth>();
  secCache = new Map<string, SecurityReport>();
  aiUsed = 0;
  aiLimit = 800;

  addUser(s: Settings) {
    this.settings.set(s.user_id, s);
    this.portfolios.set(s.user_id, { user_id: s.user_id, cash_usd: s.initial_capital, initial_capital: s.initial_capital, realized_pnl: 0, day_key: null, day_start_equity: null, halted_day_key: null, epoch: 1 });
  }

  getUsersToProcess(): Promise<UserContext[]> {
    const out: UserContext[] = [];
    for (const s of this.settings.values()) {
      const open = this.positions.filter((p) => p.user_id === s.user_id);
      if (s.system_state === "stopped" && !open.length) continue;
      const cutoff = Date.now() - 3600_000;
      out.push({ settings: { ...s }, portfolio: { ...this.portfolios.get(s.user_id)! }, openPositions: open.map((p) => ({ ...p })),
        recentlyClosed: this.trades.filter((t) => t.user_id === s.user_id && Date.parse(t.closed_at) > cutoff).map((t) => t.token_address) });
    }
    return Promise.resolve(out);
  }
  getSecurityCache(a: string, maxAgeMs: number) {
    const r = this.secCache.get(a);
    return Promise.resolve(r && Date.now() - Date.parse(r.fetched_at) < maxAgeMs ? r : null);
  }
  setSecurityCache(r: SecurityReport) { this.secCache.set(r.token_address, r); return Promise.resolve(); }
  openPosition(pos: Omit<Position, "id">, cashDelta: number): Promise<Position> {
    const p = { ...pos, id: crypto.randomUUID() };
    this.positions.push(p);
    this.portfolios.get(pos.user_id)!.cash_usd += cashDelta;
    return Promise.resolve(p);
  }
  closePosition(id: string, t: TradeRecord, cashDelta: number) {
    this.positions = this.positions.filter((p) => p.id !== id);
    this.trades.push(t);
    const pf = this.portfolios.get(t.user_id)!;
    pf.cash_usd += cashDelta;
    pf.realized_pnl += t.pnl_usd;
    return Promise.resolve();
  }
  updatePositionMarks(u: Array<{ id: string; last_price: number | null; last_liquidity_usd: number | null; highest_price: number; last_price_at: string | null }>) {
    for (const m of u) { const p = this.positions.find((x) => x.id === m.id); if (p) Object.assign(p, m); }
    return Promise.resolve();
  }
  updatePortfolio(userId: string, patch: Partial<Portfolio>) { Object.assign(this.portfolios.get(userId)!, patch); return Promise.resolve(); }
  insertEvents(e: AgentEvent[]) { this.events.push(...e); return Promise.resolve(); }
  maybeInsertSnapshot(user_id: string, _epoch: number, equity: number, cash: number, positions_value: number) {
    this.snapshots.push({ user_id, equity, cash, positions_value, ts: new Date().toISOString() });
    return Promise.resolve();
  }
  setIntegration(h: IntegrationHealth) { this.integrations.set(h.name, h); return Promise.resolve(); }
  aiBudgetTake() { if (this.aiUsed >= this.aiLimit) return Promise.resolve(false); this.aiUsed++; return Promise.resolve(true); }
}
