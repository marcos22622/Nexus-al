// NEXUS AI — tipos compartidos del motor (TypeScript puro, sin dependencias de Deno/Supabase).
// Todo lo que corre acá es SIMULACIÓN (paper trading). Nunca se firma ni se envía una transacción real.

export type SystemState = "running" | "paused" | "stopped";
export type AgentName = "SCOUT" | "SECURITY" | "WHALE" | "SNIPER" | "EXIT" | "RISK" | "NEXUS";
export type Verdict = "pass" | "fail" | "info" | "approve" | "reject" | "hold" | "close" | "no_data";

/** Parámetros por usuario (tabla public.settings). Nombres = columnas de la DB. */
export interface Settings {
  user_id: string;
  system_state: SystemState;
  timezone: string;
  initial_capital: number;
  risk_per_trade_pct: number;
  max_daily_loss_pct: number;
  max_open_positions: number;
  reinvest_profits: boolean;
  stop_loss_pct: number;
  take_profit_pct: number;
  trailing_activation_pct: number;
  trailing_stop_pct: number;
  time_stop_minutes: number;
  dex_fee_pct: number; // por lado
  network_fee_usd: number; // por transacción (base + prioridad)
  latency_slippage_pct: number; // slippage extra por latencia/volatilidad, por lado
  max_price_impact_pct: number;
  max_liquidity_share_pct: number; // % máximo del pool que puede representar la orden
  min_liquidity_usd: number;
  min_volume_h1_usd: number;
  min_pair_age_minutes: number;
  max_pair_age_hours: number;
  min_security_score: number;
  approve_threshold: number;
  min_position_usd: number;
}

export const DEFAULT_SETTINGS: Omit<Settings, "user_id"> = {
  system_state: "stopped",
  timezone: "America/Argentina/Buenos_Aires",
  initial_capital: 50,
  risk_per_trade_pct: 1,
  max_daily_loss_pct: 3,
  max_open_positions: 3,
  reinvest_profits: true,
  stop_loss_pct: 8,
  take_profit_pct: 20,
  trailing_activation_pct: 10,
  trailing_stop_pct: 6,
  time_stop_minutes: 240,
  dex_fee_pct: 0.25,
  network_fee_usd: 0.02,
  latency_slippage_pct: 0.3,
  max_price_impact_pct: 1,
  max_liquidity_share_pct: 0.5,
  min_liquidity_usd: 20000,
  min_volume_h1_usd: 10000,
  min_pair_age_minutes: 15,
  max_pair_age_hours: 72,
  min_security_score: 70,
  approve_threshold: 65,
  min_position_usd: 1,
};

export interface Portfolio {
  user_id: string;
  cash_usd: number;
  initial_capital: number;
  realized_pnl: number;
  day_key: string | null; // YYYY-MM-DD en la zona horaria del usuario
  day_start_equity: number | null;
  halted_day_key: string | null; // día en que se frenaron entradas por pérdida diaria
  epoch: number; // se incrementa en cada reinicio de capital
}

export interface Position {
  id: string;
  user_id: string;
  epoch: number;
  token_address: string;
  symbol: string;
  name: string;
  pair_address: string;
  dex_id: string;
  opened_at: string;
  entry_price: number; // precio de mercado (DexScreener) al entrar
  effective_entry_price: number; // incluye impacto + slippage
  qty: number; // tokens
  capital_used: number; // USD que salieron del cash (nocional + fees)
  entry_fees_usd: number;
  entry_slippage_usd: number;
  entry_liquidity_usd: number;
  stop_price: number;
  take_profit_price: number;
  highest_price: number;
  last_price: number | null;
  last_price_at: string | null;
  last_liquidity_usd: number | null;
  entry_reason: string;
  agents: Record<string, unknown>;
}

export interface TradeRecord {
  user_id: string;
  epoch: number;
  position_id: string;
  token_address: string;
  symbol: string;
  name: string;
  pair_address: string;
  opened_at: string;
  closed_at: string;
  capital_used: number;
  entry_price: number;
  exit_price: number;
  effective_entry_price: number;
  effective_exit_price: number;
  qty: number;
  proceeds_usd: number;
  fees_usd: number;
  slippage_usd: number;
  pnl_usd: number;
  pnl_pct: number;
  entry_reason: string;
  exit_reason: string;
  agents: Record<string, unknown>;
  explanation: string;
  ai_explained: boolean;
}

export interface AgentEvent {
  user_id: string;
  tick_id: string;
  agent: AgentName;
  token_address?: string | null;
  symbol?: string | null;
  score?: number | null;
  verdict: Verdict;
  explanation: string;
  data?: Record<string, unknown>;
}

/** Par de DexScreener normalizado. Todos los números vienen de la API; si faltan quedan en null. */
export interface MarketPair {
  token_address: string;
  symbol: string;
  name: string;
  pair_address: string;
  dex_id: string;
  url: string;
  price_usd: number | null;
  liquidity_usd: number | null;
  fdv: number | null;
  pair_created_at: number | null; // ms
  volume: { m5: number | null; h1: number | null; h6: number | null; h24: number | null };
  price_change: { m5: number | null; h1: number | null; h6: number | null; h24: number | null };
  txns: {
    m5: { buys: number; sells: number } | null;
    h1: { buys: number; sells: number } | null;
    h24: { buys: number; sells: number } | null;
  };
  boosted: boolean;
  fetched_at: string;
}

/** Resumen de seguridad (RugCheck) normalizado. */
export interface SecurityReport {
  token_address: string;
  ok: boolean; // false = no se pudo obtener
  error?: string;
  mint_authority: string | null;
  freeze_authority: string | null;
  rugged: boolean;
  score_normalised: number | null; // RugCheck: más alto = más riesgoso
  lp_locked_pct: number | null; // máximo entre los mercados
  top10_holders_pct: number | null; // excluye cuentas de pools/mercados
  top1_holder_pct: number | null;
  total_holders: number | null;
  danger_risks: string[];
  warn_risks: string[];
  fetched_at: string;
}

export interface AgentResult {
  agent: AgentName;
  score: number; // 0..100
  pass: boolean;
  noData?: boolean;
  explanation: string;
  data?: Record<string, unknown>;
}

export interface Candidate {
  pair: MarketPair;
  scout: AgentResult;
  security?: AgentResult;
  whale?: AgentResult;
  sniper?: AgentResult;
  securityReport?: SecurityReport;
}

export interface IntegrationHealth {
  name: string;
  ok: boolean;
  latency_ms?: number;
  error?: string | null;
  details?: Record<string, unknown>;
}

export interface UserContext {
  settings: Settings;
  portfolio: Portfolio;
  openPositions: Position[];
  /** tokens cerrados en los últimos 60 min (enfriamiento) */
  recentlyClosed: string[];
}

/** Interfaz de almacenamiento: la implementa Supabase (producción) y un store en memoria (tests). */
export interface EngineStore {
  getUsersToProcess(): Promise<UserContext[]>;
  getSecurityCache(tokenAddress: string, maxAgeMs: number): Promise<SecurityReport | null>;
  setSecurityCache(report: SecurityReport): Promise<void>;
  openPosition(pos: Omit<Position, "id">, cashDelta: number, tickId: string): Promise<Position>;
  closePosition(positionId: string, trade: TradeRecord, cashDelta: number): Promise<void>;
  updatePositionMarks(updates: Array<{ id: string; last_price: number | null; last_liquidity_usd: number | null; highest_price: number; last_price_at: string | null }>): Promise<void>;
  updatePortfolio(userId: string, patch: Partial<Portfolio>): Promise<void>;
  insertEvents(events: AgentEvent[]): Promise<void>;
  maybeInsertSnapshot(userId: string, epoch: number, equity: number, cash: number, positionsValue: number): Promise<void>;
  setIntegration(h: IntegrationHealth): Promise<void>;
  aiBudgetTake(): Promise<boolean>;
}

export interface Explainer {
  /** Devuelve una explicación humana; si la IA no está disponible devuelve null y se usa el texto de código. */
  explain(kind: "entry" | "exit", payload: Record<string, unknown>): Promise<string | null>;
}
